import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import {
  CodeDiffResult,
  computeChangedLineNumbers,
  renderScadLines,
} from "./scad_highlight.js";

declare global {
  interface Window {
    sidecar?: {
      fetch: (url: string, init?: RequestInit) => Promise<globalThis.Response>;
      getWorkspaceUris?: () => Promise<string[]>;
      onWorkspaceChange?: (cb: (uris: string[]) => void) => () => void;
      agent?: {
        sendMessage: (msg: string) => Promise<unknown>;
      };
    };
  }
}

const isHttpStandalone =
  !window.sidecar &&
  (window.location.protocol === "http:" || window.location.protocol === "https:");

async function callBackend(
  name: string,
  args: Record<string, unknown>
): Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }> {
  if (window.sidecar || isHttpStandalone) {
    const fetcher = window.sidecar ? window.sidecar.fetch : window.fetch.bind(window);
    const res = await fetcher(`/api/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args ?? {}),
    });
    const json = (await res.json()) as {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      error?: string;
    };
    if (!res.ok) {
      return { isError: true, structuredContent: json };
    }
    return json;
  }
  return (await app.callServerTool({
    name,
    arguments: args,
  })) as { isError?: boolean; structuredContent?: Record<string, unknown> };
}

function fileUriToWinPath(uri: string): string | undefined {
  if (!uri.startsWith("file://")) return undefined;
  try {
    let p = decodeURIComponent(new URL(uri).pathname);
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    return p;
  } catch {
    return undefined;
  }
}

interface CustomizerParam {
  name: string;
  type: "number" | "range" | "select" | "boolean" | "string" | "vector";
  value: unknown;
  rawValue: string;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string | number; label: string }>;
  group: string;
  description: string;
}

interface MeshStats {
  facets: number;
  bbox: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  };
  volumeMm3: number;
  volumeCm3: number;
  surfaceAreaCm2?: number;
  bedContactCm2?: number;
  overhangPct?: number;
  fillRatioPct?: number;
  estPlaGrams?: number;
  estPetgGrams?: number;
  solidPlaGrams?: number;
  estFilamentMeters?: number;
  watertight: boolean | null;
  boundaryEdges: number;
  nonManifoldEdges: number;
  invertedNormals: boolean;
}

interface IncludedFileEntry {
  label: string;
  fullPath: string;
}

interface CompileResult {
  modelId: string;
  filePath: string;
  fileName: string;
  workspaceDir: string;
  mtimeMs: number;
  compileTimeMs: number;
  success: boolean;
  emptyGeometry: boolean;
  errors: string[];
  warnings: string[];
  echos: string[];
  rawLog: string;
  stats: MeshStats | null;
  parameters: CustomizerParam[];
  overrides: Record<string, unknown>;
  openscadVersion: string;
  backendUsed: string;
  cgalPolyhedrons?: number;
  stlByteLength: number;
  sourceCode?: string;
  includedFiles?: IncludedFileEntry[];
}

interface ScadFileEntry {
  name: string;
  relativePath: string;
  fullPath: string;
  mtimeMs: number;
  size: number;
  folder?: string;
  topCategory?: string;
  smartCategory?: string;
  isHelperModule?: boolean;
  tags?: string[];
  paramCount?: number;
  thumbKey?: string;
}

interface LibraryFolderEntry {
  path: string;
  name: string;
  parent: string;
  depth: number;
  directCount: number;
  totalCount: number;
}

export interface AgentStreamMeta {
  seq: number;
  timestamp: number;
  stepSummary?: string;
  stepIndex?: number;
  totalSteps?: number;
  focusBox?: {
    center: [number, number, number];
    size: [number, number, number];
  };
  cameraPreset?: string;
  active?: boolean;
}

interface ToolPayload {
  model?: CompileResult | null;
  availableFiles?: ScadFileEntry[];
  folders?: LibraryFolderEntry[];
  workspaceDir?: string;
  downloadsDir?: string;
  cameraPreset?: string;
  openTabs?: string[];
  mcpUpdateSeq?: number;
  stalePaths?: string[];
  mcpSwitched?: boolean;
  changed?: boolean;
  maxIncludeMtimeMs?: number;
  agentMeta?: AgentStreamMeta;
}

interface ParamDiffInfo {
  oldVal: unknown;
  newVal: unknown;
}

interface PreviewTab {
  id: string;
  filePath: string;
  fileName: string;
  relativePath: string;
  model: CompileResult | null;
  activeOverrides: Record<string, unknown>;
  viewedCodeFilePath: string;
  codeScrollTop: number;
  codeScrollLeft: number;
  firstLoadDone: boolean;
  cameraState: {
    pos: [number, number, number];
    target: [number, number, number];
  } | null;
  stale: boolean;
  busy: boolean;
  lastIncludeMaxMs?: number;
  prevSourceCode: string;
  prevModelId: string;
  prevParamValues: Record<string, unknown>;
  lastDiffLines: Set<number>;
  lastDiffSummary: CodeDiffResult;
  changedParams: Record<string, ParamDiffInfo>;
}

interface AgentStepSnapshot {
  stepNumber: number;
  totalSteps?: number;
  seq: number;
  timestamp: number;
  filePath: string;
  model: CompileResult;
  overrides: Record<string, unknown>;
  diffLines: Set<number>;
  diffSummary: CodeDiffResult;
  changedParams: Record<string, ParamDiffInfo>;
  focusCenter: [number, number, number] | null;
  focusSize: [number, number, number] | null;
  summaryText: string;
  cameraPreset?: string;
}

interface CachedGeometry {
  geom: THREE.BufferGeometry;
  alphaGeom?: THREE.BufferGeometry;
  edgeGeom: THREE.BufferGeometry;
  minZ: number;
  maxZ: number;
}

type DockSide = "left" | "right" | "top" | "bottom";
type DockTarget = "params" | "console" | "code" | "playback";

interface DockPanelConfig {
  panel: HTMLDivElement;
  tabBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  open: boolean;
  side: DockSide;
}

// ===== DOM Elements =====
const elAppRoot = document.getElementById("app-root") as HTMLDivElement;
const elPlaybackPanel = document.getElementById("playback-panel") as HTMLDivElement;
const elPlaybackStepsList = document.getElementById("playback-steps-list") as HTMLDivElement;
const elPlaybackCount = document.getElementById("playback-count") as HTMLSpanElement;
const elTabPlayback = document.getElementById("tab-playback") as HTMLButtonElement;
const elBtnPlaybackClose = document.getElementById("btn-playback-close") as HTMLButtonElement;
const elAgentLiveLabel = document.getElementById("agent-live-label") as HTMLSpanElement;
const elAgentStepBadge = document.getElementById("agent-step-badge") as HTMLSpanElement;
const elBtnAgentLock = document.getElementById("btn-agent-lock") as HTMLButtonElement;

const elBtnLibView = document.getElementById("btn-lib-view") as HTMLButtonElement;
const elLibTotalBadge = document.getElementById("lib-total-badge") as HTMLSpanElement;
const elTabsList = document.getElementById("tabs-list") as HTMLDivElement;
const elBtnNewTab = document.getElementById("btn-new-tab") as HTMLButtonElement;
const elNewTabMenu = document.getElementById("new-tab-menu") as HTMLDivElement;
const elBtnLive = document.getElementById("btn-live") as HTMLButtonElement;
const elBtnRefresh = document.getElementById("btn-refresh") as HTMLButtonElement;
const elBtnImportFile = document.getElementById("btn-import-file") as HTMLButtonElement;
const elBtnImportFolder = document.getElementById("btn-import-folder") as HTMLButtonElement;
const elBtnPopout = document.getElementById("btn-popout") as HTMLButtonElement;
const elCanvasHost = document.getElementById("canvas-host") as HTMLDivElement;
const elViewportProgress = document.getElementById("viewport-progress") as HTMLDivElement;
const elStatusOverlay = document.getElementById("status-overlay") as HTMLDivElement;
const elEmptyState = document.getElementById("empty-state") as HTMLDivElement;

// Library DOM elements
const elLibFoldersList = document.getElementById("lib-folders-list") as HTMLDivElement;
const elLibCategoriesList = document.getElementById("lib-categories-list") as HTMLDivElement;
const elLibTagChips = document.getElementById("lib-tag-chips") as HTMLDivElement;
const elLibHideHelpers = document.getElementById("lib-hide-helpers") as HTMLInputElement;
const elBtnLibResetFilters = document.getElementById("btn-lib-reset-filters") as HTMLButtonElement;
const elBtnLibNewFolder = document.getElementById("btn-lib-new-folder") as HTMLButtonElement;
const elLibNewFolderBox = document.getElementById("lib-new-folder-box") as HTMLDivElement;
const elLibNewFolderInput = document.getElementById("lib-new-folder-input") as HTMLInputElement;
const elBtnLibCreateFolderOk = document.getElementById("btn-lib-create-folder-ok") as HTMLButtonElement;
const elLibActiveTitle = document.getElementById("lib-active-title") as HTMLSpanElement;
const elLibShowingLabel = document.getElementById("lib-showing-label") as HTMLSpanElement;
const elLibSearchInput = document.getElementById("lib-search-input") as HTMLInputElement;
const elBtnLibOrganize = document.getElementById("btn-lib-organize") as HTMLButtonElement;
const elLibSortSelect = document.getElementById("lib-sort-select") as HTMLSelectElement;
const elLibPageSize = document.getElementById("lib-page-size") as HTMLSelectElement;
const elBtnLibViewGrid = document.getElementById("btn-lib-view-grid") as HTMLButtonElement;
const elBtnLibViewList = document.getElementById("btn-lib-view-list") as HTMLButtonElement;
const elLibGrid = document.getElementById("lib-grid") as HTMLDivElement;
const elLibPagination = document.getElementById("lib-pagination") as HTMLDivElement;

const elBtnEdges = document.getElementById("btn-edges") as HTMLButtonElement;
const elBtnWire = document.getElementById("btn-wire") as HTMLButtonElement;
const elBtnPlate = document.getElementById("btn-plate") as HTMLButtonElement;
const elBtnSection = document.getElementById("btn-section") as HTMLButtonElement;
const elSectionBar = document.getElementById("section-bar") as HTMLDivElement;
const elSectionSlider = document.getElementById("section-slider") as HTMLInputElement;
const elSectionVal = document.getElementById("section-val") as HTMLSpanElement;

const elMSizeWrap = document.getElementById("m-size-wrap") as HTMLElement;
const elMSize = document.getElementById("m-size") as HTMLElement;
const elMVolWrap = document.getElementById("m-vol-wrap") as HTMLElement;
const elMVol = document.getElementById("m-vol") as HTMLElement;
const elMAreaWrap = document.getElementById("m-area-wrap") as HTMLElement;
const elMArea = document.getElementById("m-area") as HTMLElement;
const elMFacets = document.getElementById("m-facets") as HTMLElement;
const elMOverhangWrap = document.getElementById("m-overhang-wrap") as HTMLElement;
const elMOverhang = document.getElementById("m-overhang") as HTMLElement;
const elMFilament = document.getElementById("m-filament") as HTMLElement;
const elMManifold = document.getElementById("m-manifold") as HTMLElement;
const elMTime = document.getElementById("m-time") as HTMLElement;

const elWorkspaceArea = document.getElementById("workspace-area") as HTMLDivElement;
const dockSlots: Record<DockSide, HTMLDivElement> = {
  top: document.getElementById("dock-slot-top") as HTMLDivElement,
  bottom: document.getElementById("dock-slot-bottom") as HTMLDivElement,
  left: document.getElementById("dock-slot-left") as HTMLDivElement,
  right: document.getElementById("dock-slot-right") as HTMLDivElement,
};

const elDockPanel = document.getElementById("dock-panel") as HTMLDivElement;
const elBtnDockClose = document.getElementById("btn-dock-close") as HTMLButtonElement;
const elTabParams = document.getElementById("tab-params") as HTMLButtonElement;
const elConsolePanel = document.getElementById("console-panel") as HTMLDivElement;
const elBtnConsoleClose = document.getElementById("btn-console-close") as HTMLButtonElement;
const elTabConsole = document.getElementById("tab-console") as HTMLButtonElement;
const elParamsCount = document.getElementById("params-count") as HTMLElement;
const elConsoleCount = document.getElementById("console-count") as HTMLElement;
const elDrawerParams = document.getElementById("drawer-params") as HTMLDivElement;
const elDrawerConsole = document.getElementById("drawer-console") as HTMLDivElement;

const elCodePanel = document.getElementById("code-panel") as HTMLDivElement;
const elBtnCodeClose = document.getElementById("btn-code-close") as HTMLButtonElement;
const elTabCode = document.getElementById("tab-code") as HTMLButtonElement;
const elCodeCount = document.getElementById("code-count") as HTMLElement;
const elCodeModeBadge = document.getElementById("code-mode-badge") as HTMLSpanElement;
const elCodeFileSelect = document.getElementById("code-file-select") as HTMLSelectElement;
const elCodeFilename = document.getElementById("code-filename") as HTMLSpanElement;
const elCodeMeta = document.getElementById("code-meta") as HTMLSpanElement;
const elBtnCodeEdit = document.getElementById("btn-code-edit") as HTMLButtonElement;
const elBtnCodeSave = document.getElementById("btn-code-save") as HTMLButtonElement;
const elBtnCodeFind = document.getElementById("btn-code-find") as HTMLButtonElement;
const elBtnCodeWrap = document.getElementById("btn-code-wrap") as HTMLButtonElement;
const elBtnCodeCopy = document.getElementById("btn-code-copy") as HTMLButtonElement;
const elCodeFindBar = document.getElementById("code-findbar") as HTMLDivElement;
const elCodeFindInput = document.getElementById("code-find-input") as HTMLInputElement;
const elCodeFindCount = document.getElementById("code-find-count") as HTMLSpanElement;
const elBtnFindPrev = document.getElementById("btn-find-prev") as HTMLButtonElement;
const elBtnFindNext = document.getElementById("btn-find-next") as HTMLButtonElement;
const elBtnFindClose = document.getElementById("btn-find-close") as HTMLButtonElement;
const elCodeScroll = document.getElementById("code-scroll") as HTMLDivElement;
const elCodeContent = document.getElementById("code-content") as HTMLDivElement;
const elCodeEditor = document.getElementById("code-editor") as HTMLTextAreaElement;

const elBtnLibNewScad = document.getElementById("btn-lib-new-scad") as HTMLButtonElement;
const elNewScadBackdrop = document.getElementById("new-scad-backdrop") as HTMLDivElement;
const elNewScadName = document.getElementById("new-scad-name") as HTMLInputElement;
const elNewScadFolder = document.getElementById("new-scad-folder") as HTMLSelectElement;
const elBtnNewScadClose = document.getElementById("btn-new-scad-close") as HTMLButtonElement;
const elBtnNewScadCancel = document.getElementById("btn-new-scad-cancel") as HTMLButtonElement;
const elBtnNewScadCreate = document.getElementById("btn-new-scad-create") as HTMLButtonElement;
const elDeleteScadBackdrop = document.getElementById("delete-scad-backdrop") as HTMLDivElement;
const elDeleteScadMsg = document.getElementById("delete-scad-msg") as HTMLDivElement;
const elBtnDeleteScadClose = document.getElementById("btn-delete-scad-close") as HTMLButtonElement;
const elBtnDeleteScadCancel = document.getElementById("btn-delete-scad-cancel") as HTMLButtonElement;
const elBtnDeleteScadConfirm = document.getElementById("btn-delete-scad-confirm") as HTMLButtonElement;

const elBtnStudioRender = document.getElementById("btn-studio-render") as HTMLButtonElement;
const elBtnSliceCheck = document.getElementById("btn-slice-check") as HTMLButtonElement;
const elBtnLibStudioStl = document.getElementById("btn-lib-studio-stl") as HTMLButtonElement;
const elBtnExport = document.getElementById("btn-export") as HTMLButtonElement;
const elBtnSendChat = document.getElementById("btn-send-chat") as HTMLButtonElement;

// Slice Check Modal DOM
const elSliceCheckBackdrop = document.getElementById("slice-check-modal-backdrop") as HTMLDivElement;
const elSliceCheckSrcBadge = document.getElementById("slice-check-src-badge") as HTMLSpanElement;
const elBtnSliceCheckClose = document.getElementById("btn-slice-check-close") as HTMLButtonElement;
const elSliceCheckSlicers = document.getElementById("slice-check-slicers") as HTMLDivElement;
const elSliceCheckPrinter = document.getElementById("slice-check-printer") as HTMLSelectElement;
const elSliceCheckTimeout = document.getElementById("slice-check-timeout") as HTMLInputElement;
const elSliceCheckLayer = document.getElementById("slice-check-layer") as HTMLInputElement;
const elSliceCheckApplyOverrides = document.getElementById("slice-check-apply-overrides") as HTMLInputElement;
const elSliceCheckReportPath = document.getElementById("slice-check-report-path") as HTMLDivElement;
const elBtnSliceOpenFolder = document.getElementById("btn-slice-open-folder") as HTMLButtonElement;
const elBtnSliceCopyPath = document.getElementById("btn-slice-copy-path") as HTMLButtonElement;
const elSliceCheckResults = document.getElementById("slice-check-results") as HTMLDivElement;
const elSliceCheckStatus = document.getElementById("slice-check-status") as HTMLDivElement;
const elBtnSliceSendChat = document.getElementById("btn-slice-send-chat") as HTMLButtonElement;
const elBtnSliceCancel = document.getElementById("btn-slice-cancel") as HTMLButtonElement;
const elBtnSliceRun = document.getElementById("btn-slice-run") as HTMLButtonElement;

// Export Modal DOM
const elExportBackdrop = document.getElementById("export-modal-backdrop") as HTMLDivElement;
const elExportSrcBadge = document.getElementById("export-src-badge") as HTMLSpanElement;
const elBtnExportClose = document.getElementById("btn-export-close") as HTMLButtonElement;
const elExportFormatGroup = document.getElementById("export-format-group") as HTMLDivElement;
const elExportFilename = document.getElementById("export-filename") as HTMLInputElement;
const elExportExtTag = document.getElementById("export-ext-tag") as HTMLSpanElement;
const elExportFolderField = document.getElementById("export-folder-field") as HTMLDivElement;
const elExportFolder = document.getElementById("export-folder") as HTMLInputElement;
const elBtnExportDirDownloads = document.getElementById("btn-export-dir-downloads") as HTMLButtonElement;
const elBtnExportDirModel = document.getElementById("btn-export-dir-model") as HTMLButtonElement;
const elExport3mfOptions = document.getElementById("export-3mf-options") as HTMLDivElement;
const elExportLazyUnion = document.getElementById("export-lazy-union") as HTMLInputElement;
const elExportGroupColors = document.getElementById("export-group-colors") as HTMLInputElement;
const elExportSlicerMetaFields = document.getElementById("export-slicer-meta-fields") as HTMLDivElement;
const elExportSlicerGroup = document.getElementById("export-slicer-group") as HTMLDivElement;
const elExportPrinterProfile = document.getElementById("export-printer-profile") as HTMLSelectElement;
const elExportMaxExtruders = document.getElementById("export-max-extruders") as HTMLSelectElement;
const elExportNozzleSize = document.getElementById("export-nozzle-size") as HTMLSelectElement;
const elExportFilamentType = document.getElementById("export-filament-type") as HTMLSelectElement;
const elExportIncludeProjectConfig = document.getElementById("export-include-project-config") as HTMLInputElement;
const elExportProjectConfigSub = document.getElementById("export-project-config-sub") as HTMLSpanElement;
const elExportIncludeOverrides = document.getElementById("export-include-overrides") as HTMLInputElement;
const elExportOvrCount = document.getElementById("export-ovr-count") as HTMLSpanElement;
const elExportFnOverride = document.getElementById("export-fn-override") as HTMLSelectElement;
const elExportPickPath = document.getElementById("export-pick-path") as HTMLInputElement;
const elExportPreviewImg = document.getElementById("export-preview-img") as HTMLImageElement;
const elExportAngleBar = document.getElementById("export-angle-bar") as HTMLDivElement;
const elExportBadgeManifold = document.getElementById("export-badge-manifold") as HTMLSpanElement;
const elExportBadgeBed = document.getElementById("export-badge-bed") as HTMLSpanElement;
const elExportBadgeBackend = document.getElementById("export-badge-backend") as HTMLSpanElement;
const elExportStatDims = document.getElementById("export-stat-dims") as HTMLSpanElement;
const elExportStatZrange = document.getElementById("export-stat-zrange") as HTMLSpanElement;
const elExportStatVol = document.getElementById("export-stat-vol") as HTMLSpanElement;
const elExportStatArea = document.getElementById("export-stat-area") as HTMLSpanElement;
const elExportStatFacets = document.getElementById("export-stat-facets") as HTMLSpanElement;
const elExportStatFilesize = document.getElementById("export-stat-filesize") as HTMLSpanElement;
const elExportStatFilament = document.getElementById("export-stat-filament") as HTMLSpanElement;
const elExportStatFilamentSub = document.getElementById("export-stat-filament-sub") as HTMLSpanElement;
const elExportStatBed = document.getElementById("export-stat-bed") as HTMLSpanElement;
const elExportStatOverhang = document.getElementById("export-stat-overhang") as HTMLSpanElement;
const elExportOverridesBox = document.getElementById("export-overrides-box") as HTMLDivElement;
const elExportOverridesChips = document.getElementById("export-overrides-chips") as HTMLDivElement;
const elExportStatusText = document.getElementById("export-status-text") as HTMLDivElement;
const elBtnExportCancel = document.getElementById("btn-export-cancel") as HTMLButtonElement;
const elBtnExportConfirm = document.getElementById("btn-export-confirm") as HTMLButtonElement;

// Studio Render Modal DOM
const elStudioBackdrop = document.getElementById("studio-modal-backdrop") as HTMLDivElement;
const elStudioSrcBadge = document.getElementById("studio-src-badge") as HTMLSpanElement;
const elBtnStudioPickStl = document.getElementById("btn-studio-pick-stl") as HTMLButtonElement;
const elBtnStudioClose = document.getElementById("btn-studio-close") as HTMLButtonElement;
const elStudioSwatches = document.getElementById("studio-swatches") as HTMLDivElement;
const elStudioPartsCount = document.getElementById("studio-parts-count") as HTMLSpanElement;
const elStudioPartsList = document.getElementById("studio-parts-list") as HTMLDivElement;
const elStudioColorPicker = document.getElementById("studio-color-picker") as HTMLInputElement;
const elStudioFinish = document.getElementById("studio-finish") as HTMLSelectElement;
const elStudioLayerLines = document.getElementById("studio-layer-lines") as HTMLInputElement;
const elStudioTabletop = document.getElementById("studio-tabletop") as HTMLSelectElement;
const elStudioScaleFig = document.getElementById("studio-scale-fig") as HTMLInputElement;
const elStudioFigSide = document.getElementById("studio-fig-side") as HTMLSelectElement;
const elStudioFigColor = document.getElementById("studio-fig-color") as HTMLInputElement;
const elStudioFigLabel = document.getElementById("studio-fig-label") as HTMLSpanElement;
const elBtnStudioPickFig = document.getElementById("btn-studio-pick-fig") as HTMLButtonElement;
const elStudioAngle = document.getElementById("studio-angle") as HTMLSelectElement;
const elStudioAspect = document.getElementById("studio-aspect") as HTMLSelectElement;
const elStudioQuality = document.getElementById("studio-quality") as HTMLSelectElement;
const elBtnStudioTab3d = document.getElementById("btn-studio-tab-3d") as HTMLButtonElement;
const elBtnStudioTabRender = document.getElementById("btn-studio-tab-render") as HTMLButtonElement;
const elStudioUse3dAngle = document.getElementById("studio-use-3d-angle") as HTMLInputElement;
const elStudioStage = document.getElementById("studio-stage") as HTMLDivElement;
const elStudio3dHost = document.getElementById("studio-3d-host") as HTMLDivElement;
const elBtnStudioFit = document.getElementById("btn-studio-fit") as HTMLButtonElement;
const elStudioResultImg = document.getElementById("studio-result-img") as HTMLImageElement;
const elStudioStageEmpty = document.getElementById("studio-stage-empty") as HTMLDivElement;
const elStudioStageBusy = document.getElementById("studio-stage-busy") as HTMLDivElement;
const elStudioBusyTitle = document.getElementById("studio-busy-title") as HTMLDivElement;
const elStudioBusySub = document.getElementById("studio-busy-sub") as HTMLDivElement;
const elStudioMetaText = document.getElementById("studio-meta-text") as HTMLSpanElement;
const elBtnStudioSave = document.getElementById("btn-studio-save") as HTMLButtonElement;
const elBtnStudioGo = document.getElementById("btn-studio-go") as HTMLButtonElement;

// ===== State =====
const tabs: PreviewTab[] = [];
let tabSeq = 0;
let activeTabId = "";
let lastMcpSeq = 0;
const MAX_CLIENT_GEOMS = 16;
const clientGeometryCache = new Map<string, CachedGeometry>();

let currentModel: CompileResult | null = null;
let currentFiles: ScadFileEntry[] = [];
let currentFolders: LibraryFolderEntry[] = [];
let currentWorkspace = "";
let defaultDownloadsDir = "";
let activeMainView: "library" | "viewport" = "viewport";
let libFilterFolder: string | null = null; // null = All, "__root__" = Root/Uncategorized, else folder relPath
let libFilterCategory: string | null = null;
let libFilterTag: string | null = null;
let libHideHelpers = true;
let libSearchQuery = "";
let libSortMode = "newest";
let libPage = 1;
let libPageSize = 24;
let libLayoutMode: "grid" | "list" = "grid";
const libThumbCache = new Map<string, string | "empty" | "loading">();
let activeOverrides: Record<string, unknown> = {};
let liveWatch = true;
let showEdges = true;
let showWire = false;
let plateMode: "auto" | "180" | "256" | "off" = "auto";
let sectionActive = false;
const dockPanels: Record<DockTarget, DockPanelConfig> = {
  params: {
    panel: elDockPanel,
    tabBtn: elTabParams,
    closeBtn: elBtnDockClose,
    open: true,
    side: "right",
  },
  console: {
    panel: elConsolePanel,
    tabBtn: elTabConsole,
    closeBtn: elBtnConsoleClose,
    open: false,
    side: "bottom",
  },
  code: {
    panel: elCodePanel,
    tabBtn: elTabCode,
    closeBtn: elBtnCodeClose,
    open: false,
    side: "bottom",
  },
  playback: {
    panel: elPlaybackPanel,
    tabBtn: elTabPlayback,
    closeBtn: elBtnPlaybackClose,
    open: false,
    side: "left",
  },
};
let codeWrap = false;
let codeEditMode = false;
let codeDirty = false;
let codeSaving = false;
let codeFindOpen = false;
let codeSearchQuery = "";
let codeMatches: HTMLElement[] = [];
let codeActiveMatchIdx = -1;
let viewedCodeFilePath = "";
let viewedCodeFileName = "";
let viewedCodeText = "";
const externalSourceCache = new Map<string, { filePath: string; fileName: string; sourceCode: string }>();
let isDarkTheme = true;
let isBusy = false;
let hasReceivedInitialResult = false;
let loadedMeshModelId = "";
let debounceTimer: number | null = null;
let watchTimer: number | null = null;
let toastTimer: number | null = null;
let copyResetTimer: number | null = null;
let compileStartMs = 0;
let compileTickTimer: number | null = null;
let elCompileTimerSpan: HTMLSpanElement | null = null;

// ===== Agent Live Playback State (Per-File) =====
interface FilePlaybackHistory {
  steps: AgentStepSnapshot[];
  activeIdx: number;
  stepCounter: number;
}

let agentStreamActive = false;
let agentLockdown = false;
let userManualUnlock = false;
let lastHandledAgentSeq = 0;
let suppressDiskAgentUntil = 0;
let streamTimer: number | null = null;
const MAX_STEP_HISTORY = 16;
const filePlaybackMap = new Map<string, FilePlaybackHistory>();

function normalizePlaybackKey(filePath?: string | null): string {
  return (filePath ?? "").trim().replace(/\\/g, "/").toLowerCase();
}

function getFilePlayback(
  filePath?: string | null,
  create = false
): FilePlaybackHistory | null {
  const key = normalizePlaybackKey(filePath);
  if (!key) return null;
  let pb = filePlaybackMap.get(key);
  if (!pb && create) {
    pb = { steps: [], activeIdx: -1, stepCounter: 0 };
    filePlaybackMap.set(key, pb);
  }
  return pb ?? null;
}

function getActiveFilePlayback(create = false): FilePlaybackHistory | null {
  const active = getActiveTab();
  return getFilePlayback(active?.filePath ?? currentModel?.filePath, create);
}

interface CameraFlight {
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  startMs: number;
  durationMs: number;
}
let cameraAnim: CameraFlight | null = null;
let ghostMesh: THREE.Mesh | null = null;
let ghostFadeStartMs = 0;
const GHOST_DURATION_MS = 1600;
let focusBoxHelper: THREE.Box3Helper | null = null;
let focusBoxExpiresAt = 0;

// ===== Three.js Setup (Z-up matching OpenSCAD!) =====
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 20000);
camera.up.set(0, 0, 1);
camera.position.set(160, -160, 140);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.localClippingEnabled = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
elCanvasHost.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = true;

// Lighting
const hemiLight = new THREE.HemisphereLight(0xffffff, 0x3b4252, 1.15);
hemiLight.position.set(0, 0, 500);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
keyLight.position.set(220, -260, 420);
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0xdbeafe, 0.7);
rimLight.position.set(-240, 220, 180);
scene.add(rimLight);

const bottomFill = new THREE.DirectionalLight(0x94a3b8, 0.35);
bottomFill.position.set(0, 0, -300);
scene.add(bottomFill);

// Scene groups
const helpersGroup = new THREE.Group();
scene.add(helpersGroup);
const modelGroup = new THREE.Group();
scene.add(modelGroup);

const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e6);

let cadMaterial = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  vertexColors: true,
  roughness: 0.42,
  metalness: 0.08,
  side: THREE.DoubleSide,
  flatShading: false,
});

let translucentMaterial = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  vertexColors: true,
  roughness: 0.35,
  metalness: 0.05,
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  flatShading: false,
});

let edgeMaterial = new THREE.LineBasicMaterial({
  color: 0x1e293b,
  transparent: true,
  opacity: 0.48,
});

let currentMesh: THREE.Mesh | null = null;
let currentTranslucentMesh: THREE.Mesh | null = null;
let currentEdges: THREE.LineSegments | null = null;
let bboxHelper: THREE.Box3Helper | null = null;

function applyThemeToScene(theme?: "light" | "dark"): void {
  if (theme) {
    isDarkTheme = theme === "dark";
  } else {
    isDarkTheme = document.documentElement.getAttribute("data-theme") !== "light";
  }
  scene.background = new THREE.Color(isDarkTheme ? 0x111318 : 0xf3f5f8);
  edgeMaterial.color.setHex(isDarkTheme ? 0x111827 : 0x334155);
  rebuildHelpers();
}

function rebuildHelpers(): void {
  while (helpersGroup.children.length > 0) {
    const child = helpersGroup.children.pop()!;
    helpersGroup.remove(child);
  }
  if (plateMode === "off") return;

  let size = 200;
  if (plateMode === "180") size = 180;
  else if (plateMode === "256") size = 256;
  else if (currentModel?.stats) {
    const [dx, dy] = currentModel.stats.bbox.size;
    const maxXY = Math.max(dx, dy, 60);
    size = Math.ceil((maxXY * 1.6) / 20) * 20;
  }

  const divisions = Math.max(10, Math.round(size / 10));
  const majorColor = isDarkTheme ? 0x3b4252 : 0x94a3b8;
  const minorColor = isDarkTheme ? 0x222630 : 0xdbe2ea;

  const grid = new THREE.GridHelper(size, divisions, majorColor, minorColor);
  grid.rotation.x = Math.PI / 2; // rotate XZ -> XY plane (Z = 0)
  grid.position.z = -0.02;
  helpersGroup.add(grid);

  const axes = new THREE.AxesHelper(Math.max(25, size * 0.18));
  axes.position.z = 0.02;
  helpersGroup.add(axes);
}

function resizeRenderer(): void {
  const w = Math.max(1, elCanvasHost.clientWidth);
  const h = Math.max(1, elCanvasHost.clientHeight);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}

const canvasResizeObserver = new ResizeObserver(() => resizeRenderer());
canvasResizeObserver.observe(elCanvasHost);

const ghostMaterial = new THREE.MeshStandardMaterial({
  color: 0x38bdf8,
  roughness: 0.5,
  metalness: 0.05,
  transparent: true,
  opacity: 0.22,
  depthWrite: false,
  side: THREE.DoubleSide,
});

function clearPlaybackVisuals(): void {
  if (ghostMesh) {
    modelGroup.remove(ghostMesh);
    ghostMesh = null;
  }
  if (focusBoxHelper) {
    modelGroup.remove(focusBoxHelper);
    focusBoxHelper.dispose();
    focusBoxHelper = null;
  }
}

function showGhostOverlay(prevGeom: THREE.BufferGeometry): void {
  if (ghostMesh) {
    modelGroup.remove(ghostMesh);
    ghostMesh = null;
  }
  ghostMesh = new THREE.Mesh(prevGeom, ghostMaterial);
  ghostMaterial.opacity = 0.24;
  ghostMaterial.needsUpdate = true;
  ghostFadeStartMs = performance.now();
  modelGroup.add(ghostMesh);
}

function showFocusBoxOverlay(box: THREE.Box3): void {
  if (focusBoxHelper) {
    modelGroup.remove(focusBoxHelper);
    focusBoxHelper.dispose();
    focusBoxHelper = null;
  }
  focusBoxHelper = new THREE.Box3Helper(box, new THREE.Color(0x38bdf8));
  focusBoxExpiresAt = performance.now() + 3400;
  modelGroup.add(focusBoxHelper);
}

function animate(): void {
  requestAnimationFrame(animate);
  const now = performance.now();

  if (isBusy && currentMesh) {
    const pulse = 0.55 + 0.18 * Math.sin(now * 0.007);
    if (!cadMaterial.transparent || Math.abs(cadMaterial.opacity - pulse) > 0.01) {
      cadMaterial.transparent = true;
      cadMaterial.opacity = pulse;
      cadMaterial.needsUpdate = true;
    }
  } else if (cadMaterial.transparent && cadMaterial.depthWrite) {
    cadMaterial.transparent = false;
    cadMaterial.opacity = 1;
    cadMaterial.needsUpdate = true;
  }

  if (ghostMesh) {
    const elapsed = now - ghostFadeStartMs;
    if (elapsed >= GHOST_DURATION_MS) {
      modelGroup.remove(ghostMesh);
      ghostMesh = null;
    } else {
      const t = elapsed / GHOST_DURATION_MS;
      ghostMaterial.opacity = 0.24 * (1 - t);
    }
  }

  if (focusBoxHelper) {
    if (now >= focusBoxExpiresAt) {
      modelGroup.remove(focusBoxHelper);
      focusBoxHelper.dispose();
      focusBoxHelper = null;
    } else {
      const pulseCol = (now % 900) < 450 ? 0xfbbf24 : 0x38bdf8;
      (focusBoxHelper.material as THREE.LineBasicMaterial).color.setHex(pulseCol);
    }
  }

  if (cameraAnim) {
    const tRaw = (now - cameraAnim.startMs) / Math.max(1, cameraAnim.durationMs);
    const t = Math.min(1, Math.max(0, tRaw));
    const ease = 1 - Math.pow(1 - t, 3);
    controls.target.lerpVectors(cameraAnim.startTarget, cameraAnim.endTarget, ease);
    camera.position.lerpVectors(cameraAnim.startPos, cameraAnim.endPos, ease);
    const dist = Math.max(1, camera.position.distanceTo(controls.target));
    camera.near = Math.max(0.05, dist / 500);
    camera.far = Math.max(5000, dist * 20);
    camera.updateProjectionMatrix();
    if (t >= 1) {
      cameraAnim = null;
    }
  }

  controls.update();
  renderer.render(scene, camera);
}
animate();

// ===== Geometry Change Detection & Smart Director Camera =====
function computeGeometryChangeBox(
  prevGeom: THREE.BufferGeometry | undefined,
  nextGeom: THREE.BufferGeometry
): THREE.Box3 | null {
  if (!prevGeom || prevGeom === nextGeom) return null;
  const prevPos = prevGeom.getAttribute("position");
  const nextPos = nextGeom.getAttribute("position");
  if (!prevPos || !nextPos || prevPos.count < 3 || nextPos.count < 3) return null;

  const prevCol = prevGeom.getAttribute("color");
  const nextCol = nextGeom.getAttribute("color");
  const useColDiff = Boolean(prevCol && nextCol);

  nextGeom.computeBoundingBox();
  const fullBox = nextGeom.boundingBox;
  if (!fullBox) return null;
  const fullSize = new THREE.Vector3();
  fullBox.getSize(fullSize);
  const diag = Math.max(fullSize.length(), 1);
  const q = Math.max(0.75, diag * 0.008);

  const prevTris = Math.floor(prevPos.count / 3);
  const nextTris = Math.floor(nextPos.count / 3);
  const prevStep = prevTris > 60_000 ? Math.ceil(prevTris / 40_000) : 1;
  const nextStep = nextTris > 60_000 ? Math.ceil(nextTris / 40_000) : 1;

  const cellKey = (
    x: number,
    y: number,
    z: number,
    colAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined,
    i0: number
  ): string => {
    const posPart = `${Math.round(x / q)},${Math.round(y / q)},${Math.round(z / q)}`;
    if (!useColDiff || !colAttr) return posPart;
    const r = Math.round(colAttr.getX(i0) * 16);
    const g = Math.round(colAttr.getY(i0) * 16);
    const b = Math.round(colAttr.getZ(i0) * 16);
    return `${posPart}|${r},${g},${b}`;
  };

  const addTriCells = (
    attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    colAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined,
    step: number,
    set: Set<string>
  ) => {
    const triCount = Math.floor(attr.count / 3);
    for (let t = 0; t < triCount; t += step) {
      const i0 = t * 3;
      const cx = (attr.getX(i0) + attr.getX(i0 + 1) + attr.getX(i0 + 2)) / 3;
      const cy = (attr.getY(i0) + attr.getY(i0 + 1) + attr.getY(i0 + 2)) / 3;
      const cz = (attr.getZ(i0) + attr.getZ(i0 + 1) + attr.getZ(i0 + 2)) / 3;
      set.add(cellKey(cx, cy, cz, colAttr, i0));
    }
  };

  const prevCells = new Set<string>();
  addTriCells(prevPos, prevCol, prevStep, prevCells);

  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  let sampledNext = 0;
  for (let t = 0; t < nextTris; t += nextStep) {
    sampledNext++;
    const i0 = t * 3;
    const cx = (nextPos.getX(i0) + nextPos.getX(i0 + 1) + nextPos.getX(i0 + 2)) / 3;
    const cy = (nextPos.getY(i0) + nextPos.getY(i0 + 1) + nextPos.getY(i0 + 2)) / 3;
    const cz = (nextPos.getZ(i0) + nextPos.getZ(i0 + 1) + nextPos.getZ(i0 + 2)) / 3;
    if (!prevCells.has(cellKey(cx, cy, cz, nextCol, i0))) {
      xs.push(cx);
      ys.push(cy);
      zs.push(cz);
    }
  }

  // If pure subtraction didn't create enough unmatched next tris, check removed prev centroids
  if (xs.length < 4) {
    const nextCells = new Set<string>();
    addTriCells(nextPos, nextCol, nextStep, nextCells);
    for (let t = 0; t < prevTris; t += prevStep) {
      const i0 = t * 3;
      const cx = (prevPos.getX(i0) + prevPos.getX(i0 + 1) + prevPos.getX(i0 + 2)) / 3;
      const cy = (prevPos.getY(i0) + prevPos.getY(i0 + 1) + prevPos.getY(i0 + 2)) / 3;
      const cz = (prevPos.getZ(i0) + prevPos.getZ(i0 + 1) + prevPos.getZ(i0 + 2)) / 3;
      if (!nextCells.has(cellKey(cx, cy, cz, prevCol, i0))) {
        xs.push(cx);
        ys.push(cy);
        zs.push(cz);
      }
    }
  }

  if (xs.length < 4 || xs.length / Math.max(1, sampledNext) > 0.72) {
    return null;
  }

  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const loIdx = Math.floor(xs.length * 0.12);
  const hiIdx = Math.min(xs.length - 1, Math.ceil(xs.length * 0.88));
  const minVec = new THREE.Vector3(xs[loIdx], ys[loIdx], zs[loIdx]);
  const maxVec = new THREE.Vector3(xs[hiIdx], ys[hiIdx], zs[hiIdx]);
  const box = new THREE.Box3(minVec, maxVec);
  const boxSize = new THREE.Vector3();
  box.getSize(boxSize);

  const padX = Math.max(3.5, boxSize.x * 0.18);
  const padY = Math.max(3.5, boxSize.y * 0.18);
  const padZ = Math.max(3.5, boxSize.z * 0.18);
  box.expandByVector(new THREE.Vector3(padX, padY, padZ));
  box.intersect(fullBox);
  if (box.isEmpty()) return null;

  box.getSize(boxSize);
  if (boxSize.length() > diag * 0.78) return null;
  return box;
}

function flyCameraToChange(
  fullBox: THREE.Box3,
  changeBox: THREE.Box3 | null,
  preset?: string,
  animateFlight = true
): void {
  const fullCenter = new THREE.Vector3();
  const fullSize = new THREE.Vector3();
  fullBox.getCenter(fullCenter);
  fullBox.getSize(fullSize);

  const targetCenter = changeBox ? new THREE.Vector3() : fullCenter.clone();
  const targetSize = changeBox ? new THREE.Vector3() : fullSize.clone();
  if (changeBox) {
    changeBox.getCenter(targetCenter);
    changeBox.getSize(targetSize);
  }

  const rFull = Math.max(fullSize.length() * 0.5, 10);
  const rDiff = Math.max(targetSize.length() * 0.5, 6);
  const rFrame = changeBox
    ? Math.min(rFull, Math.max(rDiff * 2.15, rFull * 0.28, 18))
    : rFull;
  const dist = (rFrame / Math.sin(THREE.MathUtils.degToRad(camera.fov * 0.5))) * 1.15;

  let dir = new THREE.Vector3(0.68, -0.82, 0.66).normalize();
  if (preset === "top") dir = new THREE.Vector3(0.001, -0.001, 1).normalize();
  else if (preset === "bottom") dir = new THREE.Vector3(0.001, 0.001, -1).normalize();
  else if (preset === "front") dir = new THREE.Vector3(0, -1, 0.28).normalize();
  else if (preset === "back") dir = new THREE.Vector3(0, 1, 0.28).normalize();
  else if (preset === "right") dir = new THREE.Vector3(1, 0, 0.28).normalize();
  else if (preset === "left") dir = new THREE.Vector3(-1, 0, 0.28).normalize();
  else if (preset === "iso") dir = new THREE.Vector3(0.7, -0.8, 0.65).normalize();
  else if (changeBox) {
    const radial = new THREE.Vector3(
      targetCenter.x - fullCenter.x,
      targetCenter.y - fullCenter.y,
      0
    );
    const xyDist = radial.length();
    if (xyDist > rFull * 0.1) {
      radial.normalize();
      // Rotate ~22 deg azimuth so flat walls have clean 3D depth, plus elevated Z angle
      const angle = 0.38;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const rx = radial.x * cosA - radial.y * sinA;
      const ry = radial.x * sinA + radial.y * cosA;
      const zTilt = targetCenter.z < fullBox.min.z + fullSize.z * 0.2 ? 0.55 : 0.68;
      dir = new THREE.Vector3(rx, ry, zTilt).normalize();
    } else {
      dir = new THREE.Vector3(0.62, -0.78, 0.76).normalize();
    }
  }

  const endPos = targetCenter.clone().addScaledVector(dir, dist);
  if (!animateFlight) {
    cameraAnim = null;
    controls.target.copy(targetCenter);
    camera.position.copy(endPos);
    camera.near = Math.max(0.05, dist / 500);
    camera.far = Math.max(5000, dist * 20);
    camera.updateProjectionMatrix();
    const prevDamp = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = prevDamp;
    return;
  }

  cameraAnim = {
    startPos: camera.position.clone(),
    endPos,
    startTarget: controls.target.clone(),
    endTarget: targetCenter,
    startMs: performance.now(),
    durationMs: 750,
  };
}

// ===== Camera Fitting =====
function setCameraPreset(preset: string): void {
  cameraAnim = null;
  const box = new THREE.Box3();
  if (currentMesh) {
    box.setFromObject(currentMesh);
  } else {
    box.set(new THREE.Vector3(-40, -40, 0), new THREE.Vector3(40, 40, 40));
  }

  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const radius = Math.max(size.length() * 0.5, 10);
  const dist = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov * 0.5)) * 1.15;

  let dir = new THREE.Vector3(0.7, -0.8, 0.65).normalize();
  if (preset === "top") dir = new THREE.Vector3(0.001, -0.001, 1).normalize();
  else if (preset === "bottom") dir = new THREE.Vector3(0.001, 0.001, -1).normalize();
  else if (preset === "front") dir = new THREE.Vector3(0, -1, 0.001).normalize();
  else if (preset === "back") dir = new THREE.Vector3(0, 1, 0.001).normalize();
  else if (preset === "right") dir = new THREE.Vector3(1, 0, 0.001).normalize();
  else if (preset === "left") dir = new THREE.Vector3(-1, 0, 0.001).normalize();
  else if (preset === "fit") {
    const curDir = camera.position.clone().sub(controls.target);
    if (curDir.lengthSq() > 1e-4) dir = curDir.normalize();
  } else if (preset === "origin") {
    center.set(0, 0, 0);
    const curDir = camera.position.clone().sub(controls.target);
    if (curDir.lengthSq() > 1e-4) dir = curDir.normalize();
  }

  controls.target.copy(center);
  camera.position.copy(center).addScaledVector(dir, dist);
  camera.near = Math.max(0.05, dist / 500);
  camera.far = Math.max(5000, dist * 20);
  camera.updateProjectionMatrix();

  const prevDamp = controls.enableDamping;
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = prevDamp;
}

// ===== Banners & Status =====
let activeToast = "";
function showToast(msg: string, durationMs = 4500): void {
  activeToast = msg;
  if (toastTimer) window.clearTimeout(toastTimer);
  renderOverlays();
  if (durationMs > 0) {
    toastTimer = window.setTimeout(() => {
      activeToast = "";
      renderOverlays();
    }, durationMs);
  }
}

let compileAnimTimer: number | null = null;
let minCompileAnimUntil = 0;
let autoUnlockTimer: number | null = null;

function startCompilingVisual(): void {
  if (compileAnimTimer) {
    window.clearTimeout(compileAnimTimer);
    compileAnimTimer = null;
  }
  minCompileAnimUntil = Date.now() + 950;
  elAppRoot.classList.add("is-compiling");
}

function stopCompilingVisual(): void {
  const remaining = Math.max(0, minCompileAnimUntil - Date.now());
  if (compileAnimTimer) window.clearTimeout(compileAnimTimer);
  if (remaining === 0) {
    elAppRoot.classList.remove("is-compiling");
    compileAnimTimer = null;
  } else {
    compileAnimTimer = window.setTimeout(() => {
      compileAnimTimer = null;
      if (!isBusy) elAppRoot.classList.remove("is-compiling");
    }, remaining);
  }
}

function flashCodeUpdated(): void {
  elCodePanel.classList.remove("code-updated-flash");
  void elCodePanel.offsetWidth;
  elCodePanel.classList.add("code-updated-flash");
}

function scheduleAutoUnlock(delayMs = 4500): void {
  if (autoUnlockTimer) window.clearTimeout(autoUnlockTimer);
  autoUnlockTimer = window.setTimeout(() => {
    autoUnlockTimer = null;
    if (agentLockdown) {
      setAgentLockdownState(true, false);
    }
  }, delayMs);
}

function setBusy(busy: boolean): void {
  isBusy = busy;
  if (busy) startCompilingVisual();
  else stopCompilingVisual();
  elViewportProgress.classList.toggle("active", busy);
  elBtnRefresh.disabled = busy;
  elBtnRefresh.textContent = busy ? "Compiling…" : "Refresh";

  if (busy) {
    compileStartMs = performance.now();
    if (compileTickTimer) window.clearInterval(compileTickTimer);
    compileTickTimer = window.setInterval(() => {
      if (elCompileTimerSpan) {
        const s = (performance.now() - compileStartMs) / 1000;
        elCompileTimerSpan.textContent = `${s.toFixed(1)}s`;
      }
    }, 100);
  } else {
    if (compileTickTimer) {
      window.clearInterval(compileTickTimer);
      compileTickTimer = null;
    }
    elCompileTimerSpan = null;
  }
  renderOverlays();
}

function renderOverlays(): void {
  elStatusOverlay.innerHTML = "";
  if (isBusy) {
    const div = document.createElement("div");
    div.className = "banner banner-info";

    const spin = document.createElement("span");
    spin.className = "compile-spinner";

    const label = document.createElement("span");
    label.textContent = currentModel
      ? `Compiling ${currentModel.fileName}…`
      : "Compiling OpenSCAD…";

    const timer = document.createElement("span");
    timer.className = "compile-timer";
    const elapsed = compileStartMs > 0 ? (performance.now() - compileStartMs) / 1000 : 0;
    timer.textContent = `${elapsed.toFixed(1)}s`;
    elCompileTimerSpan = timer;

    const bar = document.createElement("div");
    bar.className = "compile-progress";

    div.appendChild(spin);
    div.appendChild(label);
    div.appendChild(timer);
    div.appendChild(bar);
    elStatusOverlay.appendChild(div);
  } else if (activeToast) {
    const div = document.createElement("div");
    div.className = "banner banner-info";
    div.textContent = activeToast;
    elStatusOverlay.appendChild(div);
  }

  if (currentModel && currentModel.errors.length > 0) {
    const errDiv = document.createElement("div");
    errDiv.className = "banner banner-error";
    errDiv.textContent = currentModel.errors.join("\n");
    elStatusOverlay.appendChild(errDiv);
  }
}

// ===== STL Loading =====
function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

const stlLoader = new STLLoader();

const SRGB_TO_LINEAR = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    lut[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return lut;
})();

function decodeColorMeshOrStl(combined: ArrayBuffer): {
  geom: THREE.BufferGeometry;
  alphaGeom?: THREE.BufferGeometry;
} {
  const bytes = new Uint8Array(combined);
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x43 && // 'C'
    bytes[1] === 0x4d && // 'M'
    bytes[2] === 0x53 && // 'S'
    bytes[3] === 0x48    // 'H'
  ) {
    const dv = new DataView(combined);
    const triCount = dv.getUint32(4, true);
    const flags = dv.getUint32(8, true);
    const hasAlpha = (flags & 2) !== 0;

    let opaqueCount = triCount;
    let alphaCount = 0;
    if (hasAlpha) {
      opaqueCount = 0;
      for (let i = 0; i < triCount; i++) {
        const a = bytes[12 + i * 40 + 39];
        if (a < 255) alphaCount++;
        else opaqueCount++;
      }
    }

    const opPos = new Float32Array(Math.max(1, opaqueCount) * 9);
    const opCol = new Float32Array(Math.max(1, opaqueCount) * 9);
    const alPos = alphaCount > 0 ? new Float32Array(alphaCount * 9) : null;
    const alCol = alphaCount > 0 ? new Float32Array(alphaCount * 12) : null;

    let oi = 0;
    let ai = 0;
    for (let i = 0; i < triCount; i++) {
      const off = 12 + i * 40;
      const r = SRGB_TO_LINEAR[bytes[off + 36]];
      const g = SRGB_TO_LINEAR[bytes[off + 37]];
      const b = SRGB_TO_LINEAR[bytes[off + 38]];
      const aByte = bytes[off + 39];

      if (alPos && alCol && aByte < 255) {
        const pBase = ai * 9;
        const cBase = ai * 12;
        const af = aByte / 255;
        for (let k = 0; k < 9; k++) {
          alPos[pBase + k] = dv.getFloat32(off + k * 4, true);
        }
        for (let v = 0; v < 3; v++) {
          alCol[cBase + v * 4] = r;
          alCol[cBase + v * 4 + 1] = g;
          alCol[cBase + v * 4 + 2] = b;
          alCol[cBase + v * 4 + 3] = af;
        }
        ai++;
      } else {
        const pBase = oi * 9;
        for (let k = 0; k < 9; k++) {
          opPos[pBase + k] = dv.getFloat32(off + k * 4, true);
        }
        for (let v = 0; v < 3; v++) {
          opCol[pBase + v * 3] = r;
          opCol[pBase + v * 3 + 1] = g;
          opCol[pBase + v * 3 + 2] = b;
        }
        oi++;
      }
    }

    const geom = new THREE.BufferGeometry();
    if (opaqueCount > 0) {
      geom.setAttribute("position", new THREE.BufferAttribute(opPos, 3));
      geom.setAttribute("color", new THREE.BufferAttribute(opCol, 3));
      geom.computeVertexNormals();
      geom.computeBoundingBox();
    } else if (alPos && alCol) {
      geom.setAttribute("position", new THREE.BufferAttribute(alPos, 3));
      geom.setAttribute("color", new THREE.BufferAttribute(alCol, 4));
      geom.computeVertexNormals();
      geom.computeBoundingBox();
      return { geom, alphaGeom: undefined };
    }

    let alphaGeom: THREE.BufferGeometry | undefined;
    if (alPos && alCol && alphaCount > 0) {
      alphaGeom = new THREE.BufferGeometry();
      alphaGeom.setAttribute("position", new THREE.BufferAttribute(alPos, 3));
      alphaGeom.setAttribute("color", new THREE.BufferAttribute(alCol, 4));
      alphaGeom.computeVertexNormals();
      alphaGeom.computeBoundingBox();
    }

    return { geom, alphaGeom };
  }

  const geom = stlLoader.parse(combined);
  geom.computeVertexNormals();
  geom.computeBoundingBox();
  return { geom };
}

function clearMesh(): void {
  if (currentMesh) {
    modelGroup.remove(currentMesh);
    currentMesh = null;
  }
  if (currentTranslucentMesh) {
    modelGroup.remove(currentTranslucentMesh);
    currentTranslucentMesh = null;
  }
  if (currentEdges) {
    modelGroup.remove(currentEdges);
    currentEdges = null;
  }
  if (bboxHelper) {
    modelGroup.remove(bboxHelper);
    bboxHelper = null;
  }
}

function cacheClientGeometry(modelId: string, entry: CachedGeometry): void {
  if (clientGeometryCache.has(modelId)) clientGeometryCache.delete(modelId);
  clientGeometryCache.set(modelId, entry);
  while (clientGeometryCache.size > MAX_CLIENT_GEOMS) {
    const oldestKey = clientGeometryCache.keys().next().value;
    if (!oldestKey) break;
    const oldEntry = clientGeometryCache.get(oldestKey);
    clientGeometryCache.delete(oldestKey);
    if (
      oldEntry &&
      oldEntry.geom !== currentMesh?.geometry &&
      oldEntry.geom !== ghostMesh?.geometry
    ) {
      oldEntry.geom.dispose();
      oldEntry.alphaGeom?.dispose();
      oldEntry.edgeGeom.dispose();
    }
  }
}

function applyCachedMesh(
  modelId: string,
  cached: CachedGeometry,
  tab: PreviewTab | undefined,
  cameraPreset?: string,
  skipCameraSnap = false
): void {
  clearMesh();
  const hasVertexColors = cached.geom.hasAttribute("color");
  cadMaterial.color.setHex(hasVertexColors ? 0xffffff : 0xeab308);
  cadMaterial.vertexColors = hasVertexColors;
  const colAttr = cached.geom.getAttribute("color");
  const allTranslucent = Boolean(colAttr && colAttr.itemSize === 4);
  if (allTranslucent) {
    cadMaterial.transparent = true;
    cadMaterial.depthWrite = false;
  } else {
    cadMaterial.transparent = false;
    cadMaterial.opacity = 1;
    cadMaterial.depthWrite = true;
  }
  cadMaterial.wireframe = showWire;
  cadMaterial.clippingPlanes = sectionActive ? [clipPlane] : [];
  cadMaterial.needsUpdate = true;

  translucentMaterial.wireframe = showWire;
  translucentMaterial.clippingPlanes = sectionActive ? [clipPlane] : [];
  edgeMaterial.clippingPlanes = sectionActive ? [clipPlane] : [];

  currentMesh = new THREE.Mesh(cached.geom, cadMaterial);
  modelGroup.add(currentMesh);

  if (cached.alphaGeom) {
    currentTranslucentMesh = new THREE.Mesh(cached.alphaGeom, translucentMaterial);
    modelGroup.add(currentTranslucentMesh);
  }

  currentEdges = new THREE.LineSegments(cached.edgeGeom, edgeMaterial);
  currentEdges.visible = showEdges && !showWire;
  modelGroup.add(currentEdges);

  loadedMeshModelId = modelId;
  elEmptyState.style.display = "none";

  elSectionSlider.min = String(cached.minZ);
  elSectionSlider.max = String(Math.max(cached.minZ + 0.1, cached.maxZ));
  elSectionSlider.value = String(cached.maxZ);
  updateSectionPlane();

  rebuildHelpers();

  if (skipCameraSnap) {
    if (tab) tab.firstLoadDone = true;
    return;
  }

  if (cameraPreset) {
    setCameraPreset(cameraPreset);
    if (tab) tab.firstLoadDone = true;
  } else if (tab?.cameraState) {
    camera.position.set(...tab.cameraState.pos);
    controls.target.set(...tab.cameraState.target);
    camera.updateProjectionMatrix();
    const prevDamp = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = prevDamp;
    tab.firstLoadDone = true;
  } else if (!tab || !tab.firstLoadDone) {
    setCameraPreset("iso");
    if (tab) tab.firstLoadDone = true;
  }
}

async function fetchAndRenderMesh(
  modelId: string,
  tab: PreviewTab | undefined,
  cameraPreset?: string,
  skipCameraSnap = false
): Promise<CachedGeometry | null> {
  if (!modelId) return null;

  const existing = clientGeometryCache.get(modelId);
  if (existing) {
    cacheClientGeometry(modelId, existing);
    if ((!tab || tab.id === activeTabId) && (loadedMeshModelId !== modelId || !currentMesh)) {
      applyCachedMesh(modelId, existing, tab, cameraPreset, skipCameraSnap);
    }
    return existing;
  }

  const chunks: ArrayBuffer[] = [];
  let offset = 0;
  let totalBytes = 0;

  while (true) {
    const res = await callBackend("app_get_mesh", { modelId, offset });
    const sc = res.structuredContent as
      | {
          missing?: boolean;
          totalBytes?: number;
          chunkBytes?: number;
          hasMore?: boolean;
          base64?: string;
        }
      | undefined;

    if (res.isError || !sc || sc.missing || !sc.base64) {
      return null;
    }
    const buf = base64ToArrayBuffer(sc.base64);
    chunks.push(buf);
    totalBytes = sc.totalBytes ?? totalBytes + buf.byteLength;
    offset += sc.chunkBytes ?? buf.byteLength;
    if (!sc.hasMore) break;
  }

  let combined: ArrayBuffer;
  if (chunks.length === 1) {
    combined = chunks[0];
  } else {
    const merged = new Uint8Array(totalBytes);
    let pos = 0;
    for (const c of chunks) {
      merged.set(new Uint8Array(c), pos);
      pos += c.byteLength;
    }
    combined = merged.buffer;
  }

  const { geom, alphaGeom } = decodeColorMeshOrStl(combined);

  const edgeGeom = new THREE.EdgesGeometry(geom, 28);
  let minZ = geom.boundingBox ? geom.boundingBox.min.z : Infinity;
  let maxZ = geom.boundingBox ? geom.boundingBox.max.z : -Infinity;
  if (alphaGeom?.boundingBox) {
    minZ = Math.min(minZ, alphaGeom.boundingBox.min.z);
    maxZ = Math.max(maxZ, alphaGeom.boundingBox.max.z);
  }
  minZ = Number.isFinite(minZ) ? Math.floor(minZ * 10) / 10 : 0;
  maxZ = Number.isFinite(maxZ) ? Math.ceil(maxZ * 10) / 10 : 100;

  const cached: CachedGeometry = { geom, alphaGeom, edgeGeom, minZ, maxZ };
  cacheClientGeometry(modelId, cached);

  if (!tab || tab.id === activeTabId) {
    applyCachedMesh(modelId, cached, tab, cameraPreset, skipCameraSnap);
  }
  return cached;
}

function updateSectionPlane(): void {
  const val = Number(elSectionSlider.value);
  clipPlane.constant = val;
  elSectionVal.textContent = `${val.toFixed(1)} mm`;
  cadMaterial.clippingPlanes = sectionActive ? [clipPlane] : [];
  translucentMaterial.clippingPlanes = sectionActive ? [clipPlane] : [];
  edgeMaterial.clippingPlanes = sectionActive ? [clipPlane] : [];
}

// ===== UI Rendering =====
function setMainView(view: "library" | "viewport"): void {
  activeMainView = view;
  const isLib = view === "library";
  elAppRoot.classList.toggle("view-library", isLib);
  elBtnLibView.classList.toggle("active", isLib);
  renderTabs();
  if (isLib) {
    renderLibrary();
  } else {
    window.requestAnimationFrame(() => resizeRenderer());
  }
}

function renderFileList(): void {
  elLibTotalBadge.textContent = String(currentFiles.length);
  if (activeMainView === "library") {
    renderLibrary();
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 100 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
}

function formatShortDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

function thumbCacheKeyFor(f: ScadFileEntry): string {
  return `${f.thumbKey || f.fullPath}:${Math.floor(f.mtimeMs)}`;
}

async function requestThumbnailForCard(
  f: ScadFileEntry,
  container: HTMLElement,
  force = false
): Promise<void> {
  const key = thumbCacheKeyFor(f);
  if (!force) {
    const existing = libThumbCache.get(key);
    if (existing === "loading") return;
    if (existing && existing !== "empty") {
      applyThumbToContainer(container, existing);
      return;
    }
    if (existing === "empty") {
      applyThumbToContainer(container, "empty");
      return;
    }
  }

  libThumbCache.set(key, "loading");
  try {
    const res = await callBackend("app_get_thumbnail", {
      filePath: f.fullPath,
      workspaceDir: currentWorkspace || undefined,
      force,
    });
    const sc = res.structuredContent as
      | { dataUrl?: string | null; empty?: boolean; error?: string }
      | undefined;
    if (sc?.dataUrl) {
      libThumbCache.set(key, sc.dataUrl);
      if (container.isConnected) {
        applyThumbToContainer(container, sc.dataUrl);
      }
    } else {
      libThumbCache.set(key, "empty");
      if (container.isConnected) {
        applyThumbToContainer(container, "empty", sc?.error);
      }
    }
  } catch {
    libThumbCache.delete(key);
  }
}

function applyThumbToContainer(
  container: HTMLElement,
  state: string,
  errorHint?: string
): void {
  const existingImg = container.querySelector("img.lib-card-thumb-img") as HTMLImageElement | null;
  const existingPlaceholder = container.querySelector(".lib-card-placeholder") as HTMLElement | null;
  if (state === "empty") {
    if (existingImg) existingImg.remove();
    if (existingPlaceholder) {
      existingPlaceholder.textContent = errorHint ? "Preview failed" : "Module / 2D / Empty";
    }
    return;
  }
  if (existingPlaceholder) existingPlaceholder.remove();
  if (existingImg) {
    existingImg.src = state;
  } else {
    const img = document.createElement("img");
    img.className = "lib-card-thumb-img";
    img.src = state;
    img.alt = "OpenSCAD model preview";
    container.prepend(img);
  }
}

async function moveFilesAction(filePaths: string[], targetFolder: string): Promise<void> {
  if (filePaths.length === 0) return;
  try {
    const res = await callBackend("app_library_action", {
      action: "move_files",
      workspaceDir: currentWorkspace || undefined,
      filePaths,
      targetFolder,
    });
    const sc = res.structuredContent as
      | {
          moved?: Array<{ from: string; to: string }>;
          files?: ScadFileEntry[];
          folders?: LibraryFolderEntry[];
          errors?: string[];
        }
      | undefined;
    if (sc?.files) currentFiles = sc.files;
    if (sc?.folders) currentFolders = sc.folders;
    // Update open tabs paths if a moved file is open in a tab
    for (const m of sc?.moved ?? []) {
      const openTab = tabs.find((t) => t.filePath.toLowerCase() === m.from.toLowerCase());
      if (openTab) {
        openTab.filePath = m.to;
        openTab.fileName = m.to.split(/[\\/]/).pop() ?? openTab.fileName;
        openTab.relativePath =
          currentWorkspace && m.to.toLowerCase().startsWith(currentWorkspace.toLowerCase())
            ? m.to.slice(currentWorkspace.length + 1).replace(/\\/g, "/")
            : openTab.fileName;
      }
    }
    syncTabsBackend();
    renderTabs();
    renderLibrary();
    const label = targetFolder || "Root (Uncategorized)";
    showToast(`Moved ${sc?.moved?.length ?? 0} file(s) to ${label}`, 3000);
  } catch (err) {
    showToast(`Move failed: ${err instanceof Error ? err.message : String(err)}`, 4000);
  }
}

async function createFolderAction(rawName: string): Promise<void> {
  const cleaned = rawName.trim();
  if (!cleaned) return;
  try {
    const res = await callBackend("app_library_action", {
      action: "create_folder",
      workspaceDir: currentWorkspace || undefined,
      folderPath: cleaned,
    });
    const sc = res.structuredContent as
      | {
          ok?: boolean;
          relPath?: string;
          files?: ScadFileEntry[];
          folders?: LibraryFolderEntry[];
          error?: string;
        }
      | undefined;
    if (sc?.files) currentFiles = sc.files;
    if (sc?.folders) currentFolders = sc.folders;
    if (res.isError || !sc?.ok) {
      showToast(`Folder error: ${sc?.error ?? "failed"}`, 4000);
      return;
    }
    elLibNewFolderBox.classList.remove("open");
    elLibNewFolderInput.value = "";
    if (sc.relPath) {
      libFilterFolder = sc.relPath;
      libPage = 1;
    }
    renderLibrary();
    showToast(`Created folder "${sc.relPath ?? cleaned}"`, 2600);
  } catch (err) {
    showToast(`Folder error: ${err instanceof Error ? err.message : String(err)}`, 4000);
  }
}

function getFilteredLibraryFiles(): ScadFileEntry[] {
  const q = libSearchQuery.trim().toLowerCase();
  const filtered = currentFiles.filter((f) => {
    if (libHideHelpers && f.isHelperModule && libFilterCategory !== "Shared Modules & Helpers") {
      return false;
    }
    if (libFilterFolder === "__root__") {
      if (f.folder && f.folder !== "") return false;
    } else if (libFilterFolder) {
      const fld = f.folder ?? "";
      if (fld !== libFilterFolder && !fld.startsWith(`${libFilterFolder}/`)) {
        return false;
      }
    }
    if (libFilterCategory && f.smartCategory !== libFilterCategory) {
      return false;
    }
    if (libFilterTag && !(f.tags ?? []).includes(libFilterTag)) {
      return false;
    }
    if (q) {
      const hay = `${f.name} ${f.relativePath} ${f.smartCategory ?? ""} ${(f.tags ?? []).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    switch (libSortMode) {
      case "oldest":
        return a.mtimeMs - b.mtimeMs;
      case "name_asc":
        return a.name.localeCompare(b.name);
      case "name_desc":
        return b.name.localeCompare(a.name);
      case "category":
        return (a.smartCategory ?? "").localeCompare(b.smartCategory ?? "") || a.name.localeCompare(b.name);
      case "params":
        return (b.paramCount ?? 0) - (a.paramCount ?? 0) || b.mtimeMs - a.mtimeMs;
      case "size":
        return b.size - a.size;
      case "newest":
      default:
        return b.mtimeMs - a.mtimeMs;
    }
  });
  return filtered;
}

function attachFolderDropHandlers(btn: HTMLElement, targetFolderRel: string): void {
  btn.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    btn.classList.add("drop-target");
  });
  btn.addEventListener("dragleave", () => {
    btn.classList.remove("drop-target");
  });
  btn.addEventListener("drop", (ev) => {
    ev.preventDefault();
    btn.classList.remove("drop-target");
    const filePath = ev.dataTransfer?.getData("text/plain");
    if (filePath) {
      void moveFilesAction([filePath], targetFolderRel);
    }
  });
}

function renderLibrarySidebar(): void {
  elLibFoldersList.innerHTML = "";
  const baseFiles = libHideHelpers
    ? currentFiles.filter((f) => !f.isHelperModule)
    : currentFiles;
  const rootCount = baseFiles.filter((f) => !f.folder || f.folder === "").length;

  const makeFolderRow = (
    label: string,
    count: number,
    filterVal: string | null,
    depth = 0,
    canCreateSub = false
  ): void => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `lib-filter-item${libFilterFolder === filterVal ? " active" : ""}`;
    if (depth > 0) btn.style.paddingLeft = `${8 + depth * 14}px`;

    const leftSpan = document.createElement("span");
    leftSpan.className = "lib-filter-label";
    leftSpan.textContent = label;
    btn.appendChild(leftSpan);

    if (canCreateSub && filterVal && filterVal !== "__root__") {
      const subBtn = document.createElement("span");
      subBtn.className = "lib-filter-subbtn";
      subBtn.textContent = "+";
      subBtn.title = `New subfolder inside ${filterVal}`;
      subBtn.onclick = (ev) => {
        ev.stopPropagation();
        elLibNewFolderBox.classList.add("open");
        elLibNewFolderInput.value = `${filterVal}/`;
        elLibNewFolderInput.focus();
      };
      btn.appendChild(subBtn);
    }

    const cntSpan = document.createElement("span");
    cntSpan.className = "lib-filter-count";
    cntSpan.textContent = String(count);
    btn.appendChild(cntSpan);

    btn.onclick = () => {
      libFilterFolder = filterVal;
      libPage = 1;
      renderLibrary();
    };
    if (filterVal !== null) {
      attachFolderDropHandlers(btn, filterVal === "__root__" ? "" : filterVal);
    }
    elLibFoldersList.appendChild(btn);
  };

  makeFolderRow("All Library", baseFiles.length, null, 0, false);
  makeFolderRow("Uncategorized (Root)", rootCount, "__root__", 0, false);

  for (const fld of currentFolders) {
    const count = baseFiles.filter(
      (f) => f.folder === fld.path || (f.folder ?? "").startsWith(`${fld.path}/`)
    ).length;
    makeFolderRow(
      `${fld.depth > 0 ? "↳ " : ""}${fld.name}`,
      count,
      fld.path,
      fld.depth,
      true
    );
  }

  // Smart Categories
  elLibCategoriesList.innerHTML = "";
  const catCounts = new Map<string, number>();
  for (const f of currentFiles) {
    const cat = f.smartCategory || "General & Household";
    if (libHideHelpers && f.isHelperModule && libFilterCategory !== "Shared Modules & Helpers") {
      // still show Shared Modules count so user knows helpers exist
      catCounts.set(cat, (catCounts.get(cat) ?? 0) + 1);
      continue;
    }
    catCounts.set(cat, (catCounts.get(cat) ?? 0) + 1);
  }

  for (const [cat, count] of Array.from(catCounts.entries()).sort((a, b) => b[1] - a[1])) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `lib-filter-item${libFilterCategory === cat ? " active" : ""}`;
    const lbl = document.createElement("span");
    lbl.className = "lib-filter-label";
    lbl.textContent = cat;
    const cnt = document.createElement("span");
    cnt.className = "lib-filter-count";
    cnt.textContent = String(count);
    btn.appendChild(lbl);
    btn.appendChild(cnt);
    btn.onclick = () => {
      libFilterCategory = libFilterCategory === cat ? null : cat;
      libPage = 1;
      renderLibrary();
    };
    elLibCategoriesList.appendChild(btn);
  }

  // Tag Chips
  elLibTagChips.innerHTML = "";
  const allTags = new Set<string>(["BOSL2", "Gridfinity", "Parameterized", "Module"]);
  for (const f of currentFiles) {
    for (const t of f.tags ?? []) allTags.add(t);
  }
  for (const tag of allTags) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `lib-chip${libFilterTag === tag ? " active" : ""}`;
    chip.textContent = tag;
    chip.onclick = () => {
      libFilterTag = libFilterTag === tag ? null : tag;
      libPage = 1;
      renderLibrary();
    };
    elLibTagChips.appendChild(chip);
  }
}

function buildMoveSelect(f: ScadFileEntry): HTMLSelectElement {
  const sel = document.createElement("select");
  sel.className = "lib-card-move";
  sel.title = "Move .scad file to folder";

  const promptOpt = document.createElement("option");
  promptOpt.value = "__noop__";
  promptOpt.textContent = f.folder ? `📁 ${f.folder}` : "📁 Move to folder…";
  promptOpt.selected = true;
  sel.appendChild(promptOpt);

  if (f.folder) {
    const rootOpt = document.createElement("option");
    rootOpt.value = "";
    rootOpt.textContent = "↳ Root (Uncategorized)";
    sel.appendChild(rootOpt);
  }

  for (const fld of currentFolders) {
    if (fld.path === f.folder) continue;
    const opt = document.createElement("option");
    opt.value = fld.path;
    opt.textContent = `↳ ${fld.path}`;
    sel.appendChild(opt);
  }

  const newOpt = document.createElement("option");
  newOpt.value = "__new__";
  newOpt.textContent = "+ New Folder…";
  sel.appendChild(newOpt);

  sel.onchange = () => {
    const val = sel.value;
    if (val === "__noop__") return;
    if (val === "__new__") {
      sel.value = "__noop__";
      elLibNewFolderBox.classList.add("open");
      elLibNewFolderInput.focus();
      return;
    }
    void moveFilesAction([f.fullPath], val);
  };
  return sel;
}

function renderLibrary(): void {
  elLibTotalBadge.textContent = String(currentFiles.length);
  renderLibrarySidebar();

  const filtered = getFilteredLibraryFiles();
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / libPageSize));
  if (libPage > totalPages) libPage = totalPages;
  if (libPage < 1) libPage = 1;

  const startIdx = (libPage - 1) * libPageSize;
  const pageItems = filtered.slice(startIdx, startIdx + libPageSize);

  // Header title & count
  let heading = "All Library";
  if (libFilterFolder === "__root__") heading = "Uncategorized (Root)";
  else if (libFilterFolder) heading = libFilterFolder;
  if (libFilterCategory) {
    heading = libFilterFolder ? `${heading} · ${libFilterCategory}` : libFilterCategory;
  }
  elLibActiveTitle.textContent = heading;
  elLibShowingLabel.textContent =
    total === 0
      ? "0 matching models"
      : `Showing ${startIdx + 1}–${startIdx + pageItems.length} of ${total}`;

  elLibGrid.classList.toggle("list-mode", libLayoutMode === "list");
  elLibGrid.innerHTML = "";

  if (pageItems.length === 0) {
    const empty = document.createElement("div");
    empty.style.cssText =
      "grid-column:1/-1;padding:36px 16px;text-align:center;color:#94a3b8;font-size:13px;";
    empty.textContent = "No .scad models match the active filters.";
    elLibGrid.appendChild(empty);
  } else {
    for (const f of pageItems) {
      if (libLayoutMode === "list") {
        const row = document.createElement("div");
        row.className = "lib-list-row";
        row.draggable = true;
        row.ondragstart = (ev) => ev.dataTransfer?.setData("text/plain", f.fullPath);

        const thumbHolder = document.createElement("div");
        thumbHolder.className = "lib-list-thumb";
        thumbHolder.style.cursor = "pointer";
        thumbHolder.onclick = () => void openOrFocusFile(f.fullPath);
        row.appendChild(thumbHolder);
        void requestThumbnailForCard(f, thumbHolder);

        const info = document.createElement("div");
        info.style.cssText = "flex:1;min-width:0;";
        const title = document.createElement("div");
        title.className = "lib-card-title";
        title.textContent = f.name.replace(/\.scad$/i, "");
        title.onclick = () => void openOrFocusFile(f.fullPath);
        const sub = document.createElement("div");
        sub.className = "lib-card-sub";
        sub.textContent = `${f.folder || "Root"} · ${f.smartCategory ?? ""} · ${formatFileSize(f.size)} · ${formatShortDate(f.mtimeMs)}`;
        info.appendChild(title);
        info.appendChild(sub);
        row.appendChild(info);

        const moveSel = buildMoveSelect(f);
        moveSel.style.flex = "0 0 150px";
        row.appendChild(moveSel);

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "lib-btn-open3d";
        openBtn.textContent = "Open in 3D";
        openBtn.onclick = () => void openOrFocusFile(f.fullPath);
        row.appendChild(openBtn);

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "lib-btn-delete";
        delBtn.title = "Delete .scad file";
        delBtn.textContent = "🗑";
        delBtn.onclick = (ev) => {
          ev.stopPropagation();
          openDeleteScadModal(f);
        };
        row.appendChild(delBtn);

        elLibGrid.appendChild(row);
        continue;
      }

      const card = document.createElement("div");
      card.className = "lib-card";
      card.draggable = true;
      card.ondragstart = (ev) => {
        ev.dataTransfer?.setData("text/plain", f.fullPath);
      };

      const thumbBox = document.createElement("div");
      thumbBox.className = "lib-card-thumb-box";
      thumbBox.onclick = () => void openOrFocusFile(f.fullPath);

      const placeholder = document.createElement("div");
      placeholder.className = "lib-card-placeholder";
      placeholder.textContent = "Rendering preview…";
      thumbBox.appendChild(placeholder);

      const badges = document.createElement("div");
      badges.className = "lib-card-badges";
      const extBadge = document.createElement("span");
      extBadge.className = "lib-badge";
      extBadge.textContent = "SCAD";
      badges.appendChild(extBadge);
      if ((f.tags ?? []).includes("BOSL2")) {
        const b = document.createElement("span");
        b.className = "lib-badge purple";
        b.textContent = "BOSL2";
        badges.appendChild(b);
      }
      if ((f.tags ?? []).includes("Gridfinity")) {
        const b = document.createElement("span");
        b.className = "lib-badge teal";
        b.textContent = "GRID";
        badges.appendChild(b);
      }
      if (f.isHelperModule) {
        const b = document.createElement("span");
        b.className = "lib-badge amber";
        b.textContent = "MODULE";
        badges.appendChild(b);
      }
      thumbBox.appendChild(badges);

      const thumbTools = document.createElement("div");
      thumbTools.className = "lib-card-thumb-tools";
      if ((f.paramCount ?? 0) > 0) {
        const pBadge = document.createElement("span");
        pBadge.className = "lib-badge";
        pBadge.title = `${f.paramCount} parametric variables`;
        pBadge.textContent = `⚙ ${f.paramCount}`;
        thumbTools.appendChild(pBadge);
      }
      const refreshBtn = document.createElement("button");
      refreshBtn.type = "button";
      refreshBtn.className = "lib-thumb-refresh";
      refreshBtn.title = "Re-render PNG thumbnail";
      refreshBtn.textContent = "↻";
      refreshBtn.onclick = (ev) => {
        ev.stopPropagation();
        void requestThumbnailForCard(f, thumbBox, true);
      };
      thumbTools.appendChild(refreshBtn);
      thumbBox.appendChild(thumbTools);

      card.appendChild(thumbBox);
      void requestThumbnailForCard(f, thumbBox, false);

      const body = document.createElement("div");
      body.className = "lib-card-body";

      const titleEl = document.createElement("div");
      titleEl.className = "lib-card-title";
      titleEl.title = f.relativePath;
      titleEl.textContent = f.name.replace(/\.scad$/i, "");
      titleEl.onclick = () => void openOrFocusFile(f.fullPath);
      body.appendChild(titleEl);

      const subEl = document.createElement("div");
      subEl.className = "lib-card-sub";
      subEl.textContent = f.folder ? `${f.folder} · ${f.smartCategory}` : f.smartCategory ?? "Uncategorized";
      body.appendChild(subEl);

      const metaRow = document.createElement("div");
      metaRow.className = "lib-card-meta-row";
      const sSpan = document.createElement("span");
      sSpan.textContent = formatFileSize(f.size);
      const dSpan = document.createElement("span");
      dSpan.textContent = formatShortDate(f.mtimeMs);
      metaRow.appendChild(sSpan);
      metaRow.appendChild(dSpan);
      body.appendChild(metaRow);

      card.appendChild(body);

      const actions = document.createElement("div");
      actions.className = "lib-card-actions";
      actions.appendChild(buildMoveSelect(f));

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "lib-btn-open3d";
      openBtn.textContent = "Open in 3D";
      openBtn.onclick = () => void openOrFocusFile(f.fullPath);
      actions.appendChild(openBtn);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "lib-btn-delete";
      delBtn.title = "Delete .scad file";
      delBtn.textContent = "🗑";
      delBtn.onclick = (ev) => {
        ev.stopPropagation();
        openDeleteScadModal(f);
      };
      actions.appendChild(delBtn);

      card.appendChild(actions);
      elLibGrid.appendChild(card);
    }
  }

  // Pagination footer
  elLibPagination.innerHTML = "";
  if (totalPages > 1) {
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "lib-page-btn";
    prevBtn.textContent = "← Prev";
    prevBtn.disabled = libPage <= 1;
    prevBtn.onclick = () => {
      libPage = Math.max(1, libPage - 1);
      renderLibrary();
    };
    elLibPagination.appendChild(prevBtn);

    for (let p = 1; p <= totalPages; p++) {
      if (totalPages > 7 && Math.abs(p - libPage) > 2 && p !== 1 && p !== totalPages) {
        if (p === 2 || p === totalPages - 1) {
          const dots = document.createElement("span");
          dots.style.cssText = "color:#64748b;font-size:11px;padding:0 2px;";
          dots.textContent = "…";
          elLibPagination.appendChild(dots);
        }
        continue;
      }
      const pBtn = document.createElement("button");
      pBtn.type = "button";
      pBtn.className = `lib-page-btn${p === libPage ? " active" : ""}`;
      pBtn.textContent = String(p);
      pBtn.onclick = () => {
        libPage = p;
        renderLibrary();
      };
      elLibPagination.appendChild(pBtn);
    }

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "lib-page-btn";
    nextBtn.textContent = "Next →";
    nextBtn.disabled = libPage >= totalPages;
    nextBtn.onclick = () => {
      libPage = Math.min(totalPages, libPage + 1);
      renderLibrary();
    };
    elLibPagination.appendChild(nextBtn);
  }
}

function renderMetrics(): void {
  if (!currentModel) {
    elMSize.textContent = "—";
    elMVol.textContent = "—";
    elMArea.textContent = "—";
    elMFacets.textContent = "—";
    elMOverhangWrap.style.display = "none";
    elMFilament.style.display = "none";
    elMManifold.style.display = "none";
    elMTime.textContent = "";
    return;
  }

  const s = currentModel.stats;
  if (s) {
    elMSize.textContent = `${s.bbox.size[0]}×${s.bbox.size[1]}×${s.bbox.size[2]} mm`;
    const fillTxt = s.fillRatioPct !== undefined ? ` · BBox fill: ${s.fillRatioPct}%` : "";
    elMSizeWrap.title = `Bounds: X[${s.bbox.min[0]}, ${s.bbox.max[0]}], Y[${s.bbox.min[1]}, ${s.bbox.max[1]}], Z[${s.bbox.min[2]}, ${s.bbox.max[2]}] mm${fillTxt}`;

    elMVol.textContent = `${s.volumeCm3} cm³`;
    elMVolWrap.title = `${Math.round(s.volumeMm3).toLocaleString()} mm³ solid volume${fillTxt}`;

    if (s.surfaceAreaCm2 !== undefined) {
      elMArea.textContent = `${s.surfaceAreaCm2.toLocaleString()} cm²`;
      const bedTxt =
        s.bedContactCm2 !== undefined ? ` · Bed contact: ${s.bedContactCm2} cm²` : "";
      elMAreaWrap.title = `Total surface area: ${s.surfaceAreaCm2} cm²${bedTxt}`;
    } else {
      elMArea.textContent = "—";
    }

    elMFacets.textContent = s.facets.toLocaleString();

    if (s.overhangPct !== undefined) {
      elMOverhangWrap.style.display = "inline";
      elMOverhang.textContent = `${s.overhangPct}%`;
      elMOverhang.style.color = s.overhangPct > 5 ? "#fbbf24" : s.overhangPct > 0.5 ? "#cbd5e1" : "#4ade80";
      elMOverhangWrap.title = `${s.overhangPct}% of surface area overhangs >45° above the build plate`;
    } else {
      elMOverhangWrap.style.display = "none";
    }

    if (s.estPlaGrams !== undefined && s.volumeCm3 > 0) {
      elMFilament.style.display = "inline-block";
      elMFilament.textContent = `🧵 ~${s.estPlaGrams}g PLA`;
      elMFilament.title =
        `Estimated filament (0.4mm nozzle, ~2 walls + 15% infill):\n` +
        `• PLA: ~${s.estPlaGrams} g (${s.estFilamentMeters ?? "?"} m of 1.75mm)\n` +
        `• PETG: ~${s.estPetgGrams ?? "?"} g\n` +
        `• 100% solid PLA: ${s.solidPlaGrams ?? "?"} g`;
    } else {
      elMFilament.style.display = "none";
    }

    elMManifold.style.display = "inline-block";
    if (s.watertight === true && !s.invertedNormals) {
      elMManifold.className = "badge badge-ok";
      elMManifold.textContent = "Manifold ✓";
    } else if (s.watertight === false || s.invertedNormals) {
      elMManifold.className = "badge badge-warn";
      elMManifold.textContent = s.invertedNormals ? "Inverted ⚠" : "Non-manifold ⚠";
    } else {
      elMManifold.className = "badge badge-ok";
      elMManifold.textContent = "Compiled";
    }
  } else {
    elMSize.textContent = "—";
    elMVol.textContent = "—";
    elMArea.textContent = "—";
    elMFacets.textContent = "0";
    elMOverhangWrap.style.display = "none";
    elMFilament.style.display = "none";
    elMManifold.style.display = currentModel.errors.length ? "inline-block" : "none";
    elMManifold.className = "badge badge-err";
    elMManifold.textContent = "Error";
  }
  elMTime.textContent = `${currentModel.compileTimeMs}ms · ${currentModel.backendUsed}`;
}

function renderConsole(): void {
  if (!currentModel) {
    elConsoleCount.textContent = "0";
    elDrawerConsole.innerHTML = `<div style="color:var(--color-text-secondary,#9ca3af);">No compile output yet.</div>`;
    return;
  }

  const count =
    currentModel.errors.length + currentModel.warnings.length + currentModel.echos.length;
  elConsoleCount.textContent = String(count);

  const pre = document.createElement("pre");
  pre.className = "console-log";

  const addLines = (lines: string[], cls: string) => {
    for (const l of lines) {
      const span = document.createElement("div");
      span.className = cls;
      span.textContent = l;
      pre.appendChild(span);
    }
  };

  addLines(currentModel.errors, "log-err");
  addLines(currentModel.warnings, "log-warn");
  addLines(currentModel.echos, "log-echo");

  if (count === 0) {
    const ok = document.createElement("div");
    ok.textContent = `OpenSCAD ${currentModel.openscadVersion} (${currentModel.backendUsed}): compiled cleanly with 0 warnings.`;
    pre.appendChild(ok);
  }

  elDrawerConsole.innerHTML = "";
  elDrawerConsole.appendChild(pre);
}

function scheduleOverrideCompile(): void {
  const tabId = activeTabId;
  const tab = tabs.find((t) => t.id === tabId);
  if (tab) {
    tab.activeOverrides = { ...activeOverrides };
    renderTabs();
  }
  if (debounceTimer) window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => {
    const target = tabs.find((t) => t.id === tabId);
    if (!target) return;
    void compileTab(target, target.activeOverrides);
  }, 260);
}

function formatShortVal(v: unknown): string {
  if (v === undefined) return "unset";
  if (typeof v === "string") return v.length > 16 ? `"${v.slice(0, 14)}…"` : `"${v}"`;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  const s = JSON.stringify(v);
  return s.length > 18 ? `${s.slice(0, 16)}…` : s;
}

function extractEffectiveParamMap(
  model: CompileResult | null,
  overrides: Record<string, unknown>
): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  if (!model) return map;
  for (const p of model.parameters) {
    map[p.name] = p.name in overrides ? overrides[p.name] : p.value;
  }
  return map;
}

function renderParams(): void {
  const params = currentModel?.parameters ?? [];
  elParamsCount.textContent = String(params.length);
  elDrawerParams.innerHTML = "";

  if (params.length === 0) {
    elDrawerParams.innerHTML = `<div style="color:var(--color-text-secondary,#9ca3af);font-size:12px;">No Customizer parameters found at the top of this file.</div>`;
    return;
  }

  const activeTab = getActiveTab();
  const changedParams = activeTab?.changedParams ?? {};

  const actionBar = document.createElement("div");
  actionBar.className = "param-action-bar";
  actionBar.style.cssText = "display:flex;gap:6px;margin-bottom:8px;justify-content:flex-end;";

  const btnReset = document.createElement("button");
  btnReset.className = "btn";
  btnReset.textContent = "Reset Defaults";
  btnReset.onclick = () => {
    activeOverrides = {};
    const tab = tabs.find((t) => t.id === activeTabId);
    if (tab) {
      tab.activeOverrides = {};
      void compileTab(tab, {});
    }
  };

  const btnSave = document.createElement("button");
  btnSave.className = "btn";
  btnSave.textContent = "Save to .scad";
  btnSave.disabled = Object.keys(activeOverrides).length === 0;
  btnSave.onclick = async () => {
    if (!currentModel) return;
    suppressDiskAgentUntil = Date.now() + 3500;
    await callBackend("app_save_params", {
      filePath: currentModel.filePath,
      overrides: activeOverrides,
    });
    activeOverrides = {};
    showToast("Saved Customizer parameters to .scad");
    void compileSelected(currentModel.filePath, {});
  };

  actionBar.appendChild(btnReset);
  actionBar.appendChild(btnSave);
  elDrawerParams.appendChild(actionBar);

  let lastGroup = "";
  let firstChangedRow: HTMLDivElement | null = null;
  for (const p of params) {
    if (p.group !== lastGroup) {
      lastGroup = p.group;
      const g = document.createElement("div");
      g.className = "param-group-title";
      g.textContent = lastGroup;
      elDrawerParams.appendChild(g);
    }

    const diff = p.name in changedParams ? changedParams[p.name] : undefined;
    const row = document.createElement("div");
    row.className = diff ? "param-row param-changed" : "param-row";
    if (diff && !firstChangedRow) firstChangedRow = row;

    const label = document.createElement("label");
    label.className = "param-label";
    label.textContent = p.name.replace(/_/g, " ");
    label.title = p.description ? `${p.name}: ${p.description}` : p.name;

    const ctrl = document.createElement("div");
    ctrl.className = "param-control";

    const curVal = p.name in activeOverrides ? activeOverrides[p.name] : p.value;

    if (p.type === "boolean") {
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = Boolean(curVal);
      cb.onchange = () => {
        activeOverrides[p.name] = cb.checked;
        btnSave.disabled = false;
        scheduleOverrideCompile();
      };
      ctrl.appendChild(cb);
    } else if (p.type === "select" && p.options) {
      const sel = document.createElement("select");
      sel.className = "select";
      for (const opt of p.options) {
        const o = document.createElement("option");
        o.value = String(opt.value);
        o.textContent = opt.label;
        if (String(opt.value) === String(curVal)) o.selected = true;
        sel.appendChild(o);
      }
      sel.onchange = () => {
        const match = p.options?.find((o) => String(o.value) === sel.value);
        activeOverrides[p.name] = match ? match.value : sel.value;
        btnSave.disabled = false;
        scheduleOverrideCompile();
      };
      ctrl.appendChild(sel);
    } else if (p.type === "range" && p.min !== undefined && p.max !== undefined) {
      const range = document.createElement("input");
      range.type = "range";
      range.min = String(p.min);
      range.max = String(p.max);
      range.step = String(p.step ?? (p.max - p.min <= 10 ? 0.1 : 1));
      range.value = String(curVal);

      const num = document.createElement("input");
      num.type = "number";
      num.className = "input-num";
      num.step = range.step;
      num.value = String(curVal);

      range.oninput = () => {
        num.value = range.value;
        activeOverrides[p.name] = Number(range.value);
        btnSave.disabled = false;
        scheduleOverrideCompile();
      };
      num.onchange = () => {
        const v = Number(num.value);
        if (Number.isFinite(v)) {
          range.value = String(v);
          activeOverrides[p.name] = v;
          btnSave.disabled = false;
          scheduleOverrideCompile();
        }
      };
      ctrl.appendChild(range);
      ctrl.appendChild(num);
    } else if (p.type === "number") {
      const num = document.createElement("input");
      num.type = "number";
      num.className = "input-num";
      num.style.width = "100%";
      num.step = "any";
      num.value = String(curVal);
      num.onchange = () => {
        const v = Number(num.value);
        if (Number.isFinite(v)) {
          activeOverrides[p.name] = v;
          btnSave.disabled = false;
          scheduleOverrideCompile();
        }
      };
      ctrl.appendChild(num);
    } else {
      const txt = document.createElement("input");
      txt.type = "text";
      txt.className = "input-num";
      txt.style.width = "100%";
      txt.value = typeof curVal === "string" ? curVal : JSON.stringify(curVal);
      txt.onchange = () => {
        if (p.type === "vector") {
          try {
            const arr = JSON.parse(txt.value);
            if (Array.isArray(arr)) activeOverrides[p.name] = arr;
          } catch {
            return;
          }
        } else {
          activeOverrides[p.name] = txt.value;
        }
        btnSave.disabled = false;
        scheduleOverrideCompile();
      };
      ctrl.appendChild(txt);
    }

    row.appendChild(label);
    row.appendChild(ctrl);
    if (diff) {
      const badge = document.createElement("span");
      badge.className = "param-diff-badge";
      badge.textContent = `${formatShortVal(diff.oldVal)} → ${formatShortVal(diff.newVal)}`;
      row.appendChild(badge);
    }
    elDrawerParams.appendChild(row);
  }

  if (firstChangedRow) {
    const targetRow = firstChangedRow;
    requestAnimationFrame(() => {
      targetRow.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }
}

const LAYOUT_PREFS_KEY = "openscad_studio_layout_v3";

function loadLayoutPrefs(): void {
  try {
    const raw = window.localStorage.getItem(LAYOUT_PREFS_KEY);
    if (!raw) return;
    const prefs = JSON.parse(raw) as Partial<{
      panels: Partial<Record<DockTarget, { open?: boolean; side?: DockSide }>>;
      codeWrap: boolean;
    }>;
    const isSide = (s: unknown): s is DockSide =>
      s === "left" || s === "right" || s === "top" || s === "bottom";
    for (const target of ["params", "console", "code", "playback"] as DockTarget[]) {
      const p = prefs.panels?.[target];
      if (!p) continue;
      if (isSide(p.side)) dockPanels[target].side = p.side;
      if (typeof p.open === "boolean") dockPanels[target].open = p.open;
    }
    if (typeof prefs.codeWrap === "boolean") codeWrap = prefs.codeWrap;
  } catch {
    // ignore storage errors in restricted webviews
  }
}

function saveLayoutPrefs(): void {
  try {
    window.localStorage.setItem(
      LAYOUT_PREFS_KEY,
      JSON.stringify({
        panels: {
          params: { open: dockPanels.params.open, side: dockPanels.params.side },
          console: { open: dockPanels.console.open, side: dockPanels.console.side },
          code: { open: dockPanels.code.open, side: dockPanels.code.side },
          playback: { open: dockPanels.playback.open, side: dockPanels.playback.side },
        },
        codeWrap,
      })
    );
  } catch {
    // ignore storage errors in restricted webviews
  }
}

function syncDockSlots(): void {
  const sides: DockSide[] = ["top", "bottom", "left", "right"];
  for (const side of sides) {
    const slot = dockSlots[side];
    slot.classList.toggle("has-open", Boolean(slot.querySelector(".dock-panel.open")));
  }
}

function setPanelDock(target: DockTarget, side: DockSide): void {
  const cfg = dockPanels[target];
  cfg.side = side;
  dockSlots[side].appendChild(cfg.panel);
  document
    .querySelectorAll<HTMLButtonElement>(`[data-dock-target="${target}"][data-dock-pos]`)
    .forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.dockPos === side);
    });
  syncDockSlots();
  saveLayoutPrefs();
}

function setPanelOpen(target: DockTarget, open: boolean): void {
  const cfg = dockPanels[target];
  cfg.open = open;
  cfg.panel.classList.toggle("open", open);
  cfg.tabBtn.classList.toggle("active", open);
  syncDockSlots();
  saveLayoutPrefs();
}

function initDockResizers(): void {
  document.querySelectorAll<HTMLDivElement>("[data-resize-slot]").forEach((handle) => {
    const side = handle.dataset.resizeSlot as DockSide | undefined;
    if (!side) return;
    handle.onpointerdown = (ev) => {
      ev.preventDefault();
      const slot = dockSlots[side];
      const rect = slot.getBoundingClientRect();
      const startX = ev.clientX;
      const startY = ev.clientY;
      const isHoriz = side === "left" || side === "right";
      const startSize = isHoriz ? rect.width : rect.height;
      handle.classList.add("dragging");
      handle.setPointerCapture(ev.pointerId);

      const onMove = (moveEv: PointerEvent) => {
        const delta = isHoriz
          ? side === "left"
            ? moveEv.clientX - startX
            : startX - moveEv.clientX
          : side === "top"
            ? moveEv.clientY - startY
            : startY - moveEv.clientY;
        const maxSize = isHoriz
          ? Math.max(200, elWorkspaceArea.clientWidth - 200)
          : Math.max(160, elWorkspaceArea.clientHeight - 200);
        const nextSize = Math.max(160, Math.min(maxSize, Math.round(startSize + delta)));
        if (isHoriz) slot.style.width = `${nextSize}px`;
        else slot.style.height = `${nextSize}px`;
      };

      const onUp = () => {
        handle.classList.remove("dragging");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    };
  });
}

function updateActiveFindMark(scrollIntoView: boolean): void {
  codeMatches.forEach((m, idx) => m.classList.toggle("active", idx === codeActiveMatchIdx));
  if (codeMatches.length === 0) {
    elCodeFindCount.textContent = codeSearchQuery ? "0/0" : "";
    return;
  }
  elCodeFindCount.textContent = `${codeActiveMatchIdx + 1}/${codeMatches.length}`;
  if (scrollIntoView && codeActiveMatchIdx >= 0 && codeActiveMatchIdx < codeMatches.length) {
    codeMatches[codeActiveMatchIdx].scrollIntoView({ block: "center", inline: "nearest" });
  }
}

function stepCodeMatch(delta: number): void {
  if (codeMatches.length === 0) return;
  codeActiveMatchIdx =
    (codeActiveMatchIdx + delta + codeMatches.length) % codeMatches.length;
  updateActiveFindMark(true);
}

function toggleCodeFind(open: boolean): void {
  codeFindOpen = open;
  elCodeFindBar.classList.toggle("open", codeFindOpen);
  elBtnCodeFind.classList.toggle("active", codeFindOpen);
  if (codeFindOpen) {
    elCodeFindInput.focus();
    elCodeFindInput.select();
  } else if (codeSearchQuery) {
    codeSearchQuery = "";
    elCodeFindInput.value = "";
    renderCodeBody(true);
  }
}

function setCodeWrap(wrap: boolean): void {
  codeWrap = wrap;
  elCodeScroll.classList.toggle("wrap", codeWrap);
  elBtnCodeWrap.classList.toggle("active", codeWrap);
  saveLayoutPrefs();
}

function updateCodeModeUi(): void {
  const hasFile = Boolean(viewedCodeFilePath || currentModel?.filePath);
  elBtnCodeEdit.disabled = !hasFile;
  elBtnCodeEdit.textContent = codeEditMode ? "View" : "Edit";
  elBtnCodeEdit.classList.toggle("active", codeEditMode);
  elBtnCodeSave.style.display = codeEditMode ? "inline-flex" : "none";
  elBtnCodeSave.disabled = codeSaving || !codeDirty;
  elBtnCodeSave.classList.toggle("btn-primary", codeDirty && !codeSaving);
  elBtnCodeSave.textContent = codeSaving ? "Saving…" : "Save & Render";

  elCodeContent.style.display = codeEditMode ? "none" : "block";
  elCodeEditor.style.display = codeEditMode ? "block" : "none";

  elCodeModeBadge.classList.remove("badge-ro", "badge-edit", "badge-dirty");
  if (codeDirty) {
    elCodeModeBadge.textContent = "Unsaved ●";
    elCodeModeBadge.classList.add("badge-dirty");
  } else if (codeEditMode) {
    elCodeModeBadge.textContent = "Editing";
    elCodeModeBadge.classList.add("badge-edit");
  } else {
    elCodeModeBadge.textContent = "View";
    elCodeModeBadge.classList.add("badge-ro");
  }
}

function setCodeEditMode(editing: boolean, focusEditor = false): void {
  const targetPath = viewedCodeFilePath || currentModel?.filePath || "";
  if (editing && !targetPath) return;
  codeEditMode = editing;
  if (codeEditMode) {
    if (elCodeEditor.value !== viewedCodeText && !codeDirty) {
      elCodeEditor.value = viewedCodeText;
    }
    if (codeFindOpen) toggleCodeFind(false);
    updateCodeModeUi();
    if (focusEditor) {
      requestAnimationFrame(() => {
        elCodeEditor.focus();
        const len = elCodeEditor.value.length;
        elCodeEditor.setSelectionRange(len, len);
      });
    }
  } else {
    codeDirty = false;
    updateCodeModeUi();
    renderCodeBody(true);
  }
}

async function saveEditedCode(): Promise<void> {
  const targetPath = viewedCodeFilePath || currentModel?.filePath || "";
  if (!targetPath || codeSaving) return;
  const newText = elCodeEditor.value;
  codeSaving = true;
  updateCodeModeUi();
  try {
    const res = await callBackend("app_save_source", {
      filePath: targetPath,
      content: newText,
      workspaceDir: currentWorkspace || currentModel?.workspaceDir || undefined,
    });
    const sc = res.structuredContent as { ok?: boolean; error?: string; filePath?: string; fileName?: string } | undefined;
    if (res.isError || !sc?.ok) {
      showToast(`Save failed: ${sc?.error ?? "Unknown error"}`, 4000);
      return;
    }
    viewedCodeText = newText;
    codeDirty = false;
    const isEntry =
      Boolean(currentModel) &&
      targetPath.toLowerCase() === currentModel!.filePath.toLowerCase();
    if (isEntry && currentModel) {
      currentModel.sourceCode = newText;
      const activeTab = getActiveTab();
      if (activeTab?.model) activeTab.model.sourceCode = newText;
    } else {
      externalSourceCache.set(targetPath.toLowerCase(), {
        filePath: targetPath,
        fileName: viewedCodeFileName || targetPath.split(/[\\/]/).pop() || targetPath,
        sourceCode: newText,
      });
    }
    const lineCount = newText.replace(/\r\n/g, "\n").split("\n").length;
    elCodeCount.textContent = String(lineCount);
    elCodeMeta.textContent = `${lineCount} ln · Saved`;
    showToast(`Saved ${sc.fileName ?? viewedCodeFileName} — compiling…`, 2200);
    await compileSelected();
  } catch (err: unknown) {
    showToast(`Save error: ${err instanceof Error ? err.message : String(err)}`, 4000);
  } finally {
    codeSaving = false;
    updateCodeModeUi();
  }
}

function openNewScadModal(): void {
  elNewScadName.value = "";
  elNewScadFolder.innerHTML = "";
  const rootOpt = document.createElement("option");
  rootOpt.value = "";
  rootOpt.textContent = "(Workspace Root)";
  elNewScadFolder.appendChild(rootOpt);
  for (const f of currentFolders) {
    const opt = document.createElement("option");
    opt.value = f.path;
    opt.textContent = f.path;
    elNewScadFolder.appendChild(opt);
  }
  if (libFilterFolder && libFilterFolder !== "__root__") {
    elNewScadFolder.value = libFilterFolder;
  } else {
    elNewScadFolder.value = "";
  }
  elNewScadBackdrop.classList.add("open");
  requestAnimationFrame(() => {
    elNewScadName.focus();
  });
}

function closeNewScadModal(): void {
  elNewScadBackdrop.classList.remove("open");
}

async function submitNewScadModal(): Promise<void> {
  const rawName = elNewScadName.value.trim() || "untitled.scad";
  const targetFolder = elNewScadFolder.value || "";
  elBtnNewScadCreate.disabled = true;
  elBtnNewScadCreate.textContent = "Creating…";
  try {
    const res = await callBackend("app_library_action", {
      action: "create_file",
      workspaceDir: currentWorkspace || undefined,
      fileName: rawName,
      targetFolder,
    });
    const sc = res.structuredContent as
      | {
          ok?: boolean;
          filePath?: string;
          fileName?: string;
          relPath?: string;
          error?: string;
          files?: ScadFileEntry[];
          folders?: LibraryFolderEntry[];
        }
      | undefined;
    if (res.isError || !sc?.ok || !sc.filePath) {
      showToast(`Create failed: ${sc?.error ?? "Unknown error"}`, 4000);
      return;
    }
    if (sc.files) currentFiles = sc.files;
    if (sc.folders) currentFolders = sc.folders;
    renderLibrary();
    closeNewScadModal();
    showToast(`Created ${sc.relPath ?? sc.fileName}`, 2500);
    await openOrFocusFile(sc.filePath);
    // Immediately open the Code panel in Edit mode so the user can start writing SCAD right away
    setPanelOpen("code", true);
    await selectCodeFile(sc.filePath, false);
    setCodeEditMode(true, true);
  } catch (err: unknown) {
    showToast(`Create error: ${err instanceof Error ? err.message : String(err)}`, 4000);
  } finally {
    elBtnNewScadCreate.disabled = false;
    elBtnNewScadCreate.textContent = "Create & Edit";
  }
}

let pendingDeleteFile: ScadFileEntry | null = null;
let deleteModalBusy = false;

function openDeleteScadModal(file: ScadFileEntry): void {
  pendingDeleteFile = file;
  const relLabel = file.relativePath || file.name;
  elDeleteScadMsg.textContent = `Delete "${file.name}" (${relLabel})?`;
  elDeleteScadBackdrop.classList.add("open");
  requestAnimationFrame(() => {
    elBtnDeleteScadCancel.focus();
  });
}

function closeDeleteScadModal(): void {
  if (deleteModalBusy) return;
  pendingDeleteFile = null;
  elDeleteScadBackdrop.classList.remove("open");
}

async function confirmDeleteScadModal(): Promise<void> {
  const target = pendingDeleteFile;
  if (!target || deleteModalBusy) return;
  deleteModalBusy = true;
  elBtnDeleteScadConfirm.disabled = true;
  elBtnDeleteScadCancel.disabled = true;
  elBtnDeleteScadConfirm.textContent = "Deleting…";

  try {
    const res = await callBackend("app_library_action", {
      action: "delete_files",
      workspaceDir: currentWorkspace || undefined,
      filePaths: [target.fullPath],
    });
    const sc = res.structuredContent as
      | {
          deleted?: string[];
          recycledCount?: number;
          errors?: string[];
          files?: ScadFileEntry[];
          folders?: LibraryFolderEntry[];
        }
      | undefined;

    if (sc?.files) currentFiles = sc.files;
    if (sc?.folders) currentFolders = sc.folders;

    const deletedPaths = sc?.deleted ?? [];
    if (deletedPaths.length > 0) {
      const deletedSet = new Set(deletedPaths.map((p) => p.toLowerCase()));
      const matchingTabs = tabs.filter((t) => deletedSet.has(t.filePath.toLowerCase()));
      for (const mt of matchingTabs) {
        await closeTab(mt.id);
      }
      setMainView("library");
      const trashNote = (sc?.recycledCount ?? 0) > 0 ? " (moved to Recycle Bin)" : "";
      showToast(`Deleted "${target.name}"${trashNote}`, 3500);
      deleteModalBusy = false;
      closeDeleteScadModal();
    } else {
      renderLibrary();
      const errMsg = sc?.errors?.[0] ?? "Delete failed";
      showToast(`Delete failed: ${errMsg}`, 4500);
    }
  } catch (err: unknown) {
    showToast(`Delete error: ${err instanceof Error ? err.message : String(err)}`, 4500);
  } finally {
    deleteModalBusy = false;
    elBtnDeleteScadConfirm.disabled = false;
    elBtnDeleteScadCancel.disabled = false;
    elBtnDeleteScadConfirm.textContent = "Delete";
  }
}

function renderCodeBody(preserveScroll: boolean): void {
  const prevTop = preserveScroll ? elCodeScroll.scrollTop : 0;
  const prevLeft = preserveScroll ? elCodeScroll.scrollLeft : 0;
  elCodeContent.innerHTML = "";
  codeMatches = [];
  if (!codeDirty) {
    elCodeEditor.value = viewedCodeText;
  }
  updateCodeModeUi();

  if (!currentModel && !viewedCodeFilePath) {
    elCodeCount.textContent = "0";
    elCodeFilename.textContent = "";
    elCodeMeta.textContent = "";
    elCodeContent.innerHTML = `<div style="padding:12px;color:var(--color-text-secondary,#9ca3af);">No .scad file loaded.</div>`;
    updateActiveFindMark(false);
    return;
  }

  if (!viewedCodeText) {
    elCodeCount.textContent = "0";
    elCodeFilename.textContent = viewedCodeFileName || currentModel?.fileName || "";
    elCodeMeta.textContent = "0 ln";
    elCodeContent.innerHTML = `<div style="padding:12px;color:var(--color-text-secondary,#9ca3af);">Blank .scad file — click <strong>Edit</strong> (or double-click here) to start writing OpenSCAD code.</div>`;
    updateActiveFindMark(false);
    return;
  }

  const activeTab = getActiveTab();
  const isEntryFile =
    Boolean(currentModel) &&
    viewedCodeFilePath.toLowerCase() === currentModel!.filePath.toLowerCase();
  const activeDiffLines = isEntryFile ? activeTab?.lastDiffLines : undefined;

  const { fragment, matchMarks, lineCount, firstDiffRow } = renderScadLines({
    code: viewedCodeText,
    searchQuery: codeFindOpen ? codeSearchQuery : "",
    overrides: activeOverrides,
    showOverrides: isEntryFile,
    changedLines: activeDiffLines,
  });

  elCodeContent.appendChild(fragment);
  codeMatches = matchMarks;
  codeActiveMatchIdx = matchMarks.length > 0 ? 0 : -1;

  const entryLineCount =
    currentModel?.sourceCode !== undefined
      ? currentModel.sourceCode.replace(/\r\n/g, "\n").split("\n").length
      : lineCount;
  elCodeCount.textContent = String(entryLineCount);

  const overrideCount = isEntryFile ? Object.keys(activeOverrides).length : 0;
  const metaParts: string[] = [`${lineCount} ln`];
  if (isEntryFile && activeTab && (activeTab.lastDiffSummary.addedCount > 0 || activeTab.lastDiffSummary.removedCount > 0)) {
    metaParts.push(`+${activeTab.lastDiffSummary.addedCount}/-${activeTab.lastDiffSummary.removedCount}`);
  }
  if (overrideCount > 0) {
    metaParts.push(`${overrideCount} override${overrideCount === 1 ? "" : "s"}`);
  }
  elCodeMeta.textContent = metaParts.join(" · ");

  updateActiveFindMark(Boolean(codeFindOpen && codeSearchQuery));
  if (firstDiffRow && !(codeFindOpen && codeSearchQuery)) {
    requestAnimationFrame(() => {
      firstDiffRow.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  } else if (preserveScroll) {
    elCodeScroll.scrollTop = prevTop;
    elCodeScroll.scrollLeft = prevLeft;
  } else {
    elCodeScroll.scrollTop = 0;
    elCodeScroll.scrollLeft = 0;
  }
}

function renderCodeFileOptions(): void {
  const includes = currentModel?.includedFiles ?? [];
  if (!currentModel || includes.length === 0) {
    elCodeFileSelect.style.display = "none";
    elCodeFileSelect.innerHTML = "";
    elCodeFilename.style.display = "inline";
    elCodeFilename.textContent = currentModel?.fileName ?? "";
    elCodeFilename.title = currentModel?.filePath ?? "";
    return;
  }

  elCodeFilename.style.display = "none";
  elCodeFileSelect.style.display = "inline-block";
  elCodeFileSelect.innerHTML = "";

  const entryOpt = document.createElement("option");
  entryOpt.value = currentModel.filePath;
  entryOpt.textContent = currentModel.fileName;
  if (viewedCodeFilePath.toLowerCase() === currentModel.filePath.toLowerCase()) {
    entryOpt.selected = true;
  }
  elCodeFileSelect.appendChild(entryOpt);

  for (const inc of includes) {
    const opt = document.createElement("option");
    opt.value = inc.fullPath;
    opt.textContent = inc.label;
    if (viewedCodeFilePath.toLowerCase() === inc.fullPath.toLowerCase()) {
      opt.selected = true;
    }
    elCodeFileSelect.appendChild(opt);
  }
}

async function selectCodeFile(targetPath: string, preserveScroll: boolean): Promise<void> {
  if (targetPath.toLowerCase() !== viewedCodeFilePath.toLowerCase()) {
    codeDirty = false;
  }
  const activeTabPath = getActiveTab()?.filePath ?? "";
  if (!currentModel && !targetPath && !activeTabPath) {
    viewedCodeFilePath = "";
    viewedCodeFileName = "";
    viewedCodeText = "";
    renderCodeFileOptions();
    renderCodeBody(false);
    return;
  }

  const effectiveTarget = targetPath || currentModel?.filePath || activeTabPath;
  const isEntry =
    Boolean(currentModel) &&
    effectiveTarget.toLowerCase() === currentModel!.filePath.toLowerCase();
  if (isEntry && currentModel) {
    viewedCodeFilePath = currentModel.filePath;
    viewedCodeFileName = currentModel.fileName;
    if (currentModel.sourceCode !== undefined) {
      viewedCodeText = currentModel.sourceCode;
      renderCodeFileOptions();
      renderCodeBody(preserveScroll);
      return;
    }
  }

  const cacheKey = effectiveTarget.toLowerCase();
  const cached = externalSourceCache.get(cacheKey);
  if (cached) {
    viewedCodeFilePath = cached.filePath;
    viewedCodeFileName = cached.fileName;
    viewedCodeText = cached.sourceCode;
    renderCodeFileOptions();
    renderCodeBody(preserveScroll);
    return;
  }

  try {
    const res = await callBackend("app_get_source", {
      filePath: effectiveTarget,
      workspaceDir: currentWorkspace || currentModel?.workspaceDir,
    });
    const sc = res.structuredContent as
      | { filePath?: string; fileName?: string; sourceCode?: string }
      | undefined;
    if (!res.isError && sc?.sourceCode !== undefined) {
      const entry = {
        filePath: sc.filePath ?? effectiveTarget,
        fileName: sc.fileName ?? effectiveTarget.split(/[\\/]/).pop() ?? effectiveTarget,
        sourceCode: sc.sourceCode,
      };
      externalSourceCache.set(cacheKey, entry);
      viewedCodeFilePath = entry.filePath;
      viewedCodeFileName = entry.fileName;
      viewedCodeText = entry.sourceCode;
    } else {
      viewedCodeFilePath = effectiveTarget;
      viewedCodeText = "";
    }
  } catch {
    viewedCodeFilePath = effectiveTarget;
    viewedCodeText = "";
  }
  renderCodeFileOptions();
  renderCodeBody(preserveScroll);
}

async function copyCodeText(): Promise<void> {
  if (!viewedCodeText) return;
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(viewedCodeText);
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied) {
    const ta = document.createElement("textarea");
    ta.value = viewedCodeText;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    document.body.removeChild(ta);
  }
  if (copied) {
    elBtnCodeCopy.textContent = "Copied ✓";
    elBtnCodeCopy.classList.add("active");
    if (copyResetTimer) window.clearTimeout(copyResetTimer);
    copyResetTimer = window.setTimeout(() => {
      elBtnCodeCopy.textContent = "Copy";
      elBtnCodeCopy.classList.remove("active");
    }, 1400);
  } else {
    showToast("Select code and press Ctrl+C to copy", 3000);
  }
}

const TABS_PREFS_KEY = "openscad_studio_tabs_v1";

function getActiveTab(): PreviewTab | undefined {
  return tabs.find((t) => t.id === activeTabId);
}

function saveTabsLocal(): void {
  try {
    const filePaths = tabs
      .filter((t) => t.fileName !== "scratch_preview.scad")
      .map((t) => t.filePath);
    const active = getActiveTab();
    window.localStorage.setItem(
      TABS_PREFS_KEY,
      JSON.stringify({
        openTabs: filePaths,
        activeFilePath: active?.filePath ?? "",
      })
    );
  } catch {
    // ignore storage restrictions
  }
}

function loadTabsLocal(): { openTabs: string[]; activeFilePath?: string } {
  try {
    const raw = window.localStorage.getItem(TABS_PREFS_KEY);
    if (!raw) return { openTabs: [] };
    const parsed = JSON.parse(raw) as { openTabs?: unknown; activeFilePath?: unknown };
    return {
      openTabs: Array.isArray(parsed.openTabs)
        ? parsed.openTabs.filter((x): x is string => typeof x === "string")
        : [],
      activeFilePath:
        typeof parsed.activeFilePath === "string" ? parsed.activeFilePath : undefined,
    };
  } catch {
    return { openTabs: [] };
  }
}

function syncTabsBackend(): void {
  saveTabsLocal();
  const persisted = tabs
    .filter((t) => t.fileName !== "scratch_preview.scad")
    .map((t) => t.filePath);
  const active = getActiveTab();
  void callBackend("app_sync_tabs", {
    openTabs: persisted,
    ...(active && active.fileName !== "scratch_preview.scad"
      ? { activeFilePath: active.filePath }
      : {}),
  }).catch(() => {});
}

function resolveTabLabels(filePath: string, model?: CompileResult | null): {
  fileName: string;
  relativePath: string;
} {
  if (model?.fileName === "scratch_preview.scad") {
    return { fileName: "(Inline SCAD)", relativePath: "(Inline SCAD Preview)" };
  }
  const match = currentFiles.find(
    (f) => f.fullPath.toLowerCase() === filePath.toLowerCase()
  );
  const fileName =
    match?.name ?? model?.fileName ?? filePath.split(/[\\/]/).pop() ?? filePath;
  const relativePath = match?.relativePath ?? fileName;
  return { fileName, relativePath };
}

function createTabObject(filePath: string, model: CompileResult | null = null): PreviewTab {
  const { fileName, relativePath } = resolveTabLabels(filePath, model);
  const initialOverrides = model ? { ...(model.overrides ?? {}) } : {};
  return {
    id: `tab_${++tabSeq}`,
    filePath: model?.filePath ?? filePath,
    fileName,
    relativePath,
    model,
    activeOverrides: initialOverrides,
    viewedCodeFilePath: model?.filePath ?? filePath,
    codeScrollTop: 0,
    codeScrollLeft: 0,
    firstLoadDone: false,
    cameraState: null,
    stale: false,
    busy: false,
    prevSourceCode: model?.sourceCode ?? "",
    prevModelId: model?.modelId ?? "",
    prevParamValues: extractEffectiveParamMap(model, initialOverrides),
    lastDiffLines: new Set<number>(),
    lastDiffSummary: {
      changedLines: new Set<number>(),
      addedCount: 0,
      removedCount: 0,
      firstChangedLine: 0,
    },
    changedParams: {},
  };
}

function saveActiveTabSnapshot(): void {
  const active = getActiveTab();
  if (!active) return;
  active.activeOverrides = { ...activeOverrides };
  active.viewedCodeFilePath = viewedCodeFilePath || active.filePath;
  active.codeScrollTop = elCodeScroll.scrollTop;
  active.codeScrollLeft = elCodeScroll.scrollLeft;
  if (currentMesh) {
    active.cameraState = {
      pos: [camera.position.x, camera.position.y, camera.position.z],
      target: [controls.target.x, controls.target.y, controls.target.z],
    };
  }
}

function renderTabs(): void {
  elTabsList.innerHTML = "";
  const nameCounts = new Map<string, number>();
  for (const t of tabs) {
    const k = t.fileName.toLowerCase();
    nameCounts.set(k, (nameCounts.get(k) ?? 0) + 1);
  }

  for (const t of tabs) {
    const isActive = t.id === activeTabId && activeMainView === "viewport";
    const item = document.createElement("div");
    item.className = isActive ? "model-tab active" : "model-tab";
    item.setAttribute("role", "tab");
    item.setAttribute("aria-selected", isActive ? "true" : "false");

    const dupName = (nameCounts.get(t.fileName.toLowerCase()) ?? 0) > 1;
    const displayLabel = dupName ? t.relativePath : t.fileName;

    const dot = document.createElement("span");
    dot.className = "model-tab-dot";
    let statusHint = "";
    if (t.busy) {
      dot.classList.add("compiling");
      statusHint = "Compiling…";
    } else if (t.model && t.model.errors.length > 0) {
      dot.classList.add("error");
      statusHint = "Compile error";
    } else if (t.stale) {
      dot.classList.add("stale");
      statusHint = "Modified on disk — click to reload";
    } else if (Object.keys(t.activeOverrides).length > 0) {
      dot.classList.add("overrides");
      statusHint = "Active Customizer overrides";
    }
    item.title = statusHint ? `${t.relativePath} (${statusHint})` : t.relativePath;

    const label = document.createElement("span");
    label.className = "model-tab-name";
    label.textContent = displayLabel;

    const closeBtn = document.createElement("button");
    closeBtn.className = "model-tab-close";
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    closeBtn.title = `Close ${displayLabel}`;
    closeBtn.onclick = (ev) => {
      ev.stopPropagation();
      void closeTab(t.id);
    };

    item.onclick = () => {
      void switchToTab(t.id);
    };
    item.addEventListener("auxclick", (ev) => {
      if (ev.button === 1) {
        ev.preventDefault();
        void closeTab(t.id);
      }
    });

    item.appendChild(dot);
    item.appendChild(label);
    item.appendChild(closeBtn);
    elTabsList.appendChild(item);

    if (isActive) {
      item.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }
}

function closeNewTabMenu(): void {
  elNewTabMenu.classList.remove("open");
}

function openNewTabMenu(): void {
  if (elNewTabMenu.classList.contains("open")) {
    closeNewTabMenu();
    return;
  }
  elNewTabMenu.innerHTML = "";
  const openSet = new Set(tabs.map((t) => t.filePath.toLowerCase()));

  // Quick action to create a new blank .scad file right from the tab bar
  const newFileBtn = document.createElement("button");
  newFileBtn.type = "button";
  newFileBtn.className = "tab-menu-item";
  newFileBtn.style.cssText = "font-weight:600;color:#93c5fd;border-bottom:1px solid rgba(148,163,184,0.18);margin-bottom:4px;padding-bottom:7px;";
  newFileBtn.textContent = "＋ New Blank .scad File…";
  newFileBtn.onclick = () => {
    closeNewTabMenu();
    openNewScadModal();
  };
  elNewTabMenu.appendChild(newFileBtn);

  if (currentFiles.length === 0) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:6px 8px;font-size:12px;color:var(--color-text-secondary,#9ca3af);";
    empty.textContent = "No .scad files found in workspace";
    elNewTabMenu.appendChild(empty);
  } else {
    for (const f of currentFiles) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tab-menu-item";

      const txt = document.createElement("span");
      txt.textContent = f.relativePath;
      txt.style.overflow = "hidden";
      txt.style.textOverflow = "ellipsis";
      txt.style.whiteSpace = "nowrap";
      btn.appendChild(txt);

      if (openSet.has(f.fullPath.toLowerCase())) {
        const badge = document.createElement("span");
        badge.className = "tab-menu-badge";
        badge.textContent = "Open";
        btn.appendChild(badge);
      }

      btn.onclick = () => {
        closeNewTabMenu();
        void openOrFocusFile(f.fullPath);
      };
      elNewTabMenu.appendChild(btn);
    }
  }

  elNewTabMenu.classList.add("open");
}

async function renderActiveTabUi(opts: {
  preserveCodeScroll: boolean;
  cameraPreset?: string;
  skipCameraSnap?: boolean;
}): Promise<void> {
  const tab = getActiveTab();
  currentModel = tab?.model ?? null;
  activeOverrides = tab ? { ...tab.activeOverrides } : {};
  viewedCodeFilePath = tab?.viewedCodeFilePath ?? currentModel?.filePath ?? "";

  renderTabs();
  renderFileList();
  renderMetrics();
  renderParams();
  renderConsole();
  renderPlaybackHudForActiveFile();
  setBusy(Boolean(tab?.busy));

  if (currentModel) {
    const validTargets = new Set([
      currentModel.filePath.toLowerCase(),
      ...(currentModel.includedFiles ?? []).map((f) => f.fullPath.toLowerCase()),
    ]);
    const targetCodePath =
      viewedCodeFilePath && validTargets.has(viewedCodeFilePath.toLowerCase())
        ? viewedCodeFilePath
        : currentModel.filePath;
    await selectCodeFile(targetCodePath, opts.preserveCodeScroll);
    if (!opts.preserveCodeScroll && tab && tab.lastDiffLines.size === 0) {
      elCodeScroll.scrollTop = tab.codeScrollTop;
      elCodeScroll.scrollLeft = tab.codeScrollLeft;
    }
  } else {
    await selectCodeFile("", false);
  }

  if (currentModel && currentModel.success && tab) {
    await fetchAndRenderMesh(
      currentModel.modelId,
      tab,
      opts.cameraPreset,
      Boolean(opts.skipCameraSnap)
    );
  } else {
    clearMesh();
    loadedMeshModelId = "";
    if (!currentModel || !currentModel.success) {
      elEmptyState.style.display = "flex";
    }
  }
}

async function switchToTab(
  tabId: string,
  opts?: { cameraPreset?: string }
): Promise<void> {
  const nextTab = tabs.find((t) => t.id === tabId);
  if (!nextTab) return;

  if (activeMainView !== "viewport") {
    setMainView("viewport");
  }

  if (nextTab.id === activeTabId) {
    if (nextTab.stale && !nextTab.busy) {
      await compileTab(nextTab, nextTab.activeOverrides);
    }
    return;
  }

  saveActiveTabSnapshot();
  activeTabId = nextTab.id;
  loadedMeshModelId = "";

  await renderActiveTabUi({
    preserveCodeScroll: false,
    cameraPreset: opts?.cameraPreset,
  });
  syncTabsBackend();

  if ((!nextTab.model || nextTab.stale) && !nextTab.busy) {
    await compileTab(nextTab, nextTab.activeOverrides);
  }
}

async function openOrFocusFile(filePath: string): Promise<void> {
  if (activeMainView !== "viewport") {
    setMainView("viewport");
  }
  const norm = filePath.toLowerCase();
  const existing = tabs.find((t) => t.filePath.toLowerCase() === norm);
  if (existing) {
    await switchToTab(existing.id);
    return;
  }
  saveActiveTabSnapshot();
  const tab = createTabObject(filePath, null);
  tabs.push(tab);
  activeTabId = tab.id;
  loadedMeshModelId = "";
  await renderActiveTabUi({ preserveCodeScroll: false });
  syncTabsBackend();
  await compileTab(tab, tab.activeOverrides);
}

async function closeTab(tabId: string): Promise<void> {
  const idx = tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return;
  const wasActive = tabs[idx].id === activeTabId;
  tabs.splice(idx, 1);

  if (!wasActive) {
    renderTabs();
    syncTabsBackend();
    return;
  }

  if (tabs.length > 0) {
    const neighbor = tabs[Math.min(idx, tabs.length - 1)];
    activeTabId = neighbor.id;
    loadedMeshModelId = "";
    await renderActiveTabUi({ preserveCodeScroll: false });
    syncTabsBackend();
    if ((!neighbor.model || neighbor.stale) && !neighbor.busy) {
      await compileTab(neighbor, neighbor.activeOverrides);
    }
  } else {
    activeTabId = "";
    loadedMeshModelId = "";
    await renderActiveTabUi({ preserveCodeScroll: false });
    syncTabsBackend();
    setMainView("library");
  }
}

async function compileTab(
  tab: PreviewTab,
  overrides?: Record<string, unknown>
): Promise<void> {
  if (tab.busy) return;
  tab.busy = true;
  if (tab.id === activeTabId) {
    setBusy(true);
  } else {
    renderTabs();
  }

  try {
    const res = await callBackend("app_compile", {
      filePath: tab.filePath,
      workspaceDir: currentWorkspace || undefined,
      overrides: overrides ?? tab.activeOverrides,
    });
    if (res.structuredContent) {
      await applyPayload(res.structuredContent as ToolPayload, {
        targetTabId: tab.id,
        focusModel: tab.id === activeTabId,
        isUserAction: true,
      });
    }
  } finally {
    tab.busy = false;
    if (tab.id === activeTabId) {
      setBusy(false);
    } else {
      renderTabs();
    }
  }
}

function setAgentLockdownState(streamActive: boolean, lockdown: boolean): void {
  agentStreamActive = streamActive;
  agentLockdown = streamActive && lockdown;
  elAppRoot.classList.toggle("agent-stream-active", agentStreamActive);
  elAppRoot.classList.toggle("agent-lockdown", agentLockdown);
  controls.enabled = !agentLockdown;
  elAgentLiveLabel.textContent = agentLockdown ? "LIVE PLAYBACK" : "EXPLORE MODE";
  elBtnAgentLock.textContent = agentLockdown ? "🔓 Unlock & Explore" : "🔒 Follow Agent";
}

function streamStepText(text: string): void {
  if (streamTimer) {
    window.clearInterval(streamTimer);
    streamTimer = null;
  }
  const textEl = document.getElementById("active-step-stream-text");
  const cursorEl = document.getElementById("active-step-stream-cursor");
  if (!textEl) return;
  if (!text) {
    textEl.textContent = "";
    cursorEl?.classList.remove("typing");
    return;
  }
  textEl.textContent = "";
  cursorEl?.classList.add("typing");
  let pos = 0;
  streamTimer = window.setInterval(() => {
    pos = Math.min(text.length, pos + 3);
    textEl.textContent = text.slice(0, pos);
    if (pos >= text.length) {
      if (streamTimer) {
        window.clearInterval(streamTimer);
        streamTimer = null;
      }
      cursorEl?.classList.remove("typing");
    }
  }, 14);
}

function synthesizeStepSummary(opts: {
  explicitSummary?: string;
  fileName: string;
  diffSummary: CodeDiffResult;
  changedParams: Record<string, ParamDiffInfo>;
  changeBox: THREE.Box3 | null;
  prevStats: MeshStats | null | undefined;
  nextStats: MeshStats | null | undefined;
}): string {
  if (opts.explicitSummary && opts.explicitSummary.trim().length > 0) {
    return opts.explicitSummary.trim();
  }
  const parts: string[] = [];
  const pKeys = Object.keys(opts.changedParams);
  if (pKeys.length > 0) {
    const sample = pKeys
      .slice(0, 3)
      .map((k) => {
        const d = opts.changedParams[k];
        return `${k}: ${formatShortVal(d.oldVal)} → ${formatShortVal(d.newVal)}`;
      })
      .join(", ");
    parts.push(`Params updated (${sample}${pKeys.length > 3 ? ", …" : ""})`);
  }
  if (opts.diffSummary.addedCount > 0 || opts.diffSummary.removedCount > 0) {
    parts.push(
      `Edited ${opts.fileName} (+${opts.diffSummary.addedCount}/-${opts.diffSummary.removedCount} ln)`
    );
  }
  if (opts.changeBox) {
    const c = new THREE.Vector3();
    opts.changeBox.getCenter(c);
    parts.push(`Zoomed to 3D delta near [${c.x.toFixed(1)}, ${c.y.toFixed(1)}, ${c.z.toFixed(1)}] mm`);
  } else if (
    opts.prevStats &&
    opts.nextStats &&
    Math.abs(opts.prevStats.volumeCm3 - opts.nextStats.volumeCm3) >= 0.01
  ) {
    parts.push(`Volume ${opts.prevStats.volumeCm3} → ${opts.nextStats.volumeCm3} cm³`);
  } else if (parts.length === 0 && opts.nextStats) {
    const s = opts.nextStats.bbox.size;
    parts.push(`Rendered ${opts.fileName} (${s[0]}×${s[1]}×${s[2]} mm)`);
  }
  return parts.join(" · ") || `Updated ${opts.fileName}`;
}

function renderPlaybackHudForActiveFile(): void {
  const activeTab = getActiveTab();
  const filePath = activeTab?.filePath ?? currentModel?.filePath ?? "";
  const fileName = activeTab?.fileName ?? currentModel?.fileName ?? "";
  const pb = getFilePlayback(filePath, false);
  const steps = pb?.steps ?? [];
  const activeIdx =
    pb && pb.activeIdx >= 0 && pb.activeIdx < steps.length ? pb.activeIdx : steps.length - 1;
  const activeSnap = activeIdx >= 0 ? steps[activeIdx] : undefined;

  elAgentStepBadge.textContent = activeSnap
    ? activeSnap.totalSteps
      ? `STEP ${activeSnap.stepNumber}/${activeSnap.totalSteps}`
      : `STEP ${activeSnap.stepNumber}`
    : "IDLE";
  elPlaybackCount.textContent = String(steps.length);

  elPlaybackStepsList.innerHTML = "";
  if (steps.length === 0) {
    const empty = document.createElement("div");
    empty.className = "playback-empty";
    empty.textContent = fileName
      ? `No agent playback steps yet for ${fileName}.`
      : "Agent build steps will stream here live.";
    elPlaybackStepsList.appendChild(empty);
    return;
  }

  let activeCard: HTMLButtonElement | null = null;

  steps.forEach((entry, idx) => {
    const isActive = idx === activeIdx;
    const card = document.createElement("button");
    card.type = "button";
    card.className = isActive ? "playback-step-card active" : "playback-step-card";
    card.onclick = () => void replayStepSnapshot(entry.filePath, idx);

    const head = document.createElement("div");
    head.className = "playback-step-head";
    const badge = document.createElement("span");
    badge.className = "agent-step-badge";
    badge.textContent = entry.totalSteps
      ? `#${entry.stepNumber}/${entry.totalSteps}`
      : `#${entry.stepNumber}`;
    const timeEl = document.createElement("span");
    timeEl.className = "playback-step-time";
    timeEl.textContent = new Date(entry.timestamp).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    head.appendChild(badge);
    head.appendChild(timeEl);
    card.appendChild(head);

    const summary = document.createElement("div");
    summary.className = "playback-step-summary";
    if (isActive) {
      const spanText = document.createElement("span");
      spanText.id = "active-step-stream-text";
      spanText.textContent = entry.summaryText;
      const cursor = document.createElement("span");
      cursor.id = "active-step-stream-cursor";
      cursor.className = "agent-stream-cursor";
      summary.appendChild(spanText);
      summary.appendChild(cursor);
    } else {
      summary.textContent = entry.summaryText;
    }
    card.appendChild(summary);

    const chips = document.createElement("div");
    chips.className = "playback-step-chips";
    if (entry.diffSummary.addedCount > 0 || entry.diffSummary.removedCount > 0) {
      const chip = document.createElement("span");
      chip.className = "diff-chip code";
      chip.textContent = `Code +${entry.diffSummary.addedCount}/-${entry.diffSummary.removedCount}`;
      chips.appendChild(chip);
    }
    const pCount = Object.keys(entry.changedParams).length;
    if (pCount > 0) {
      const chip = document.createElement("span");
      chip.className = "diff-chip params";
      chip.textContent = `${pCount} Param${pCount === 1 ? "" : "s"}`;
      chips.appendChild(chip);
    }
    if (entry.focusCenter) {
      const chip = document.createElement("span");
      chip.className = "diff-chip cam";
      chip.textContent = `Focus [${Math.round(entry.focusCenter[0])}, ${Math.round(entry.focusCenter[1])}, ${Math.round(entry.focusCenter[2])}]`;
      chips.appendChild(chip);
    }
    if (chips.childElementCount > 0) {
      card.appendChild(chips);
    }

    elPlaybackStepsList.appendChild(card);
    if (isActive) activeCard = card;
  });

  if (activeCard) {
    (activeCard as HTMLButtonElement).scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}

async function replayStepSnapshot(filePath: string, idx: number): Promise<void> {
  const pb = getFilePlayback(filePath, false);
  const snap = pb?.steps[idx];
  if (!pb || !snap) return;
  pb.activeIdx = idx;
  setAgentLockdownState(true, true);

  let tab = tabs.find(
    (t) => normalizePlaybackKey(t.filePath) === normalizePlaybackKey(snap.filePath)
  );
  if (!tab) {
    tab = createTabObject(snap.filePath, snap.model);
    tabs.push(tab);
  }
  activeTabId = tab.id;
  tab.model = snap.model;
  tab.activeOverrides = { ...snap.overrides };
  tab.viewedCodeFilePath = snap.filePath;
  tab.lastDiffLines = new Set(snap.diffLines);
  tab.lastDiffSummary = snap.diffSummary;
  tab.changedParams = { ...snap.changedParams };

  setPanelOpen("code", true);
  setPanelOpen("params", true);

  const prevSnapGeom =
    idx > 0 ? clientGeometryCache.get(pb.steps[idx - 1].model.modelId)?.geom : undefined;

  await renderActiveTabUi({
    preserveCodeScroll: false,
    cameraPreset: snap.cameraPreset,
    skipCameraSnap: true,
  });

  if (snap.model.success) {
    const cached = clientGeometryCache.get(snap.model.modelId);
    if (prevSnapGeom && prevSnapGeom !== cached?.geom) {
      showGhostOverlay(prevSnapGeom);
    }
    const focusBox =
      snap.focusCenter && snap.focusSize
        ? new THREE.Box3().setFromCenterAndSize(
            new THREE.Vector3(...snap.focusCenter),
            new THREE.Vector3(...snap.focusSize)
          )
        : null;
    if (focusBox) showFocusBoxOverlay(focusBox);
    if (currentMesh) {
      const fullBox = new THREE.Box3().setFromObject(currentMesh);
      flyCameraToChange(fullBox, focusBox, snap.cameraPreset, true);
    }
  }

  renderPlaybackHudForActiveFile();
  streamStepText(snap.summaryText);
}

async function applyPayload(
  payload: ToolPayload,
  opts?: {
    targetTabId?: string;
    focusModel?: boolean;
    fromAgent?: boolean;
    isUserAction?: boolean;
  }
): Promise<void> {
  if (payload.availableFiles) currentFiles = payload.availableFiles;
  if (payload.folders) currentFolders = payload.folders;
  if (payload.workspaceDir) currentWorkspace = payload.workspaceDir;
  if (payload.downloadsDir) defaultDownloadsDir = payload.downloadsDir;
  if (typeof payload.mcpUpdateSeq === "number") {
    lastMcpSeq = payload.mcpUpdateSeq;
  }

  if (Boolean(opts?.fromAgent && !opts?.isUserAction) && activeMainView !== "viewport") {
    setMainView("viewport");
  }

  // Hydrate previously persisted open tabs on startup
  if (Array.isArray(payload.openTabs) && tabs.length === 0) {
    const fallbackLocal = loadTabsLocal();
    const seedPaths =
      payload.openTabs.length > 0 ? payload.openTabs : fallbackLocal.openTabs;
    for (const p of seedPaths) {
      if (!tabs.some((t) => t.filePath.toLowerCase() === p.toLowerCase())) {
        tabs.push(createTabObject(p, null));
      }
    }
  }

  let targetTab: PreviewTab | undefined;
  let codePreserveScroll = false;
  let prevSourceForDiff = "";
  let prevModelIdForDiff = "";
  let prevStatsForDiff: MeshStats | null | undefined = null;
  let prevParamsForDiff: Record<string, unknown> = {};
  let sameFileUpdate = false;

  const isAgentStep = Boolean(opts?.fromAgent && !opts?.isUserAction);

  if (payload.model) {
    const m = payload.model;
    targetTab = opts?.targetTabId
      ? tabs.find((t) => t.id === opts.targetTabId)
      : tabs.find((t) => t.filePath.toLowerCase() === m.filePath.toLowerCase());

    if (!targetTab) {
      targetTab = createTabObject(m.filePath, m);
      tabs.push(targetTab);
      if (isAgentStep && m.sourceCode) {
        const lineTotal = m.sourceCode.replace(/\r\n/g, "\n").split("\n").length;
        targetTab.lastDiffSummary = {
          changedLines: new Set<number>(),
          addedCount: lineTotal,
          removedCount: 0,
          firstChangedLine: 1,
        };
      }
    } else {
      sameFileUpdate = targetTab.filePath.toLowerCase() === m.filePath.toLowerCase();
      prevSourceForDiff = sameFileUpdate ? targetTab.prevSourceCode || targetTab.model?.sourceCode || "" : "";
      prevModelIdForDiff = sameFileUpdate ? targetTab.prevModelId || targetTab.model?.modelId || "" : "";
      prevStatsForDiff = sameFileUpdate ? targetTab.model?.stats : null;
      prevParamsForDiff = sameFileUpdate ? { ...targetTab.prevParamValues } : {};

      const prevMtime = targetTab.model?.mtimeMs;
      targetTab.filePath = m.filePath;
      const labels = resolveTabLabels(m.filePath, m);
      targetTab.fileName = labels.fileName;
      targetTab.relativePath = labels.relativePath;
      targetTab.model = m;
      targetTab.stale = false;
      targetTab.busy = false;
      if (!sameFileUpdate) {
        targetTab.activeOverrides = { ...(m.overrides ?? {}) };
        targetTab.viewedCodeFilePath = m.filePath;
        targetTab.firstLoadDone = false;
        targetTab.cameraState = null;
        externalSourceCache.clear();
      } else {
        targetTab.activeOverrides = { ...(m.overrides ?? targetTab.activeOverrides) };
        if (prevMtime !== m.mtimeMs) {
          externalSourceCache.clear();
        }
        if (targetTab.id === activeTabId) {
          codePreserveScroll = true;
        }
      }
    }

    const nextParamMap = extractEffectiveParamMap(m, targetTab.activeOverrides);
    if (isAgentStep) {
      const diffRes =
        sameFileUpdate && prevSourceForDiff && m.sourceCode
          ? computeChangedLineNumbers(prevSourceForDiff, m.sourceCode)
          : {
              changedLines: new Set<number>(),
              addedCount:
                !sameFileUpdate && m.sourceCode
                  ? m.sourceCode.replace(/\r\n/g, "\n").split("\n").length
                  : 0,
              removedCount: 0,
              firstChangedLine: 0,
            };

      const changedParams: Record<string, ParamDiffInfo> = {};
      if (Object.keys(prevParamsForDiff).length > 0) {
        for (const [k, v] of Object.entries(nextParamMap)) {
          if (!(k in prevParamsForDiff)) {
            changedParams[k] = { oldVal: undefined, newVal: v };
          } else if (JSON.stringify(prevParamsForDiff[k]) !== JSON.stringify(v)) {
            changedParams[k] = { oldVal: prevParamsForDiff[k], newVal: v };
          }
        }
      }
      targetTab.lastDiffLines = diffRes.changedLines;
      targetTab.lastDiffSummary = diffRes;
      targetTab.changedParams = changedParams;
    } else {
      targetTab.lastDiffLines = new Set<number>();
      targetTab.lastDiffSummary = {
        changedLines: new Set<number>(),
        addedCount: 0,
        removedCount: 0,
        firstChangedLine: 0,
      };
      targetTab.changedParams = {};
    }

    if (opts?.focusModel !== false || !activeTabId) {
      if (activeTabId && activeTabId !== targetTab.id) {
        saveActiveTabSnapshot();
        loadedMeshModelId = "";
      }
      activeTabId = targetTab.id;
    }
  }

  if (!activeTabId && tabs.length > 0) {
    activeTabId = tabs[0].id;
  }

  const active = getActiveTab();
  if (active && targetTab && active.id === targetTab.id) {
    const prevGeom = prevModelIdForDiff ? clientGeometryCache.get(prevModelIdForDiff)?.geom : undefined;

    if (isAgentStep) {
      if (payload.mcpSwitched || payload.agentMeta?.stepIndex === 1) {
        userManualUnlock = false;
      }
      const wantLock = payload.agentMeta?.active !== false && !userManualUnlock;
      setAgentLockdownState(true, wantLock);
      if (wantLock) {
        setPanelOpen("playback", true);
        setPanelOpen("code", true);
        setPanelOpen("params", true);
        flashCodeUpdated();
        scheduleAutoUnlock(4500);
      }
    }

    await renderActiveTabUi({
      preserveCodeScroll: isAgentStep ? false : codePreserveScroll,
      cameraPreset: payload.cameraPreset ?? payload.agentMeta?.cameraPreset,
      skipCameraSnap: isAgentStep,
    });

    if (isAgentStep && targetTab.model) {
      const m = targetTab.model;
      const nextCached = m.success ? clientGeometryCache.get(m.modelId) : undefined;
      let changeBox: THREE.Box3 | null = null;
      if (payload.agentMeta?.focusBox) {
        changeBox = new THREE.Box3().setFromCenterAndSize(
          new THREE.Vector3(...payload.agentMeta.focusBox.center),
          new THREE.Vector3(...payload.agentMeta.focusBox.size)
        );
      } else if (prevGeom && nextCached?.geom && prevModelIdForDiff !== m.modelId) {
        changeBox = computeGeometryChangeBox(prevGeom, nextCached.geom);
      }

      if (prevGeom && nextCached?.geom && prevModelIdForDiff && prevModelIdForDiff !== m.modelId) {
        showGhostOverlay(prevGeom);
      }
      if (changeBox) {
        showFocusBoxOverlay(changeBox);
      }

      const effPreset = payload.cameraPreset ?? payload.agentMeta?.cameraPreset;
      if ((currentMesh || currentTranslucentMesh) && (agentLockdown || !targetTab.firstLoadDone)) {
        const fullBox = new THREE.Box3();
        if (currentMesh) fullBox.expandByObject(currentMesh);
        if (currentTranslucentMesh) fullBox.expandByObject(currentTranslucentMesh);
        flyCameraToChange(fullBox, changeBox, effPreset, targetTab.firstLoadDone || sameFileUpdate);
        targetTab.firstLoadDone = true;
      }

      const seq = payload.agentMeta?.seq ?? Date.now();
      const summaryText = synthesizeStepSummary({
        explicitSummary: payload.agentMeta?.stepSummary,
        fileName: m.fileName,
        diffSummary: targetTab.lastDiffSummary,
        changedParams: targetTab.changedParams,
        changeBox,
        prevStats: prevStatsForDiff,
        nextStats: m.stats,
      });

      const boxCenter = new THREE.Vector3();
      const boxSize = new THREE.Vector3();
      if (changeBox) {
        changeBox.getCenter(boxCenter);
        changeBox.getSize(boxSize);
      }

      const isDuplicateSeq =
        payload.agentMeta?.seq !== undefined && payload.agentMeta.seq === lastHandledAgentSeq;
      const pb = getFilePlayback(m.filePath, true);
      if (!isDuplicateSeq && pb) {
        lastHandledAgentSeq = seq;
        pb.stepCounter = payload.agentMeta?.stepIndex ?? pb.stepCounter + 1;
        const snap: AgentStepSnapshot = {
          stepNumber: pb.stepCounter,
          totalSteps: payload.agentMeta?.totalSteps,
          seq,
          timestamp: Date.now(),
          filePath: m.filePath,
          model: m,
          overrides: { ...targetTab.activeOverrides },
          diffLines: new Set(targetTab.lastDiffLines),
          diffSummary: targetTab.lastDiffSummary,
          changedParams: { ...targetTab.changedParams },
          focusCenter: changeBox ? [boxCenter.x, boxCenter.y, boxCenter.z] : null,
          focusSize: changeBox ? [boxSize.x, boxSize.y, boxSize.z] : null,
          summaryText,
          cameraPreset: effPreset,
        };
        pb.steps.push(snap);
        if (pb.steps.length > MAX_STEP_HISTORY) {
          pb.steps.shift();
        }
        pb.activeIdx = pb.steps.length - 1;
        renderPlaybackHudForActiveFile();
        streamStepText(summaryText);
      } else {
        renderPlaybackHudForActiveFile();
      }

      targetTab.prevSourceCode = m.sourceCode ?? targetTab.prevSourceCode;
      targetTab.prevModelId = m.modelId;
      targetTab.prevParamValues = extractEffectiveParamMap(m, targetTab.activeOverrides);
    } else if (targetTab.model) {
      targetTab.prevSourceCode = targetTab.model.sourceCode ?? targetTab.prevSourceCode;
      targetTab.prevModelId = targetTab.model.modelId;
      targetTab.prevParamValues = extractEffectiveParamMap(
        targetTab.model,
        targetTab.activeOverrides
      );
    }
  } else {
    if (targetTab?.model) {
      targetTab.prevSourceCode = targetTab.model.sourceCode ?? targetTab.prevSourceCode;
      targetTab.prevModelId = targetTab.model.modelId;
      targetTab.prevParamValues = extractEffectiveParamMap(
        targetTab.model,
        targetTab.activeOverrides
      );
    }
    renderTabs();
    renderFileList();
  }

  saveTabsLocal();
}

async function compileSelected(
  filePath?: string,
  overrides?: Record<string, unknown>
): Promise<void> {
  const active = getActiveTab();
  if (active && (!filePath || filePath.toLowerCase() === active.filePath.toLowerCase())) {
    if (overrides) active.activeOverrides = { ...overrides };
    await compileTab(active, overrides);
    return;
  }
  if (filePath) {
    await openOrFocusFile(filePath);
  }
}

// ===== Live File Watch Polling =====
let pollInFlight = false;
let lastBgPollMs = 0;

async function pollWatchOnce(): Promise<void> {
  if (!liveWatch || pollInFlight) return;
  if (document.hidden && Date.now() - lastBgPollMs < 1100) return;
  const active = getActiveTab();
  if (active?.busy) return;

  pollInFlight = true;
  if (document.hidden) lastBgPollMs = Date.now();

  const activeWatchable =
    active && active.filePath && active.fileName !== "scratch_preview.scad"
      ? active
      : undefined;

  try {
    const res = await callBackend("app_poll_watch", {
      filePath: activeWatchable?.filePath ?? "",
      lastMtimeMs: activeWatchable?.model?.mtimeMs ?? 0,
      workspaceDir: currentWorkspace || undefined,
      overrides: activeWatchable?.activeOverrides ?? {},
      tabs: tabs
        .filter((t) => t.model && t.fileName !== "scratch_preview.scad")
        .map((t) => ({ filePath: t.filePath, lastMtimeMs: t.model!.mtimeMs })),
      watchedIncludes: activeWatchable?.model?.includedFiles?.map((f) => f.fullPath) ?? [],
      lastIncludeMaxMs: activeWatchable?.lastIncludeMaxMs ?? 0,
      lastMcpSeq,
    });
    const sc = res.structuredContent as ToolPayload | undefined;
    if (!sc) return;

    if (typeof sc.mcpUpdateSeq === "number") {
      lastMcpSeq = sc.mcpUpdateSeq;
    }
    if (activeWatchable && typeof sc.maxIncludeMtimeMs === "number") {
      activeWatchable.lastIncludeMaxMs = sc.maxIncludeMtimeMs;
    }

    if (Array.isArray(sc.stalePaths) && sc.stalePaths.length > 0) {
      const staleSet = new Set(sc.stalePaths.map((p) => p.toLowerCase()));
      let marked = false;
      for (const t of tabs) {
        if (t.id !== activeTabId && staleSet.has(t.filePath.toLowerCase()) && !t.stale) {
          t.stale = true;
          marked = true;
        }
      }
      if (marked) renderTabs();
    }

    if (sc.changed && sc.model) {
      const fromAgent = Boolean(sc.mcpSwitched || Date.now() > suppressDiskAgentUntil);
      startCompilingVisual();
      try {
        await applyPayload(sc, {
          targetTabId: sc.mcpSwitched ? undefined : activeWatchable?.id,
          focusModel: Boolean(
            sc.mcpSwitched ||
              !activeWatchable ||
              sc.model.filePath.toLowerCase() === activeWatchable.filePath.toLowerCase()
          ),
          fromAgent,
          isUserAction: !fromAgent,
        });
      } finally {
        stopCompilingVisual();
      }
      if (!fromAgent) {
        showToast(`Reloaded ${sc.model.fileName}`, 2200);
      }
    }
  } catch {
    // ignore transient poll errors
  } finally {
    pollInFlight = false;
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && liveWatch) {
    void pollWatchOnce();
  }
});

function startWatcher(): void {
  if (watchTimer) window.clearInterval(watchTimer);
  watchTimer = window.setInterval(() => {
    void pollWatchOnce();
  }, 400);
}

// ===== Event Bindings =====
elBtnAgentLock.onclick = () => {
  if (agentLockdown) {
    userManualUnlock = true;
    cameraAnim = null;
    setAgentLockdownState(true, false);
  } else {
    userManualUnlock = false;
    setAgentLockdownState(true, true);
    setPanelOpen("code", true);
    setPanelOpen("params", true);
    const pb = getActiveFilePlayback(false);
    const snap = pb && pb.activeIdx >= 0 ? pb.steps[pb.activeIdx] : undefined;
    if (snap && currentMesh) {
      const fullBox = new THREE.Box3().setFromObject(currentMesh);
      const focusBox =
        snap.focusCenter && snap.focusSize
          ? new THREE.Box3().setFromCenterAndSize(
              new THREE.Vector3(...snap.focusCenter),
              new THREE.Vector3(...snap.focusSize)
            )
          : null;
      if (focusBox) showFocusBoxOverlay(focusBox);
      flyCameraToChange(fullBox, focusBox, snap.cameraPreset, true);
    }
  }
};

elBtnNewTab.onclick = (ev) => {
  ev.stopPropagation();
  openNewTabMenu();
};

document.addEventListener("click", (ev) => {
  if (
    elNewTabMenu.classList.contains("open") &&
    !elNewTabMenu.contains(ev.target as Node) &&
    ev.target !== elBtnNewTab
  ) {
    closeNewTabMenu();
  }
});

elBtnLibView.onclick = () => {
  setMainView(activeMainView === "library" && tabs.length > 0 ? "viewport" : "library");
};

elBtnLibResetFilters.onclick = () => {
  libFilterFolder = null;
  libFilterCategory = null;
  libFilterTag = null;
  libSearchQuery = "";
  elLibSearchInput.value = "";
  libPage = 1;
  renderLibrary();
};

elBtnLibNewFolder.onclick = () => {
  const open = elLibNewFolderBox.classList.toggle("open");
  if (open) {
    if (libFilterFolder && libFilterFolder !== "__root__" && !elLibNewFolderInput.value) {
      elLibNewFolderInput.value = `${libFilterFolder}/`;
    }
    elLibNewFolderInput.focus();
  }
};

elBtnLibCreateFolderOk.onclick = () => {
  void createFolderAction(elLibNewFolderInput.value);
};

elLibNewFolderInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    void createFolderAction(elLibNewFolderInput.value);
  } else if (ev.key === "Escape") {
    elLibNewFolderBox.classList.remove("open");
  }
});

elLibHideHelpers.onchange = () => {
  libHideHelpers = elLibHideHelpers.checked;
  libPage = 1;
  renderLibrary();
};

elLibSearchInput.oninput = () => {
  libSearchQuery = elLibSearchInput.value;
  libPage = 1;
  renderLibrary();
};

elLibSortSelect.onchange = () => {
  libSortMode = elLibSortSelect.value;
  libPage = 1;
  renderLibrary();
};

elLibPageSize.onchange = () => {
  libPageSize = Math.max(1, Number(elLibPageSize.value) || 24);
  libPage = 1;
  renderLibrary();
};

elBtnLibViewGrid.onclick = () => {
  libLayoutMode = "grid";
  elBtnLibViewGrid.classList.add("active");
  elBtnLibViewList.classList.remove("active");
  renderLibrary();
};

elBtnLibViewList.onclick = () => {
  libLayoutMode = "list";
  elBtnLibViewList.classList.add("active");
  elBtnLibViewGrid.classList.remove("active");
  renderLibrary();
};

elBtnLibOrganize.onclick = async () => {
  elBtnLibOrganize.disabled = true;
  elBtnLibOrganize.textContent = "Organizing…";
  try {
    const res = await callBackend("app_library_action", {
      action: "auto_organize",
      workspaceDir: currentWorkspace || undefined,
    });
    const sc = res.structuredContent as
      | {
          moved?: Array<{ from: string; to: string; category: string }>;
          files?: ScadFileEntry[];
          folders?: LibraryFolderEntry[];
          errors?: string[];
        }
      | undefined;
    if (sc?.files) currentFiles = sc.files;
    if (sc?.folders) currentFolders = sc.folders;
    for (const m of sc?.moved ?? []) {
      const openTab = tabs.find((t) => t.filePath.toLowerCase() === m.from.toLowerCase());
      if (openTab) {
        openTab.filePath = m.to;
        openTab.fileName = m.to.split(/[\\/]/).pop() ?? openTab.fileName;
      }
    }
    syncTabsBackend();
    renderTabs();
    renderLibrary();
    const n = sc?.moved?.length ?? 0;
    showToast(
      n > 0
        ? `Auto-organized ${n} loose root .scad file(s) into smart category folders!`
        : "Workspace root is already organized — no loose .scad files to sort.",
      4500
    );
  } catch (err) {
    showToast(`Organize error: ${err instanceof Error ? err.message : String(err)}`, 4500);
  } finally {
    elBtnLibOrganize.disabled = false;
    elBtnLibOrganize.textContent = "✨ Auto-Organize";
  }
};

elBtnLive.onclick = () => {
  liveWatch = !liveWatch;
  elBtnLive.classList.toggle("active", liveWatch);
};

elBtnRefresh.onclick = () => {
  const active = getActiveTab();
  if (!active) return;
  loadedMeshModelId = "";
  externalSourceCache.clear();
  if (active.model) {
    clientGeometryCache.delete(active.model.modelId);
  }
  void compileTab(active, activeOverrides);
};

async function runScadImport(mode: "file" | "folder"): Promise<void> {
  elBtnImportFile.disabled = true;
  elBtnImportFolder.disabled = true;
  try {
    const targetFolder =
      libFilterFolder && libFilterFolder !== "__root__" ? libFilterFolder : undefined;
    const res = await callBackend("app_import_scad", {
      mode,
      workspaceDir: currentWorkspace || undefined,
      targetFolder,
    });
    const sc = res.structuredContent as
      | {
          cancelled?: boolean;
          imported?: ScadFileEntry[];
          alreadyPresent?: ScadFileEntry[];
          files?: ScadFileEntry[];
          folders?: LibraryFolderEntry[];
          workspaceDir?: string;
          errors?: string[];
        }
      | undefined;
    if (res.isError || !sc) {
      showToast("Import failed", 4000);
      return;
    }
    if (sc.cancelled) return;
    if (sc.workspaceDir) currentWorkspace = sc.workspaceDir;
    if (Array.isArray(sc.folders)) currentFolders = sc.folders;
    if (Array.isArray(sc.files)) {
      currentFiles = sc.files;
      renderFileList();
    }
    const imported = sc.imported ?? [];
    const alreadyPresent = sc.alreadyPresent ?? [];
    const errors = sc.errors ?? [];
    const destLabel = targetFolder ? `"${targetFolder}"` : "project folder";

    if (imported.length > 0) {
      const label =
        imported.length === 1
          ? `Imported ${imported[0].name} into ${destLabel}`
          : `Imported ${imported.length} .scad files into ${destLabel}`;
      showToast(errors.length > 0 ? `${label} (${errors.length} errors)` : label, 4500);
    } else if (alreadyPresent.length > 0) {
      showToast(`${alreadyPresent.length} .scad file(s) already in ${destLabel}`, 3500);
    } else {
      showToast("No .scad files found in selection", 3500);
    }
  } catch (err) {
    showToast(`Import error: ${err instanceof Error ? err.message : String(err)}`, 4500);
  } finally {
    elBtnImportFile.disabled = false;
    elBtnImportFolder.disabled = false;
  }
}

elBtnImportFile.onclick = () => {
  void runScadImport("file");
};

elBtnImportFolder.onclick = () => {
  void runScadImport("folder");
};

if (isHttpStandalone) {
  elBtnPopout.style.display = "none";
} else {
  elBtnPopout.onclick = async () => {
    elBtnPopout.disabled = true;
    try {
      const openFiles = tabs
        .filter((t) => t.fileName !== "scratch_preview.scad")
        .map((t) => t.filePath);
      const res = await callBackend("app_open_standalone", {
        workspaceDir: currentWorkspace || undefined,
        filePath: getActiveTab()?.filePath ?? currentModel?.filePath,
        openFiles,
      });
      const sc = res.structuredContent as { ok?: boolean; url?: string; error?: string } | undefined;
      if (!res.isError && sc?.ok) {
        showToast(`Opened standalone window (${sc.url ?? "127.0.0.1:43210"})`);
      } else {
        showToast(`Could not open window: ${sc?.error ?? "unknown error"}`, 5000);
      }
    } finally {
      elBtnPopout.disabled = false;
    }
  };
}

elBtnEdges.onclick = () => {
  showEdges = !showEdges;
  elBtnEdges.classList.toggle("active", showEdges);
  if (currentEdges) currentEdges.visible = showEdges && !showWire;
};

elBtnWire.onclick = () => {
  showWire = !showWire;
  elBtnWire.classList.toggle("active", showWire);
  cadMaterial.wireframe = showWire;
  if (currentEdges) currentEdges.visible = showEdges && !showWire;
};

elBtnPlate.onclick = () => {
  const order: Array<typeof plateMode> = ["auto", "180", "256", "off"];
  plateMode = order[(order.indexOf(plateMode) + 1) % order.length];
  const labels: Record<typeof plateMode, string> = {
    auto: "Plate: Auto",
    "180": "Plate: 180mm",
    "256": "Plate: 256mm",
    off: "Plate: Off",
  };
  elBtnPlate.textContent = labels[plateMode];
  rebuildHelpers();
};

elBtnSection.onclick = () => {
  sectionActive = !sectionActive;
  elBtnSection.classList.toggle("active", sectionActive);
  elSectionBar.classList.toggle("visible", sectionActive);
  updateSectionPlane();
};

elSectionSlider.oninput = () => updateSectionPlane();

document.querySelectorAll<HTMLButtonElement>("[data-cam]").forEach((btn) => {
  btn.onclick = () => {
    const cam = btn.dataset.cam;
    if (cam) setCameraPreset(cam);
  };
});

for (const target of ["params", "console", "code", "playback"] as DockTarget[]) {
  const cfg = dockPanels[target];
  cfg.tabBtn.onclick = () => setPanelOpen(target, !cfg.open);
  cfg.closeBtn.onclick = () => setPanelOpen(target, false);
}

document.querySelectorAll<HTMLButtonElement>("[data-dock-target][data-dock-pos]").forEach((btn) => {
  btn.onclick = () => {
    const target = btn.dataset.dockTarget as DockTarget | undefined;
    const pos = btn.dataset.dockPos as DockSide | undefined;
    if (target && pos) setPanelDock(target, pos);
  };
});

elCodeFileSelect.onchange = () => {
  const pathVal = elCodeFileSelect.value;
  if (pathVal) {
    const active = getActiveTab();
    if (active) active.viewedCodeFilePath = pathVal;
    void selectCodeFile(pathVal, false);
  }
};

elBtnCodeEdit.onclick = () => setCodeEditMode(!codeEditMode, !codeEditMode);
elBtnCodeSave.onclick = () => void saveEditedCode();
elBtnCodeFind.onclick = () => toggleCodeFind(!codeFindOpen);
elBtnCodeWrap.onclick = () => setCodeWrap(!codeWrap);
elBtnCodeCopy.onclick = () => void copyCodeText();
elBtnFindPrev.onclick = () => stepCodeMatch(-1);
elBtnFindNext.onclick = () => stepCodeMatch(1);
elBtnFindClose.onclick = () => toggleCodeFind(false);

elCodeContent.ondblclick = () => {
  if (!codeEditMode && (viewedCodeFilePath || currentModel?.filePath)) {
    setCodeEditMode(true, true);
  }
};

elCodeEditor.oninput = () => {
  codeDirty = elCodeEditor.value !== viewedCodeText;
  const lineCount = elCodeEditor.value.replace(/\r\n/g, "\n").split("\n").length;
  elCodeCount.textContent = String(lineCount);
  elCodeMeta.textContent = codeDirty ? `${lineCount} ln · Unsaved` : `${lineCount} ln`;
  updateCodeModeUi();
};

elCodeEditor.onkeydown = (ev) => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
    ev.preventDefault();
    void saveEditedCode();
    return;
  }
  if (ev.key === "Tab") {
    ev.preventDefault();
    const start = elCodeEditor.selectionStart;
    const end = elCodeEditor.selectionEnd;
    elCodeEditor.value =
      elCodeEditor.value.substring(0, start) + "  " + elCodeEditor.value.substring(end);
    elCodeEditor.selectionStart = elCodeEditor.selectionEnd = start + 2;
    elCodeEditor.dispatchEvent(new Event("input"));
  }
};

elBtnLibNewScad.onclick = () => openNewScadModal();
elBtnNewScadClose.onclick = () => closeNewScadModal();
elBtnNewScadCancel.onclick = () => closeNewScadModal();
elBtnNewScadCreate.onclick = () => void submitNewScadModal();
elNewScadBackdrop.onclick = (ev) => {
  if (ev.target === elNewScadBackdrop) closeNewScadModal();
};
elNewScadName.onkeydown = (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    void submitNewScadModal();
  } else if (ev.key === "Escape") {
    ev.preventDefault();
    closeNewScadModal();
  }
};

elBtnDeleteScadClose.onclick = () => closeDeleteScadModal();
elBtnDeleteScadCancel.onclick = () => closeDeleteScadModal();
elBtnDeleteScadConfirm.onclick = () => void confirmDeleteScadModal();
elDeleteScadBackdrop.onclick = (ev) => {
  if (ev.target === elDeleteScadBackdrop) closeDeleteScadModal();
};
window.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && elDeleteScadBackdrop.classList.contains("open")) {
    ev.preventDefault();
    closeDeleteScadModal();
  }
});

elCodeFindInput.oninput = () => {
  codeSearchQuery = elCodeFindInput.value;
  renderCodeBody(true);
};

elCodeFindInput.onkeydown = (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    stepCodeMatch(ev.shiftKey ? -1 : 1);
  } else if (ev.key === "Escape") {
    ev.preventDefault();
    toggleCodeFind(false);
    elCodeScroll.focus();
  }
};

elCodePanel.addEventListener("keydown", (ev) => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "f") {
    ev.preventDefault();
    toggleCodeFind(true);
  }
});

// ===== Export Modal Controller =====
type ExportFormat = "3mf" | "stl" | "asciistl";
type ExportAngle = "current" | "iso" | "front" | "top" | "right";
type ExportSlicer = "bambu" | "prusa";

let selectedExportFormat: ExportFormat = "3mf";
let selectedExportAngle: ExportAngle = "current";
let selectedExportSlicer: ExportSlicer = "bambu";
let exportModalBusy = false;

const BAMBU_PROFILE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "auto", label: "Auto-detect local Bambu Studio printer" },
  { value: "Bambu Lab X1 Carbon", label: "Bambu Lab X1 Carbon" },
  { value: "Bambu Lab P1S", label: "Bambu Lab P1S" },
  { value: "Bambu Lab P2S", label: "Bambu Lab P2S" },
  { value: "Bambu Lab A1", label: "Bambu Lab A1" },
  { value: "Bambu Lab A1 Mini", label: "Bambu Lab A1 Mini (180mm)" },
  { value: "Bambu Lab H2D", label: "Bambu Lab H2D" },
];

const PRUSA_PROFILE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "xl-5t", label: "Original Prusa XL (5-Toolhead)" },
  { value: "xl-2t", label: "Original Prusa XL (2-Toolhead)" },
  { value: "mk4s-mmu3", label: "Original Prusa MK4S + MMU3 (5-Slot)" },
  { value: "coreone-mmu3", label: "Original Prusa CORE One + MMU3 (5-Slot)" },
];

function populateExportPrinterProfiles(): void {
  const opts =
    selectedExportSlicer === "prusa" ? PRUSA_PROFILE_OPTIONS : BAMBU_PROFILE_OPTIONS;
  const currentVal = elExportPrinterProfile.value;
  elExportPrinterProfile.innerHTML = "";
  for (const item of opts) {
    const optEl = document.createElement("option");
    optEl.value = item.value;
    optEl.textContent = item.label;
    elExportPrinterProfile.appendChild(optEl);
  }
  if (opts.some((o) => o.value === currentVal)) {
    elExportPrinterProfile.value = currentVal;
  } else {
    elExportPrinterProfile.value = opts[0].value;
  }
}

function updateExportBedBadge(): void {
  const s = currentModel?.stats;
  if (!s) {
    elExportBadgeBed.className = "badge";
    elExportBadgeBed.textContent = "—";
    return;
  }
  const [sx, sy, sz] = s.bbox.size;
  const maxXY = Math.max(sx, sy);
  if (selectedExportFormat === "3mf" && selectedExportSlicer === "prusa") {
    const prof = elExportPrinterProfile.value;
    if (prof === "xl-5t" || prof === "xl-2t") {
      if (maxXY <= 360 && sz <= 360) {
        elExportBadgeBed.className = "badge badge-ok";
        elExportBadgeBed.textContent = "Fits 360mm XL bed ✓";
      } else {
        elExportBadgeBed.className = "badge badge-warn";
        elExportBadgeBed.textContent = "Exceeds 360mm XL bed ⚠";
      }
      return;
    }
    const maxY = prof === "coreone-mmu3" ? 220 : 210;
    const maxZ = prof === "coreone-mmu3" ? 270 : 220;
    const fitsXY = (sx <= 250 && sy <= maxY) || (sy <= 250 && sx <= maxY);
    if (fitsXY && sz <= maxZ) {
      elExportBadgeBed.className = "badge badge-ok";
      elExportBadgeBed.textContent = "Fits 250mm Prusa bed ✓";
    } else {
      elExportBadgeBed.className = "badge badge-warn";
      elExportBadgeBed.textContent = "Exceeds Prusa bed ⚠";
    }
    return;
  }
  if (maxXY <= 180 && sz <= 180) {
    elExportBadgeBed.className = "badge badge-ok";
    elExportBadgeBed.textContent = "Fits 180mm bed ✓";
  } else if (maxXY <= 256 && sz <= 256) {
    elExportBadgeBed.className = "badge badge-edit";
    elExportBadgeBed.textContent = "Fits 256mm bed ✓";
  } else {
    elExportBadgeBed.className = "badge badge-warn";
    elExportBadgeBed.textContent = "Exceeds 256mm bed ⚠";
  }
}

function updateExportSlicerUi(resetProfileDefaults = false): void {
  const btns = elExportSlicerGroup.querySelectorAll<HTMLButtonElement>(".export-fmt-btn");
  btns.forEach((b) => {
    b.classList.toggle("active", b.dataset.slicer === selectedExportSlicer);
  });
  if (resetProfileDefaults || elExportPrinterProfile.options.length === 0) {
    populateExportPrinterProfiles();
    if (selectedExportSlicer === "prusa") {
      elExportMaxExtruders.value = elExportPrinterProfile.value === "xl-2t" ? "2" : "5";
    } else {
      elExportMaxExtruders.value = "16";
    }
  }
  elExportSlicerMetaFields.style.display = elExportGroupColors.checked ? "flex" : "none";
  elExportProjectConfigSub.textContent =
    selectedExportSlicer === "prusa"
      ? "Writes Metadata/Slic3r_PE.config + Slic3r_PE_model.config"
      : "Writes Metadata/project_settings.config + model_settings.config";
  updateExportBedBadge();
}

function formatExportBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getEffectiveExportOverrides(): Record<string, unknown> {
  const out: Record<string, unknown> = elExportIncludeOverrides.checked
    ? { ...activeOverrides }
    : {};
  const fnRaw = elExportFnOverride.value.trim();
  if (fnRaw) {
    const fnNum = Number(fnRaw);
    if (Number.isFinite(fnNum) && fnNum > 0) {
      out.$fn = fnNum;
    }
  }
  return out;
}

function renderExportOverrideChips(): void {
  const ovr = getEffectiveExportOverrides();
  const entries = Object.entries(ovr);
  elExportOverridesChips.innerHTML = "";
  if (entries.length === 0) {
    elExportOverridesBox.style.display = "none";
    return;
  }
  elExportOverridesBox.style.display = "";
  for (const [k, v] of entries) {
    const chip = document.createElement("span");
    chip.className = "export-ovr-chip";
    const valStr = typeof v === "string" ? `"${v}"` : JSON.stringify(v);
    chip.textContent = `${k} = ${valStr}`;
    elExportOverridesChips.appendChild(chip);
  }
}

function updateExportFormatUi(): void {
  const btns = elExportFormatGroup.querySelectorAll<HTMLButtonElement>(".export-fmt-btn");
  btns.forEach((b) => {
    b.classList.toggle("active", b.dataset.fmt === selectedExportFormat);
  });
  const ext = selectedExportFormat === "3mf" ? ".3mf" : ".stl";
  elExportExtTag.textContent = ext;
  elExport3mfOptions.style.display = selectedExportFormat === "3mf" ? "" : "none";
  if (!exportModalBusy) {
    const label =
      selectedExportFormat === "3mf"
        ? "⬇ Export 3MF"
        : selectedExportFormat === "asciistl"
          ? "⬇ Export ASCII STL"
          : "⬇ Export Binary STL";
    elBtnExportConfirm.textContent = label;
  }
  if (currentModel) {
    const stlBytes = currentModel.stlByteLength ?? 0;
    if (selectedExportFormat === "stl") {
      elExportStatFilesize.textContent = `Est. ${formatExportBytes(stlBytes)} (binary STL)`;
    } else if (selectedExportFormat === "asciistl") {
      // ASCII STL is typically ~4.5x larger than binary STL
      elExportStatFilesize.textContent = `Est. ~${formatExportBytes(stlBytes * 4.5)} (ASCII STL)`;
    } else {
      // 3MF is zip-compressed XML, typically ~25-40% of binary STL
      elExportStatFilesize.textContent = `Est. ~${formatExportBytes(stlBytes * 0.35)} (zipped 3MF)`;
    }
  }
}

function captureExportPreview(angle: ExportAngle): void {
  selectedExportAngle = angle;
  const btns = elExportAngleBar.querySelectorAll<HTMLButtonElement>(".export-angle-btn");
  btns.forEach((b) => {
    b.classList.toggle("active", b.dataset.angle === angle);
  });
  if (!renderer || !scene || !camera || !controls) return;

  const savedPos = camera.position.clone();
  const savedTarget = controls.target.clone();
  const savedNear = camera.near;
  const savedFar = camera.far;
  try {
    if (angle !== "current") {
      setCameraPreset(angle);
    }
    renderer.render(scene, camera);
    elExportPreviewImg.src = renderer.domElement.toDataURL("image/png");
  } catch {
    // WebGL context might not preserve drawing buffer in rare environments; keep last snapshot
  } finally {
    if (angle !== "current") {
      camera.position.copy(savedPos);
      controls.target.copy(savedTarget);
      camera.near = savedNear;
      camera.far = savedFar;
      camera.updateProjectionMatrix();
      const prevDamp = controls.enableDamping;
      controls.enableDamping = false;
      controls.update();
      controls.enableDamping = prevDamp;
      renderer.render(scene, camera);
    }
  }
}

function renderExportModalStats(): void {
  if (!currentModel) return;
  const s = currentModel.stats;
  elExportSrcBadge.textContent = currentModel.fileName || "model.scad";
  elExportOvrCount.textContent = String(Object.keys(activeOverrides).length);

  if (!s) {
    elExportBadgeManifold.className = "badge badge-warn";
    elExportBadgeManifold.textContent = "No mesh stats";
    elExportBadgeBed.className = "badge";
    elExportBadgeBed.textContent = "—";
    elExportBadgeBackend.textContent = currentModel.backendUsed || "Manifold";
    elExportStatDims.textContent = "—";
    elExportStatZrange.textContent = "—";
    elExportStatVol.textContent = "—";
    elExportStatArea.textContent = "—";
    elExportStatFacets.textContent = "—";
    elExportStatFilesize.textContent = "—";
    elExportStatFilament.textContent = "—";
    elExportStatFilamentSub.textContent = "—";
    elExportStatBed.textContent = "—";
    elExportStatOverhang.textContent = "—";
    renderExportOverrideChips();
    return;
  }

  // Manifold health badge
  if (s.watertight && s.nonManifoldEdges === 0 && s.boundaryEdges === 0) {
    elExportBadgeManifold.className = "badge badge-ok";
    elExportBadgeManifold.textContent = "Manifold ✓";
  } else {
    elExportBadgeManifold.className = "badge badge-warn";
    const issues: string[] = [];
    if (s.nonManifoldEdges > 0) issues.push(`${s.nonManifoldEdges} non-manifold`);
    if (s.boundaryEdges > 0) issues.push(`${s.boundaryEdges} open`);
    elExportBadgeManifold.textContent = issues.length > 0 ? `Check mesh (${issues.join(", ")})` : "Non-manifold ⚠";
  }

  // Build plate fit badge
  updateExportBedBadge();

  const [sx, sy, sz] = s.bbox.size;
  elExportBadgeBackend.textContent = `Backend: ${currentModel.backendUsed || "Manifold"}`;

  // Stat cards
  elExportStatDims.textContent = `${sx.toFixed(1)} × ${sy.toFixed(1)} × ${sz.toFixed(1)} mm`;
  elExportStatZrange.textContent = `Z: ${s.bbox.min[2].toFixed(2)} to ${s.bbox.max[2].toFixed(2)} mm`;
  elExportStatVol.textContent = `${s.volumeCm3.toFixed(2)} cm³`;
  elExportStatArea.textContent =
    typeof s.surfaceAreaCm2 === "number" ? `Area ${s.surfaceAreaCm2.toFixed(1)} cm²` : "—";
  elExportStatFacets.textContent = `${s.facets.toLocaleString()} triangles`;
  elExportStatFilament.textContent =
    typeof s.estPlaGrams === "number" ? `~${s.estPlaGrams.toFixed(1)}g PLA` : "—";
  const filamentParts: string[] = [];
  if (typeof s.estFilamentMeters === "number") filamentParts.push(`${s.estFilamentMeters.toFixed(2)}m`);
  if (typeof s.estPetgGrams === "number") filamentParts.push(`${s.estPetgGrams.toFixed(1)}g PETG`);
  elExportStatFilamentSub.textContent = filamentParts.length > 0 ? filamentParts.join(" • ") : "—";
  elExportStatBed.textContent =
    typeof s.bedContactCm2 === "number" ? `${s.bedContactCm2.toFixed(1)} cm²` : "—";
  elExportStatOverhang.textContent =
    typeof s.overhangPct === "number" ? `${s.overhangPct.toFixed(1)}%` : "—";

  renderExportOverrideChips();
  updateExportFormatUi();
}

function getModelParentDir(): string {
  const fp = currentModel?.filePath ?? "";
  const idx = Math.max(fp.lastIndexOf("\\"), fp.lastIndexOf("/"));
  return idx > 0 ? fp.slice(0, idx) : currentWorkspace || "";
}

function updateExportFolderUi(): void {
  const disabled = elExportPickPath.checked;
  elExportFolder.disabled = disabled;
  elBtnExportDirDownloads.disabled = disabled;
  elBtnExportDirModel.disabled = disabled;
  elExportFolderField.style.opacity = disabled ? "0.45" : "";
}

function openExportModal(): void {
  if (!currentModel) {
    showToast("Load or compile a model first before exporting.", 3000);
    return;
  }
  const baseStem = (currentModel.fileName || "model").replace(/\.scad$/i, "");
  const vm = activeOverrides["view_mode"];
  const suggestedStem =
    typeof vm === "string" && vm.trim() && vm.trim() !== "default"
      ? `${baseStem}_${vm.trim()}`
      : baseStem;
  elExportFilename.value = suggestedStem;
  let savedDir = "";
  try {
    savedDir = localStorage.getItem("openscad_export_dir") ?? "";
  } catch {
    savedDir = "";
  }
  elExportFolder.value = savedDir || defaultDownloadsDir || getModelParentDir();
  elExportStatusText.textContent = "Ready to export.";
  elExportStatusText.style.color = "";
  updateExportFolderUi();
  updateExportSlicerUi();
  renderExportModalStats();
  elExportBackdrop.classList.add("open");
  captureExportPreview("current");
}

function closeExportModal(): void {
  if (exportModalBusy) return;
  elExportBackdrop.classList.remove("open");
}

type SaveFileHandleLike = {
  name: string;
  createWritable: () => Promise<{
    write: (data: Blob | BufferSource) => Promise<void>;
    close: () => Promise<void>;
  }>;
};

type SavePickerWindow = Window & {
  showSaveFilePicker?: (opts: {
    suggestedName?: string;
    startIn?: string;
    types?: Array<{ description: string; accept: Record<string, string[]> }>;
  }) => Promise<SaveFileHandleLike>;
};

async function submitExportModal(): Promise<void> {
  if (!currentModel || isBusy || exportModalBusy) return;
  const format = selectedExportFormat;
  const ext = format === "3mf" ? ".3mf" : ".stl";
  const suggestedName = elExportFilename.value.trim();
  const baseStem = (currentModel.fileName || "model").replace(/\.scad$/i, "");
  const fullSuggestedFile = `${(suggestedName || baseStem).replace(/\.(stl|3mf)$/i, "")}${ext}`;
  const exportOverrides = getEffectiveExportOverrides();
  const useNativePicker = elExportPickPath.checked;
  const chosenDir = elExportFolder.value.trim() || defaultDownloadsDir || undefined;

  let nativeHandle: SaveFileHandleLike | null = null;
  if (useNativePicker) {
    const pickerFn = (window as SavePickerWindow).showSaveFilePicker;
    if (typeof pickerFn === "function") {
      try {
        nativeHandle = await pickerFn({
          suggestedName: fullSuggestedFile,
          startIn: "downloads",
          types:
            format === "3mf"
              ? [{ description: "3MF 3D Manufacturing File", accept: { "model/3mf": [".3mf"] } }]
              : [{ description: "STL 3D Mesh File", accept: { "model/stl": [".stl"] } }],
        });
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          elExportStatusText.textContent = "Export cancelled.";
          return;
        }
        // If native picker fails for any non-abort reason, fall back to browser download
        nativeHandle = null;
      }
    }
  }

  exportModalBusy = true;
  elBtnExportConfirm.disabled = true;
  elBtnExportCancel.disabled = true;
  elBtnExportConfirm.textContent = "Exporting…";
  elExportStatusText.textContent = `Compiling & exporting ${format.toUpperCase()}…`;
  elExportStatusText.style.color = "";
  setBusy(true);

  try {
    const res = await callBackend("app_export", {
      filePath: currentModel.filePath,
      format,
      overrides: exportOverrides,
      suggestedName: suggestedName || undefined,
      outputDir: !useNativePicker ? chosenDir : undefined,
      returnBytes: useNativePicker,
      pickSavePath: false,
      lazyUnion: format === "3mf" ? elExportLazyUnion.checked : undefined,
      groupByColorAssembly: format === "3mf" ? elExportGroupColors.checked : undefined,
      slicerTarget: format === "3mf" ? selectedExportSlicer : undefined,
      maxExtruders: format === "3mf" ? Number(elExportMaxExtruders.value) || undefined : undefined,
      printerProfile: format === "3mf" ? elExportPrinterProfile.value : undefined,
      nozzleDiameter: format === "3mf" ? elExportNozzleSize.value : undefined,
      filamentType: format === "3mf" ? elExportFilamentType.value : undefined,
      includeProjectConfig: format === "3mf" ? elExportIncludeProjectConfig.checked : undefined,
    });
    const sc = res.structuredContent as
      | {
          outputPath?: string;
          bytes?: number;
          base64?: string;
          colorPartCount?: number;
          cancelled?: boolean;
          errors?: string[];
        }
      | undefined;
    if (sc?.cancelled) {
      elExportStatusText.textContent = "Export cancelled.";
      return;
    }
    if (!res.isError && (sc?.bytes ?? 0) > 0 && (useNativePicker ? Boolean(sc?.base64) : Boolean(sc?.outputPath))) {
      let savedLabel = sc?.outputPath ?? fullSuggestedFile;
      if (useNativePicker && sc?.base64) {
        const rawBuf = base64ToArrayBuffer(sc.base64);
        if (nativeHandle) {
          const writable = await nativeHandle.createWritable();
          await writable.write(new Uint8Array(rawBuf));
          await writable.close();
          savedLabel = nativeHandle.name;
        } else {
          const blob = new Blob([rawBuf], {
            type: format === "3mf" ? "model/3mf" : "application/octet-stream",
          });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = fullSuggestedFile;
          document.body.appendChild(a);
          a.click();
          a.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
          savedLabel = `Downloads/${fullSuggestedFile}`;
        }
      }
      const slicerNote =
        format === "3mf" && elExportGroupColors.checked
          ? selectedExportSlicer === "prusa"
            ? " [PrusaSlicer]"
            : " [Bambu Studio]"
          : "";
      const colorNote =
        format === "3mf" && sc?.colorPartCount && sc.colorPartCount > 1
          ? ` (${sc.colorPartCount} color parts)`
          : "";
      const sizeStr = formatExportBytes(sc?.bytes ?? 0);
      showToast(
        `Exported ${format.toUpperCase()}${slicerNote} (${sizeStr})${colorNote} -> ${savedLabel}`,
        5000
      );
      exportModalBusy = false;
      closeExportModal();
    } else {
      const msg = sc?.errors?.[0] ? `: ${sc.errors[0]}` : "";
      elExportStatusText.textContent = `Export failed${msg}`;
      elExportStatusText.style.color = "#f87171";
      showToast(`Export ${format.toUpperCase()} failed${msg}`, 5000);
    }
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    elExportStatusText.textContent = `Export error: ${errMsg}`;
    elExportStatusText.style.color = "#f87171";
    showToast(`Export ${format.toUpperCase()} error: ${errMsg}`, 5000);
  } finally {
    exportModalBusy = false;
    elBtnExportConfirm.disabled = false;
    elBtnExportCancel.disabled = false;
    setBusy(false);
    updateExportFormatUi();
  }
}

elBtnExport.onclick = () => openExportModal();
elBtnExportClose.onclick = () => closeExportModal();
elBtnExportCancel.onclick = () => closeExportModal();
elBtnExportConfirm.onclick = () => void submitExportModal();
elExportBackdrop.addEventListener("click", (ev) => {
  if (ev.target === elExportBackdrop) closeExportModal();
});
elExportFormatGroup.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".export-fmt-btn");
  if (!btn?.dataset.fmt) return;
  const fmt = btn.dataset.fmt as ExportFormat;
  if (fmt === "3mf" || fmt === "stl" || fmt === "asciistl") {
    selectedExportFormat = fmt;
    updateExportFormatUi();
    updateExportBedBadge();
  }
});
elExportSlicerGroup.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".export-fmt-btn");
  if (!btn?.dataset.slicer) return;
  const slicer = btn.dataset.slicer as ExportSlicer;
  if (slicer === "bambu" || slicer === "prusa") {
    selectedExportSlicer = slicer;
    updateExportSlicerUi(true);
  }
});
elExportGroupColors.addEventListener("change", () => updateExportSlicerUi(false));
elExportPrinterProfile.addEventListener("change", () => {
  if (selectedExportSlicer === "prusa") {
    elExportMaxExtruders.value = elExportPrinterProfile.value === "xl-2t" ? "2" : "5";
  }
  updateExportBedBadge();
});
elExportAngleBar.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".export-angle-btn");
  if (!btn?.dataset.angle) return;
  captureExportPreview(btn.dataset.angle as ExportAngle);
});
elExportIncludeOverrides.addEventListener("change", () => renderExportOverrideChips());
elExportFnOverride.addEventListener("change", () => renderExportOverrideChips());
elExportPickPath.addEventListener("change", () => updateExportFolderUi());
elExportFolder.addEventListener("change", () => {
  try {
    localStorage.setItem("openscad_export_dir", elExportFolder.value.trim());
  } catch {
    // ignore storage quota errors
  }
});
elBtnExportDirDownloads.addEventListener("click", () => {
  if (defaultDownloadsDir) {
    elExportFolder.value = defaultDownloadsDir;
    try {
      localStorage.setItem("openscad_export_dir", defaultDownloadsDir);
    } catch {
      // ignore
    }
  }
});
elBtnExportDirModel.addEventListener("click", () => {
  const modelDir = getModelParentDir();
  if (modelDir) {
    elExportFolder.value = modelDir;
    try {
      localStorage.setItem("openscad_export_dir", modelDir);
    } catch {
      // ignore
    }
  }
});
elExportFilename.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    void submitExportModal();
  }
});
window.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && elExportBackdrop.classList.contains("open")) {
    ev.preventDefault();
    closeExportModal();
  }
});

// ===== Studio Render Modal & 3D Composition Controller =====
interface StudioPartState {
  id: string;
  name: string;
  facets: number;
  stlPath: string;
  geometry: THREE.BufferGeometry;
  color: string;
  finish: string; // "" = inherit global default
  visible: boolean;
}

let studioTargetFilePath = "";
let studioCustomFigPath = "";
let studioLastPngPath = "";
let studioBusy = false;
let studioViewMode: "3d" | "render" = "3d";
let studioParts: StudioPartState[] = [];
let studioSelectedPartIdx = 0;
let studioFigGeom: THREE.BufferGeometry | null = null;
const studioStlLoader = new STLLoader();

// Dedicated Three.js Studio Composition Preview
let studioScene: THREE.Scene | null = null;
let studioCam: THREE.PerspectiveCamera | null = null;
let studioRenderer: THREE.WebGLRenderer | null = null;
let studioControls: OrbitControls | null = null;
let studioPartsGroup: THREE.Group | null = null;
let studioTableMesh: THREE.Mesh | null = null;
let studioFigMesh: THREE.Mesh | null = null;
let studioTableTex: THREE.Texture | null = null;
let studioAnimRunning = false;
let studioCombinedBox = new THREE.Box3(
  new THREE.Vector3(-40, -40, 0),
  new THREE.Vector3(40, 40, 40)
);
let lastStudioHostW = 0;
let lastStudioHostH = 0;

function getStudioAspectRatioValue(): number {
  const ratioMap: Record<string, number> = {
    "4:3": 4 / 3,
    "3:4": 3 / 4,
    "16:9": 16 / 9,
    "1:1": 1,
  };
  return ratioMap[elStudioAspect.value] ?? 4 / 3;
}

function getStudioBlenderFovYDeg(aspect: number): number {
  // Match Blender 65mm lens on 36mm full-frame sensor with sensor_fit='AUTO'
  const halfSensorOverLens = 18 / 65;
  const safeAspect = aspect > 0 ? aspect : 4 / 3;
  const tanHalfFovY = safeAspect >= 1 ? halfSensorOverLens / safeAspect : halfSensorOverLens;
  return (2 * Math.atan(tanHalfFovY) * 180) / Math.PI;
}

function initStudio3d(): void {
  if (studioRenderer) return;
  studioScene = new THREE.Scene();
  studioScene.background = new THREE.Color(0x181c26);

  const initAspect = getStudioAspectRatioValue();
  studioCam = new THREE.PerspectiveCamera(
    getStudioBlenderFovYDeg(initAspect),
    initAspect,
    1,
    20000
  );
  studioCam.up.set(0, 0, 1);

  studioRenderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  studioRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  studioRenderer.domElement.style.display = "block";
  studioRenderer.shadowMap.enabled = true;
  studioRenderer.shadowMap.type = THREE.PCFSoftShadowMap;
  studioRenderer.toneMapping = THREE.ACESFilmicToneMapping;
  studioRenderer.toneMappingExposure = 1.05;
  elStudio3dHost.appendChild(studioRenderer.domElement);

  studioControls = new OrbitControls(studioCam, studioRenderer.domElement);
  studioControls.enableDamping = true;
  studioControls.dampingFactor = 0.09;
  studioControls.maxPolarAngle = Math.PI * 0.49;
  studioControls.addEventListener("start", () => {
    elStudioUse3dAngle.checked = true;
  });

  // 3-point soft studio lighting matching Blender setup
  const hemi = new THREE.HemisphereLight(0xf1f5f9, 0x3a3228, 0.72);
  studioScene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xfff4e6, 1.9);
  keyLight.position.set(180, -220, 280);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.bias = -0.0005;
  studioScene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xd8e8ff, 0.7);
  fillLight.position.set(-220, -140, 160);
  studioScene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0xffffff, 0.9);
  rimLight.position.set(-100, 240, 190);
  studioScene.add(rimLight);

  studioPartsGroup = new THREE.Group();
  studioScene.add(studioPartsGroup);

  const studioRO = new ResizeObserver(() => resizeStudio3d());
  studioRO.observe(elStudioStage);
  resizeStudio3d();

  const tick = () => {
    studioAnimRunning = true;
    requestAnimationFrame(tick);
    if (!elStudioBackdrop.classList.contains("open") || studioViewMode !== "3d") return;
    studioControls?.update();
    if (studioScene && studioCam && studioRenderer) {
      studioRenderer.render(studioScene, studioCam);
    }
  };
  if (!studioAnimRunning) tick();
}

function resizeStudio3d(): void {
  if (!studioRenderer || !studioCam) return;
  const sw = elStudioStage.clientWidth;
  const sh = elStudioStage.clientHeight;
  if (sw < 16 || sh < 16) return;

  const r = getStudioAspectRatioValue();
  let bw = sw - 16;
  let bh = bw / r;
  if (bh > sh - 16) {
    bh = sh - 16;
    bw = bh * r;
  }
  bw = Math.max(1, Math.round(bw));
  bh = Math.max(1, Math.round(bh));

  elStudio3dHost.style.width = `${bw}px`;
  elStudio3dHost.style.height = `${bh}px`;

  const aspect = bw / bh;
  studioCam.aspect = aspect;
  studioCam.fov = getStudioBlenderFovYDeg(aspect);
  studioCam.updateProjectionMatrix();

  if (bw !== lastStudioHostW || bh !== lastStudioHostH) {
    lastStudioHostW = bw;
    lastStudioHostH = bh;
    studioRenderer.setSize(bw, bh, true);
  }
}

function makeThreeMaterialFromFinish(colorHex: string, finish: string): THREE.MeshStandardMaterial {
  const eff = finish || elStudioFinish.value;
  if (eff === "metallic") {
    return new THREE.MeshStandardMaterial({ color: colorHex, metalness: 0.85, roughness: 0.28 });
  }
  if (eff === "satin") {
    return new THREE.MeshStandardMaterial({ color: colorHex, metalness: 0.08, roughness: 0.34 });
  }
  if (eff === "resin") {
    return new THREE.MeshStandardMaterial({ color: colorHex, metalness: 0.0, roughness: 0.42 });
  }
  return new THREE.MeshStandardMaterial({ color: colorHex, metalness: 0.0, roughness: 0.62 });
}

function createProceduralTabletopTexture(preset: string): THREE.CanvasTexture | null {
  if (preset === "studio") return null;
  const cv = document.createElement("canvas");
  cv.width = 512;
  cv.height = 512;
  const ctx = cv.getContext("2d");
  if (!ctx) return null;

  if (preset === "oak" || preset === "walnut") {
    const isWalnut = preset === "walnut";
    ctx.fillStyle = isWalnut ? "#422719" : "#b38454";
    ctx.fillRect(0, 0, 512, 512);
    for (let y = 0; y < 512; y += 2) {
      const wave = Math.sin(y * 0.08 + Math.sin(y * 0.02) * 3.0);
      const a = 0.06 + (wave * 0.5 + 0.5) * 0.14;
      ctx.fillStyle = isWalnut ? `rgba(25,12,6,${a})` : `rgba(110,68,32,${a})`;
      ctx.fillRect(0, y, 512, 2);
    }
    for (let i = 0; i < 65; i++) {
      const yy = (i * 47) % 512;
      ctx.fillStyle = isWalnut ? "rgba(88,54,34,0.18)" : "rgba(210,170,122,0.18)";
      ctx.fillRect(0, yy, 512, 1 + (i % 3));
    }
  } else if (preset === "slate") {
    ctx.fillStyle = "#262c36";
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 400; i++) {
      const x = (i * 73) % 512;
      const y = (i * 137) % 512;
      ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.08)";
      ctx.fillRect(x, y, 24, 14);
    }
  } else if (preset === "mat") {
    ctx.fillStyle = "#23302a";
    ctx.fillRect(0, 0, 512, 512);
    ctx.strokeStyle = "rgba(255,255,255,0.04)";
    for (let g = 0; g < 512; g += 32) {
      ctx.beginPath();
      ctx.moveTo(g, 0);
      ctx.lineTo(g, 512);
      ctx.moveTo(0, g);
      ctx.lineTo(512, g);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function frameStudioCamera(box: THREE.Box3): void {
  if (!studioCam || !studioControls) return;
  const dirs: Record<string, [number, number, number]> = {
    hero: [0.72, -1.0, 0.62],
    low: [0.68, -1.05, 0.24],
    front: [0.0, -1.0, 0.35],
    top: [0.0, -0.25, 1.0],
  };
  const d = dirs[elStudioAngle.value] ?? dirs.hero;
  const viewDir = new THREE.Vector3(d[0], d[1], d[2]).normalize();

  const safeBox = box.isEmpty()
    ? new THREE.Box3(new THREE.Vector3(-40, -40, 0), new THREE.Vector3(40, 40, 40))
    : box;
  const center = safeBox.getCenter(new THREE.Vector3());
  const size = safeBox.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.y, size.z, 40);

  const forward = viewDir.clone().negate();
  const worldUp = new THREE.Vector3(0, 0, 1);
  const camRight = new THREE.Vector3().crossVectors(forward, worldUp);
  if (camRight.lengthSq() < 1e-6) {
    camRight.set(1, 0, 0);
  } else {
    camRight.normalize();
  }
  const camUp = new THREE.Vector3().crossVectors(camRight, forward).normalize();

  const aspect =
    elStudio3dHost.clientWidth > 16 && elStudio3dHost.clientHeight > 16
      ? elStudio3dHost.clientWidth / elStudio3dHost.clientHeight
      : getStudioAspectRatioValue();
  const fovYDeg = getStudioBlenderFovYDeg(aspect);
  studioCam.aspect = aspect;
  studioCam.fov = fovYDeg;
  const tanHy = Math.tan(THREE.MathUtils.degToRad(fovYDeg * 0.5));
  const tanHx = tanHy * aspect;

  let requiredDist = Math.max(40, span * 0.5);
  const margin = 1.16;
  for (const ix of [safeBox.min.x, safeBox.max.x]) {
    for (const iy of [safeBox.min.y, safeBox.max.y]) {
      for (const iz of [safeBox.min.z, safeBox.max.z]) {
        const c = new THREE.Vector3(ix - center.x, iy - center.y, iz - center.z);
        const px = Math.abs(c.dot(camRight)) * margin;
        const py = Math.abs(c.dot(camUp)) * margin;
        const pz = c.dot(viewDir);
        const dx = px / tanHx + pz;
        const dy = py / tanHy + pz;
        requiredDist = Math.max(requiredDist, dx, dy);
      }
    }
  }

  const camPos = center.clone().addScaledVector(viewDir, requiredDist);
  const minCamZ = Math.max(18, size.z * 0.35);
  if (camPos.z < minCamZ) {
    camPos.z = minCamZ;
  }

  studioControls.target.copy(center);
  studioCam.position.copy(camPos);
  studioCam.lookAt(center);
  studioCam.updateProjectionMatrix();
  studioControls.update();
}

function rebuildStudio3dComposition(resetCam = false): void {
  initStudio3d();
  if (!studioScene || !studioPartsGroup) return;

  // Clear old part meshes
  while (studioPartsGroup.children.length > 0) {
    const ch = studioPartsGroup.children.pop() as THREE.Mesh;
    studioPartsGroup.remove(ch);
    if (Array.isArray(ch.material)) ch.material.forEach((m) => m.dispose());
    else ch.material.dispose();
  }
  if (studioFigMesh) {
    studioScene.remove(studioFigMesh);
    (studioFigMesh.material as THREE.Material).dispose();
    studioFigMesh = null;
  }

  const visibleParts = studioParts.filter((p) => p.visible);
  const rawBox = new THREE.Box3();
  for (const p of visibleParts) {
    p.geometry.computeBoundingBox();
    if (p.geometry.boundingBox) {
      rawBox.union(p.geometry.boundingBox);
    }
  }
  if (rawBox.isEmpty()) {
    rawBox.set(new THREE.Vector3(-40, -40, 0), new THREE.Vector3(40, 40, 40));
  }

  const rCenter = new THREE.Vector3();
  rawBox.getCenter(rCenter);
  const shift = new THREE.Vector3(-rCenter.x, -rCenter.y, -rawBox.min.z);

  for (const p of visibleParts) {
    const mat = makeThreeMaterialFromFinish(p.color, p.finish);
    const mesh = new THREE.Mesh(p.geometry, mat);
    mesh.position.copy(shift);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    studioPartsGroup.add(mesh);
  }

  const modelBox = new THREE.Box3();
  modelBox.min.copy(rawBox.min).add(shift);
  modelBox.max.copy(rawBox.max).add(shift);
  const combinedBox = modelBox.clone();

  // Add 32mm Scale Figure next to model
  if (elStudioScaleFig.checked && studioFigGeom) {
    studioFigGeom.computeBoundingBox();
    const fb = studioFigGeom.boundingBox ?? new THREE.Box3();
    const fSize = new THREE.Vector3();
    fb.getSize(fSize);

    const modelW = modelBox.max.x - modelBox.min.x;
    const modelD = modelBox.max.y - modelBox.min.y;
    const gap = Math.max(12, Math.min(28, modelW * 0.12));
    const side = elStudioFigSide.value === "left" ? -1 : 1;
    const fx =
      side > 0 ? modelBox.max.x + gap + fSize.x * 0.5 : modelBox.min.x - gap - fSize.x * 0.5;
    const fy = modelBox.min.y + Math.max(15, modelD * 0.22);

    const figMat = makeThreeMaterialFromFinish(elStudioFigColor.value, "resin");
    studioFigMesh = new THREE.Mesh(studioFigGeom, figMat);
    studioFigMesh.position.set(fx, fy, 0);
    studioFigMesh.rotation.z = ((side > 0 ? -18 : 18) * Math.PI) / 180;
    studioFigMesh.castShadow = true;
    studioFigMesh.receiveShadow = true;
    studioFigMesh.updateMatrixWorld(true);
    studioScene.add(studioFigMesh);

    const figBox = new THREE.Box3().setFromObject(studioFigMesh);
    combinedBox.union(figBox);
  }

  studioCombinedBox.copy(combinedBox);
  const cSize = new THREE.Vector3();
  combinedBox.getSize(cSize);
  const span = Math.max(cSize.x, cSize.y, cSize.z, 60);

  // Tabletop floor
  if (studioTableMesh) {
    studioScene.remove(studioTableMesh);
    studioTableMesh.geometry.dispose();
    (studioTableMesh.material as THREE.Material).dispose();
    studioTableMesh = null;
  }
  if (studioTableTex) {
    studioTableTex.dispose();
    studioTableTex = null;
  }
  const preset = elStudioTabletop.value;
  studioScene.background = new THREE.Color(preset === "studio" ? 0xdbe0e8 : 0x181c26);
  studioTableTex = createProceduralTabletopTexture(preset);
  const floorMat = new THREE.MeshStandardMaterial({
    color: studioTableTex ? 0xffffff : 0xe8eaee,
    map: studioTableTex,
    roughness: preset === "oak" || preset === "walnut" ? 0.52 : 0.72,
    metalness: 0.0,
  });
  const floorSize = Math.max(3000, span * 14);
  studioTableMesh = new THREE.Mesh(new THREE.PlaneGeometry(floorSize, floorSize), floorMat);
  studioTableMesh.receiveShadow = true;
  studioScene.add(studioTableMesh);

  // Adjust directional shadow frustum to match scene span
  for (const obj of studioScene.children) {
    if (obj instanceof THREE.DirectionalLight && obj.castShadow) {
      const sc = span * 1.1;
      obj.shadow.camera.left = -sc;
      obj.shadow.camera.right = sc;
      obj.shadow.camera.top = sc;
      obj.shadow.camera.bottom = -sc;
      obj.shadow.camera.near = 10;
      obj.shadow.camera.far = span * 6;
      obj.shadow.camera.updateProjectionMatrix();
    }
  }

  if (studioCam) {
    studioCam.near = Math.max(0.5, span * 0.005);
    studioCam.far = Math.max(5000, span * 40);
    studioCam.updateProjectionMatrix();
  }
  if (studioControls) {
    studioControls.minDistance = Math.max(15, span * 0.3);
    studioControls.maxDistance = Math.max(800, span * 12);
  }

  resizeStudio3d();
  if (resetCam) {
    frameStudioCamera(studioCombinedBox);
  }
}

function setStudioViewMode(mode: "3d" | "render"): void {
  studioViewMode = mode;
  elBtnStudioTab3d.classList.toggle("active", mode === "3d");
  elBtnStudioTabRender.classList.toggle("active", mode === "render");
  elStudio3dHost.style.display = mode === "3d" ? "block" : "none";
  elStudioResultImg.style.display = mode === "render" && elStudioResultImg.src ? "block" : "none";
  elStudioStageEmpty.style.display =
    mode === "render" && !elStudioResultImg.src ? "block" : "none";
  if (mode === "3d") {
    resizeStudio3d();
  }
}

function renderStudioPartsList(): void {
  elStudioPartsList.innerHTML = "";
  elStudioPartsCount.textContent =
    studioParts.length === 1 ? "1 part" : `${studioParts.length} parts`;

  if (studioParts.length === 0) {
    elStudioPartsList.innerHTML = `<div style="font-size:11px;color:#64748b;padding:4px 0;">No geometry parts loaded.</div>`;
    return;
  }

  studioParts.forEach((part, idx) => {
    const row = document.createElement("div");
    row.className = "studio-part-row";
    if (idx === studioSelectedPartIdx) {
      row.style.borderColor = "rgba(139, 92, 246, 0.7)";
    }

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = part.visible;
    cb.title = "Include this part in scene";
    cb.onchange = () => {
      part.visible = cb.checked;
      rebuildStudio3dComposition(false);
    };

    const info = document.createElement("div");
    info.className = "studio-part-info";
    info.style.cursor = "pointer";
    info.onclick = () => {
      studioSelectedPartIdx = idx;
      elStudioColorPicker.value = part.color;
      renderStudioPartsList();
    };

    const nameEl = document.createElement("div");
    nameEl.className = "studio-part-name";
    nameEl.textContent = part.name;
    nameEl.title = part.name;

    const metaEl = document.createElement("div");
    metaEl.className = "studio-part-meta";
    metaEl.textContent = `${part.facets.toLocaleString()} tris`;

    info.appendChild(nameEl);
    info.appendChild(metaEl);

    const colInput = document.createElement("input");
    colInput.type = "color";
    colInput.className = "studio-color-input";
    colInput.value = part.color;
    colInput.title = `Color for ${part.name}`;
    colInput.oninput = () => {
      part.color = colInput.value;
      studioSelectedPartIdx = idx;
      elStudioColorPicker.value = colInput.value;
      rebuildStudio3dComposition(false);
    };

    const finSel = document.createElement("select");
    finSel.className = "select studio-part-finish";
    finSel.title = "Material finish override";
    for (const [val, lbl] of [
      ["", "Auto"],
      ["matte", "Matte"],
      ["satin", "Satin"],
      ["metallic", "Metal"],
      ["resin", "Resin"],
    ]) {
      const o = document.createElement("option");
      o.value = val;
      o.textContent = lbl;
      if (part.finish === val) o.selected = true;
      finSel.appendChild(o);
    }
    finSel.onchange = () => {
      part.finish = finSel.value;
      rebuildStudio3dComposition(false);
    };

    row.appendChild(cb);
    row.appendChild(info);
    row.appendChild(colInput);
    row.appendChild(finSel);
    elStudioPartsList.appendChild(row);
  });
}

function updateStudioSourceBadge(): void {
  const name = studioTargetFilePath
    ? studioTargetFilePath.split(/[\\/]/).pop() ?? studioTargetFilePath
    : "No file selected";
  elStudioSrcBadge.textContent = name;
  elStudioSrcBadge.title = studioTargetFilePath;
}

async function prepareStudioPartsForCurrentFile(): Promise<void> {
  if (!studioTargetFilePath) return;
  elStudioBusyTitle.textContent = "🧩 Extracting Geometries & Colors…";
  elStudioBusySub.textContent = "Preparing multi-part 3D composition preview";
  elStudioStageBusy.classList.add("active");
  elBtnStudioGo.disabled = true;

  try {
    const isScad = studioTargetFilePath.toLowerCase().endsWith(".scad");
    const useOverrides =
      isScad &&
      currentModel &&
      currentModel.filePath.toLowerCase() === studioTargetFilePath.toLowerCase()
        ? activeOverrides
        : {};

    const res = await callBackend("app_studio_prepare", {
      filePath: studioTargetFilePath,
      workspaceDir: currentWorkspace || undefined,
      overrides: useOverrides,
      scaleFigurePath: studioCustomFigPath || undefined,
    });
    const sc = res.structuredContent as
      | {
          ok?: boolean;
          parts?: Array<{
            id: string;
            name: string;
            facets: number;
            defaultColor: string;
            stlPath: string;
            stlBase64: string;
          }>;
          scaleFigureStlBase64?: string;
          error?: string;
        }
      | undefined;

    if (res.isError || !sc?.ok || !Array.isArray(sc.parts)) {
      const msg = sc?.error ?? "Failed to prepare Studio parts";
      showToast(msg, 4500);
      elStudioMetaText.textContent = `Prepare error: ${msg}`;
      return;
    }

    for (const old of studioParts) {
      old.geometry.dispose();
    }
    studioParts = sc.parts.map((p) => {
      const geom = studioStlLoader.parse(base64ToArrayBuffer(p.stlBase64));
      geom.computeVertexNormals();
      return {
        id: p.id,
        name: p.name,
        facets: p.facets,
        stlPath: p.stlPath,
        geometry: geom,
        color: p.defaultColor || "#c8a86b",
        finish: "",
        visible: true,
      };
    });
    studioSelectedPartIdx = 0;
    if (studioParts.length > 0) {
      elStudioColorPicker.value = studioParts[0].color;
    }

    if (sc.scaleFigureStlBase64 && !studioFigGeom) {
      studioFigGeom = studioStlLoader.parse(base64ToArrayBuffer(sc.scaleFigureStlBase64));
      studioFigGeom.computeVertexNormals();
      studioFigGeom.computeBoundingBox();
      if (studioFigGeom.boundingBox) {
        const fc = new THREE.Vector3();
        studioFigGeom.boundingBox.getCenter(fc);
        studioFigGeom.translate(-fc.x, -fc.y, -studioFigGeom.boundingBox.min.z);
        studioFigGeom.computeBoundingBox();
      }
    }

    renderStudioPartsList();
    setStudioViewMode("3d");
    rebuildStudio3dComposition(true);
    elStudioMetaText.textContent = `${studioParts.length} geometry part(s) ready — drag to orbit or customize colors`;
  } catch (err: unknown) {
    showToast(`Prepare error: ${err instanceof Error ? err.message : String(err)}`, 4500);
  } finally {
    elStudioStageBusy.classList.remove("active");
    elBtnStudioGo.disabled = studioParts.length === 0;
  }
}

function openStudioModal(explicitPath?: string): void {
  studioTargetFilePath = explicitPath || currentModel?.filePath || "";
  studioLastPngPath = "";
  elStudioResultImg.src = "";
  elBtnStudioSave.disabled = true;
  updateStudioSourceBadge();
  elStudioBackdrop.classList.add("open");
  setStudioViewMode("3d");
  requestAnimationFrame(() => resizeStudio3d());
  void prepareStudioPartsForCurrentFile();
}

function closeStudioModal(): void {
  if (studioBusy) return;
  elStudioBackdrop.classList.remove("open");
}

elBtnStudioTab3d.onclick = () => setStudioViewMode("3d");
elBtnStudioTabRender.onclick = () => setStudioViewMode("render");

elStudioSwatches.querySelectorAll<HTMLButtonElement>(".studio-swatch").forEach((btn) => {
  btn.onclick = () => {
    const col = btn.dataset.color;
    if (!col) return;
    elStudioColorPicker.value = col;
    elStudioSwatches.querySelectorAll(".studio-swatch").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    if (studioParts[studioSelectedPartIdx]) {
      studioParts[studioSelectedPartIdx].color = col;
      renderStudioPartsList();
      rebuildStudio3dComposition(false);
    }
  };
});

elStudioColorPicker.oninput = () => {
  elStudioSwatches.querySelectorAll(".studio-swatch").forEach((b) => b.classList.remove("active"));
  if (studioParts[studioSelectedPartIdx]) {
    studioParts[studioSelectedPartIdx].color = elStudioColorPicker.value;
    renderStudioPartsList();
    rebuildStudio3dComposition(false);
  }
};

elStudioFinish.onchange = () => rebuildStudio3dComposition(false);
elStudioTabletop.onchange = () => rebuildStudio3dComposition(false);
elStudioScaleFig.onchange = () => rebuildStudio3dComposition(true);
elStudioFigSide.onchange = () => rebuildStudio3dComposition(true);
elStudioFigColor.oninput = () => rebuildStudio3dComposition(false);
elStudioAspect.onchange = () => {
  resizeStudio3d();
  frameStudioCamera(studioCombinedBox);
};
elStudioAngle.onchange = () => {
  resizeStudio3d();
  frameStudioCamera(studioCombinedBox);
};
elBtnStudioFit.onclick = () => {
  resizeStudio3d();
  frameStudioCamera(studioCombinedBox);
};

elBtnStudioClose.onclick = () => closeStudioModal();
elStudioBackdrop.onclick = (ev) => {
  if (ev.target === elStudioBackdrop) closeStudioModal();
};

elBtnStudioRender.onclick = () => openStudioModal();

elBtnLibStudioStl.onclick = async () => {
  const res = await callBackend("app_pick_stl", {
    workspaceDir: currentWorkspace || undefined,
    allowMultiFormat: true,
    title: "Select a .scad, .3mf, or .stl file to Studio Render",
  });
  const sc = res.structuredContent as { cancelled?: boolean; filePath?: string } | undefined;
  if (sc && !sc.cancelled && sc.filePath) {
    openStudioModal(sc.filePath);
  }
};

elBtnStudioPickStl.onclick = async () => {
  if (studioBusy) return;
  const res = await callBackend("app_pick_stl", {
    workspaceDir: currentWorkspace || undefined,
    allowMultiFormat: true,
    title: "Select model (.scad, .3mf, .stl) to render",
  });
  const sc = res.structuredContent as { cancelled?: boolean; filePath?: string } | undefined;
  if (sc && !sc.cancelled && sc.filePath) {
    studioTargetFilePath = sc.filePath;
    updateStudioSourceBadge();
    void prepareStudioPartsForCurrentFile();
  }
};

elBtnStudioPickFig.onclick = async () => {
  if (studioBusy) return;
  const res = await callBackend("app_pick_stl", {
    workspaceDir: currentWorkspace || undefined,
    title: "Select custom 32mm miniature STL",
  });
  const sc = res.structuredContent as
    | { cancelled?: boolean; filePath?: string; fileName?: string }
    | undefined;
  if (sc && !sc.cancelled && sc.filePath) {
    studioCustomFigPath = sc.filePath;
    elStudioFigLabel.textContent = sc.fileName ?? "Custom STL";
    elStudioFigLabel.title = sc.filePath;
    studioFigGeom?.dispose();
    studioFigGeom = null;
    await prepareStudioPartsForCurrentFile();
  }
};

async function executeStudioRender(): Promise<void> {
  if (studioBusy) return;
  if (!studioTargetFilePath && studioParts.length === 0) {
    showToast("Pick a .scad, .3mf, or .stl file first", 3500);
    return;
  }
  studioBusy = true;
  elBtnStudioGo.disabled = true;
  elBtnStudioSave.disabled = true;
  elStudioBusyTitle.textContent = "⚙️ Rendering in Blender Cycles…";
  elStudioBusySub.textContent = `Path-tracing ${studioParts.filter((p) => p.visible).length} colored part(s) with softbox lighting…`;
  elStudioStageBusy.classList.add("active");

  let cameraDir: [number, number, number] | undefined;
  let cameraPos: [number, number, number] | undefined;
  let cameraTarget: [number, number, number] | undefined;
  if (elStudioUse3dAngle.checked && studioCam && studioControls) {
    const pos = studioCam.position;
    const tgt = studioControls.target;
    cameraPos = [pos.x, pos.y, pos.z];
    cameraTarget = [tgt.x, tgt.y, tgt.z];
    const d = new THREE.Vector3().subVectors(pos, tgt).normalize();
    cameraDir = [d.x, d.y, d.z];
  }

  const tStart = Date.now();
  const timer = window.setInterval(() => {
    const secs = ((Date.now() - tStart) / 1000).toFixed(1);
    elStudioMetaText.textContent = `Rendering in Blender… ${secs}s`;
  }, 200);

  try {
    const isScad = studioTargetFilePath.toLowerCase().endsWith(".scad");
    const useOverrides =
      isScad &&
      currentModel &&
      currentModel.filePath.toLowerCase() === studioTargetFilePath.toLowerCase()
        ? activeOverrides
        : {};
    const res = await callBackend("app_studio_render", {
      filePath: studioTargetFilePath,
      workspaceDir: currentWorkspace || undefined,
      overrides: useOverrides,
      parts: studioParts.map((p) => ({
        id: p.id,
        name: p.name,
        stlPath: p.stlPath,
        color: p.color,
        finish: p.finish || elStudioFinish.value,
        layerLines: elStudioLayerLines.checked,
        visible: p.visible,
      })),
      modelColor: studioParts[0]?.color ?? elStudioColorPicker.value,
      modelFinish: elStudioFinish.value,
      layerLines: elStudioLayerLines.checked,
      tabletop: elStudioTabletop.value,
      includeScaleFigure: elStudioScaleFig.checked,
      scaleFigurePath: studioCustomFigPath || undefined,
      scaleFigureSide: elStudioFigSide.value,
      scaleFigureColor: elStudioFigColor.value,
      cameraAngle: elStudioAngle.value,
      cameraDir,
      cameraPos,
      cameraTarget,
      aspectRatio: elStudioAspect.value,
      quality: elStudioQuality.value,
    });
    const sc = res.structuredContent as
      | {
          ok?: boolean;
          dataUrl?: string;
          outputPath?: string;
          renderTimeMs?: number;
          device?: string;
          samples?: number;
          error?: string;
        }
      | undefined;
    if (res.isError || !sc?.ok || !sc.dataUrl) {
      const msg = sc?.error ?? "Blender studio render failed";
      elStudioMetaText.textContent = `Error: ${msg}`;
      showToast(msg, 5000);
      return;
    }

    studioLastPngPath = sc.outputPath ?? "";
    elStudioResultImg.src = sc.dataUrl;
    elBtnStudioSave.disabled = !studioLastPngPath;
    setStudioViewMode("render");
    const secs = ((sc.renderTimeMs ?? Date.now() - tStart) / 1000).toFixed(1);
    elStudioMetaText.textContent = `${secs}s · Cycles ${sc.device ?? "GPU"} · ${sc.samples ?? 36} samples`;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    elStudioMetaText.textContent = `Error: ${msg}`;
    showToast(`Studio render error: ${msg}`, 5000);
  } finally {
    window.clearInterval(timer);
    elStudioStageBusy.classList.remove("active");
    elBtnStudioGo.disabled = false;
    studioBusy = false;
  }
}

elBtnStudioGo.onclick = () => void executeStudioRender();

elBtnStudioSave.onclick = async () => {
  if (!studioLastPngPath) return;
  const stem = (studioTargetFilePath.split(/[\\/]/).pop() ?? "model").replace(/\.(scad|stl|3mf)$/i, "");
  const res = await callBackend("app_save_studio_render", {
    sourcePngPath: studioLastPngPath,
    defaultName: `${stem}_studio.png`,
    workspaceDir: currentWorkspace || undefined,
  });
  const sc = res.structuredContent as { cancelled?: boolean; savedPath?: string } | undefined;
  if (sc && !sc.cancelled && sc.savedPath) {
    showToast(`Saved PNG -> ${sc.savedPath}`, 4000);
  }
};

elBtnSendChat.onclick = async () => {
  if (!currentModel) return;
  const overridesStr = JSON.stringify(activeOverrides);
  await app.sendMessage({
    role: "user",
    content: [
      {
        type: "text",
        text: `Please update ${currentModel.fileName} with these parameter overrides from the 3D preview: ${overridesStr}`,
      },
    ],
  });
};

// ===== Headless Slicer Dry-Run Modal =====
interface UiSlicerInfo {
  id: "bambu" | "orca" | "prusa";
  name: string;
  exe: string | null;
  version: string | null;
  installed: boolean;
  cliCapable: boolean;
}

interface UiSlicerFinding {
  slicer: string;
  severity: "error" | "warn" | "info";
  code: string;
  message: string;
  hint?: string;
}

interface UiSlicerRunResult {
  id: "bambu" | "orca" | "prusa";
  name: string;
  status: string;
  durationMs: number;
  exitCode: number | null;
  findings: UiSlicerFinding[];
  stats?: {
    estimatedTimeText?: string;
    filamentGrams?: number;
    filamentMeters?: number;
    layerCount?: number;
    openEdges?: number;
    overhangTimeSec?: number;
    bridgeTimeSec?: number;
  };
  crashDumpPath?: string;
}

interface UiSlicerCheckReport {
  runId: string;
  status: "running" | "done";
  stage: string;
  modelName: string;
  bed: { profileName: string; widthMm: number; depthMm: number; heightMm: number; nozzleMm: number; filamentType: string; layerHeightMm: number };
  preflight: {
    sizeMm: [number, number, number];
    minZ: number;
    maxZ: number;
    triangles: number;
    volumeCm3: number;
    manifold: boolean;
    findings: UiSlicerFinding[];
  } | null;
  slicers: UiSlicerRunResult[];
  overallStatus: "running" | "passed" | "warn" | "failed";
  errorCount: number;
  warnCount: number;
  reportDir: string;
  reportMdPath: string | null;
  latestMdPath: string | null;
  summaryText: string;
}

let sliceCheckInstalled: UiSlicerInfo[] = [];
let sliceCheckSelected = new Set<string>(["bambu", "orca", "prusa"]);
let sliceCheckBusy = false;
let sliceCheckPollTimer: ReturnType<typeof setInterval> | null = null;
let lastSliceCheckReport: UiSlicerCheckReport | null = null;
let sliceCheckReportDir = "";

function escapeHtmlSlice(str: string): string {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function populateSliceCheckPrinters(): void {
  const allOptions = [...BAMBU_PROFILE_OPTIONS, ...PRUSA_PROFILE_OPTIONS];
  const exportSelected = elExportPrinterProfile.value || allOptions[0].value;
  elSliceCheckPrinter.innerHTML = "";
  for (const item of allOptions) {
    const opt = document.createElement("option");
    opt.value = item.value;
    opt.textContent = item.label;
    elSliceCheckPrinter.appendChild(opt);
  }
  if (allOptions.some((o) => o.value === exportSelected)) {
    elSliceCheckPrinter.value = exportSelected;
  } else {
    elSliceCheckPrinter.value = "Bambu Lab A1 Mini";
  }
}

function renderSliceCheckSlicerList(report?: UiSlicerCheckReport | null): void {
  elSliceCheckSlicers.innerHTML = "";
  const list: UiSlicerInfo[] =
    sliceCheckInstalled.length > 0
      ? sliceCheckInstalled
      : [
          { id: "bambu", name: "Bambu Studio", exe: null, version: null, installed: false, cliCapable: false },
          { id: "orca", name: "OrcaSlicer", exe: null, version: null, installed: false, cliCapable: false },
          { id: "prusa", name: "PrusaSlicer", exe: null, version: null, installed: false, cliCapable: false },
        ];

  for (const s of list) {
    const runMatch = report?.slicers.find((r) => r.id === s.id);
    const chipStatus = runMatch ? runMatch.status : s.installed ? "idle" : "unavailable";
    const chipLabel =
      chipStatus === "passed"
        ? "✓ Passed"
        : chipStatus === "warn"
          ? "⚠ Warn"
          : chipStatus === "failed"
            ? "✗ Failed"
            : chipStatus === "crashed"
              ? "✗ Crashed"
              : chipStatus === "timeout"
                ? "✗ Timeout"
                : chipStatus === "running"
                  ? "Running…"
                  : chipStatus === "queued"
                    ? "Queued"
                    : chipStatus === "unavailable"
                      ? "Not Installed"
                      : "Ready";

    const row = document.createElement("div");
    row.className = `slice-slicer-row${s.installed ? "" : " disabled"}`;
    row.innerHTML = `
      <label class="slice-slicer-label">
        <input type="checkbox" data-slicer-id="${s.id}" ${s.installed && sliceCheckSelected.has(s.id) ? "checked" : ""} ${!s.installed || sliceCheckBusy ? "disabled" : ""} />
        <div>
          <div>${escapeHtmlSlice(s.name)}</div>
          <div class="slice-slicer-ver">${escapeHtmlSlice(s.installed ? (s.version || "CLI detected") : "Not found")}</div>
        </div>
      </label>
      <span class="slice-chip ${chipStatus}">${chipLabel}</span>
    `;
    const cb = row.querySelector("input") as HTMLInputElement;
    cb.onchange = () => {
      if (cb.checked) sliceCheckSelected.add(s.id);
      else sliceCheckSelected.delete(s.id);
    };
    elSliceCheckSlicers.appendChild(row);
  }
}

function renderSliceCheckReport(report: UiSlicerCheckReport): void {
  lastSliceCheckReport = report;
  if (report.reportDir) sliceCheckReportDir = report.reportDir;
  elSliceCheckReportPath.textContent = report.latestMdPath || report.reportMdPath || report.reportDir || "—";
  renderSliceCheckSlicerList(report);

  const cards: string[] = [];

  // Overall verdict card
  const overallChip =
    report.overallStatus === "passed"
      ? `<span class="slice-chip passed">✓ Passed</span>`
      : report.overallStatus === "warn"
        ? `<span class="slice-chip warn">⚠ ${report.warnCount} Warning(s)</span>`
        : report.overallStatus === "running"
          ? `<span class="slice-chip running">${escapeHtmlSlice(report.stage)}</span>`
          : `<span class="slice-chip failed">✗ ${report.errorCount} Error(s), ${report.warnCount} Warn(s)</span>`;

  cards.push(`
    <div class="slice-card">
      <div class="slice-card-head">
        <span class="slice-card-title">Overall Verdict — ${escapeHtmlSlice(report.bed.profileName)} (${report.bed.widthMm}×${report.bed.depthMm}×${report.bed.heightMm} mm)</span>
        ${overallChip}
      </div>
      <div style="font-size:11px;color:#94a3b8;">${escapeHtmlSlice(report.summaryText)}</div>
    </div>
  `);

  // Geometry Preflight card
  if (report.preflight) {
    const pf = report.preflight;
    const pfFindingsHtml =
      pf.findings.length === 0
        ? `<div style="font-size:11px;color:#4ade80;">✓ Fits bed, grounded on Z=0, watertight manifold.</div>`
        : pf.findings
            .map(
              (f) => `<div class="slice-finding ${f.severity}">
                <span class="slice-finding-code">${escapeHtmlSlice(f.code)}</span>${escapeHtmlSlice(f.message)}
                ${f.hint ? `<span class="slice-finding-hint">Hint: ${escapeHtmlSlice(f.hint)}</span>` : ""}
              </div>`
            )
            .join("");

    cards.push(`
      <div class="slice-card">
        <div class="slice-card-head">
          <span class="slice-card-title">Geometry Preflight</span>
          <span class="slice-chip ${pf.findings.some((f) => f.severity === "error") ? "failed" : pf.findings.length ? "warn" : "passed"}">${pf.manifold ? "Manifold ✓" : "Non-Manifold"}</span>
        </div>
        <div class="slice-stats-row">
          <span class="slice-stat-pill">Size: ${pf.sizeMm[0].toFixed(1)} × ${pf.sizeMm[1].toFixed(1)} × ${pf.sizeMm[2].toFixed(1)} mm</span>
          <span class="slice-stat-pill">Z: ${pf.minZ.toFixed(2)}..${pf.maxZ.toFixed(2)} mm</span>
          <span class="slice-stat-pill">${pf.triangles.toLocaleString()} tris</span>
          <span class="slice-stat-pill">${pf.volumeCm3.toFixed(2)} cm³</span>
        </div>
        ${pfFindingsHtml}
      </div>
    `);
  }

  // Per-slicer cards
  for (const s of report.slicers) {
    const pills: string[] = [];
    if (s.durationMs > 0) pills.push(`<span class="slice-stat-pill">Run: ${(s.durationMs / 1000).toFixed(1)}s</span>`);
    if (s.stats?.estimatedTimeText) pills.push(`<span class="slice-stat-pill">⏱ ${escapeHtmlSlice(s.stats.estimatedTimeText)}</span>`);
    if (s.stats?.filamentGrams) pills.push(`<span class="slice-stat-pill">🧵 ${s.stats.filamentGrams}g</span>`);
    else if (s.stats?.filamentMeters) pills.push(`<span class="slice-stat-pill">🧵 ${s.stats.filamentMeters}m</span>`);
    if (s.stats?.layerCount) pills.push(`<span class="slice-stat-pill">Layers: ${s.stats.layerCount}</span>`);
    if (typeof s.stats?.openEdges === "number") pills.push(`<span class="slice-stat-pill">Open edges: ${s.stats.openEdges}</span>`);
    if (typeof s.stats?.overhangTimeSec === "number" && s.stats.overhangTimeSec > 0) {
      pills.push(`<span class="slice-stat-pill">Overhang: ${s.stats.overhangTimeSec}s</span>`);
    }

    const findingsHtml =
      s.status === "running" || s.status === "queued"
        ? `<div style="font-size:11px;color:#60a5fa;">Running headless slice…</div>`
        : s.findings.length === 0
          ? `<div style="font-size:11px;color:#4ade80;">✓ Sliced cleanly with 0 errors and 0 warnings.</div>`
          : s.findings
              .map(
                (f) => `<div class="slice-finding ${f.severity}">
                  <span class="slice-finding-code">${escapeHtmlSlice(f.code)}</span>${escapeHtmlSlice(f.message)}
                  ${f.hint ? `<span class="slice-finding-hint">Hint: ${escapeHtmlSlice(f.hint)}</span>` : ""}
                </div>`
              )
              .join("");

    cards.push(`
      <div class="slice-card">
        <div class="slice-card-head">
          <span class="slice-card-title">${escapeHtmlSlice(s.name)}</span>
          <span class="slice-chip ${s.status}">${escapeHtmlSlice(s.status)}</span>
        </div>
        ${pills.length ? `<div class="slice-stats-row">${pills.join("")}</div>` : ""}
        ${findingsHtml}
      </div>
    `);
  }

  elSliceCheckResults.innerHTML = cards.join("");
  elBtnSliceSendChat.style.display = report.status === "done" ? "inline-flex" : "none";
}

function stopSliceCheckPolling(): void {
  if (sliceCheckPollTimer !== null) {
    clearInterval(sliceCheckPollTimer);
    sliceCheckPollTimer = null;
  }
}

async function openSliceCheckModal(): Promise<void> {
  if (!currentModel?.filePath) {
    showToast("Load a .scad model first before running Slice Check.", 3000);
    return;
  }
  elSliceCheckSrcBadge.textContent = currentModel.fileName || "model.scad";
  populateSliceCheckPrinters();
  elSliceCheckBackdrop.classList.add("open");
  elSliceCheckStatus.textContent = "Detecting installed slicers…";

  try {
    const res = await callBackend("app_slicer_list", {});
    const sc = res.structuredContent as { slicers?: UiSlicerInfo[]; reportDir?: string } | undefined;
    if (sc?.slicers) {
      sliceCheckInstalled = sc.slicers;
      sliceCheckSelected = new Set(sc.slicers.filter((s) => s.installed).map((s) => s.id));
    }
    if (sc?.reportDir) {
      sliceCheckReportDir = sc.reportDir;
      if (!lastSliceCheckReport) elSliceCheckReportPath.textContent = sc.reportDir;
    }
    renderSliceCheckSlicerList(lastSliceCheckReport);
    const installedCount = sliceCheckInstalled.filter((s) => s.installed).length;
    elSliceCheckStatus.textContent =
      installedCount > 0
        ? `${installedCount} slicer CLI(s) ready. Click Run Slice Check to start.`
        : "No supported slicer CLIs found (Bambu Studio, OrcaSlicer, PrusaSlicer).";
  } catch (err) {
    elSliceCheckStatus.textContent = `Discovery error: ${String(err)}`;
  }
}

function closeSliceCheckModal(): void {
  stopSliceCheckPolling();
  elSliceCheckBackdrop.classList.remove("open");
}

async function runSliceCheck(): Promise<void> {
  if (sliceCheckBusy || !currentModel?.filePath) return;
  const chosen = [...sliceCheckSelected].filter((id) =>
    sliceCheckInstalled.some((s) => s.id === id && s.installed)
  );
  if (chosen.length === 0) {
    showToast("Select at least one installed slicer.", 3000);
    return;
  }

  sliceCheckBusy = true;
  elBtnSliceRun.disabled = true;
  elBtnSliceRun.textContent = "⏳ Slicing…";
  elSliceCheckStatus.textContent = "Exporting STL and launching headless slicers…";

  try {
    const res = await callBackend("app_slicer_check", {
      filePath: currentModel.filePath,
      overrides: elSliceCheckApplyOverrides.checked ? activeOverrides : {},
      slicers: chosen,
      printerProfile: elSliceCheckPrinter.value || elExportPrinterProfile.value || "auto",
      nozzleDiameter: elExportNozzleSize?.value || "0.4",
      filamentType: elExportFilamentType?.value || "PLA",
      layerHeightMm: Number.parseFloat(elSliceCheckLayer.value) || 0.2,
      timeoutSec: Number.parseInt(elSliceCheckTimeout.value, 10) || 120,
    });
    const report = res.structuredContent as UiSlicerCheckReport | undefined;
    if (!report?.runId) {
      throw new Error(res.error || "Failed to start slice check.");
    }
    renderSliceCheckReport(report);

    stopSliceCheckPolling();
    sliceCheckPollTimer = setInterval(async () => {
      try {
        const pollRes = await callBackend("app_slicer_check_status", { runId: report.runId });
        const cur = pollRes.structuredContent as UiSlicerCheckReport | undefined;
        if (!cur) return;
        renderSliceCheckReport(cur);
        elSliceCheckStatus.textContent = cur.status === "done" ? cur.summaryText : cur.stage;
        if (cur.status === "done") {
          stopSliceCheckPolling();
          sliceCheckBusy = false;
          elBtnSliceRun.disabled = false;
          elBtnSliceRun.textContent = "🧪 Re-run Slice Check";
        }
      } catch {
        // retry on next tick
      }
    }, 650);
  } catch (err) {
    sliceCheckBusy = false;
    elBtnSliceRun.disabled = false;
    elBtnSliceRun.textContent = "🧪 Run Slice Check";
    elSliceCheckStatus.textContent = `Slice Check error: ${String(err)}`;
  }
}

elBtnSliceCheck.onclick = () => void openSliceCheckModal();
elBtnSliceCheckClose.onclick = () => closeSliceCheckModal();
elBtnSliceCancel.onclick = () => closeSliceCheckModal();
elSliceCheckBackdrop.onclick = (ev) => {
  if (ev.target === elSliceCheckBackdrop) closeSliceCheckModal();
};
elBtnSliceRun.onclick = () => void runSliceCheck();

elBtnSliceOpenFolder.onclick = async () => {
  const dir = lastSliceCheckReport?.reportDir || sliceCheckReportDir;
  if (!dir) return;
  await callBackend("app_open_folder", { folderPath: dir });
};

elBtnSliceCopyPath.onclick = async () => {
  const target = lastSliceCheckReport?.latestMdPath || lastSliceCheckReport?.reportMdPath || sliceCheckReportDir;
  if (!target) return;
  try {
    await navigator.clipboard.writeText(target);
    showToast("Copied report path to clipboard!", 2500);
  } catch {
    showToast(target, 4000);
  }
};

elBtnSliceSendChat.onclick = async () => {
  if (!lastSliceCheckReport) return;
  const r = lastSliceCheckReport;
  const msg = `Slicer dry-run report for ${r.modelName}: ${r.summaryText}\nPlease read the full report at ${r.latestMdPath || r.reportMdPath} and fix any errors or warnings in the .scad file.`;
  if (elBtnSendChat.style.display !== "none") {
    await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: msg }],
    });
    showToast("Sent Slice Check summary to chat!", 2500);
  } else {
    try {
      await navigator.clipboard.writeText(msg);
      showToast("Copied agent prompt + report path to clipboard!", 3000);
    } catch {
      showToast(r.latestMdPath || r.summaryText, 4000);
    }
  }
};

// ===== MCP App Bridge Initialization =====
const app = new App({ name: "OpenSCAD 3D Live Preview", version: "1.0.0" }, {});

function syncHostContext(ctx: ReturnType<App["getHostContext"]>): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    applyThemeToScene(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

app.ontoolinput = () => {
  setBusy(true);
};

app.ontoolresult = (result) => {
  setBusy(false);
  hasReceivedInitialResult = true;
  if (result.structuredContent) {
    const sc = result.structuredContent as ToolPayload;
    void applyPayload(sc, {
      focusModel: true,
      fromAgent: sc.agentMeta?.active !== false,
    });
  }
};

app.ontoolcancelled = () => {
  setBusy(false);
};

app.onhostcontextchanged = (ctx) => {
  syncHostContext(ctx);
};

async function init(): Promise<void> {
  loadLayoutPrefs();
  initDockResizers();
  for (const target of ["params", "console", "code", "playback"] as DockTarget[]) {
    setPanelDock(target, dockPanels[target].side);
    setPanelOpen(target, dockPanels[target].open);
  }
  setCodeWrap(codeWrap);
  resizeRenderer();
  applyThemeToScene();

  if (window.sidecar || isHttpStandalone) {
    // Running inside Antigravity Sidecar pane or standalone HTTP window
    startWatcher();

    if (isHttpStandalone) {
      // Keep popout presence active even if Live Watch is paused, and clear immediately on close
      window.setInterval(() => {
        void window.fetch("/__heartbeat", { method: "POST" }).catch(() => {});
      }, 3000);
      const notifyPopoutClosed = () => {
        try {
          navigator.sendBeacon("/__popout_closed");
        } catch {
          // ignore
        }
      };
      window.addEventListener("pagehide", notifyPopoutClosed);
      window.addEventListener("beforeunload", notifyPopoutClosed);
    }

    let wsDir: string | undefined;
    try {
      const uris = (await window.sidecar?.getWorkspaceUris?.()) ?? [];
      if (uris.length > 0) wsDir = fileUriToWinPath(uris[0]);
    } catch {
      // ignore
    }

    const res = await callBackend("app_get_state", {
      ...(wsDir ? { workspaceDir: wsDir } : {}),
    });
    if (res.structuredContent) {
      const sc = res.structuredContent as ToolPayload;
      const isFreshAgent = Boolean(
        sc.agentMeta?.active && Date.now() - sc.agentMeta.timestamp < 45_000
      );
      await applyPayload(sc, { focusModel: true, fromAgent: isFreshAgent });
    }

    window.sidecar?.onWorkspaceChange?.(async (uris) => {
      const nextWs = uris.length > 0 ? fileUriToWinPath(uris[0]) : undefined;
      if (nextWs && nextWs !== currentWorkspace) {
        const nextRes = await callBackend("app_get_state", { workspaceDir: nextWs });
        if (nextRes.structuredContent) {
          await applyPayload(nextRes.structuredContent as ToolPayload, { focusModel: true });
        }
      }
    });
    return;
  }

  // Running inside MCP App iframe
  await app.connect();
  syncHostContext(app.getHostContext());

  const caps = app.getHostCapabilities();
  if (caps?.message) {
    elBtnSendChat.style.display = "inline-flex";
  }

  startWatcher();

  // If opened from side-pane reload or without a pending toolresult, pull latest state
  window.setTimeout(async () => {
    if (!hasReceivedInitialResult && !currentModel) {
      try {
        const res = await callBackend("app_get_state", {});
        if (res.structuredContent && !hasReceivedInitialResult) {
          const sc = res.structuredContent as ToolPayload;
          const isFreshAgent = Boolean(
            sc.agentMeta?.active && Date.now() - sc.agentMeta.timestamp < 45_000
          );
          await applyPayload(sc, { focusModel: true, fromAgent: isFreshAgent });
        }
      } catch {
        // ignore if cancelled
      }
    }
  }, 180);
}

void init();
