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
  workspaceDir?: string;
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

const elTabsList = document.getElementById("tabs-list") as HTMLDivElement;
const elBtnNewTab = document.getElementById("btn-new-tab") as HTMLButtonElement;
const elNewTabMenu = document.getElementById("new-tab-menu") as HTMLDivElement;
const elFileSelect = document.getElementById("file-select") as HTMLSelectElement;
const elBtnLive = document.getElementById("btn-live") as HTMLButtonElement;
const elBtnRefresh = document.getElementById("btn-refresh") as HTMLButtonElement;
const elBtnPopout = document.getElementById("btn-popout") as HTMLButtonElement;
const elCanvasHost = document.getElementById("canvas-host") as HTMLDivElement;
const elViewportProgress = document.getElementById("viewport-progress") as HTMLDivElement;
const elStatusOverlay = document.getElementById("status-overlay") as HTMLDivElement;
const elEmptyState = document.getElementById("empty-state") as HTMLDivElement;

const elBtnEdges = document.getElementById("btn-edges") as HTMLButtonElement;
const elBtnWire = document.getElementById("btn-wire") as HTMLButtonElement;
const elBtnPlate = document.getElementById("btn-plate") as HTMLButtonElement;
const elBtnSection = document.getElementById("btn-section") as HTMLButtonElement;
const elSectionBar = document.getElementById("section-bar") as HTMLDivElement;
const elSectionSlider = document.getElementById("section-slider") as HTMLInputElement;
const elSectionVal = document.getElementById("section-val") as HTMLSpanElement;

const elMSize = document.getElementById("m-size") as HTMLElement;
const elMVol = document.getElementById("m-vol") as HTMLElement;
const elMFacets = document.getElementById("m-facets") as HTMLElement;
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
const elCodeFileSelect = document.getElementById("code-file-select") as HTMLSelectElement;
const elCodeFilename = document.getElementById("code-filename") as HTMLSpanElement;
const elCodeMeta = document.getElementById("code-meta") as HTMLSpanElement;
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

const elBtnExportStl = document.getElementById("btn-export-stl") as HTMLButtonElement;
const elBtnExport3mf = document.getElementById("btn-export-3mf") as HTMLButtonElement;
const elBtnSendChat = document.getElementById("btn-send-chat") as HTMLButtonElement;

// ===== State =====
const tabs: PreviewTab[] = [];
let tabSeq = 0;
let activeTabId = "";
let lastMcpSeq = 0;
const MAX_CLIENT_GEOMS = 16;
const clientGeometryCache = new Map<string, CachedGeometry>();

let currentModel: CompileResult | null = null;
let currentFiles: ScadFileEntry[] = [];
let currentWorkspace = "";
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

// ===== Agent Live Playback State =====
let agentStreamActive = false;
let agentLockdown = false;
let userManualUnlock = false;
let lastHandledAgentSeq = 0;
let suppressDiskAgentUntil = 0;
let localStepCounter = 0;
let streamTimer: number | null = null;
const MAX_STEP_HISTORY = 16;
const stepHistory: AgentStepSnapshot[] = [];
let activeHistoryIdx = -1;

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
function renderFileList(): void {
  const prev = getActiveTab()?.filePath ?? currentModel?.filePath ?? "";
  elFileSelect.innerHTML = "";

  if (!prev && currentFiles.length > 0) {
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Open .scad file…";
    placeholder.selected = true;
    elFileSelect.appendChild(placeholder);
  }

  let matched = false;
  if (currentModel && currentModel.fileName === "scratch_preview.scad") {
    const opt = document.createElement("option");
    opt.value = currentModel.filePath;
    opt.textContent = "(Inline SCAD Preview)";
    opt.selected = true;
    matched = true;
    elFileSelect.appendChild(opt);
  }

  for (const f of currentFiles) {
    const opt = document.createElement("option");
    opt.value = f.fullPath;
    opt.textContent = f.relativePath;
    if (prev && f.fullPath.toLowerCase() === prev.toLowerCase()) {
      opt.selected = true;
      matched = true;
    }
    elFileSelect.appendChild(opt);
  }

  if (prev && !matched) {
    const opt = document.createElement("option");
    opt.value = prev;
    opt.textContent = prev.split(/[\\/]/).pop() ?? prev;
    opt.selected = true;
    elFileSelect.prepend(opt);
  }

  if (elFileSelect.options.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No .scad files found";
    elFileSelect.appendChild(opt);
  }
}

function renderMetrics(): void {
  if (!currentModel) {
    elMSize.textContent = "—";
    elMVol.textContent = "—";
    elMFacets.textContent = "—";
    elMManifold.style.display = "none";
    elMTime.textContent = "";
    return;
  }

  const s = currentModel.stats;
  if (s) {
    elMSize.textContent = `${s.bbox.size[0]}×${s.bbox.size[1]}×${s.bbox.size[2]} mm`;
    elMVol.textContent = `${s.volumeCm3} cm³`;
    elMFacets.textContent = s.facets.toLocaleString();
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
    elMFacets.textContent = "0";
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

function renderCodeBody(preserveScroll: boolean): void {
  const prevTop = preserveScroll ? elCodeScroll.scrollTop : 0;
  const prevLeft = preserveScroll ? elCodeScroll.scrollLeft : 0;
  elCodeContent.innerHTML = "";
  codeMatches = [];

  if (!currentModel) {
    elCodeCount.textContent = "0";
    elCodeFilename.textContent = "";
    elCodeMeta.textContent = "";
    elCodeContent.innerHTML = `<div style="padding:12px;color:var(--color-text-secondary,#9ca3af);">No .scad file loaded.</div>`;
    updateActiveFindMark(false);
    return;
  }

  if (!viewedCodeText) {
    elCodeCount.textContent = "—";
    elCodeFilename.textContent = viewedCodeFileName || currentModel.fileName;
    elCodeMeta.textContent = "";
    elCodeContent.innerHTML = `<div style="padding:12px;color:var(--color-text-secondary,#9ca3af);">Source unavailable in this session — recompile or reopen standalone viewer to load code.</div>`;
    updateActiveFindMark(false);
    return;
  }

  const activeTab = getActiveTab();
  const isEntryFile =
    viewedCodeFilePath.toLowerCase() === currentModel.filePath.toLowerCase();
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
    currentModel.sourceCode !== undefined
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
  if (!currentModel) {
    viewedCodeFilePath = "";
    viewedCodeFileName = "";
    viewedCodeText = "";
    renderCodeFileOptions();
    renderCodeBody(false);
    return;
  }

  const isEntry = targetPath.toLowerCase() === currentModel.filePath.toLowerCase();
  if (isEntry) {
    viewedCodeFilePath = currentModel.filePath;
    viewedCodeFileName = currentModel.fileName;
    if (currentModel.sourceCode !== undefined) {
      viewedCodeText = currentModel.sourceCode;
      renderCodeFileOptions();
      renderCodeBody(preserveScroll);
      return;
    }
  }

  const cacheKey = targetPath.toLowerCase();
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
      filePath: targetPath,
      workspaceDir: currentWorkspace || currentModel.workspaceDir,
    });
    const sc = res.structuredContent as
      | { filePath?: string; fileName?: string; sourceCode?: string }
      | undefined;
    if (!res.isError && sc?.sourceCode !== undefined) {
      const entry = {
        filePath: sc.filePath ?? targetPath,
        fileName: sc.fileName ?? targetPath.split(/[\\/]/).pop() ?? targetPath,
        sourceCode: sc.sourceCode,
      };
      externalSourceCache.set(cacheKey, entry);
      viewedCodeFilePath = entry.filePath;
      viewedCodeFileName = entry.fileName;
      viewedCodeText = entry.sourceCode;
    } else {
      viewedCodeFilePath = targetPath;
      viewedCodeText = "";
    }
  } catch {
    viewedCodeFilePath = targetPath;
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
    const isActive = t.id === activeTabId;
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

function renderPlaybackHud(snapshot: AgentStepSnapshot): void {
  elAgentStepBadge.textContent = snapshot.totalSteps
    ? `STEP ${snapshot.stepNumber}/${snapshot.totalSteps}`
    : `STEP ${snapshot.stepNumber}`;
  elPlaybackCount.textContent = String(stepHistory.length);

  elPlaybackStepsList.innerHTML = "";
  if (stepHistory.length === 0) {
    const empty = document.createElement("div");
    empty.className = "playback-empty";
    empty.textContent = "Agent build steps will stream here live.";
    elPlaybackStepsList.appendChild(empty);
    return;
  }

  let activeCard: HTMLButtonElement | null = null;

  stepHistory.forEach((entry, idx) => {
    const isActive = idx === activeHistoryIdx;
    const card = document.createElement("button");
    card.type = "button";
    card.className = isActive ? "playback-step-card active" : "playback-step-card";
    card.onclick = () => void replayStepSnapshot(idx);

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

async function replayStepSnapshot(idx: number): Promise<void> {
  const snap = stepHistory[idx];
  if (!snap) return;
  activeHistoryIdx = idx;
  setAgentLockdownState(true, true);

  let tab = tabs.find((t) => t.filePath.toLowerCase() === snap.filePath.toLowerCase());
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
    idx > 0 ? clientGeometryCache.get(stepHistory[idx - 1].model.modelId)?.geom : undefined;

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

  renderPlaybackHud(snap);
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
  if (payload.workspaceDir) currentWorkspace = payload.workspaceDir;
  if (typeof payload.mcpUpdateSeq === "number") {
    lastMcpSeq = payload.mcpUpdateSeq;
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
      if (!isDuplicateSeq) {
        lastHandledAgentSeq = seq;
        localStepCounter = payload.agentMeta?.stepIndex ?? localStepCounter + 1;
        const snap: AgentStepSnapshot = {
          stepNumber: localStepCounter,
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
        stepHistory.push(snap);
        if (stepHistory.length > MAX_STEP_HISTORY) {
          stepHistory.shift();
        }
        activeHistoryIdx = stepHistory.length - 1;
        renderPlaybackHud(snap);
        streamStepText(summaryText);
      } else if (activeHistoryIdx >= 0 && stepHistory[activeHistoryIdx]) {
        renderPlaybackHud(stepHistory[activeHistoryIdx]);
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
    const snap = stepHistory[activeHistoryIdx];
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

elFileSelect.onchange = () => {
  const nextPath = elFileSelect.value;
  if (!nextPath) return;
  void openOrFocusFile(nextPath);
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

elBtnCodeFind.onclick = () => toggleCodeFind(!codeFindOpen);
elBtnCodeWrap.onclick = () => setCodeWrap(!codeWrap);
elBtnCodeCopy.onclick = () => void copyCodeText();
elBtnFindPrev.onclick = () => stepCodeMatch(-1);
elBtnFindNext.onclick = () => stepCodeMatch(1);
elBtnFindClose.onclick = () => toggleCodeFind(false);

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

async function runExport(format: "stl" | "3mf"): Promise<void> {
  if (!currentModel || isBusy) return;
  setBusy(true);
  try {
    const res = await callBackend("app_export", {
      filePath: currentModel.filePath,
      format,
      overrides: activeOverrides,
      pickSavePath: true,
    });
    const sc = res.structuredContent as
      | { outputPath?: string; bytes?: number; cancelled?: boolean; errors?: string[] }
      | undefined;
    if (sc?.cancelled) return;
    if (!res.isError && sc?.outputPath && (sc.bytes ?? 0) > 0) {
      showToast(`Exported ${format.toUpperCase()} -> ${sc.outputPath}`, 4000);
    } else {
      const msg = sc?.errors?.[0] ? `: ${sc.errors[0]}` : "";
      showToast(`Export ${format.toUpperCase()} failed${msg}`, 5000);
    }
  } catch (err: unknown) {
    showToast(
      `Export ${format.toUpperCase()} error: ${err instanceof Error ? err.message : String(err)}`,
      5000
    );
  } finally {
    setBusy(false);
  }
}

elBtnExportStl.onclick = () => void runExport("stl");
elBtnExport3mf.onclick = () => void runExport("3mf");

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
