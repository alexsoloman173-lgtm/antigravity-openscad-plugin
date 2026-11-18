import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { fileURLToPath } from "node:url";
import { createViewerHandlers } from "./web_handlers.js";
import {
  AgentStreamMeta,
  CAMERA_PRESETS,
  CompileResult,
  ScadFileEntry,
  compileToStl,
  exportModelFile,
  findOpenScad,
  getCachedStl,
  listScadFiles,
  pickSaveFileDialog,
  readScadSource,
  renderPng,
  saveParamsToScad,
} from "./openscad.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PREVIEW_URI = "ui://openscad/preview.html";

function parseCliArg(prefix: string): string | undefined {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

const DATA_DIR =
  parseCliArg("--data_dir=") ??
  process.env.OPENSCAD_DATA_DIR ??
  path.join(os.tmpdir(), "antigravity-openscad-mcp");

const VIEWER_HTML_PATH =
  parseCliArg("--viewer_html=") ??
  process.env.OPENSCAD_VIEWER_HTML ??
  path.join(__dirname, "preview.html");

interface PersistedState {
  lastFilePath?: string;
  lastWorkspaceDir?: string;
  lastOverrides?: Record<string, unknown>;
  openTabs?: string[];
  mcpUpdateSeq?: number;
  lastAgentMeta?: AgentStreamMeta;
  recentAgentSteps?: AgentStreamMeta[];
  stepCounter?: number;
}

const STATE_FILE = path.join(DATA_DIR, "state.json");
let latestModel: CompileResult | null = null;
let clientRootPaths: string[] = [];

async function loadState(): Promise<PersistedState> {
  try {
    const raw = await fs.readFile(STATE_FILE, "utf-8");
    return JSON.parse(raw) as PersistedState;
  } catch {
    return {};
  }
}

async function saveState(patch: PersistedState): Promise<void> {
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const prev = await loadState();
    const tmp = `${STATE_FILE}.${process.pid}.tmp`;
    await fs.writeFile(
      tmp,
      JSON.stringify({ ...prev, ...patch }, null, 2),
      "utf-8"
    );
    await fs.rename(tmp, STATE_FILE);
  } catch {
    // non-fatal
  }
}

function isPathInside(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function dirExists(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isFile();
  } catch {
    return false;
  }
}

function fileUriToPath(uri: string): string | null {
  if (!uri.startsWith("file://")) return null;
  try {
    let decoded = decodeURIComponent(new URL(uri).pathname);
    if (process.platform === "win32" && /^\/[A-Za-z]:/.test(decoded)) {
      decoded = decoded.slice(1);
    }
    return path.normalize(decoded);
  } catch {
    return null;
  }
}

async function resolveWorkspaceDir(explicit?: string): Promise<string> {
  if (explicit && (await dirExists(explicit))) {
    return path.resolve(explicit);
  }
  if (clientRootPaths.length > 0 && (await dirExists(clientRootPaths[0]))) {
    return clientRootPaths[0];
  }
  const st = await loadState();
  if (st.lastWorkspaceDir && (await dirExists(st.lastWorkspaceDir))) {
    return st.lastWorkspaceDir;
  }
  const cwd = process.cwd();
  const pluginDir = path.resolve(__dirname, "..");
  if (
    cwd &&
    !cwd.toLowerCase().startsWith(pluginDir.toLowerCase()) &&
    !cwd.toLowerCase().includes("\\system32")
  ) {
    const scads = await listScadFiles(cwd);
    if (scads.length > 0) return cwd;
  }
  const candidates = [
    path.join(os.homedir(), "OneDrive", "Documents", "OpenSCAD"),
    path.join(os.homedir(), "Documents", "OpenSCAD"),
  ];
  for (const c of candidates) {
    if (await dirExists(c)) return c;
  }
  return cwd || os.homedir();
}

function summarizeCompileResult(res: CompileResult): string {
  const lines: string[] = [];
  if (res.success && res.stats) {
    const s = res.stats;
    const cgalCount = res.cgalPolyhedrons ?? 0;
    const cgalSuffix = cgalCount > 0 ? ` | CGAL fallbacks: ${cgalCount}` : "";
    lines.push(
      `Compiled ${res.fileName} (${res.backendUsed}, OpenSCAD ${res.openscadVersion}) in ${res.compileTimeMs}ms${cgalSuffix}.`
    );
    lines.push(
      `Size: ${s.bbox.size[0]} × ${s.bbox.size[1]} × ${s.bbox.size[2]} mm | Volume: ${s.volumeCm3} cm³ | Facets: ${s.facets}`
    );
    lines.push(
      `Bounds: X[${s.bbox.min[0]}, ${s.bbox.max[0]}], Y[${s.bbox.min[1]}, ${s.bbox.max[1]}], Z[${s.bbox.min[2]}, ${s.bbox.max[2]}]`
    );
    if (s.watertight === true) {
      lines.push("Mesh check: Watertight manifold.");
    } else if (s.watertight === false) {
      lines.push(
        `Mesh check: Non-manifold (${s.boundaryEdges} boundary edges, ${s.nonManifoldEdges} non-manifold edges).`
      );
    }
    if (s.invertedNormals) {
      lines.push("Warning: Signed volume is negative (possible inverted normals).");
    }
    if (cgalCount > 25) {
      lines.push(
        `Perf tip: ${cgalCount} CGAL polyhedron evaluations detected (caused by 3D hull() or minkowski()); prefer 2D hull() + linear_extrude() or fast_tiered_rbox().`
      );
    }
  } else if (res.emptyGeometry) {
    lines.push(`Compiled ${res.fileName}, but top-level geometry is empty.`);
  } else {
    lines.push(`Failed to compile ${res.fileName} (${res.compileTimeMs}ms).`);
  }
  if (res.errors.length > 0) {
    lines.push(`Errors:\n${res.errors.join("\n")}`);
  }
  if (res.warnings.length > 0) {
    lines.push(`Warnings:\n${res.warnings.slice(0, 10).join("\n")}`);
  }
  if (res.echos.length > 0) {
    lines.push(`Echoes:\n${res.echos.slice(0, 15).join("\n")}`);
  }
  return lines.join("\n");
}

function toUiPayload(
  res: CompileResult | null,
  availableFiles: ScadFileEntry[],
  workspaceDir: string,
  cameraPreset?: string,
  agentMeta?: AgentStreamMeta
): Record<string, unknown> {
  return {
    model: res,
    availableFiles,
    workspaceDir,
    ...(cameraPreset ? { cameraPreset } : {}),
    ...(agentMeta ? { agentMeta } : {}),
  };
}

async function compileAndTrack(opts: {
  filePath?: string;
  scadCode?: string;
  workspaceDir?: string;
  overrides?: Record<string, unknown>;
  cameraPreset?: string;
  stepSummary?: string;
  stepIndex?: number;
  totalSteps?: number;
  focusBox?: {
    center: [number, number, number];
    size: [number, number, number];
  };
  agentStreaming?: boolean;
  fromMcp?: boolean;
  skipSaveState?: boolean;
}): Promise<{
  result: CompileResult | null;
  availableFiles: ScadFileEntry[];
  workspaceDir: string;
  agentMeta?: AgentStreamMeta;
}> {
  let wsDir = await resolveWorkspaceDir(opts.workspaceDir);
  let targetPath = opts.filePath;

  if (targetPath && !path.isAbsolute(targetPath)) {
    targetPath = path.resolve(wsDir, targetPath);
  }
  // Keep root wsDir intact when targetPath lives in a nested subfolder of wsDir
  if (targetPath && opts.workspaceDir === undefined && !isPathInside(wsDir, targetPath)) {
    const parent = path.dirname(targetPath);
    if (await dirExists(parent)) {
      wsDir = parent;
    }
  }

  let availableFiles = await listScadFiles(wsDir);

  if (!targetPath && opts.scadCode === undefined) {
    const st = await loadState();
    if (st.lastFilePath && (await fileExists(st.lastFilePath))) {
      targetPath = st.lastFilePath;
    } else if (availableFiles.length > 0) {
      targetPath = availableFiles[0].fullPath;
    }
  }

  if (!targetPath && opts.scadCode === undefined) {
    return { result: null, availableFiles, workspaceDir: wsDir };
  }

  const result = await compileToStl({
    filePath: targetPath,
    scadCode: opts.scadCode,
    workspaceDir: wsDir,
    dataDir: DATA_DIR,
    overrides: opts.overrides,
  });

  latestModel = result;
  let agentMeta: AgentStreamMeta | undefined;

  if (opts.fromMcp) {
    const prevSt = await loadState();
    const seq = Math.max(Date.now(), (prevSt.mcpUpdateSeq ?? 0) + 1);
    const nextStep = (prevSt.stepCounter ?? 0) + 1;
    agentMeta = {
      seq,
      timestamp: seq,
      stepSummary: opts.stepSummary,
      stepIndex: opts.stepIndex ?? nextStep,
      totalSteps: opts.totalSteps,
      focusBox: opts.focusBox,
      cameraPreset: opts.cameraPreset,
      active: opts.agentStreaming !== false,
    };

    const prevSteps = prevSt.recentAgentSteps ?? [];
    const recentAgentSteps = [...prevSteps.slice(-14), agentMeta];

    let nextOpenTabs: string[] | undefined;
    if (opts.scadCode === undefined && targetPath) {
      const prevTabs = prevSt.openTabs ?? [];
      nextOpenTabs = prevTabs.some((p) => p.toLowerCase() === result.filePath.toLowerCase())
        ? prevTabs
        : [...prevTabs, result.filePath];
    }

    await saveState({
      lastFilePath: result.filePath,
      lastWorkspaceDir: wsDir,
      lastOverrides: opts.overrides ?? {},
      ...(nextOpenTabs ? { openTabs: nextOpenTabs } : {}),
      mcpUpdateSeq: seq,
      lastAgentMeta: agentMeta,
      recentAgentSteps,
      stepCounter: nextStep,
    });
  } else if (!opts.skipSaveState && opts.scadCode === undefined && targetPath) {
    await saveState({
      lastFilePath: result.filePath,
      lastWorkspaceDir: wsDir,
      lastOverrides: opts.overrides ?? {},
    });
  } else if (!opts.skipSaveState) {
    await saveState({
      lastWorkspaceDir: wsDir,
    });
  }

  if (
    targetPath &&
    !availableFiles.some((f) => f.fullPath.toLowerCase() === result.filePath.toLowerCase())
  ) {
    availableFiles = await listScadFiles(wsDir);
  }

  return { result, availableFiles, workspaceDir: wsDir, agentMeta };
}

const server = new McpServer(
  {
    name: "openscad-mcp",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

server.server.oninitialized = async () => {
  try {
    const caps = server.server.getClientCapabilities();
    if (caps?.roots) {
      const rootsRes = await server.server.listRoots();
      const paths = (rootsRes.roots ?? [])
        .map((r) => fileUriToPath(r.uri))
        .filter((p): p is string => Boolean(p));
      if (paths.length > 0) {
        clientRootPaths = paths;
      }
    }
  } catch {
    // roots optional
  }
};

// 1. Register the self-contained 3D Viewer HTML resource
registerAppResource(
  server,
  "OpenSCAD 3D Live Preview",
  PREVIEW_URI,
  {
    description:
      "Interactive Three.js 3D viewport with Customizer controls, Z-section slice, live file watching, and STL/3MF export.",
  },
  async () => {
    const html = await fs.readFile(VIEWER_HTML_PATH, "utf-8");
    return {
      contents: [
        {
          uri: PREVIEW_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  }
);

// 2. Primary model + UI entrypoint tool
registerAppTool(
  server,
  "openscad_preview",
  {
    title: "OpenSCAD 3D Preview",
    description:
      "Compile an OpenSCAD (.scad) file or inline SCAD code and open/update the interactive 3D live preview right inside Antigravity. Also reports exact bounding box, volume, watertight check, echoes, and compile diagnostics. All arguments are optional.",
    inputSchema: {
      filePath: z
        .string()
        .optional()
        .describe("Path to a .scad file (absolute or relative to workspaceDir)."),
      scadCode: z
        .string()
        .optional()
        .describe("Optional inline OpenSCAD code to preview without saving to a workspace file."),
      workspaceDir: z
        .string()
        .optional()
        .describe("Workspace directory containing .scad files and optional libraries/."),
      overrides: z
        .record(z.unknown())
        .optional()
        .describe("Optional OpenSCAD -D parameter overrides as { name: value }."),
      cameraPreset: z
        .enum(["iso", "top", "bottom", "front", "back", "left", "right"])
        .optional()
        .describe("Initial camera angle in the 3D viewer."),
      stepSummary: z
        .string()
        .optional()
        .describe("Short 1-line summary of what this step is changing for the live playback HUD."),
      stepIndex: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Optional step number in a multi-step build."),
      totalSteps: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Optional total steps in a multi-step build."),
      focusBox: z
        .object({
          center: z.tuple([z.number(), z.number(), z.number()]),
          size: z.tuple([z.number(), z.number(), z.number()]),
        })
        .optional()
        .describe("Optional 3D bounding box {center:[x,y,z], size:[dx,dy,dz]} in mm to focus the camera on."),
      agentStreaming: z
        .boolean()
        .optional()
        .describe("Whether to engage Agent Live Playback lockdown mode (default true)."),
    },
    _meta: {
      ui: {
        resourceUri: PREVIEW_URI,
        visibility: ["model", "app"],
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "OpenSCAD 3D" },
          { type: "global", title: "OpenSCAD 3D" },
        ],
      },
    },
  },
  async (args) => {
    const { result, availableFiles, workspaceDir, agentMeta } = await compileAndTrack({
      filePath: args.filePath,
      scadCode: args.scadCode,
      workspaceDir: args.workspaceDir,
      overrides: args.overrides,
      cameraPreset: args.cameraPreset,
      stepSummary: args.stepSummary,
      stepIndex: args.stepIndex,
      totalSteps: args.totalSteps,
      focusBox: args.focusBox,
      agentStreaming: args.agentStreaming,
      fromMcp: true,
    });

    const summary = result
      ? summarizeCompileResult(result)
      : `No .scad files found in ${workspaceDir}. Create a .scad file or pass filePath / scadCode to preview.`;

    return {
      content: [{ type: "text", text: summary }],
      structuredContent: toUiPayload(
        result,
        availableFiles,
        workspaceDir,
        args.cameraPreset,
        agentMeta
      ),
      isError: result ? !result.success && result.errors.length > 0 : false,
    };
  }
);

// 3. Multi-angle PNG render tool for agent visual QA (read_file on PNGs)
server.registerTool(
  "openscad_render_views",
  {
    title: "Render OpenSCAD PNG Views",
    description:
      "Render PNG preview images of a .scad file from one or more camera angles (iso, top, front, right, back, left, bottom) using the OpenSCAD CLI so the agent can visually inspect them with read_file.",
    inputSchema: {
      filePath: z.string().describe("Path to the .scad file."),
      outputDir: z
        .string()
        .optional()
        .describe("Directory to write PNGs (defaults to a .previews subfolder or temp dir)."),
      views: z
        .array(z.enum(["iso", "top", "bottom", "front", "back", "left", "right"]))
        .optional()
        .describe("Camera presets to render (defaults to ['iso', 'top', 'front', 'right'])."),
      size: z.string().optional().describe("Image size W,H (default '800,600')."),
      previewMode: z
        .boolean()
        .optional()
        .describe("Use fast --preview instead of full --render."),
      overrides: z.record(z.unknown()).optional(),
    },
  },
  async (args) => {
    const wsDir = await resolveWorkspaceDir(path.dirname(args.filePath));
    const absScad = path.resolve(wsDir, args.filePath);
    const stem = path.basename(absScad, path.extname(absScad));
    const outDir = args.outputDir
      ? path.resolve(wsDir, args.outputDir)
      : path.join(DATA_DIR, "renders", stem);
    const views = args.views ?? ["iso", "top", "front", "right"];

    const rendered: Array<{
      view: string;
      path: string;
      bytes: number;
      compileTimeMs: number;
      errors: string[];
      warnings: string[];
    }> = [];

    for (const view of views) {
      const outPng = path.join(outDir, `${stem}_${view}.png`);
      const res = await renderPng({
        filePath: absScad,
        outputPng: outPng,
        workspaceDir: wsDir,
        preset: view,
        size: args.size ?? "800,600",
        previewMode: args.previewMode,
        overrides: args.overrides,
      });
      rendered.push({
        view,
        path: res.outputPng,
        bytes: res.bytes,
        compileTimeMs: res.compileTimeMs,
        errors: res.errors,
        warnings: res.warnings,
      });
    }

    const lines = rendered.map(
      (r) =>
        `- ${r.view}: ${r.path} (${r.bytes} bytes, ${r.compileTimeMs}ms)${
          r.errors.length ? ` ERRORS: ${r.errors.join("; ")}` : ""
        }`
    );

    return {
      content: [
        {
          type: "text",
          text: `Rendered ${rendered.length} view(s) for ${path.basename(absScad)}:\n${lines.join(
            "\n"
          )}\nInspect these PNG files with read_file to visually verify geometry.`,
        },
      ],
      structuredContent: { rendered },
    };
  }
);

// 4. Headless validate & inspect dimensions/watertightness
server.registerTool(
  "openscad_validate",
  {
    title: "Validate OpenSCAD Geometry",
    description:
      "Compile a .scad file or snippet headlessly to check syntax, warnings, echoes, exact bounding box dimensions (mm), volume, facet count, and watertight manifold status.",
    inputSchema: {
      filePath: z.string().optional(),
      scadCode: z.string().optional(),
      workspaceDir: z.string().optional(),
      overrides: z.record(z.unknown()).optional(),
    },
  },
  async (args) => {
    const wsDir = await resolveWorkspaceDir(
      args.workspaceDir ?? (args.filePath ? path.dirname(args.filePath) : undefined)
    );
    const res = await compileToStl({
      filePath: args.filePath,
      scadCode: args.scadCode,
      workspaceDir: wsDir,
      dataDir: DATA_DIR,
      overrides: args.overrides,
      includeSource: false,
    });
    return {
      content: [{ type: "text", text: summarizeCompileResult(res) }],
      structuredContent: { validation: res },
      isError: !res.success && res.errors.length > 0,
    };
  }
);

// 5. Export STL / 3MF
server.registerTool(
  "openscad_export",
  {
    title: "Export OpenSCAD STL / 3MF",
    description:
      "Export a .scad file to binary STL or 3MF (with optional -D parameter overrides and lazy-union on supported OpenSCAD builds).",
    inputSchema: {
      filePath: z.string(),
      outputPath: z.string().optional(),
      format: z.enum(["stl", "asciistl", "3mf"]).optional(),
      lazyUnion: z.boolean().optional(),
      overrides: z.record(z.unknown()).optional(),
    },
  },
  async (args) => {
    const wsDir = await resolveWorkspaceDir(path.dirname(args.filePath));
    const res = await exportModelFile({
      filePath: args.filePath,
      outputPath: args.outputPath,
      format: args.format ?? "stl",
      workspaceDir: wsDir,
      lazyUnion: args.lazyUnion,
      overrides: args.overrides,
    });
    const ok = res.bytes > 0 && res.errors.length === 0;
    const summary = ok
      ? `Exported ${res.format.toUpperCase()} -> ${res.outputPath} (${res.bytes} bytes in ${res.compileTimeMs}ms)${
          res.stats
            ? `\nSize: ${res.stats.bbox.size.join(" × ")} mm | Facets: ${res.stats.facets} | Watertight: ${res.stats.watertight}`
            : ""
        }`
      : `Export failed for ${args.filePath}:\n${res.errors.join("\n") || res.rawLog}`;
    return {
      content: [{ type: "text", text: summary }],
      structuredContent: res,
      isError: !ok,
    };
  }
);

// 6. List workspace .scad files & OpenSCAD environment info
server.registerTool(
  "openscad_list_files",
  {
    title: "List OpenSCAD Files & Info",
    description:
      "List .scad files in the workspace and report the installed OpenSCAD binary version and capabilities (Manifold, lazy-union).",
    inputSchema: {
      workspaceDir: z.string().optional(),
    },
  },
  async (args) => {
    const info = await findOpenScad();
    const wsDir = await resolveWorkspaceDir(args.workspaceDir);
    const files = await listScadFiles(wsDir);
    const lines = [
      `OpenSCAD: ${info.version} (${info.binPath})`,
      `Capabilities: Manifold=${info.supportsManifold}, LazyUnion=${info.supportsLazyUnion}`,
      `Workspace: ${wsDir}`,
      `Files (${files.length}):`,
      ...files.slice(0, 40).map((f) => `- ${f.relativePath}`),
    ];
    return {
      content: [{ type: "text", text: lines.join("\n") }],
      structuredContent: { info, workspaceDir: wsDir, files },
    };
  }
);

// ===== APP-ONLY TOOLS (visibility: ["app"]) =====

registerAppTool(
  server,
  "app_get_state",
  {
    title: "Get Viewer State",
    description: "App-only: restore latest model and workspace file list.",
    inputSchema: {
      workspaceDir: z.string().optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    const st = await loadState();
    const validTabs: string[] = [];
    for (const tp of st.openTabs ?? []) {
      if (typeof tp === "string" && (await fileExists(tp))) validTabs.push(tp);
    }
    if (latestModel && (!st.lastFilePath || st.lastFilePath.toLowerCase() === latestModel.filePath.toLowerCase())) {
      const wsDir = args.workspaceDir ?? latestModel.workspaceDir;
      const availableFiles = await listScadFiles(wsDir);
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: {
          ...toUiPayload(
            latestModel,
            availableFiles,
            wsDir,
            st.lastAgentMeta?.cameraPreset,
            st.lastAgentMeta
          ),
          openTabs: validTabs,
          mcpUpdateSeq: st.mcpUpdateSeq ?? 0,
        },
      };
    }
    const { result, availableFiles, workspaceDir } = await compileAndTrack({
      workspaceDir: args.workspaceDir,
      overrides: st.lastOverrides,
    });
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: {
        ...toUiPayload(
          result,
          availableFiles,
          workspaceDir,
          st.lastAgentMeta?.cameraPreset,
          st.lastAgentMeta
        ),
        openTabs: validTabs,
        mcpUpdateSeq: st.mcpUpdateSeq ?? 0,
      },
    };
  }
);

registerAppTool(
  server,
  "app_get_mesh",
  {
    title: "Get Binary STL Mesh",
    description: "App-only: fetch compiled binary STL chunks for a modelId.",
    inputSchema: {
      modelId: z.string(),
      offset: z.number().int().min(0).optional(),
      length: z.number().int().min(1).optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    const entry = getCachedStl(args.modelId);
    if (!entry) {
      return {
        content: [{ type: "text", text: "Model cache expired; recompile required." }],
        structuredContent: { missing: true },
        isError: true,
      };
    }
    const buf = entry.buffer;
    const offset = args.offset ?? 0;
    const maxChunk = 2 * 1024 * 1024; // 2 MB raw -> ~2.67 MB base64 per call
    const len = Math.min(args.length ?? maxChunk, buf.length - offset);
    const slice = buf.subarray(offset, offset + len);
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: {
        modelId: args.modelId,
        totalBytes: buf.length,
        offset,
        chunkBytes: len,
        hasMore: offset + len < buf.length,
        base64: slice.toString("base64"),
      },
    };
  }
);

registerAppTool(
  server,
  "app_compile",
  {
    title: "Compile Model for Viewer",
    description: "App-only: compile selected file with optional parameter overrides.",
    inputSchema: {
      filePath: z.string().optional(),
      workspaceDir: z.string().optional(),
      overrides: z.record(z.unknown()).optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    const { result, availableFiles, workspaceDir } = await compileAndTrack({
      filePath: args.filePath,
      workspaceDir: args.workspaceDir,
      overrides: args.overrides,
    });
    return {
      content: [{ type: "text", text: result ? summarizeCompileResult(result) : "No model" }],
      structuredContent: toUiPayload(result, availableFiles, workspaceDir),
    };
  }
);

const knownWsFilesServer = new Map<string, { paths: Set<string>; initMs: number; lastScanMs: number }>();

async function detectNewlyCreatedScadFile(wsDir: string): Promise<ScadFileEntry | null> {
  const key = path.resolve(wsDir).toLowerCase();
  let tracker = knownWsFilesServer.get(key);
  const now = Date.now();
  if (!tracker) {
    const initial = await listScadFiles(wsDir);
    knownWsFilesServer.set(key, {
      paths: new Set(initial.map((f) => f.fullPath.toLowerCase())),
      initMs: now,
      lastScanMs: now,
    });
    return null;
  }
  if (now - tracker.lastScanMs < 1100) return null;
  tracker.lastScanMs = now;
  const current = await listScadFiles(wsDir);
  let newestCreated: ScadFileEntry | null = null;
  for (const f of current) {
    const norm = f.fullPath.toLowerCase();
    if (!tracker.paths.has(norm)) {
      tracker.paths.add(norm);
      if (f.name !== "scratch_preview.scad" && f.mtimeMs >= tracker.initMs - 2000) {
        if (!newestCreated || f.mtimeMs > newestCreated.mtimeMs) {
          newestCreated = f;
        }
      }
    }
  }
  return newestCreated;
}

registerAppTool(
  server,
  "app_poll_watch",
  {
    title: "Poll Active File Changes",
    description: "App-only: check if open .scad files changed on disk and recompile active file if needed.",
    inputSchema: {
      filePath: z.string(),
      lastMtimeMs: z.number(),
      workspaceDir: z.string().optional(),
      overrides: z.record(z.unknown()).optional(),
      tabs: z
        .array(
          z.object({
            filePath: z.string(),
            lastMtimeMs: z.number(),
          })
        )
        .optional(),
      watchedIncludes: z.array(z.string()).optional(),
      lastIncludeMaxMs: z.number().optional(),
      lastMcpSeq: z.number().optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    const persisted = await loadState();
    const mcpSeq = persisted.mcpUpdateSeq ?? 0;

    if (
      args.lastMcpSeq !== undefined &&
      mcpSeq !== args.lastMcpSeq &&
      persisted.lastFilePath &&
      (await fileExists(persisted.lastFilePath))
    ) {
      const { result, availableFiles, workspaceDir } = await compileAndTrack({
        filePath: persisted.lastFilePath,
        workspaceDir: args.workspaceDir ?? persisted.lastWorkspaceDir,
        overrides: persisted.lastOverrides ?? {},
        skipSaveState: true,
      });
      return {
        content: [{ type: "text", text: "mcp_switched" }],
        structuredContent: {
          changed: true,
          mcpSwitched: true,
          mcpUpdateSeq: mcpSeq,
          ...toUiPayload(
            result,
            availableFiles,
            workspaceDir,
            persisted.lastAgentMeta?.cameraPreset,
            persisted.lastAgentMeta
          ),
        },
      };
    }

    const scanWs = await resolveWorkspaceDir(args.workspaceDir);
    const newlyCreated = await detectNewlyCreatedScadFile(scanWs);
    if (newlyCreated) {
      const { result, availableFiles, workspaceDir } = await compileAndTrack({
        filePath: newlyCreated.fullPath,
        workspaceDir: scanWs,
        overrides: {},
      });
      const autoMeta: AgentStreamMeta = {
        seq: Date.now(),
        timestamp: Date.now(),
        stepSummary: `Opened newly created ${newlyCreated.name}`,
        active: true,
      };
      return {
        content: [{ type: "text", text: "new_file_created" }],
        structuredContent: {
          changed: true,
          mcpSwitched: true,
          mcpUpdateSeq: mcpSeq,
          ...toUiPayload(result, availableFiles, workspaceDir, undefined, autoMeta),
        },
      };
    }

    const stalePaths: string[] = [];
    for (const t of args.tabs ?? []) {
      if (args.filePath && t.filePath.toLowerCase() === args.filePath.toLowerCase()) continue;
      try {
        const stOther = await fs.stat(t.filePath);
        if (Math.abs(stOther.mtimeMs - t.lastMtimeMs) >= 1) {
          stalePaths.push(t.filePath);
        }
      } catch {
        // ignore missing file
      }
    }

    if (!args.filePath) {
      return {
        content: [{ type: "text", text: "unchanged" }],
        structuredContent: { changed: false, stalePaths, mcpUpdateSeq: mcpSeq },
      };
    }

    try {
      const st = await fs.stat(args.filePath);
      let curIncMax = 0;
      for (const incPath of args.watchedIncludes ?? []) {
        try {
          const stInc = await fs.stat(incPath);
          if (stInc.mtimeMs > curIncMax) curIncMax = stInc.mtimeMs;
        } catch {
          // ignore missing include
        }
      }
      const prevIncMax = args.lastIncludeMaxMs ?? 0;
      const rootChanged = Math.abs(st.mtimeMs - args.lastMtimeMs) >= 1;
      const incChanged = curIncMax > 0 && Math.abs(curIncMax - prevIncMax) >= 1 && prevIncMax > 0;

      if (!rootChanged && !incChanged) {
        return {
          content: [{ type: "text", text: "unchanged" }],
          structuredContent: {
            changed: false,
            stalePaths,
            mcpUpdateSeq: mcpSeq,
            ...(curIncMax > 0 ? { maxIncludeMtimeMs: curIncMax } : {}),
          },
        };
      }
      const { result, availableFiles, workspaceDir } = await compileAndTrack({
        filePath: args.filePath,
        workspaceDir: args.workspaceDir,
        overrides: args.overrides,
      });
      return {
        content: [{ type: "text", text: "changed" }],
        structuredContent: {
          changed: true,
          stalePaths,
          mcpUpdateSeq: mcpSeq,
          ...(curIncMax > 0 ? { maxIncludeMtimeMs: curIncMax } : {}),
          ...toUiPayload(result, availableFiles, workspaceDir),
        },
      };
    } catch {
      return {
        content: [{ type: "text", text: "missing" }],
        structuredContent: { changed: false, stalePaths, mcpUpdateSeq: mcpSeq },
      };
    }
  }
);

registerAppTool(
  server,
  "app_export",
  {
    title: "Export Model from Viewer",
    description: "App-only: export STL or 3MF file.",
    inputSchema: {
      filePath: z.string(),
      format: z.enum(["stl", "3mf"]),
      overrides: z.record(z.unknown()).optional(),
      outputPath: z.string().optional(),
      returnBytes: z.boolean().optional(),
      pickSavePath: z.boolean().optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    const wsDir = path.dirname(args.filePath);
    let targetOut = args.outputPath?.trim() || undefined;
    if (args.pickSavePath && !targetOut) {
      const stem = path.basename(args.filePath, path.extname(args.filePath));
      const chosen = await pickSaveFileDialog(wsDir, `${stem}.${args.format}`, args.format);
      if (!chosen) {
        return {
          content: [{ type: "text", text: "cancelled" }],
          structuredContent: { cancelled: true },
        };
      }
      targetOut = chosen;
    }
    if (args.returnBytes && !targetOut) {
      targetOut = path.join(DATA_DIR, `tmp_export_${Date.now()}.${args.format}`);
    }
    const res = await exportModelFile({
      filePath: args.filePath,
      outputPath: targetOut,
      format: args.format,
      workspaceDir: wsDir,
      lazyUnion: args.format === "3mf",
      overrides: args.overrides,
    });
    if (args.returnBytes && res.bytes > 0 && res.errors.length === 0) {
      const raw = await fs.readFile(res.outputPath);
      await fs.unlink(res.outputPath).catch(() => {});
      return {
        content: [{ type: "text", text: res.outputPath }],
        structuredContent: {
          ...res,
          base64: raw.toString("base64"),
        },
      };
    }
    return {
      content: [{ type: "text", text: res.outputPath }],
      structuredContent: res,
      isError: res.bytes === 0 || res.errors.length > 0,
    };
  }
);

registerAppTool(
  server,
  "app_save_params",
  {
    title: "Save Customizer Parameters",
    description: "App-only: write Customizer parameter values back to the .scad file.",
    inputSchema: {
      filePath: z.string(),
      overrides: z.record(z.unknown()),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    const res = await saveParamsToScad(args.filePath, args.overrides);
    return {
      content: [{ type: "text", text: `Updated: ${res.updatedKeys.join(", ")}` }],
      structuredContent: res,
    };
  }
);

registerAppTool(
  server,
  "app_get_source",
  {
    title: "Read OpenSCAD Source",
    description: "App-only: read a local workspace .scad file for the read-only source viewer.",
    inputSchema: {
      filePath: z.string(),
      workspaceDir: z.string().optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    const wsDir = await resolveWorkspaceDir(args.workspaceDir);
    const res = await readScadSource(args.filePath, wsDir);
    return {
      content: [{ type: "text", text: res.fileName }],
      structuredContent: res,
    };
  }
);

registerAppTool(
  server,
  "app_sync_tabs",
  {
    title: "Sync Open Preview Tabs",
    description: "App-only: persist open model tabs and active file path.",
    inputSchema: {
      openTabs: z.array(z.string()),
      activeFilePath: z.string().optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    await saveState({
      openTabs: args.openTabs,
      ...(args.activeFilePath ? { lastFilePath: args.activeFilePath } : {}),
    });
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: { ok: true },
    };
  }
);

const viewerHandlers = createViewerHandlers({
  dataDir: DATA_DIR,
  previewHtmlPath: VIEWER_HTML_PATH,
});

registerAppTool(
  server,
  "app_open_standalone",
  {
    title: "Open Standalone Window",
    description: "App-only: launch the standalone Three.js viewer window.",
    inputSchema: {
      workspaceDir: z.string().optional(),
      filePath: z.string().optional(),
      openFiles: z.array(z.string()).optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    const res = (await viewerHandlers.handleApi("app_open_standalone", args)) as {
      structuredContent?: Record<string, unknown>;
    };
    return {
      content: [{ type: "text", text: String(res.structuredContent?.url ?? "ok") }],
      structuredContent: res.structuredContent ?? { ok: true },
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("openscad-mcp fatal:", err);
  process.exit(1);
});
