import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import * as crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { extractPartsFrom3mf, repack3mfMultiColorAssembly, type SlicerTarget } from "./threemf.js";

const execFileAsync = promisify(execFile);
const __openscadModDir = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT_DIR = path.resolve(__openscadModDir, "..", "..");

export interface OpenScadInfo {
  binPath: string;
  version: string;
  supportsManifold: boolean;
  supportsLazyUnion: boolean;
}

export interface CustomizerParam {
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

export interface MeshStats {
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

export interface ScadFileEntry {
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

export interface LibraryFolderEntry {
  path: string;
  name: string;
  parent: string;
  depth: number;
  directCount: number;
  totalCount: number;
}

export interface IncludedFileEntry {
  label: string;
  fullPath: string;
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

export interface CompileResult {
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

export interface CameraPreset {
  name: string;
  camera: string;
}

export const CAMERA_PRESETS: Record<string, string> = {
  iso: "0,0,0,55,0,35,0",
  top: "0,0,0,0,0,0,0",
  bottom: "0,0,0,180,0,0,0",
  front: "0,0,0,90,0,0,0",
  back: "0,0,0,90,0,180,0",
  left: "0,0,0,90,0,270,0",
  right: "0,0,0,90,0,90,0",
};

let cachedOpenScadInfo: OpenScadInfo | null = null;
const stlCache = new Map<string, { buffer: Buffer; result: CompileResult }>();
const MAX_CACHE_ENTRIES = 24;

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function findOpenScad(): Promise<OpenScadInfo> {
  if (cachedOpenScadInfo && (await fileExists(cachedOpenScadInfo.binPath))) {
    return cachedOpenScadInfo;
  }

  const localAppData = process.env.LOCALAPPDATA ?? "";
  const programFiles = process.env["ProgramFiles"] ?? "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";

  const candidates = [
    process.env.OPENSCAD_BIN,
    // Prefer development snapshot installs if present alongside 2021.01
    path.join(programFiles, "OpenSCAD (Nightly)", "openscad.com"),
    path.join(localAppData, "Programs", "OpenSCAD (Nightly)", "openscad.com"),
    path.join(localAppData, "Programs", "OpenSCAD", "openscad.com"),
    path.join(programFiles, "OpenSCAD", "openscad.com"),
    path.join(programFiles, "OpenSCAD", "openscad.exe"),
    path.join(programFilesX86, "OpenSCAD", "openscad.com"),
    path.join(programFilesX86, "OpenSCAD", "openscad.exe"),
    "/Applications/OpenSCAD-Nightly.app/Contents/MacOS/OpenSCAD",
    "/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD",
    "openscad-nightly",
    "openscad.com",
    "openscad",
  ].filter((v): v is string => Boolean(v));

  let resolvedBin: string | null = null;
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (await fileExists(candidate)) {
        resolvedBin = candidate;
        break;
      }
    } else {
      try {
        await execFileAsync(candidate, ["--version"], { timeout: 5000 });
        resolvedBin = candidate;
        break;
      } catch {
        // try next candidate
      }
    }
  }

  if (!resolvedBin) {
    throw new Error(
      "OpenSCAD CLI not found. Install OpenSCAD or set OPENSCAD_BIN to openscad.com / openscad."
    );
  }

  let version = "unknown";
  try {
    const vRes = await execFileAsync(resolvedBin, ["--version"], { timeout: 5000 });
    const text = `${vRes.stdout}\n${vRes.stderr}`.trim();
    const m = text.match(/OpenSCAD version\s+([^\s]+)/i);
    version = m ? m[1] : text || "unknown";
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string };
    const text = `${e.stdout ?? ""}\n${e.stderr ?? ""}`;
    const m = text.match(/OpenSCAD version\s+([^\s]+)/i);
    if (m) version = m[1];
  }

  let helpText = "";
  try {
    const hRes = await execFileAsync(resolvedBin, ["--help"], { timeout: 5000 });
    helpText = `${hRes.stdout}\n${hRes.stderr}`;
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string };
    helpText = `${e.stdout ?? ""}\n${e.stderr ?? ""}`;
  }

  cachedOpenScadInfo = {
    binPath: resolvedBin,
    version,
    supportsManifold: /--backend\b/i.test(helpText) && /manifold/i.test(helpText),
    supportsLazyUnion: /lazy-union/i.test(helpText),
  };
  return cachedOpenScadInfo;
}

const LIBRARY_SKIP_DIRS = new Set([
  "libraries",
  "backups",
  "node_modules",
  ".git",
  ".previews",
  ".agents",
  "dist",
  "build",
  "antigravity-openscad-plugin",
]);

const KNOWN_HELPER_NAMES = new Set([
  "angles.scad",
  "base.scad",
  "cutouts.scad",
  "generic-helpers.scad",
  "grid.scad",
  "grid_element.scad",
  "gridfinity-rebuilt-holes.scad",
  "gridfinity-rebuilt-utility.scad",
  "list.scad",
  "shapes.scad",
  "standard.scad",
  "tab.scad",
  "threads.scad",
  "wall.scad",
  "fast_prims.scad",
]);

async function readHeadText(filePath: string, maxBytes = 16384): Promise<string> {
  let fh: fs.FileHandle | null = null;
  try {
    fh = await fs.open(filePath, "r");
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString("utf-8");
  } catch {
    return "";
  } finally {
    await fh?.close().catch(() => {});
  }
}

function classifyScadMetadata(
  fileName: string,
  relPath: string,
  fullPath: string,
  headText: string
): Pick<
  ScadFileEntry,
  "folder" | "topCategory" | "smartCategory" | "isHelperModule" | "tags" | "paramCount" | "thumbKey"
> {
  const dirPart = path.dirname(relPath).replace(/\\/g, "/");
  const folder = dirPart === "." ? "" : dirPart;
  const topCategory = folder ? folder.split("/")[0] : "Uncategorized";
  const lowerName = fileName.toLowerCase();

  // Count top-level variables before first module/function
  let paramCount = 0;
  let hasCustomizerTabs = false;
  const lines = headText.split(/\r?\n/);
  for (const line of lines) {
    if (/^\s*(module|function)\s+/.test(line)) break;
    if (/\/\*\s*\[[^\]]+\]\s*\*\//.test(line)) hasCustomizerTabs = true;
    if (/^\s*[A-Za-z_][A-Za-z0-9_]*\s*=\s*[^;]+;/.test(line)) {
      paramCount += 1;
    }
  }

  const hasModules = /\b(module|function)\s+[A-Za-z_]/m.test(headText);
  const hasTopLevelPrimitives =
    /(?:^|\n)\s*(cube|cylinder|sphere|polyhedron|linear_extrude|rotate_extrude|import|surface|polygon|circle|square|text|union|difference|intersection|translate|rotate|scale|mirror|color|fast_rbox|fast_tiered_rbox)\s*\(/m.test(
      headText
    );
  const isHelperByName =
    KNOWN_HELPER_NAMES.has(lowerName) ||
    /(_core|_helpers?|utility|common)\.scad$/i.test(lowerName);
  const isHelperModule =
    isHelperByName || (hasModules && !hasCustomizerTabs && !hasTopLevelPrimitives);

  const hay = `${fileName} ${folder}`;
  let smartCategory = "General & Household";
  if (/slaughterscape|dungeon|basalt|grass.*tile|blank.*tile/i.test(hay)) {
    smartCategory = "Slaughterscape & Terrain";
  } else if (/ironsworn|impacts\s+surface|meters\s+surface|legacy\s+tray|time\s+tracker/i.test(hay)) {
    smartCategory = "Ironsworn & RPG Trackers";
  } else if (/dice\s*tray|rolling\s*tray|\bd10\b|\bd20\b|emblem.*tray|eric.*tray/i.test(hay)) {
    smartCategory = "Dice & Rolling Trays";
  } else if (isHelperModule) {
    smartCategory = "Shared Modules & Helpers";
  } else if (/gridfinity|baseplate|rebuilt|\bbin\.scad/i.test(hay) || /gridfinity/i.test(headText)) {
    smartCategory = "Gridfinity & Modular";
  } else if (/box|latch|cassette|bento|insert_box|container|case/i.test(hay)) {
    smartCategory = "Boxes & Enclosures";
  } else if (/bleacher|miniature|display|stand|holder|pen\s*tray/i.test(hay)) {
    smartCategory = "Miniatures & Display";
  }

  const tags: string[] = [];
  if (/BOSL2/i.test(headText)) tags.push("BOSL2");
  if (/gridfinity/i.test(headText) || /gridfinity/i.test(hay)) tags.push("Gridfinity");
  if (paramCount > 0 && !isHelperModule) tags.push("Parameterized");
  if (isHelperModule) tags.push("Module");

  const thumbKey = crypto
    .createHash("sha1")
    .update(path.resolve(fullPath).toLowerCase())
    .digest("hex")
    .slice(0, 16);

  return {
    folder,
    topCategory,
    smartCategory,
    isHelperModule,
    tags,
    paramCount,
    thumbKey,
  };
}

export async function buildOpenScadEnv(workspaceDir?: string): Promise<NodeJS.ProcessEnv> {
  const libPaths: string[] = [];
  if (workspaceDir) {
    const wsResolved = path.resolve(workspaceDir);
    const wsLibs = path.join(wsResolved, "libraries");
    if (await fileExists(wsLibs)) libPaths.push(wsLibs);
    if (!libPaths.includes(wsResolved)) libPaths.push(wsResolved);
    try {
      const entries = await fs.readdir(wsResolved, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith(".") || LIBRARY_SKIP_DIRS.has(e.name.toLowerCase())) {
          continue;
        }
        const sub = path.join(wsResolved, e.name);
        if (!libPaths.includes(sub)) libPaths.push(sub);
      }
    } catch {
      // ignore
    }
  }
  const userDocsLibs = [
    path.join(os.homedir(), "OneDrive", "Documents", "OpenSCAD", "libraries"),
    path.join(os.homedir(), "Documents", "OpenSCAD", "libraries"),
    path.join(os.homedir(), ".local", "share", "OpenSCAD", "libraries"),
  ];
  for (const p of userDocsLibs) {
    if ((await fileExists(p)) && !libPaths.includes(p)) {
      libPaths.push(p);
    }
  }
  if (process.env.OPENSCADPATH) {
    for (const p of process.env.OPENSCADPATH.split(path.delimiter)) {
      if (p && !libPaths.includes(p)) libPaths.push(p);
    }
  }
  return {
    ...process.env,
    ...(libPaths.length > 0 ? { OPENSCADPATH: libPaths.join(path.delimiter) } : {}),
  };
}

export async function listScadFiles(workspaceDir: string): Promise<ScadFileEntry[]> {
  const results: ScadFileEntry[] = [];
  const wsResolved = path.resolve(workspaceDir);

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 6) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!LIBRARY_SKIP_DIRS.has(entry.name.toLowerCase())) {
          await walk(full, depth + 1);
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".scad")) {
        try {
          const st = await fs.stat(full);
          const relPath = path.relative(wsResolved, full).replace(/\\/g, "/");
          const head = await readHeadText(full);
          const meta = classifyScadMetadata(entry.name, relPath, full, head);
          results.push({
            name: entry.name,
            relativePath: relPath,
            fullPath: full,
            mtimeMs: st.mtimeMs,
            size: st.size,
            ...meta,
          });
        } catch {
          // ignore unreadable file
        }
      }
    }
  }

  await walk(wsResolved, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

export function parseOpenScadOutput(raw: string): {
  errors: string[];
  warnings: string[];
  echos: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  const echos: string[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(ERROR:|Parser error:)/i.test(line)) {
      errors.push(line);
    } else if (/^WARNING:/i.test(line)) {
      warnings.push(line);
    } else if (/^ECHO:/i.test(line)) {
      echos.push(line);
    }
  }
  return { errors, warnings, echos };
}

function stripQuotes(s: string): string {
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    return s.slice(1, -1);
  }
  return s;
}

export function parseCustomizerParams(source: string): CustomizerParam[] {
  const params: CustomizerParam[] = [];
  const lines = source.split(/\r?\n/);
  let currentGroup = "Parameters";
  let pendingComment = "";

  for (const line of lines) {
    const trimmed = line.trim();

    // Stop once modules/functions/code blocks begin
    if (
      /^(module|function)\s+[A-Za-z_]\w*\s*\(/.test(trimmed) ||
      /^(union|difference|intersection|hull|minkowski|translate|rotate|scale|mirror|linear_extrude|rotate_extrude|cube|sphere|cylinder|polyhedron|cuboid|cyl|diff|attachable)\s*\(/.test(
        trimmed
      ) ||
      trimmed.startsWith("{")
    ) {
      break;
    }

    const tabMatch = trimmed.match(/^\/\*\s*\[([^\]]+)\]\s*\*\/\s*$/);
    if (tabMatch) {
      currentGroup = tabMatch[1].trim();
      pendingComment = "";
      continue;
    }

    if (!trimmed) {
      pendingComment = "";
      continue;
    }

    if (trimmed.startsWith("//")) {
      const text = trimmed.slice(2).trim();
      if (text && !/^[-=]{3,}/.test(text)) {
        pendingComment = pendingComment ? `${pendingComment} ${text}` : text;
      }
      continue;
    }

    // Match simple literal variable assignment: name = literal; // optional annotation
    const assignMatch = trimmed.match(
      /^([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([^;]+);\s*(?:\/\/\s*(.*))?$/
    );
    if (!assignMatch) {
      pendingComment = "";
      continue;
    }

    const [, name, rawExpr, inlineCommentRaw] = assignMatch;
    const rawValue = rawExpr.trim();
    const inlineComment = (inlineCommentRaw ?? "").trim();

    // Skip Hidden tab or $-variables or expressions referencing other symbols
    if (currentGroup.toLowerCase() === "hidden" || name.startsWith("$")) {
      pendingComment = "";
      continue;
    }

    let value: unknown;
    let baseType: CustomizerParam["type"] | null = null;

    if (rawValue === "true" || rawValue === "false") {
      value = rawValue === "true";
      baseType = "boolean";
    } else if (/^-?\d+(?:\.\d+)?$/.test(rawValue)) {
      value = Number(rawValue);
      baseType = "number";
    } else if (/^"(?:[^"\\]|\\.)*"$/.test(rawValue)) {
      value = stripQuotes(rawValue);
      baseType = "string";
    } else if (/^\[(?:\s*-?\d+(?:\.\d+)?\s*,)*\s*-?\d+(?:\.\d+)?\s*\]$/.test(rawValue)) {
      value = JSON.parse(rawValue) as number[];
      baseType = "vector";
    }

    if (!baseType) {
      pendingComment = "";
      continue;
    }

    let description = pendingComment;
    let min: number | undefined;
    let max: number | undefined;
    let step: number | undefined;
    let options: CustomizerParam["options"];
    let finalType: CustomizerParam["type"] = baseType;

    // Parse inline Customizer spec like [min:max], [min:step:max], [a, b, c], [10:Small, 20:Large]
    const specMatch = inlineComment.match(/^\[([^\]]+)\](?:\s*(.*))?$/);
    if (specMatch) {
      const specBody = specMatch[1].trim();
      const trailingDesc = (specMatch[2] ?? "").trim();
      if (trailingDesc) {
        description = description ? `${description} — ${trailingDesc}` : trailingDesc;
      }

      if (specBody.includes(",") || baseType === "string") {
        // Dropdown options
        const parts = specBody.split(",").map((s) => s.trim()).filter(Boolean);
        options = parts.map((p) => {
          const colonIdx = p.indexOf(":");
          if (colonIdx !== -1) {
            const rawVal = stripQuotes(p.slice(0, colonIdx).trim());
            const label = stripQuotes(p.slice(colonIdx + 1).trim());
            return {
              value: baseType === "number" && /^-?\d+(?:\.\d+)?$/.test(rawVal) ? Number(rawVal) : rawVal,
              label,
            };
          }
          const clean = stripQuotes(p);
          return {
            value: baseType === "number" && /^-?\d+(?:\.\d+)?$/.test(clean) ? Number(clean) : clean,
            label: clean,
          };
        });
        if (options.length > 0) finalType = "select";
      } else if (specBody.includes(":") && baseType === "number") {
        const nums = specBody.split(":").map((s) => Number(s.trim()));
        if (nums.length === 2 && nums.every((n) => Number.isFinite(n))) {
          [min, max] = nums;
          finalType = "range";
        } else if (nums.length === 3 && nums.every((n) => Number.isFinite(n))) {
          [min, step, max] = nums;
          finalType = "range";
        }
      }
    } else if (inlineComment) {
      description = description ? `${description} — ${inlineComment}` : inlineComment;
    }

    params.push({
      name,
      type: finalType,
      value,
      rawValue,
      min,
      max,
      step,
      options,
      group: currentGroup,
      description,
    });
    pendingComment = "";
  }

  return params;
}

function computeDerivedPrintStats(
  volumeMm3: number,
  surfaceAreaMm2: number,
  bedContactMm2: number,
  overhangMm2: number,
  sizeX: number,
  sizeY: number,
  sizeZ: number
): Pick<
  MeshStats,
  | "surfaceAreaCm2"
  | "bedContactCm2"
  | "overhangPct"
  | "fillRatioPct"
  | "estPlaGrams"
  | "estPetgGrams"
  | "solidPlaGrams"
  | "estFilamentMeters"
> {
  const round1 = (n: number) => Math.round(n * 10) / 10;
  const round2 = (n: number) => Math.round(n * 100) / 100;

  // Shell + 15% infill FDM plastic estimate (0.4 mm nozzle, ~2 walls + 4 top/bottom layers ≈ 0.9 mm effective shell)
  const shellVolMm3 = Math.min(volumeMm3, surfaceAreaMm2 * 0.9);
  const infillVolMm3 = Math.max(0, volumeMm3 - shellVolMm3) * 0.15;
  const plasticVolMm3 = shellVolMm3 + infillVolMm3;
  const plasticVolCm3 = plasticVolMm3 / 1000;

  const estPlaGrams = round1(plasticVolCm3 * 1.24);
  const estPetgGrams = round1(plasticVolCm3 * 1.27);
  const solidPlaGrams = round1((volumeMm3 / 1000) * 1.24);
  // 1.75 mm filament cross-section area = pi * (0.875)^2 = 2.40528 mm^2 -> 2405.28 mm^3 per meter
  const estFilamentMeters = round2(plasticVolMm3 / 2405.28);

  const bboxVolMm3 = Math.max(0, sizeX) * Math.max(0, sizeY) * Math.max(0, sizeZ);
  const fillRatioPct = bboxVolMm3 > 1e-6 ? round1((volumeMm3 / bboxVolMm3) * 100) : 0;
  const overhangPct =
    surfaceAreaMm2 > 1e-6 ? round1((overhangMm2 / surfaceAreaMm2) * 100) : 0;

  return {
    surfaceAreaCm2: round2(surfaceAreaMm2 / 100),
    bedContactCm2: round2(bedContactMm2 / 100),
    overhangPct,
    fillRatioPct,
    estPlaGrams,
    estPetgGrams,
    solidPlaGrams,
    estFilamentMeters,
  };
}

export function analyzeBinaryStl(buffer: Buffer): MeshStats | null {
  if (buffer.length < 84) return null;
  const facets = buffer.readUInt32LE(80);
  if (buffer.length < 84 + facets * 50) return null;

  if (facets === 0) {
    return {
      facets: 0,
      bbox: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] },
      volumeMm3: 0,
      volumeCm3: 0,
      watertight: true,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      invertedNormals: false,
    };
  }

  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  let signedVol6 = 0;
  let surfaceAreaMm2 = 0;
  let bedContactMm2 = 0;
  let overhangMm2 = 0;

  // Quick Z-min scan so bed-contact vs >45 deg overhang classification is exact
  let bedZ = Infinity;
  for (let i = 0; i < facets; i++) {
    const off = 84 + i * 50;
    const z0 = buffer.readFloatLE(off + 20);
    const z1 = buffer.readFloatLE(off + 32);
    const z2 = buffer.readFloatLE(off + 44);
    if (z0 < bedZ) bedZ = z0;
    if (z1 < bedZ) bedZ = z1;
    if (z2 < bedZ) bedZ = z2;
  }
  const bedTol = bedZ + 0.15;

  const checkEdges = facets <= 250_000;
  const directedEdges = checkEdges ? new Map<string, number>() : null;

  const q = (v: number) => Math.round(v * 10000);
  const addEdge = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number
  ) => {
    if (!directedEdges) return;
    const key = `${q(ax)},${q(ay)},${q(az)}->${q(bx)},${q(by)},${q(bz)}`;
    directedEdges.set(key, (directedEdges.get(key) ?? 0) + 1);
  };

  for (let i = 0; i < facets; i++) {
    const off = 84 + i * 50;
    const x0 = buffer.readFloatLE(off + 12);
    const y0 = buffer.readFloatLE(off + 16);
    const z0 = buffer.readFloatLE(off + 20);
    const x1 = buffer.readFloatLE(off + 24);
    const y1 = buffer.readFloatLE(off + 28);
    const z1 = buffer.readFloatLE(off + 32);
    const x2 = buffer.readFloatLE(off + 36);
    const y2 = buffer.readFloatLE(off + 40);
    const z2 = buffer.readFloatLE(off + 44);

    if (x0 < minX) minX = x0;
    if (x1 < minX) minX = x1;
    if (x2 < minX) minX = x2;
    if (y0 < minY) minY = y0;
    if (y1 < minY) minY = y1;
    if (y2 < minY) minY = y2;
    if (z0 < minZ) minZ = z0;
    if (z1 < minZ) minZ = z1;
    if (z2 < minZ) minZ = z2;

    if (x0 > maxX) maxX = x0;
    if (x1 > maxX) maxX = x1;
    if (x2 > maxX) maxX = x2;
    if (y0 > maxY) maxY = y0;
    if (y1 > maxY) maxY = y1;
    if (y2 > maxY) maxY = y2;
    if (z0 > maxZ) maxZ = z0;
    if (z1 > maxZ) maxZ = z1;
    if (z2 > maxZ) maxZ = z2;

    // Signed volume * 6 = v0 . (v1 x v2)
    const cx = y1 * z2 - z1 * y2;
    const cy = z1 * x2 - x1 * z2;
    const cz = x1 * y2 - y1 * x2;
    signedVol6 += x0 * cx + y0 * cy + z0 * cz;

    // Surface area + bed contact + >45° overhang area
    const ux = x1 - x0;
    const uy = y1 - y0;
    const uz = z1 - z0;
    const vx = x2 - x0;
    const vy = y2 - y0;
    const vz = z2 - z0;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-9) {
      const triArea = 0.5 * nLen;
      surfaceAreaMm2 += triArea;
      const nzNorm = nz / nLen;
      if (nzNorm < -0.98 && z0 <= bedTol && z1 <= bedTol && z2 <= bedTol) {
        bedContactMm2 += triArea;
      } else if (nzNorm < -0.7071 && (z0 > bedTol || z1 > bedTol || z2 > bedTol)) {
        overhangMm2 += triArea;
      }
    }

    if (directedEdges) {
      addEdge(x0, y0, z0, x1, y1, z1);
      addEdge(x1, y1, z1, x2, y2, z2);
      addEdge(x2, y2, z2, x0, y0, z0);
    }
  }

  let watertight: boolean | null = null;
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  if (directedEdges) {
    for (const [edge, count] of directedEdges.entries()) {
      if (count > 1) {
        nonManifoldEdges += count - 1;
      }
      const arrow = edge.indexOf("->");
      const rev = `${edge.slice(arrow + 2)}->${edge.slice(0, arrow)}`;
      const revCount = directedEdges.get(rev) ?? 0;
      if (revCount !== count) {
        boundaryEdges += Math.abs(count - revCount);
      }
    }
    watertight = boundaryEdges === 0 && nonManifoldEdges === 0;
  }

  const rawVol = signedVol6 / 6;
  const absVol = Math.abs(rawVol);
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const szX = maxX - minX;
  const szY = maxY - minY;
  const szZ = maxZ - minZ;

  return {
    facets,
    bbox: {
      min: [round2(minX), round2(minY), round2(minZ)],
      max: [round2(maxX), round2(maxY), round2(maxZ)],
      size: [round2(szX), round2(szY), round2(szZ)],
    },
    volumeMm3: round2(absVol),
    volumeCm3: Math.round((absVol / 1000) * 1000) / 1000,
    ...computeDerivedPrintStats(absVol, surfaceAreaMm2, bedContactMm2, overhangMm2, szX, szY, szZ),
    watertight,
    boundaryEdges,
    nonManifoldEdges,
    invertedNormals: rawVol < -1e-3,
  };
}

/**
 * Parse an OpenSCAD ASCII OFF export into our compact binary CMSH buffer
 * (magic "CMSH", uint32 triCount, uint32 flags, then N * (9 float32 + 4 uint8 RGBA))
 * while computing exact bounding box, volume, and watertightness metrics.
 */
function parseOffToColorMesh(offText: string): {
  buffer: Buffer;
  stats: MeshStats;
  hasCustomColors: boolean;
  hasAlpha: boolean;
} | null {
  const lines = offText.split(/\r?\n/);
  let lineIdx = 0;

  const nextDataTokens = (): string[] | null => {
    while (lineIdx < lines.length) {
      let line = lines[lineIdx++];
      const hashIdx = line.indexOf("#");
      if (hashIdx !== -1) line = line.slice(0, hashIdx);
      const trimmed = line.trim();
      if (!trimmed) continue;
      return trimmed.split(/\s+/);
    }
    return null;
  };

  let header = nextDataTokens();
  if (!header) return null;
  let numVerts = 0;
  let numFaces = 0;

  if (/^[A-Z]*OFF$/i.test(header[0])) {
    if (header.length >= 3) {
      numVerts = Number(header[1]);
      numFaces = Number(header[2]);
    } else {
      const counts = nextDataTokens();
      if (!counts || counts.length < 2) return null;
      numVerts = Number(counts[0]);
      numFaces = Number(counts[1]);
    }
  } else {
    return null;
  }

  if (!Number.isFinite(numVerts) || !Number.isFinite(numFaces) || numVerts <= 0 || numFaces <= 0) {
    return null;
  }

  const verts = new Float32Array(numVerts * 3);
  for (let i = 0; i < numVerts; i++) {
    const t = nextDataTokens();
    if (!t || t.length < 3) return null;
    const base = i * 3;
    verts[base] = Number(t[0]);
    verts[base + 1] = Number(t[1]);
    verts[base + 2] = Number(t[2]);
  }

  // Collect triangulated face vertex indices and RGBA bytes
  const triIndices: number[] = [];
  const triColors: number[] = [];
  let hasCustomColors = false;
  let hasAlpha = false;

  const clampByte = (rawStr: string, isFloatNorm: boolean): number => {
    const val = Number(rawStr);
    if (!Number.isFinite(val)) return 255;
    const scaled = isFloatNorm ? Math.round(val * 255) : Math.round(val);
    return scaled < 0 ? 0 : scaled > 255 ? 255 : scaled;
  };

  for (let f = 0; f < numFaces; f++) {
    const t = nextDataTokens();
    if (!t || t.length < 4) continue;
    const n = parseInt(t[0], 10);
    if (!Number.isFinite(n) || n < 3 || t.length < 1 + n) continue;

    let r = 249;
    let g = 215;
    let b = 44;
    let a = 255;

    const extra = t.length - (1 + n);
    if (extra >= 3) {
      const cOff = 1 + n;
      const rs = t[cOff];
      const gs = t[cOff + 1];
      const bs = t[cOff + 2];
      const hasDot = rs.includes(".") || gs.includes(".") || bs.includes(".");
      const isFloatNorm =
        hasDot && Number(rs) <= 1 && Number(gs) <= 1 && Number(bs) <= 1;
      r = clampByte(rs, isFloatNorm);
      g = clampByte(gs, isFloatNorm);
      b = clampByte(bs, isFloatNorm);
      if (extra >= 4) {
        const as = t[cOff + 3];
        const aNorm = isFloatNorm || (as.includes(".") && Number(as) <= 1);
        a = clampByte(as, aNorm);
      }
      if (r !== 249 || g !== 215 || b !== 44 || a !== 255) {
        hasCustomColors = true;
      }
      if (a < 255) {
        hasAlpha = true;
      }
    }

    const v0 = parseInt(t[1], 10);
    for (let k = 1; k < n - 1; k++) {
      const v1 = parseInt(t[1 + k], 10);
      const v2 = parseInt(t[2 + k], 10);
      triIndices.push(v0, v1, v2);
      triColors.push(r, g, b, a);
    }
  }

  const triCount = triColors.length / 4;
  if (triCount <= 0) return null;

  const outBuf = Buffer.allocUnsafe(12 + triCount * 40);
  outBuf.write("CMSH", 0, 4, "ascii");
  outBuf.writeUInt32LE(triCount, 4);
  const flags = (hasCustomColors ? 1 : 0) | (hasAlpha ? 2 : 0);
  outBuf.writeUInt32LE(flags, 8);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let signedVol6 = 0;
  let surfaceAreaMm2 = 0;
  let bedContactMm2 = 0;
  let overhangMm2 = 0;

  let bedZ = Infinity;
  for (let i = 2; i < verts.length; i += 3) {
    if (verts[i] < bedZ) bedZ = verts[i];
  }
  const bedTol = bedZ + 0.15;

  const checkManifold = triCount <= 200_000;
  // Pack directed edge (u -> v) into an integer key if vertex count fits cleanly
  const useIntEdgeKey = checkManifold && numVerts < 67_000_000;
  const intEdges = useIntEdgeKey ? new Map<number, number>() : null;
  const strEdges = checkManifold && !useIntEdgeKey ? new Map<string, number>() : null;
  const EDGE_MUL = 67_108_864;

  const addEdge = (u: number, v: number) => {
    if (intEdges) {
      const key = u * EDGE_MUL + v;
      intEdges.set(key, (intEdges.get(key) ?? 0) + 1);
    } else if (strEdges) {
      const key = `${u}->${v}`;
      strEdges.set(key, (strEdges.get(key) ?? 0) + 1);
    }
  };

  for (let i = 0; i < triCount; i++) {
    const i3 = i * 3;
    const i4 = i * 4;
    const v0 = triIndices[i3];
    const v1 = triIndices[i3 + 1];
    const v2 = triIndices[i3 + 2];

    const p0 = v0 * 3;
    const p1 = v1 * 3;
    const p2 = v2 * 3;

    const x0 = verts[p0];
    const y0 = verts[p0 + 1];
    const z0 = verts[p0 + 2];
    const x1 = verts[p1];
    const y1 = verts[p1 + 1];
    const z1 = verts[p1 + 2];
    const x2 = verts[p2];
    const y2 = verts[p2 + 1];
    const z2 = verts[p2 + 2];

    if (x0 < minX) minX = x0;
    if (x1 < minX) minX = x1;
    if (x2 < minX) minX = x2;
    if (y0 < minY) minY = y0;
    if (y1 < minY) minY = y1;
    if (y2 < minY) minY = y2;
    if (z0 < minZ) minZ = z0;
    if (z1 < minZ) minZ = z1;
    if (z2 < minZ) minZ = z2;

    if (x0 > maxX) maxX = x0;
    if (x1 > maxX) maxX = x1;
    if (x2 > maxX) maxX = x2;
    if (y0 > maxY) maxY = y0;
    if (y1 > maxY) maxY = y1;
    if (y2 > maxY) maxY = y2;
    if (z0 > maxZ) maxZ = z0;
    if (z1 > maxZ) maxZ = z1;
    if (z2 > maxZ) maxZ = z2;

    const cx = y1 * z2 - z1 * y2;
    const cy = z1 * x2 - x1 * z2;
    const cz = x1 * y2 - y1 * x2;
    signedVol6 += x0 * cx + y0 * cy + z0 * cz;

    const ux = x1 - x0;
    const uy = y1 - y0;
    const uz = z1 - z0;
    const vx = x2 - x0;
    const vy = y2 - y0;
    const vz = z2 - z0;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-9) {
      const triArea = 0.5 * nLen;
      surfaceAreaMm2 += triArea;
      const nzNorm = nz / nLen;
      if (nzNorm < -0.98 && z0 <= bedTol && z1 <= bedTol && z2 <= bedTol) {
        bedContactMm2 += triArea;
      } else if (nzNorm < -0.7071 && (z0 > bedTol || z1 > bedTol || z2 > bedTol)) {
        overhangMm2 += triArea;
      }
    }

    if (checkManifold) {
      addEdge(v0, v1);
      addEdge(v1, v2);
      addEdge(v2, v0);
    }

    const off = 12 + i * 40;
    outBuf.writeFloatLE(x0, off);
    outBuf.writeFloatLE(y0, off + 4);
    outBuf.writeFloatLE(z0, off + 8);
    outBuf.writeFloatLE(x1, off + 12);
    outBuf.writeFloatLE(y1, off + 16);
    outBuf.writeFloatLE(z1, off + 20);
    outBuf.writeFloatLE(x2, off + 24);
    outBuf.writeFloatLE(y2, off + 28);
    outBuf.writeFloatLE(z2, off + 32);
    outBuf[off + 36] = triColors[i4];
    outBuf[off + 37] = triColors[i4 + 1];
    outBuf[off + 38] = triColors[i4 + 2];
    outBuf[off + 39] = triColors[i4 + 3];
  }

  let watertight: boolean | null = null;
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;

  if (intEdges) {
    for (const [edge, count] of intEdges.entries()) {
      if (count > 1) nonManifoldEdges += count - 1;
      const u = Math.floor(edge / EDGE_MUL);
      const v = edge - u * EDGE_MUL;
      const rev = v * EDGE_MUL + u;
      const revCount = intEdges.get(rev) ?? 0;
      if (revCount !== count) boundaryEdges += Math.abs(count - revCount);
    }
    watertight = boundaryEdges === 0 && nonManifoldEdges === 0;
  } else if (strEdges) {
    for (const [edge, count] of strEdges.entries()) {
      if (count > 1) nonManifoldEdges += count - 1;
      const arrow = edge.indexOf("->");
      const rev = `${edge.slice(arrow + 2)}->${edge.slice(0, arrow)}`;
      const revCount = strEdges.get(rev) ?? 0;
      if (revCount !== count) boundaryEdges += Math.abs(count - revCount);
    }
    watertight = boundaryEdges === 0 && nonManifoldEdges === 0;
  }

  const rawVol = signedVol6 / 6;
  const absVol = Math.abs(rawVol);
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const szX = maxX - minX;
  const szY = maxY - minY;
  const szZ = maxZ - minZ;

  return {
    buffer: outBuf,
    hasCustomColors,
    hasAlpha,
    stats: {
      facets: triCount,
      bbox: {
        min: [round2(minX), round2(minY), round2(minZ)],
        max: [round2(maxX), round2(maxY), round2(maxZ)],
        size: [round2(szX), round2(szY), round2(szZ)],
      },
      volumeMm3: round2(absVol),
      volumeCm3: Math.round((absVol / 1000) * 1000) / 1000,
      ...computeDerivedPrintStats(absVol, surfaceAreaMm2, bedContactMm2, overhangMm2, szX, szY, szZ),
      watertight,
      boundaryEdges,
      nonManifoldEdges,
      invertedNormals: rawVol < -1e-3,
    },
  };
}

export function formatOverrideArgs(overrides?: Record<string, unknown>): string[] {
  if (!overrides) return [];
  const args: string[] = [];
  for (const [key, val] of Object.entries(overrides)) {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) continue;
    let formatted: string;
    if (typeof val === "number" && Number.isFinite(val)) {
      formatted = `${key}=${val}`;
    } else if (typeof val === "boolean") {
      formatted = `${key}=${val ? "true" : "false"}`;
    } else if (typeof val === "string") {
      const escaped = val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      // execFile (no shell) already quotes argv correctly on Windows; do NOT pre-escape quotes.
      formatted = `${key}="${escaped}"`;
    } else if (Array.isArray(val) && val.every((x) => typeof x === "number")) {
      formatted = `${key}=${JSON.stringify(val)}`;
    } else {
      continue;
    }
    args.push("-D", formatted);
  }
  return args;
}

export function getCachedStl(modelId: string): { buffer: Buffer; result: CompileResult } | undefined {
  return stlCache.get(modelId);
}

function putCachedStl(modelId: string, buffer: Buffer, result: CompileResult): void {
  if (stlCache.has(modelId)) stlCache.delete(modelId);
  stlCache.set(modelId, { buffer, result });
  while (stlCache.size > MAX_CACHE_ENTRIES) {
    const oldest = stlCache.keys().next().value;
    if (oldest) stlCache.delete(oldest);
  }
}

const MAX_SOURCE_CHARS = 512_000;

function trimSourceText(src: string): string {
  return src.length <= MAX_SOURCE_CHARS
    ? src
    : `${src.slice(0, MAX_SOURCE_CHARS)}\n// ... truncated (>512 KB) ...\n`;
}

async function findLocalIncludedFiles(
  sourceText: string,
  fileDir: string,
  workspaceDir: string
): Promise<IncludedFileEntry[]> {
  const results: IncludedFileEntry[] = [];
  const seen = new Set<string>();
  const re = /^\s*(?:use|include)\s*<([^>]+)>/gm;
  const searchDirs = [
    fileDir,
    path.join(workspaceDir, "libraries"),
    path.join(os.homedir(), "OneDrive", "Documents", "OpenSCAD", "libraries"),
    path.join(os.homedir(), "Documents", "OpenSCAD", "libraries"),
  ];

  let m: RegExpExecArray | null;
  while ((m = re.exec(sourceText)) !== null) {
    const ref = m[1].trim();
    if (!ref || /^bosl2[/\\]/i.test(ref)) continue;
    for (const dir of searchDirs) {
      const candidate = path.resolve(dir, ref);
      const normKey = candidate.toLowerCase();
      if (seen.has(normKey)) break;
      if (candidate.toLowerCase().endsWith(".scad") && (await fileExists(candidate))) {
        seen.add(normKey);
        results.push({ label: ref.replace(/\\/g, "/"), fullPath: candidate });
        break;
      }
    }
  }
  return results;
}

export async function readScadSource(
  filePath: string,
  workspaceDir: string
): Promise<{ filePath: string; fileName: string; sourceCode: string }> {
  const abs = path.resolve(workspaceDir, filePath);
  if (!abs.toLowerCase().endsWith(".scad")) {
    throw new Error("Only .scad source files can be read.");
  }
  const allowedRoots = [
    path.resolve(workspaceDir),
    path.dirname(path.resolve(workspaceDir)),
    path.join(os.homedir(), "OneDrive", "Documents", "OpenSCAD"),
    path.join(os.homedir(), "Documents", "OpenSCAD"),
  ];
  const isAllowed = allowedRoots.some((root) => {
    const rel = path.relative(root, abs);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  });
  if (!isAllowed) {
    throw new Error("Source path is outside permitted OpenSCAD workspace directories.");
  }
  const raw = await fs.readFile(abs, "utf-8");
  return {
    filePath: abs,
    fileName: path.basename(abs),
    sourceCode: trimSourceText(raw),
  };
}

export async function saveScadSource(
  filePath: string,
  content: string,
  workspaceDir: string
): Promise<{ ok: boolean; filePath: string; fileName: string; mtimeMs: number; bytes: number; error?: string }> {
  try {
    const abs = path.resolve(workspaceDir, filePath);
    if (!abs.toLowerCase().endsWith(".scad")) {
      return { ok: false, filePath: abs, fileName: path.basename(abs), mtimeMs: 0, bytes: 0, error: "Only .scad source files can be saved." };
    }
    const allowedRoots = [
      path.resolve(workspaceDir),
      path.dirname(path.resolve(workspaceDir)),
      path.join(os.homedir(), "OneDrive", "Documents", "OpenSCAD"),
      path.join(os.homedir(), "Documents", "OpenSCAD"),
    ];
    const isAllowed = allowedRoots.some((root) => {
      const rel = path.relative(root, abs);
      return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    });
    if (!isAllowed) {
      return { ok: false, filePath: abs, fileName: path.basename(abs), mtimeMs: 0, bytes: 0, error: "Source path is outside permitted OpenSCAD workspace directories." };
    }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, "utf-8");
    const st = await fs.stat(abs);
    return {
      ok: true,
      filePath: abs,
      fileName: path.basename(abs),
      mtimeMs: st.mtimeMs,
      bytes: st.size,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      filePath,
      fileName: path.basename(filePath),
      mtimeMs: 0,
      bytes: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function compileToStl(opts: {
  filePath?: string;
  scadCode?: string;
  workspaceDir: string;
  dataDir: string;
  overrides?: Record<string, unknown>;
  includeSource?: boolean;
}): Promise<CompileResult> {
  const info = await findOpenScad();
  await fs.mkdir(opts.dataDir, { recursive: true });

  let targetFile = opts.filePath;
  let sourceText = "";
  let mtimeMs = Date.now();

  if (opts.scadCode !== undefined) {
    targetFile = path.join(opts.dataDir, "scratch_preview.scad");
    await fs.writeFile(targetFile, opts.scadCode, "utf-8");
    sourceText = opts.scadCode;
    const st = await fs.stat(targetFile);
    mtimeMs = st.mtimeMs;
  } else if (targetFile) {
    targetFile = path.resolve(opts.workspaceDir, targetFile);
    sourceText = await fs.readFile(targetFile, "utf-8");
    const st = await fs.stat(targetFile);
    mtimeMs = st.mtimeMs;
  } else {
    throw new Error("Either filePath or scadCode must be provided.");
  }

  const parameters = parseCustomizerParams(sourceText);
  const wantSource = opts.includeSource !== false;
  const includedFiles = wantSource
    ? await findLocalIncludedFiles(sourceText, path.dirname(targetFile), opts.workspaceDir)
    : undefined;
  let includeMtimeSig = "";
  if (includedFiles && includedFiles.length > 0) {
    const incMtimes: number[] = [];
    for (const inc of includedFiles) {
      try {
        const stInc = await fs.stat(inc.fullPath);
        incMtimes.push(Math.round(stInc.mtimeMs));
      } catch {
        incMtimes.push(0);
      }
    }
    includeMtimeSig = `|inc:${incMtimes.join(",")}`;
  }
  const overrides = opts.overrides ?? {};
  const modelId = crypto
    .createHash("sha1")
    .update(`${targetFile}|${mtimeMs}${includeMtimeSig}|${JSON.stringify(overrides)}`)
    .digest("hex")
    .slice(0, 14);

  const outOffPath = path.join(opts.dataDir, `model_${modelId}_${Date.now()}.off`);
  const env = await buildOpenScadEnv(opts.workspaceDir);
  const backendUsed = info.supportsManifold ? "Manifold" : "CGAL";

  const offArgs: string[] = [
    "-o",
    outOffPath,
    "--export-format",
    "off",
    ...(info.supportsManifold ? ["--backend=Manifold", "--summary=cache"] : []),
    ...formatOverrideArgs(overrides),
    targetFile,
  ];

  const t0 = Date.now();
  let rawLog = "";
  let exitOk = true;
  try {
    const res = await execFileAsync(info.binPath, offArgs, {
      cwd: path.dirname(targetFile),
      env,
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    rawLog = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
  } catch (err: unknown) {
    exitOk = false;
    const e = err as { stdout?: string; stderr?: string; message?: string };
    rawLog = `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message ?? ""}`.trim();
  }
  const parsed = parseOpenScadOutput(rawLog);
  const emptyGeometry = /Current top level object is empty/i.test(rawLog);
  const cgalMatch = rawLog.match(/CGAL Polyhedrons in cache:\s*(\d+)/i);
  const cgalPolyhedrons = cgalMatch ? Number(cgalMatch[1]) : undefined;

  let buffer: Buffer = Buffer.alloc(0);
  let stats: MeshStats | null = null;
  let isColorMesh = false;

  if (await fileExists(outOffPath)) {
    try {
      const offText = await fs.readFile(outOffPath, "utf-8");
      const cm = parseOffToColorMesh(offText);
      if (cm) {
        buffer = cm.buffer;
        stats = cm.stats;
        isColorMesh = true;
      }
    } catch {
      // fall through to STL fallback if OFF parsing fails
    }
    await fs.unlink(outOffPath).catch(() => {});
  }

  // Fallback to binary STL if OFF output was unavailable for non-empty valid compilation
  if (!isColorMesh && exitOk && parsed.errors.length === 0 && !emptyGeometry) {
    const outStlPath = path.join(opts.dataDir, `model_${modelId}_${Date.now()}.stl`);
    const stlArgs: string[] = [
      "-o",
      outStlPath,
      "--export-format",
      "binstl",
      ...(info.supportsManifold ? ["--backend=Manifold"] : []),
      ...formatOverrideArgs(overrides),
      targetFile,
    ];
    try {
      await execFileAsync(info.binPath, stlArgs, {
        cwd: path.dirname(targetFile),
        env,
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (await fileExists(outStlPath)) {
        buffer = await fs.readFile(outStlPath);
        stats = analyzeBinaryStl(buffer);
      }
    } catch {
      // ignore fallback error
    } finally {
      await fs.unlink(outStlPath).catch(() => {});
    }
  }

  const compileTimeMs = Date.now() - t0;
  const minValidLen = isColorMesh ? 52 : 84;
  const success = exitOk && parsed.errors.length === 0 && !emptyGeometry && buffer.length >= minValidLen;

  const result: CompileResult = {
    modelId,
    filePath: targetFile,
    fileName: path.basename(targetFile),
    workspaceDir: opts.workspaceDir,
    mtimeMs,
    compileTimeMs,
    success,
    emptyGeometry,
    errors: parsed.errors,
    warnings: parsed.warnings,
    echos: parsed.echos,
    rawLog,
    stats,
    parameters,
    overrides,
    openscadVersion: info.version,
    backendUsed,
    ...(cgalPolyhedrons !== undefined ? { cgalPolyhedrons } : {}),
    stlByteLength: buffer.length,
    ...(wantSource ? { sourceCode: trimSourceText(sourceText) } : {}),
    ...(includedFiles && includedFiles.length > 0 ? { includedFiles } : {}),
  };

  if (buffer.length >= minValidLen) {
    putCachedStl(modelId, buffer, result);
  }
  return result;
}

export async function renderPng(opts: {
  filePath: string;
  outputPng: string;
  workspaceDir: string;
  camera?: string;
  preset?: string;
  size?: string;
  previewMode?: boolean;
  viewOptions?: string[];
  colorScheme?: string;
  overrides?: Record<string, unknown>;
}): Promise<{
  outputPng: string;
  bytes: number;
  compileTimeMs: number;
  errors: string[];
  warnings: string[];
  echos: string[];
  rawLog: string;
}> {
  const info = await findOpenScad();
  const absScad = path.resolve(opts.workspaceDir, opts.filePath);
  const absPng = path.resolve(opts.workspaceDir, opts.outputPng);
  await fs.mkdir(path.dirname(absPng), { recursive: true });

  const camera = opts.camera ?? CAMERA_PRESETS[opts.preset ?? "iso"] ?? CAMERA_PRESETS.iso;
  const size = opts.size ?? "800,600";

  const args: string[] = [
    "-o",
    absPng,
    `--camera=${camera}`,
    "--autocenter",
    "--viewall",
    `--imgsize=${size}`,
    opts.previewMode ? "--preview" : "--render",
    ...(info.supportsManifold && !opts.previewMode ? ["--backend=Manifold"] : []),
    ...(opts.viewOptions && opts.viewOptions.length > 0
      ? [`--view=${opts.viewOptions.join(",")}`]
      : opts.previewMode
        ? ["--view=axes,edges"]
        : ["--view=axes"]),
    ...(opts.colorScheme ? [`--colorscheme=${opts.colorScheme}`] : []),
    ...formatOverrideArgs(opts.overrides),
    absScad,
  ];

  const env = await buildOpenScadEnv(opts.workspaceDir);
  const t0 = Date.now();
  let rawLog = "";
  try {
    const res = await execFileAsync(info.binPath, args, {
      cwd: path.dirname(absScad),
      env,
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    rawLog = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    rawLog = `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message ?? ""}`.trim();
  }
  const compileTimeMs = Date.now() - t0;
  const parsed = parseOpenScadOutput(rawLog);
  let bytes = 0;
  if (await fileExists(absPng)) {
    bytes = (await fs.stat(absPng)).size;
  }

  return {
    outputPng: absPng,
    bytes,
    compileTimeMs,
    ...parsed,
    rawLog,
  };
}

/**
 * Open a native Windows Save File dialog (used as fallback when the browser
 * File System Access API is unavailable, e.g. inside a sandboxed webview).
 */
export async function pickSaveFileDialog(
  defaultDir: string,
  defaultFileName: string,
  format: "stl" | "3mf" | "png"
): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const ext = format === "3mf" ? "3mf" : format === "png" ? "png" : "stl";
  const filterMap: Record<"stl" | "3mf" | "png", string> = {
    "3mf": "3MF files (*.3mf)|*.3mf|All files (*.*)|*.*",
    stl: "STL files (*.stl)|*.stl|All files (*.*)|*.*",
    png: "PNG image (*.png)|*.png|All files (*.*)|*.*",
  };
  const filter = filterMap[ext];
  const safeDir = defaultDir.replace(/'/g, "''");
  const safeName = defaultFileName.replace(/'/g, "''");
  const psScript = [
    "Add-Type -AssemblyName System.Windows.Forms;",
    "$owner = New-Object System.Windows.Forms.Form;",
    "$owner.TopMost = $true;",
    "$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen;",
    "$dlg = New-Object System.Windows.Forms.SaveFileDialog;",
    `$dlg.InitialDirectory = '${safeDir}';`,
    `$dlg.FileName = '${safeName}';`,
    `$dlg.DefaultExt = '${ext}';`,
    `$dlg.Filter = '${filter}';`,
    "$dlg.OverwritePrompt = $true;",
    "$res = $dlg.ShowDialog($owner);",
    "$owner.Dispose();",
    "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.FileName }",
  ].join(" ");
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-STA", "-Command", psScript],
      { timeout: 120_000 }
    );
    const chosen = (stdout ?? "").trim();
    return chosen ? chosen : null;
  } catch {
    return null;
  }
}

async function pickOpenFilesDialog(opts: {
  defaultDir: string;
  filter: string;
  title: string;
  multiselect: boolean;
  macType?: string;
}): Promise<string[] | null> {
  if (process.platform === "win32") {
    const safeDir = opts.defaultDir.replace(/'/g, "''");
    const safeFilter = opts.filter.replace(/'/g, "''");
    const safeTitle = opts.title.replace(/'/g, "''");
    const psScript = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$owner = New-Object System.Windows.Forms.Form;",
      "$owner.TopMost = $true;",
      "$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen;",
      "$dlg = New-Object System.Windows.Forms.OpenFileDialog;",
      `$dlg.InitialDirectory = '${safeDir}';`,
      `$dlg.Filter = '${safeFilter}';`,
      `$dlg.Multiselect = ${opts.multiselect ? "$true" : "$false"};`,
      `$dlg.Title = '${safeTitle}';`,
      "$res = $dlg.ShowDialog($owner);",
      "$owner.Dispose();",
      "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { $dlg.FileNames | ForEach-Object { Write-Output $_ } }",
    ].join(" ");
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-STA", "-Command", psScript],
        { timeout: 120_000 }
      );
      const files = (stdout ?? "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      return files.length > 0 ? files : null;
    } catch {
      return null;
    }
  }
  if (process.platform === "darwin") {
    const typeClause = opts.macType ? ` of type {"${opts.macType}"}` : "";
    const multiClause = opts.multiselect ? " with multiple selections allowed" : "";
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        [
          "-e",
          `set fs to choose file with prompt "${opts.title}"${typeClause}${multiClause}`,
          "-e",
          opts.multiselect
            ? 'set out to {}\nrepeat with f in fs\nset end of out to POSIX path of f\nend repeat\nset AppleScript\'s text item delimiters to "\\n"\nout as text'
            : "POSIX path of fs",
        ],
        { timeout: 120_000 }
      );
      const files = (stdout ?? "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      return files.length > 0 ? files : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Open a native file picker to select one or more .scad files.
 */
export async function pickOpenScadFilesDialog(
  defaultDir: string
): Promise<string[] | null> {
  return pickOpenFilesDialog({
    defaultDir,
    filter: "OpenSCAD files (*.scad)|*.scad|All files (*.*)|*.*",
    title: "Import .scad file(s) into project",
    multiselect: true,
    macType: "scad",
  });
}

/**
 * Open a native file picker to select a single .stl file.
 */
export async function pickSingleStlDialog(
  defaultDir: string,
  title = "Select an STL file"
): Promise<string | null> {
  const res = await pickOpenFilesDialog({
    defaultDir,
    filter: "STL mesh files (*.stl)|*.stl|All files (*.*)|*.*",
    title,
    multiselect: false,
    macType: "stl",
  });
  return res && res.length > 0 ? res[0] : null;
}

/**
 * Open a native file picker to select a 3D model (.scad, .3mf, or .stl).
 */
export async function pickSingleModelFileDialog(
  defaultDir: string,
  title = "Select a 3D model (.scad, .3mf, .stl)"
): Promise<string | null> {
  const res = await pickOpenFilesDialog({
    defaultDir,
    filter: "3D Models (*.scad;*.3mf;*.stl)|*.scad;*.3mf;*.stl|STL (*.stl)|*.stl|3MF (*.3mf)|*.3mf|OpenSCAD (*.scad)|*.scad|All files (*.*)|*.*",
    title,
    multiselect: false,
  });
  return res && res.length > 0 ? res[0] : null;
}

/**
 * Open a native folder picker to select a directory for recursive .scad import.
 */
export async function pickFolderDialog(
  defaultDir: string
): Promise<string | null> {
  if (process.platform === "win32") {
    const safeDir = defaultDir.replace(/'/g, "''");
    const psScript = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$owner = New-Object System.Windows.Forms.Form;",
      "$owner.TopMost = $true;",
      "$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen;",
      "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog;",
      "$dlg.Description = 'Select a folder to recursively import .scad files into the project folder';",
      "$dlg.ShowNewFolderButton = $false;",
      `$dlg.SelectedPath = '${safeDir}';`,
      "$res = $dlg.ShowDialog($owner);",
      "$owner.Dispose();",
      "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }",
    ].join(" ");
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-STA", "-Command", psScript],
        { timeout: 120_000 }
      );
      const chosen = (stdout ?? "").trim();
      return chosen ? chosen : null;
    } catch {
      return null;
    }
  }
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        [
          "-e",
          'POSIX path of (choose folder with prompt "Select folder to recursively import .scad files")',
        ],
        { timeout: 120_000 }
      );
      const chosen = (stdout ?? "").trim();
      return chosen ? chosen : null;
    } catch {
      return null;
    }
  }
  return null;
}

async function collectScadFilesRecursive(rootDir: string): Promise<string[]> {
  const found: string[] = [];
  const skipDirs = new Set([
    "node_modules",
    ".git",
    ".previews",
    "backups",
  ]);
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name.toLowerCase())) {
          await walk(full);
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".scad")) {
        found.push(full);
      }
    }
  }
  await walk(rootDir);
  return found;
}

async function resolveUniqueDestPath(destDir: string, fileName: string): Promise<string> {
  const ext = path.extname(fileName);
  const stem = path.basename(fileName, ext);
  let candidate = path.join(destDir, fileName);
  let idx = 1;
  while (await fileExists(candidate)) {
    candidate = path.join(destDir, `${stem}_${idx}${ext}`);
    idx += 1;
  }
  return candidate;
}

/**
 * Prompt the user to select a .scad file (or a folder recursively) and copy
 * all discovered .scad files into workspaceDir.
 */
function resolveInsideWorkspace(wsDir: string, relFolder: string): string {
  const wsResolved = path.resolve(wsDir);
  const cleaned = relFolder
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => seg.trim().replace(/[<>:"|?*]/g, ""))
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join(path.sep);
  const target = cleaned ? path.resolve(wsResolved, cleaned) : wsResolved;
  if (
    target.toLowerCase() !== wsResolved.toLowerCase() &&
    !target.toLowerCase().startsWith(wsResolved.toLowerCase() + path.sep)
  ) {
    throw new Error(`Folder path escapes workspace: ${relFolder}`);
  }
  return target;
}

export async function importScadFromDialog(opts: {
  mode: "file" | "folder";
  workspaceDir: string;
  targetFolder?: string;
  defaultBrowseDir?: string;
}): Promise<{
  cancelled: boolean;
  imported: ScadFileEntry[];
  alreadyPresent: ScadFileEntry[];
  files: ScadFileEntry[];
  errors: string[];
}> {
  const browseDir = opts.defaultBrowseDir || opts.workspaceDir;
  const wsResolved = path.resolve(opts.workspaceDir);
  const destDir = opts.targetFolder
    ? resolveInsideWorkspace(wsResolved, opts.targetFolder)
    : wsResolved;
  await fs.mkdir(destDir, { recursive: true });

  let sourceFiles: string[] = [];
  if (opts.mode === "folder") {
    const folder = await pickFolderDialog(browseDir);
    if (!folder) {
      return {
        cancelled: true,
        imported: [],
        alreadyPresent: [],
        files: await listScadFiles(wsResolved),
        errors: [],
      };
    }
    sourceFiles = await collectScadFilesRecursive(folder);
  } else {
    const picked = await pickOpenScadFilesDialog(browseDir);
    if (!picked || picked.length === 0) {
      return {
        cancelled: true,
        imported: [],
        alreadyPresent: [],
        files: await listScadFiles(wsResolved),
        errors: [],
      };
    }
    sourceFiles = picked.filter((f) => f.toLowerCase().endsWith(".scad"));
  }

  const imported: ScadFileEntry[] = [];
  const alreadyPresent: ScadFileEntry[] = [];
  const errors: string[] = [];

  for (const src of sourceFiles) {
    try {
      const srcResolved = path.resolve(src);
      const srcParent = path.dirname(srcResolved);
      let destPath: string;
      let copied = false;

      if (srcParent.toLowerCase() === destDir.toLowerCase()) {
        destPath = srcResolved;
      } else {
        destPath = await resolveUniqueDestPath(destDir, path.basename(srcResolved));
        await fs.copyFile(srcResolved, destPath);
        copied = true;
      }

      const st = await fs.stat(destPath);
      const relPath = path.relative(wsResolved, destPath).replace(/\\/g, "/");
      const head = await readHeadText(destPath);
      const meta = classifyScadMetadata(path.basename(destPath), relPath, destPath, head);
      const entry: ScadFileEntry = {
        name: path.basename(destPath),
        relativePath: relPath,
        fullPath: destPath,
        mtimeMs: st.mtimeMs,
        size: st.size,
        ...meta,
      };
      if (copied) {
        imported.push(entry);
      } else {
        alreadyPresent.push(entry);
      }
    } catch (err: unknown) {
      errors.push(`${path.basename(src)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const files = await listScadFiles(wsResolved);
  return {
    cancelled: false,
    imported,
    alreadyPresent,
    files,
    errors,
  };
}

export async function listLibraryFolders(
  workspaceDir: string,
  precomputedFiles?: ScadFileEntry[]
): Promise<LibraryFolderEntry[]> {
  const wsResolved = path.resolve(workspaceDir);
  const files = precomputedFiles ?? (await listScadFiles(wsResolved));
  const folderPaths = new Set<string>();

  async function walkDirs(dir: string, depth: number): Promise<void> {
    if (depth > 6) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (LIBRARY_SKIP_DIRS.has(entry.name.toLowerCase())) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(wsResolved, full).replace(/\\/g, "/");
      folderPaths.add(rel);
      await walkDirs(full, depth + 1);
    }
  }
  await walkDirs(wsResolved, 0);

  const directCounts = new Map<string, number>();
  for (const f of files) {
    const fld = f.folder ?? "";
    if (!fld) continue;
    folderPaths.add(fld);
    directCounts.set(fld, (directCounts.get(fld) ?? 0) + 1);
  }

  const results: LibraryFolderEntry[] = [];
  for (const p of Array.from(folderPaths).sort((a, b) => a.localeCompare(b))) {
    const parts = p.split("/");
    const name = parts[parts.length - 1];
    const parent = parts.slice(0, -1).join("/");
    const depth = parts.length - 1;
    const directCount = directCounts.get(p) ?? 0;
    let totalCount = directCount;
    for (const f of files) {
      if ((f.folder ?? "").startsWith(`${p}/`)) {
        totalCount += 1;
      }
    }
    results.push({ path: p, name, parent, depth, directCount, totalCount });
  }
  return results;
}

export async function createLibraryFolder(
  workspaceDir: string,
  folderRelPath: string
): Promise<{ ok: boolean; folderPath: string; relPath: string; error?: string }> {
  try {
    const wsResolved = path.resolve(workspaceDir);
    const target = resolveInsideWorkspace(wsResolved, folderRelPath);
    if (target.toLowerCase() === wsResolved.toLowerCase()) {
      return { ok: false, folderPath: target, relPath: "", error: "Folder name cannot be empty." };
    }
    await fs.mkdir(target, { recursive: true });
    const relPath = path.relative(wsResolved, target).replace(/\\/g, "/");
    return { ok: true, folderPath: target, relPath };
  } catch (err: unknown) {
    return {
      ok: false,
      folderPath: "",
      relPath: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function createNewScadFile(
  workspaceDir: string,
  fileNameRaw: string,
  targetFolderRel = "",
  initialContent?: string
): Promise<{ ok: boolean; filePath: string; fileName: string; relPath: string; error?: string }> {
  try {
    const wsResolved = path.resolve(workspaceDir);
    const destDir = resolveInsideWorkspace(wsResolved, targetFolderRel);
    await fs.mkdir(destDir, { recursive: true });

    // Sanitize filename (strip invalid Windows filename chars)
    let cleanName = fileNameRaw
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .replace(/\.+$/, "");
    if (!cleanName) cleanName = "untitled";
    if (!cleanName.toLowerCase().endsWith(".scad")) {
      cleanName += ".scad";
    }

    let destPath = path.join(destDir, cleanName);
    // If user left default "untitled.scad" or a duplicate name, auto-increment cleanly
    if (await fileExists(destPath)) {
      const stem = cleanName.slice(0, -5);
      let idx = 2;
      while (await fileExists(path.join(destDir, `${stem}_${idx}.scad`))) {
        idx++;
      }
      cleanName = `${stem}_${idx}.scad`;
      destPath = path.join(destDir, cleanName);
    }

    const content =
      initialContent !== undefined
        ? initialContent
        : `// ${cleanName.slice(0, -5)}\n// OpenSCAD Studio — Edit below and press Ctrl+S (or Save & Render)\n\n`;
    await fs.writeFile(destPath, content, "utf-8");
    const relPath = path.relative(wsResolved, destPath).replace(/\\/g, "/");
    return {
      ok: true,
      filePath: destPath,
      fileName: cleanName,
      relPath,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      filePath: "",
      fileName: "",
      relPath: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function moveScadFiles(
  workspaceDir: string,
  filePaths: string[],
  targetFolderRel: string
): Promise<{ moved: Array<{ from: string; to: string }>; errors: string[] }> {
  const wsResolved = path.resolve(workspaceDir);
  const destDir = resolveInsideWorkspace(wsResolved, targetFolderRel);
  await fs.mkdir(destDir, { recursive: true });

  const moved: Array<{ from: string; to: string }> = [];
  const errors: string[] = [];

  for (const rawPath of filePaths) {
    try {
      const src = path.resolve(wsResolved, rawPath);
      if (path.dirname(src).toLowerCase() === destDir.toLowerCase()) {
        continue;
      }
      const dest = await resolveUniqueDestPath(destDir, path.basename(src));
      await fs.rename(src, dest);
      moved.push({ from: src, to: dest });

      // Move sibling Customizer JSON preset file if it exists
      const srcJson = src.replace(/\.scad$/i, ".json");
      if (await fileExists(srcJson)) {
        const destJson = dest.replace(/\.scad$/i, ".json");
        await fs.rename(srcJson, destJson).catch(() => {});
      }
    } catch (err: unknown) {
      errors.push(`${path.basename(rawPath)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { moved, errors };
}

async function moveFileToTrashOrUnlink(absPath: string): Promise<"trash" | "unlink"> {
  if (process.platform === "win32") {
    try {
      await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:OPENSCAD_TRASH_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')",
        ],
        {
          env: { ...process.env, OPENSCAD_TRASH_PATH: absPath },
          timeout: 15_000,
        }
      );
      return "trash";
    } catch {
      await fs.unlink(absPath);
      return "unlink";
    }
  }
  await fs.unlink(absPath);
  return "unlink";
}

export async function deleteScadFiles(
  workspaceDir: string,
  filePaths: string[]
): Promise<{ deleted: string[]; recycledCount: number; errors: string[] }> {
  const wsResolved = path.resolve(workspaceDir);
  const deleted: string[] = [];
  let recycledCount = 0;
  const errors: string[] = [];

  for (const rawPath of filePaths) {
    try {
      const abs = path.resolve(wsResolved, rawPath);
      const rel = path.relative(wsResolved, abs);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error("Refusing to delete file outside workspace");
      }
      if (!abs.toLowerCase().endsWith(".scad")) {
        throw new Error("Only .scad files can be deleted from the library");
      }
      if (!(await fileExists(abs))) {
        throw new Error("File not found");
      }

      const method = await moveFileToTrashOrUnlink(abs);
      const siblingJson = abs.replace(/\.scad$/i, ".json");
      if (await fileExists(siblingJson)) {
        await moveFileToTrashOrUnlink(siblingJson).catch(() => {});
      }

      deleted.push(abs);
      if (method === "trash") {
        recycledCount += 1;
      }
    } catch (err: unknown) {
      errors.push(`${path.basename(rawPath)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { deleted, recycledCount, errors };
}

export async function autoOrganizeScadWorkspace(workspaceDir: string): Promise<{
  moved: Array<{ from: string; to: string; category: string }>;
  errors: string[];
}> {
  const wsResolved = path.resolve(workspaceDir);
  const files = await listScadFiles(wsResolved);
  const looseRoot = files.filter((f) => !f.folder || f.folder === "");
  const moved: Array<{ from: string; to: string; category: string }> = [];
  const errors: string[] = [];

  for (const f of looseRoot) {
    const category = f.smartCategory || "General & Household";
    const res = await moveScadFiles(wsResolved, [f.fullPath], category);
    for (const m of res.moved) {
      moved.push({ ...m, category });
    }
    errors.push(...res.errors);
  }
  return { moved, errors };
}

// Concurrency limiter (max 2 OpenSCAD CLI thumbnail renders in parallel)
let activeThumbJobs = 0;
const thumbWaitQueue: Array<() => void> = [];
function acquireThumbSlot(): Promise<void> {
  if (activeThumbJobs < 2) {
    activeThumbJobs += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    thumbWaitQueue.push(() => {
      activeThumbJobs += 1;
      resolve();
    });
  });
}
function releaseThumbSlot(): void {
  activeThumbJobs = Math.max(0, activeThumbJobs - 1);
  const next = thumbWaitQueue.shift();
  if (next) next();
}

const inFlightThumbs = new Map<
  string,
  Promise<{ filePath: string; dataUrl: string | null; empty?: boolean; cached?: boolean; error?: string }>
>();

export async function getOrRenderScadThumbnail(opts: {
  filePath: string;
  workspaceDir: string;
  dataDir: string;
  force?: boolean;
}): Promise<{
  filePath: string;
  dataUrl: string | null;
  empty?: boolean;
  cached?: boolean;
  error?: string;
}> {
  const absScad = path.resolve(opts.workspaceDir, opts.filePath);
  if (!(await fileExists(absScad))) {
    return { filePath: absScad, dataUrl: null, error: "File not found" };
  }

  const thumbKey = crypto
    .createHash("sha1")
    .update(absScad.toLowerCase())
    .digest("hex")
    .slice(0, 16);
  if (!opts.force && inFlightThumbs.has(thumbKey)) {
    return inFlightThumbs.get(thumbKey)!;
  }

  const job = (async () => {
    const thumbsDir = path.join(opts.dataDir, "thumbs");
    await fs.mkdir(thumbsDir, { recursive: true });
    const pngPath = path.join(thumbsDir, `${thumbKey}.png`);
    const emptyMarker = path.join(thumbsDir, `${thumbKey}.empty`);

    const scadStat = await fs.stat(absScad);
    if (!opts.force) {
      try {
        const pngStat = await fs.stat(pngPath);
        if (pngStat.mtimeMs >= scadStat.mtimeMs && pngStat.size > 0) {
          const raw = await fs.readFile(pngPath);
          return {
            filePath: absScad,
            dataUrl: `data:image/png;base64,${raw.toString("base64")}`,
            cached: true,
          };
        }
      } catch {
        // not cached yet
      }
      try {
        const emptyStat = await fs.stat(emptyMarker);
        if (emptyStat.mtimeMs >= scadStat.mtimeMs) {
          return { filePath: absScad, dataUrl: null, empty: true, cached: true };
        }
      } catch {
        // not marked empty
      }
    }

    await acquireThumbSlot();
    try {
      const info = await findOpenScad();
      const env = await buildOpenScadEnv(opts.workspaceDir);
      const args: string[] = [
        "-o",
        pngPath,
        "--imgsize=420,300",
        "--viewall",
        "--autocenter",
        "--projection=p",
        "--camera=0,0,0,55,0,35,0",
        "--colorscheme=BeforeDawn",
        ...(info.supportsManifold ? ["--backend=Manifold"] : []),
        absScad,
      ];
      try {
        await execFileAsync(info.binPath, args, {
          cwd: path.dirname(absScad),
          env,
          timeout: 25_000,
          maxBuffer: 8 * 1024 * 1024,
        });
      } catch {
        // Check if OpenSCAD still produced a PNG despite warnings
      }

      try {
        const outStat = await fs.stat(pngPath);
        if (outStat.size > 0) {
          await fs.unlink(emptyMarker).catch(() => {});
          const raw = await fs.readFile(pngPath);
          return {
            filePath: absScad,
            dataUrl: `data:image/png;base64,${raw.toString("base64")}`,
            cached: false,
          };
        }
      } catch {
        // no png created
      }
      await fs.writeFile(emptyMarker, "empty", "utf-8").catch(() => {});
      return { filePath: absScad, dataUrl: null, empty: true, cached: false };
    } catch (err: unknown) {
      return {
        filePath: absScad,
        dataUrl: null,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      releaseThumbSlot();
    }
  })();

  inFlightThumbs.set(thumbKey, job);
  try {
    return await job;
  } finally {
    inFlightThumbs.delete(thumbKey);
  }
}

export async function exportModelFile(opts: {
  filePath: string;
  outputPath?: string;
  format?: "stl" | "asciistl" | "3mf";
  workspaceDir: string;
  lazyUnion?: boolean;
  groupByColorAssembly?: boolean;
  slicerTarget?: SlicerTarget;
  maxExtruders?: number;
  printerProfile?: string;
  nozzleDiameter?: string;
  filamentType?: string;
  includeProjectConfig?: boolean;
  overrides?: Record<string, unknown>;
}): Promise<{
  outputPath: string;
  format: string;
  bytes: number;
  compileTimeMs: number;
  stats: MeshStats | null;
  colorPartCount?: number;
  colors?: string[];
  errors: string[];
  warnings: string[];
  echos: string[];
  rawLog: string;
}> {
  const info = await findOpenScad();
  const absScad = path.resolve(opts.workspaceDir, opts.filePath);
  const format = opts.format ?? "stl";
  const ext = format === "3mf" ? ".3mf" : ".stl";
  const defaultOut = absScad.replace(/\.scad$/i, "") + ext;
  const absOut = opts.outputPath ? path.resolve(opts.workspaceDir, opts.outputPath) : defaultOut;
  await fs.mkdir(path.dirname(absOut), { recursive: true });

  const args: string[] = [
    "-o",
    absOut,
    ...(format === "stl" ? ["--export-format", "binstl"] : []),
    ...(format === "asciistl" ? ["--export-format", "asciistl"] : []),
    ...(info.supportsManifold ? ["--backend=Manifold"] : []),
    ...(opts.lazyUnion && info.supportsLazyUnion ? ["--enable=lazy-union"] : []),
    ...formatOverrideArgs(opts.overrides),
    absScad,
  ];

  const env = await buildOpenScadEnv(opts.workspaceDir);
  const t0 = Date.now();
  let rawLog = "";
  try {
    const res = await execFileAsync(info.binPath, args, {
      cwd: path.dirname(absScad),
      env,
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    rawLog = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    rawLog = `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message ?? ""}`.trim();
  }
  const compileTimeMs = Date.now() - t0;
  const parsed = parseOpenScadOutput(rawLog);

  let bytes = 0;
  let stats: MeshStats | null = null;
  let colorPartCount: number | undefined;
  let colors: string[] | undefined;
  if (await fileExists(absOut)) {
    let buf: Buffer = await fs.readFile(absOut);
    if (
      format === "3mf" &&
      opts.groupByColorAssembly !== false &&
      buf.length > 0 &&
      parsed.errors.length === 0
    ) {
      try {
        const stem = path.basename(absScad, path.extname(absScad));
        const repacked = repack3mfMultiColorAssembly(buf, stem, {
          slicerTarget: opts.slicerTarget,
          maxExtruders: opts.maxExtruders,
          printerProfile: opts.printerProfile,
          nozzleDiameter: opts.nozzleDiameter,
          filamentType: opts.filamentType,
          includeProjectConfig: opts.includeProjectConfig,
        });
        if (repacked.repacked) {
          buf = repacked.buffer;
          await fs.writeFile(absOut, buf);
        }
        colorPartCount = repacked.colorCount;
        colors = repacked.colors;
      } catch (err: unknown) {
        parsed.warnings.push(
          `3MF multi-color repack warning: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    bytes = buf.length;
    if (format === "stl") {
      stats = analyzeBinaryStl(buf);
    }
  }

  return {
    outputPath: absOut,
    format,
    bytes,
    compileTimeMs,
    stats,
    ...(colorPartCount !== undefined ? { colorPartCount } : {}),
    ...(colors ? { colors } : {}),
    ...parsed,
    rawLog,
  };
}

export async function saveParamsToScad(
  filePath: string,
  overrides: Record<string, unknown>
): Promise<{ updatedKeys: string[] }> {
  const original = await fs.readFile(filePath, "utf-8");
  const lines = original.split(/\r?\n/);
  const updatedKeys: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([^;]+);(.*)$/);
    if (!m) continue;
    const [, indent, name, , rest] = m;
    if (!(name in overrides)) continue;
    const val = overrides[name];
    let serialized: string;
    if (typeof val === "number" && Number.isFinite(val)) {
      serialized = String(val);
    } else if (typeof val === "boolean") {
      serialized = val ? "true" : "false";
    } else if (typeof val === "string") {
      serialized = JSON.stringify(val);
    } else if (Array.isArray(val)) {
      serialized = JSON.stringify(val);
    } else {
      continue;
    }
    lines[i] = `${indent}${name} = ${serialized};${rest}`;
    updatedKeys.push(name);
  }

  if (updatedKeys.length > 0) {
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    await fs.writeFile(filePath, lines.join(eol), "utf-8");
  }
  return { updatedKeys };
}

export interface StudioPartInput {
  id?: string;
  name?: string;
  stlPath: string;
  color?: string;
  finish?: "matte" | "satin" | "metallic" | "resin";
  layerLines?: boolean;
  visible?: boolean;
}

export interface PreparedStudioPart {
  id: string;
  name: string;
  facets: number;
  defaultColor: string;
  stlPath: string;
  stlBase64: string;
}

export interface StudioPrepareResult {
  ok: boolean;
  filePath: string;
  parts: PreparedStudioPart[];
  scaleFigureStlBase64?: string;
  scaleFigureName?: string;
  prepDir?: string;
  error?: string;
}

export interface StudioRenderOptions {
  filePath?: string;
  workspaceDir: string;
  dataDir: string;
  overrides?: Record<string, unknown>;
  parts?: StudioPartInput[];
  modelColor?: string;
  modelFinish?: "matte" | "satin" | "metallic" | "resin";
  layerLines?: boolean;
  tabletop?: "oak" | "walnut" | "slate" | "mat" | "studio";
  includeScaleFigure?: boolean;
  scaleFigurePath?: string;
  scaleFigureSide?: "right" | "left";
  scaleFigureColor?: string;
  cameraAngle?: "hero" | "low" | "front" | "top";
  cameraDir?: [number, number, number];
  cameraPos?: [number, number, number];
  cameraTarget?: [number, number, number];
  aspectRatio?: "4:3" | "3:4" | "16:9" | "1:1";
  quality?: "fast" | "high";
  outputPath?: string;
}

export interface StudioRenderResult {
  ok: boolean;
  outputPath: string;
  dataUrl: string | null;
  renderTimeMs: number;
  device: string;
  samples: number;
  blenderPath: string;
  error?: string;
}

let cachedBlenderBin: string | null = null;

export async function findBlenderExecutable(): Promise<string> {
  if (cachedBlenderBin && (await fileExists(cachedBlenderBin))) {
    return cachedBlenderBin;
  }

  const candidates: string[] = [];
  if (process.env.BLENDER_BIN) candidates.push(process.env.BLENDER_BIN);

  if (process.platform === "win32") {
    const pf = process.env["ProgramFiles"] ?? "C:\\Program Files";
    const bfRoot = path.join(pf, "Blender Foundation");
    try {
      const dirs = await fs.readdir(bfRoot, { withFileTypes: true });
      const blenderDirs = dirs
        .filter((d) => d.isDirectory() && /^Blender/i.test(d.name))
        .map((d) => d.name)
        .sort()
        .reverse();
      for (const d of blenderDirs) {
        candidates.push(path.join(bfRoot, d, "blender.exe"));
      }
    } catch {
      // ignore if directory missing
    }
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Blender.app/Contents/MacOS/Blender");
  }
  candidates.push("blender");

  for (const c of candidates) {
    if (path.isAbsolute(c)) {
      if (await fileExists(c)) {
        cachedBlenderBin = c;
        return c;
      }
    } else {
      try {
        await execFileAsync(c, ["--version"], { timeout: 5_000 });
        cachedBlenderBin = c;
        return c;
      } catch {
        // continue searching
      }
    }
  }

  throw new Error(
    "Blender executable not found. Install Blender (e.g. Blender 5.x) or set BLENDER_BIN to blender.exe."
  );
}

/**
 * Prepares a .scad, .3mf, or .stl into individually colorable STL parts + optional scale figure mesh.
 */
export async function prepareStudioModel(opts: {
  filePath?: string;
  workspaceDir: string;
  dataDir: string;
  overrides?: Record<string, unknown>;
  scaleFigurePath?: string;
}): Promise<StudioPrepareResult> {
  const studioDir = path.join(opts.dataDir, "studio_renders");
  await fs.mkdir(studioDir, { recursive: true });

  const bundledFig = path.join(PLUGIN_ROOT_DIR, "assets", "scale_figure_32mm.stl");
  const figPath =
    opts.scaleFigurePath && opts.scaleFigurePath.trim() && (await fileExists(opts.scaleFigurePath.trim()))
      ? opts.scaleFigurePath.trim()
      : (await fileExists(bundledFig))
        ? bundledFig
        : undefined;
  let scaleFigureStlBase64: string | undefined;
  if (figPath) {
    try {
      const figBuf = await fs.readFile(figPath);
      scaleFigureStlBase64 = figBuf.toString("base64");
    } catch {
      // ignore figure read error
    }
  }

  if (!opts.filePath || !opts.filePath.trim()) {
    return {
      ok: true,
      filePath: "",
      parts: [],
      scaleFigureStlBase64,
      scaleFigureName: figPath ? path.basename(figPath) : undefined,
    };
  }

  const absInput = path.resolve(opts.workspaceDir, opts.filePath);
  if (!(await fileExists(absInput))) {
    throw new Error(`Input file not found: ${absInput}`);
  }

  const lower = absInput.toLowerCase();
  const hash = crypto
    .createHash("sha1")
    .update(`${absInput}|${Date.now()}|${Math.random()}`)
    .digest("hex")
    .slice(0, 10);
  const prepDir = path.join(studioDir, `prep_${hash}`);
  await fs.mkdir(prepDir, { recursive: true });

  if (lower.endsWith(".stl")) {
    const raw = await fs.readFile(absInput);
    const stats = analyzeBinaryStl(raw);
    return {
      ok: true,
      filePath: absInput,
      prepDir,
      parts: [
        {
          id: "part_0",
          name: path.basename(absInput, path.extname(absInput)),
          facets: stats?.facets ?? 0,
          defaultColor: "#c8a86b",
          stlPath: absInput,
          stlBase64: raw.toString("base64"),
        },
      ],
      scaleFigureStlBase64,
      scaleFigureName: figPath ? path.basename(figPath) : undefined,
    };
  }

  if (lower.endsWith(".3mf")) {
    const threeMfBuf = await fs.readFile(absInput);
    const extracted = await extractPartsFrom3mf(threeMfBuf, prepDir);
    if (extracted.length === 0) {
      throw new Error("No 3D mesh geometry found inside .3mf file.");
    }
    return {
      ok: true,
      filePath: absInput,
      prepDir,
      parts: extracted.map((p) => ({
        id: p.id,
        name: p.name,
        facets: p.facets,
        defaultColor: p.defaultColor,
        stlPath: p.stlPath,
        stlBase64: p.stlBuffer.toString("base64"),
      })),
      scaleFigureStlBase64,
      scaleFigureName: figPath ? path.basename(figPath) : undefined,
    };
  }

  // .scad source: export lazy-union .3mf first so separate objects & colors are preserved
  const tmp3mf = path.join(prepDir, "model.3mf");
  const exp3mf = await exportModelFile({
    filePath: absInput,
    outputPath: tmp3mf,
    format: "3mf",
    workspaceDir: path.dirname(absInput),
    lazyUnion: true,
    groupByColorAssembly: false,
    overrides: opts.overrides,
  });

  if (exp3mf.bytes > 0 && exp3mf.errors.length === 0) {
    try {
      const threeMfBuf = await fs.readFile(tmp3mf);
      const extracted = await extractPartsFrom3mf(threeMfBuf, prepDir);
      await fs.unlink(tmp3mf).catch(() => {});
      if (extracted.length > 0) {
        return {
          ok: true,
          filePath: absInput,
          prepDir,
          parts: extracted.map((p) => ({
            id: p.id,
            name: p.name,
            facets: p.facets,
            defaultColor: p.defaultColor,
            stlPath: p.stlPath,
            stlBase64: p.stlBuffer.toString("base64"),
          })),
          scaleFigureStlBase64,
          scaleFigureName: figPath ? path.basename(figPath) : undefined,
        };
      }
    } catch {
      // fall through to STL fallback if 3mf parsing failed
    }
  }

  // Fallback: single binary STL
  const tmpStl = path.join(prepDir, "part_0.stl");
  const expStl = await exportModelFile({
    filePath: absInput,
    outputPath: tmpStl,
    format: "stl",
    workspaceDir: path.dirname(absInput),
    overrides: opts.overrides,
  });
  if (expStl.bytes === 0 || expStl.errors.length > 0) {
    throw new Error(
      expStl.errors.length > 0
        ? expStl.errors.join("\n")
        : "OpenSCAD produced empty geometry for Studio Render."
    );
  }
  const rawStl = await fs.readFile(tmpStl);
  return {
    ok: true,
    filePath: absInput,
    prepDir,
    parts: [
      {
        id: "part_0",
        name: path.basename(absInput, path.extname(absInput)),
        facets: expStl.stats?.facets ?? 0,
        defaultColor: "#c8a86b",
        stlPath: tmpStl,
        stlBase64: rawStl.toString("base64"),
      },
    ],
    scaleFigureStlBase64,
    scaleFigureName: figPath ? path.basename(figPath) : undefined,
  };
}

export async function renderStudioScene(
  opts: StudioRenderOptions
): Promise<StudioRenderResult> {
  const blenderBin = await findBlenderExecutable();
  const studioDir = path.join(opts.dataDir, "studio_renders");
  await fs.mkdir(studioDir, { recursive: true });

  const hash = crypto
    .createHash("sha1")
    .update(`${opts.filePath ?? "parts"}|${Date.now()}|${Math.random()}`)
    .digest("hex")
    .slice(0, 12);

  let partsToRender = opts.parts?.filter((p) => p.visible !== false && p.stlPath);
  let cleanupPrepDir: string | undefined;

  if (!partsToRender || partsToRender.length === 0) {
    if (!opts.filePath) {
      throw new Error("No input file or parts provided for Studio Render.");
    }
    const prep = await prepareStudioModel({
      filePath: opts.filePath,
      workspaceDir: opts.workspaceDir,
      dataDir: opts.dataDir,
      overrides: opts.overrides,
      scaleFigurePath: opts.scaleFigurePath,
    });
    cleanupPrepDir = prep.prepDir;
    partsToRender = prep.parts.map((p, idx) => ({
      id: p.id,
      name: p.name,
      stlPath: p.stlPath,
      color: idx === 0 && opts.modelColor ? opts.modelColor : p.defaultColor,
      finish: opts.modelFinish ?? "matte",
      layerLines: opts.layerLines !== false,
      visible: true,
    }));
  }

  const scriptPath = path.join(PLUGIN_ROOT_DIR, "server", "scripts", "studio_render.py");
  if (!(await fileExists(scriptPath))) {
    throw new Error(`Bundled studio_render.py missing at ${scriptPath}`);
  }

  const bundledFig = path.join(PLUGIN_ROOT_DIR, "assets", "scale_figure_32mm.stl");
  const figPath =
    opts.scaleFigurePath && opts.scaleFigurePath.trim() && (await fileExists(opts.scaleFigurePath.trim()))
      ? opts.scaleFigurePath.trim()
      : (await fileExists(bundledFig))
        ? bundledFig
        : undefined;

  const outPng = opts.outputPath
    ? path.resolve(opts.workspaceDir, opts.outputPath)
    : path.join(studioDir, `studio_${hash}.png`);
  await fs.mkdir(path.dirname(outPng), { recursive: true });

  const cfgPath = path.join(studioDir, `cfg_${hash}.json`);
  const cfgPayload = {
    parts: partsToRender,
    outPath: outPng,
    modelColor: opts.modelColor ?? "#c8a86b",
    modelFinish: opts.modelFinish ?? "matte",
    layerLines: opts.layerLines !== false,
    tabletop: opts.tabletop ?? "oak",
    includeScaleFigure: opts.includeScaleFigure !== false,
    scaleFigurePath: figPath,
    scaleFigureSide: opts.scaleFigureSide ?? "right",
    scaleFigureColor: opts.scaleFigureColor ?? "#7a828e",
    cameraAngle: opts.cameraAngle ?? "hero",
    ...(opts.cameraDir ? { cameraDir: opts.cameraDir } : {}),
    ...(opts.cameraPos ? { cameraPos: opts.cameraPos } : {}),
    ...(opts.cameraTarget ? { cameraTarget: opts.cameraTarget } : {}),
    aspectRatio: opts.aspectRatio ?? "4:3",
    quality: opts.quality ?? "fast",
  };
  await fs.writeFile(cfgPath, JSON.stringify(cfgPayload), "utf-8");

  const t0 = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(
      blenderBin,
      ["--background", "--python", scriptPath, "--", cfgPath],
      {
        timeout: 180_000,
        maxBuffer: 16 * 1024 * 1024,
      }
    );
    const combined = `${stdout ?? ""}\n${stderr ?? ""}`;
    let parsedMeta: { renderTimeMs?: number; device?: string; samples?: number } = {};
    for (const line of combined.split(/\r?\n/)) {
      const t = line.trim();
      if (t.startsWith("{") && t.endsWith("}")) {
        try {
          parsedMeta = JSON.parse(t) as typeof parsedMeta;
        } catch {
          // ignore non-json lines
        }
      }
    }

    if (!(await fileExists(outPng))) {
      throw new Error(`Blender exited without creating ${outPng}.\n${combined.slice(-800)}`);
    }

    const raw = await fs.readFile(outPng);
    return {
      ok: true,
      outputPath: outPng,
      dataUrl: `data:image/png;base64,${raw.toString("base64")}`,
      renderTimeMs: parsedMeta.renderTimeMs ?? Date.now() - t0,
      device: parsedMeta.device ?? "GPU",
      samples: parsedMeta.samples ?? (cfgPayload.quality === "high" ? 112 : 36),
      blenderPath: blenderBin,
    };
  } finally {
    await fs.unlink(cfgPath).catch(() => {});
    if (cleanupPrepDir) {
      await fs.rm(cleanupPrepDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
