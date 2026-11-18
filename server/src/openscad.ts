import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import * as crypto from "node:crypto";

const execFileAsync = promisify(execFile);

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

export async function buildOpenScadEnv(workspaceDir?: string): Promise<NodeJS.ProcessEnv> {
  const libPaths: string[] = [];
  if (workspaceDir) {
    const wsLibs = path.join(workspaceDir, "libraries");
    if (await fileExists(wsLibs)) libPaths.push(wsLibs);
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
  const skipDirs = new Set([
    "libraries",
    "backups",
    "node_modules",
    ".git",
    ".previews",
    ".agents",
    "dist",
    "build",
  ]);

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 4) return;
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
          await walk(full, depth + 1);
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".scad")) {
        try {
          const st = await fs.stat(full);
          results.push({
            name: entry.name,
            relativePath: path.relative(workspaceDir, full).replace(/\\/g, "/"),
            fullPath: full,
            mtimeMs: st.mtimeMs,
            size: st.size,
          });
        } catch {
          // ignore unreadable file
        }
      }
    }
  }

  await walk(workspaceDir, 0);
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
  const round2 = (n: number) => Math.round(n * 100) / 100;

  return {
    facets,
    bbox: {
      min: [round2(minX), round2(minY), round2(minZ)],
      max: [round2(maxX), round2(maxY), round2(maxZ)],
      size: [round2(maxX - minX), round2(maxY - minY), round2(maxZ - minZ)],
    },
    volumeMm3: round2(Math.abs(rawVol)),
    volumeCm3: Math.round((Math.abs(rawVol) / 1000) * 1000) / 1000,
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
  const round2 = (n: number) => Math.round(n * 100) / 100;

  return {
    buffer: outBuf,
    hasCustomColors,
    hasAlpha,
    stats: {
      facets: triCount,
      bbox: {
        min: [round2(minX), round2(minY), round2(minZ)],
        max: [round2(maxX), round2(maxY), round2(maxZ)],
        size: [round2(maxX - minX), round2(maxY - minY), round2(maxZ - minZ)],
      },
      volumeMm3: round2(Math.abs(rawVol)),
      volumeCm3: Math.round((Math.abs(rawVol) / 1000) * 1000) / 1000,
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
  format: "stl" | "3mf"
): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const ext = format === "3mf" ? "3mf" : "stl";
  const filter =
    ext === "3mf"
      ? "3MF files (*.3mf)|*.3mf|All files (*.*)|*.*"
      : "STL files (*.stl)|*.stl|All files (*.*)|*.*";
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

export async function exportModelFile(opts: {
  filePath: string;
  outputPath?: string;
  format?: "stl" | "asciistl" | "3mf";
  workspaceDir: string;
  lazyUnion?: boolean;
  overrides?: Record<string, unknown>;
}): Promise<{
  outputPath: string;
  format: string;
  bytes: number;
  compileTimeMs: number;
  stats: MeshStats | null;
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
  if (await fileExists(absOut)) {
    const buf = await fs.readFile(absOut);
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
