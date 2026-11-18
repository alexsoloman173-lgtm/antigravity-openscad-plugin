import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);

// ../../../.gemini/config/plugins/openscad/server/src/standalone.ts
import * as http from "node:http";
import * as fs3 from "node:fs";
import * as path3 from "node:path";
import * as os3 from "node:os";
import { fileURLToPath } from "node:url";

// ../../../.gemini/config/plugins/openscad/server/src/web_handlers.ts
import { spawn } from "node:child_process";
import * as fs2 from "node:fs/promises";
import * as path2 from "node:path";
import * as os2 from "node:os";

// ../../../.gemini/config/plugins/openscad/server/src/openscad.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import * as crypto from "node:crypto";
var execFileAsync = promisify(execFile);
var cachedOpenScadInfo = null;
var stlCache = /* @__PURE__ */ new Map();
var MAX_CACHE_ENTRIES = 24;
async function fileExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
async function findOpenScad() {
  if (cachedOpenScadInfo && await fileExists(cachedOpenScadInfo.binPath)) {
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
    "openscad"
  ].filter((v) => Boolean(v));
  let resolvedBin = null;
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (await fileExists(candidate)) {
        resolvedBin = candidate;
        break;
      }
    } else {
      try {
        await execFileAsync(candidate, ["--version"], { timeout: 5e3 });
        resolvedBin = candidate;
        break;
      } catch {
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
    const vRes = await execFileAsync(resolvedBin, ["--version"], { timeout: 5e3 });
    const text = `${vRes.stdout}
${vRes.stderr}`.trim();
    const m = text.match(/OpenSCAD version\s+([^\s]+)/i);
    version = m ? m[1] : text || "unknown";
  } catch (err) {
    const e = err;
    const text = `${e.stdout ?? ""}
${e.stderr ?? ""}`;
    const m = text.match(/OpenSCAD version\s+([^\s]+)/i);
    if (m) version = m[1];
  }
  let helpText = "";
  try {
    const hRes = await execFileAsync(resolvedBin, ["--help"], { timeout: 5e3 });
    helpText = `${hRes.stdout}
${hRes.stderr}`;
  } catch (err) {
    const e = err;
    helpText = `${e.stdout ?? ""}
${e.stderr ?? ""}`;
  }
  cachedOpenScadInfo = {
    binPath: resolvedBin,
    version,
    supportsManifold: /--backend\b/i.test(helpText) && /manifold/i.test(helpText),
    supportsLazyUnion: /lazy-union/i.test(helpText)
  };
  return cachedOpenScadInfo;
}
async function buildOpenScadEnv(workspaceDir) {
  const libPaths = [];
  if (workspaceDir) {
    const wsLibs = path.join(workspaceDir, "libraries");
    if (await fileExists(wsLibs)) libPaths.push(wsLibs);
  }
  const userDocsLibs = [
    path.join(os.homedir(), "OneDrive", "Documents", "OpenSCAD", "libraries"),
    path.join(os.homedir(), "Documents", "OpenSCAD", "libraries"),
    path.join(os.homedir(), ".local", "share", "OpenSCAD", "libraries")
  ];
  for (const p of userDocsLibs) {
    if (await fileExists(p) && !libPaths.includes(p)) {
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
    ...libPaths.length > 0 ? { OPENSCADPATH: libPaths.join(path.delimiter) } : {}
  };
}
async function listScadFiles(workspaceDir) {
  const results = [];
  const skipDirs = /* @__PURE__ */ new Set([
    "libraries",
    "backups",
    "node_modules",
    ".git",
    ".previews",
    ".agents",
    "dist",
    "build"
  ]);
  async function walk(dir, depth) {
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
            size: st.size
          });
        } catch {
        }
      }
    }
  }
  await walk(workspaceDir, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}
function parseOpenScadOutput(raw) {
  const errors = [];
  const warnings = [];
  const echos = [];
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
function stripQuotes(s) {
  if (s.startsWith('"') && s.endsWith('"') || s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1);
  }
  return s;
}
function parseCustomizerParams(source) {
  const params = [];
  const lines = source.split(/\r?\n/);
  let currentGroup = "Parameters";
  let pendingComment = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(module|function)\s+[A-Za-z_]\w*\s*\(/.test(trimmed) || /^(union|difference|intersection|hull|minkowski|translate|rotate|scale|mirror|linear_extrude|rotate_extrude|cube|sphere|cylinder|polyhedron|cuboid|cyl|diff|attachable)\s*\(/.test(
      trimmed
    ) || trimmed.startsWith("{")) {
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
    if (currentGroup.toLowerCase() === "hidden" || name.startsWith("$")) {
      pendingComment = "";
      continue;
    }
    let value;
    let baseType = null;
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
      value = JSON.parse(rawValue);
      baseType = "vector";
    }
    if (!baseType) {
      pendingComment = "";
      continue;
    }
    let description = pendingComment;
    let min;
    let max;
    let step;
    let options;
    let finalType = baseType;
    const specMatch = inlineComment.match(/^\[([^\]]+)\](?:\s*(.*))?$/);
    if (specMatch) {
      const specBody = specMatch[1].trim();
      const trailingDesc = (specMatch[2] ?? "").trim();
      if (trailingDesc) {
        description = description ? `${description} \u2014 ${trailingDesc}` : trailingDesc;
      }
      if (specBody.includes(",") || baseType === "string") {
        const parts = specBody.split(",").map((s) => s.trim()).filter(Boolean);
        options = parts.map((p) => {
          const colonIdx = p.indexOf(":");
          if (colonIdx !== -1) {
            const rawVal = stripQuotes(p.slice(0, colonIdx).trim());
            const label = stripQuotes(p.slice(colonIdx + 1).trim());
            return {
              value: baseType === "number" && /^-?\d+(?:\.\d+)?$/.test(rawVal) ? Number(rawVal) : rawVal,
              label
            };
          }
          const clean = stripQuotes(p);
          return {
            value: baseType === "number" && /^-?\d+(?:\.\d+)?$/.test(clean) ? Number(clean) : clean,
            label: clean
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
      description = description ? `${description} \u2014 ${inlineComment}` : inlineComment;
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
      description
    });
    pendingComment = "";
  }
  return params;
}
function analyzeBinaryStl(buffer) {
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
      invertedNormals: false
    };
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let signedVol6 = 0;
  const checkEdges = facets <= 25e4;
  const directedEdges = checkEdges ? /* @__PURE__ */ new Map() : null;
  const q = (v) => Math.round(v * 1e4);
  const addEdge = (ax, ay, az, bx, by, bz) => {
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
  let watertight = null;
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
  const round2 = (n) => Math.round(n * 100) / 100;
  return {
    facets,
    bbox: {
      min: [round2(minX), round2(minY), round2(minZ)],
      max: [round2(maxX), round2(maxY), round2(maxZ)],
      size: [round2(maxX - minX), round2(maxY - minY), round2(maxZ - minZ)]
    },
    volumeMm3: round2(Math.abs(rawVol)),
    volumeCm3: Math.round(Math.abs(rawVol) / 1e3 * 1e3) / 1e3,
    watertight,
    boundaryEdges,
    nonManifoldEdges,
    invertedNormals: rawVol < -1e-3
  };
}
function parseOffToColorMesh(offText) {
  const lines = offText.split(/\r?\n/);
  let lineIdx = 0;
  const nextDataTokens = () => {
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
  const triIndices = [];
  const triColors = [];
  let hasCustomColors = false;
  let hasAlpha = false;
  const clampByte = (rawStr, isFloatNorm) => {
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
      const isFloatNorm = hasDot && Number(rs) <= 1 && Number(gs) <= 1 && Number(bs) <= 1;
      r = clampByte(rs, isFloatNorm);
      g = clampByte(gs, isFloatNorm);
      b = clampByte(bs, isFloatNorm);
      if (extra >= 4) {
        const as = t[cOff + 3];
        const aNorm = isFloatNorm || as.includes(".") && Number(as) <= 1;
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
  const checkManifold = triCount <= 2e5;
  const useIntEdgeKey = checkManifold && numVerts < 67e6;
  const intEdges = useIntEdgeKey ? /* @__PURE__ */ new Map() : null;
  const strEdges = checkManifold && !useIntEdgeKey ? /* @__PURE__ */ new Map() : null;
  const EDGE_MUL = 67108864;
  const addEdge = (u, v) => {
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
  let watertight = null;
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
  const round2 = (n) => Math.round(n * 100) / 100;
  return {
    buffer: outBuf,
    hasCustomColors,
    hasAlpha,
    stats: {
      facets: triCount,
      bbox: {
        min: [round2(minX), round2(minY), round2(minZ)],
        max: [round2(maxX), round2(maxY), round2(maxZ)],
        size: [round2(maxX - minX), round2(maxY - minY), round2(maxZ - minZ)]
      },
      volumeMm3: round2(Math.abs(rawVol)),
      volumeCm3: Math.round(Math.abs(rawVol) / 1e3 * 1e3) / 1e3,
      watertight,
      boundaryEdges,
      nonManifoldEdges,
      invertedNormals: rawVol < -1e-3
    }
  };
}
function formatOverrideArgs(overrides) {
  if (!overrides) return [];
  const args = [];
  for (const [key, val] of Object.entries(overrides)) {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) continue;
    let formatted;
    if (typeof val === "number" && Number.isFinite(val)) {
      formatted = `${key}=${val}`;
    } else if (typeof val === "boolean") {
      formatted = `${key}=${val ? "true" : "false"}`;
    } else if (typeof val === "string") {
      const escaped = val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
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
function getCachedStl(modelId) {
  return stlCache.get(modelId);
}
function putCachedStl(modelId, buffer, result) {
  if (stlCache.has(modelId)) stlCache.delete(modelId);
  stlCache.set(modelId, { buffer, result });
  while (stlCache.size > MAX_CACHE_ENTRIES) {
    const oldest = stlCache.keys().next().value;
    if (oldest) stlCache.delete(oldest);
  }
}
var MAX_SOURCE_CHARS = 512e3;
function trimSourceText(src) {
  return src.length <= MAX_SOURCE_CHARS ? src : `${src.slice(0, MAX_SOURCE_CHARS)}
// ... truncated (>512 KB) ...
`;
}
async function findLocalIncludedFiles(sourceText, fileDir, workspaceDir) {
  const results = [];
  const seen = /* @__PURE__ */ new Set();
  const re = /^\s*(?:use|include)\s*<([^>]+)>/gm;
  const searchDirs = [
    fileDir,
    path.join(workspaceDir, "libraries"),
    path.join(os.homedir(), "OneDrive", "Documents", "OpenSCAD", "libraries"),
    path.join(os.homedir(), "Documents", "OpenSCAD", "libraries")
  ];
  let m;
  while ((m = re.exec(sourceText)) !== null) {
    const ref = m[1].trim();
    if (!ref || /^bosl2[/\\]/i.test(ref)) continue;
    for (const dir of searchDirs) {
      const candidate = path.resolve(dir, ref);
      const normKey = candidate.toLowerCase();
      if (seen.has(normKey)) break;
      if (candidate.toLowerCase().endsWith(".scad") && await fileExists(candidate)) {
        seen.add(normKey);
        results.push({ label: ref.replace(/\\/g, "/"), fullPath: candidate });
        break;
      }
    }
  }
  return results;
}
async function readScadSource(filePath, workspaceDir) {
  const abs = path.resolve(workspaceDir, filePath);
  if (!abs.toLowerCase().endsWith(".scad")) {
    throw new Error("Only .scad source files can be read.");
  }
  const allowedRoots = [
    path.resolve(workspaceDir),
    path.dirname(path.resolve(workspaceDir)),
    path.join(os.homedir(), "OneDrive", "Documents", "OpenSCAD"),
    path.join(os.homedir(), "Documents", "OpenSCAD")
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
    sourceCode: trimSourceText(raw)
  };
}
async function compileToStl(opts) {
  const info = await findOpenScad();
  await fs.mkdir(opts.dataDir, { recursive: true });
  let targetFile = opts.filePath;
  let sourceText = "";
  let mtimeMs = Date.now();
  if (opts.scadCode !== void 0) {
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
  const includedFiles = wantSource ? await findLocalIncludedFiles(sourceText, path.dirname(targetFile), opts.workspaceDir) : void 0;
  let includeMtimeSig = "";
  if (includedFiles && includedFiles.length > 0) {
    const incMtimes = [];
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
  const modelId = crypto.createHash("sha1").update(`${targetFile}|${mtimeMs}${includeMtimeSig}|${JSON.stringify(overrides)}`).digest("hex").slice(0, 14);
  const outOffPath = path.join(opts.dataDir, `model_${modelId}_${Date.now()}.off`);
  const env = await buildOpenScadEnv(opts.workspaceDir);
  const backendUsed = info.supportsManifold ? "Manifold" : "CGAL";
  const offArgs = [
    "-o",
    outOffPath,
    "--export-format",
    "off",
    ...info.supportsManifold ? ["--backend=Manifold", "--summary=cache"] : [],
    ...formatOverrideArgs(overrides),
    targetFile
  ];
  const t0 = Date.now();
  let rawLog = "";
  let exitOk = true;
  try {
    const res = await execFileAsync(info.binPath, offArgs, {
      cwd: path.dirname(targetFile),
      env,
      timeout: 12e4,
      maxBuffer: 16 * 1024 * 1024
    });
    rawLog = `${res.stdout ?? ""}
${res.stderr ?? ""}`.trim();
  } catch (err) {
    exitOk = false;
    const e = err;
    rawLog = `${e.stdout ?? ""}
${e.stderr ?? ""}
${e.message ?? ""}`.trim();
  }
  const parsed = parseOpenScadOutput(rawLog);
  const emptyGeometry = /Current top level object is empty/i.test(rawLog);
  const cgalMatch = rawLog.match(/CGAL Polyhedrons in cache:\s*(\d+)/i);
  const cgalPolyhedrons = cgalMatch ? Number(cgalMatch[1]) : void 0;
  let buffer = Buffer.alloc(0);
  let stats = null;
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
    }
    await fs.unlink(outOffPath).catch(() => {
    });
  }
  if (!isColorMesh && exitOk && parsed.errors.length === 0 && !emptyGeometry) {
    const outStlPath = path.join(opts.dataDir, `model_${modelId}_${Date.now()}.stl`);
    const stlArgs = [
      "-o",
      outStlPath,
      "--export-format",
      "binstl",
      ...info.supportsManifold ? ["--backend=Manifold"] : [],
      ...formatOverrideArgs(overrides),
      targetFile
    ];
    try {
      await execFileAsync(info.binPath, stlArgs, {
        cwd: path.dirname(targetFile),
        env,
        timeout: 12e4,
        maxBuffer: 16 * 1024 * 1024
      });
      if (await fileExists(outStlPath)) {
        buffer = await fs.readFile(outStlPath);
        stats = analyzeBinaryStl(buffer);
      }
    } catch {
    } finally {
      await fs.unlink(outStlPath).catch(() => {
      });
    }
  }
  const compileTimeMs = Date.now() - t0;
  const minValidLen = isColorMesh ? 52 : 84;
  const success = exitOk && parsed.errors.length === 0 && !emptyGeometry && buffer.length >= minValidLen;
  const result = {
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
    ...cgalPolyhedrons !== void 0 ? { cgalPolyhedrons } : {},
    stlByteLength: buffer.length,
    ...wantSource ? { sourceCode: trimSourceText(sourceText) } : {},
    ...includedFiles && includedFiles.length > 0 ? { includedFiles } : {}
  };
  if (buffer.length >= minValidLen) {
    putCachedStl(modelId, buffer, result);
  }
  return result;
}
async function pickSaveFileDialog(defaultDir, defaultFileName, format) {
  if (process.platform !== "win32") return null;
  const ext = format === "3mf" ? "3mf" : "stl";
  const filter = ext === "3mf" ? "3MF files (*.3mf)|*.3mf|All files (*.*)|*.*" : "STL files (*.stl)|*.stl|All files (*.*)|*.*";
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
    "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.FileName }"
  ].join(" ");
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-STA", "-Command", psScript],
      { timeout: 12e4 }
    );
    const chosen = (stdout ?? "").trim();
    return chosen ? chosen : null;
  } catch {
    return null;
  }
}
async function exportModelFile(opts) {
  const info = await findOpenScad();
  const absScad = path.resolve(opts.workspaceDir, opts.filePath);
  const format = opts.format ?? "stl";
  const ext = format === "3mf" ? ".3mf" : ".stl";
  const defaultOut = absScad.replace(/\.scad$/i, "") + ext;
  const absOut = opts.outputPath ? path.resolve(opts.workspaceDir, opts.outputPath) : defaultOut;
  await fs.mkdir(path.dirname(absOut), { recursive: true });
  const args = [
    "-o",
    absOut,
    ...format === "stl" ? ["--export-format", "binstl"] : [],
    ...format === "asciistl" ? ["--export-format", "asciistl"] : [],
    ...info.supportsManifold ? ["--backend=Manifold"] : [],
    ...opts.lazyUnion && info.supportsLazyUnion ? ["--enable=lazy-union"] : [],
    ...formatOverrideArgs(opts.overrides),
    absScad
  ];
  const env = await buildOpenScadEnv(opts.workspaceDir);
  const t0 = Date.now();
  let rawLog = "";
  try {
    const res = await execFileAsync(info.binPath, args, {
      cwd: path.dirname(absScad),
      env,
      timeout: 12e4,
      maxBuffer: 16 * 1024 * 1024
    });
    rawLog = `${res.stdout ?? ""}
${res.stderr ?? ""}`.trim();
  } catch (err) {
    const e = err;
    rawLog = `${e.stdout ?? ""}
${e.stderr ?? ""}
${e.message ?? ""}`.trim();
  }
  const compileTimeMs = Date.now() - t0;
  const parsed = parseOpenScadOutput(rawLog);
  let bytes = 0;
  let stats = null;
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
    rawLog
  };
}
async function saveParamsToScad(filePath, overrides) {
  const original = await fs.readFile(filePath, "utf-8");
  const lines = original.split(/\r?\n/);
  const updatedKeys = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([^;]+);(.*)$/);
    if (!m) continue;
    const [, indent, name, , rest] = m;
    if (!(name in overrides)) continue;
    const val = overrides[name];
    let serialized;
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

// ../../../.gemini/config/plugins/openscad/server/src/web_handlers.ts
async function dirExists(p) {
  try {
    return (await fs2.stat(p)).isDirectory();
  } catch {
    return false;
  }
}
async function fileExists2(p) {
  try {
    return (await fs2.stat(p)).isFile();
  } catch {
    return false;
  }
}
function createViewerHandlers(opts) {
  const stateFile = path2.join(opts.dataDir, "state.json");
  let latestModel = null;
  const knownWsFiles = /* @__PURE__ */ new Map();
  async function detectNewlyCreatedScadFile(wsDir) {
    const key = path2.resolve(wsDir).toLowerCase();
    let tracker = knownWsFiles.get(key);
    const now = Date.now();
    if (!tracker) {
      const initial = await listScadFiles(wsDir);
      knownWsFiles.set(key, {
        paths: new Set(initial.map((f) => f.fullPath.toLowerCase())),
        initMs: now,
        lastScanMs: now
      });
      return null;
    }
    if (now - tracker.lastScanMs < 1100) return null;
    tracker.lastScanMs = now;
    const current = await listScadFiles(wsDir);
    let newestCreated = null;
    for (const f of current) {
      const norm = f.fullPath.toLowerCase();
      if (!tracker.paths.has(norm)) {
        tracker.paths.add(norm);
        if (f.name !== "scratch_preview.scad" && f.mtimeMs >= tracker.initMs - 2e3) {
          if (!newestCreated || f.mtimeMs > newestCreated.mtimeMs) {
            newestCreated = f;
          }
        }
      }
    }
    return newestCreated;
  }
  function isPathInside(rootDir, targetPath) {
    const rel = path2.relative(path2.resolve(rootDir), path2.resolve(targetPath));
    return rel !== "" && !rel.startsWith("..") && !path2.isAbsolute(rel);
  }
  async function loadState() {
    try {
      return JSON.parse(await fs2.readFile(stateFile, "utf-8"));
    } catch {
      return {};
    }
  }
  async function saveState(patch) {
    try {
      await fs2.mkdir(opts.dataDir, { recursive: true });
      const prev = await loadState();
      const tmp = `${stateFile}.${process.pid}.tmp`;
      await fs2.writeFile(tmp, JSON.stringify({ ...prev, ...patch }, null, 2), "utf-8");
      await fs2.rename(tmp, stateFile);
    } catch {
    }
  }
  async function resolveWorkspaceDir(explicit) {
    if (explicit && await dirExists(explicit)) return path2.resolve(explicit);
    if (opts.defaultWorkspace && await dirExists(opts.defaultWorkspace)) {
      return path2.resolve(opts.defaultWorkspace);
    }
    const st = await loadState();
    if (st.lastWorkspaceDir && await dirExists(st.lastWorkspaceDir)) {
      return st.lastWorkspaceDir;
    }
    const candidates = [
      path2.join(os2.homedir(), "OneDrive", "Documents", "OpenSCAD"),
      path2.join(os2.homedir(), "Documents", "OpenSCAD")
    ];
    for (const c of candidates) {
      if (await dirExists(c)) return c;
    }
    return os2.homedir();
  }
  async function compileAndTrack(args) {
    let wsDir = await resolveWorkspaceDir(args.workspaceDir);
    let targetPath = args.filePath;
    if (targetPath && !path2.isAbsolute(targetPath)) {
      targetPath = path2.resolve(wsDir, targetPath);
    }
    if (targetPath && args.workspaceDir === void 0 && !isPathInside(wsDir, targetPath)) {
      const parent = path2.dirname(targetPath);
      if (await dirExists(parent)) wsDir = parent;
    }
    let availableFiles = await listScadFiles(wsDir);
    if (!targetPath) {
      if (opts.defaultFile && await fileExists2(opts.defaultFile)) {
        targetPath = path2.resolve(opts.defaultFile);
      } else {
        const st = await loadState();
        if (st.lastFilePath && await fileExists2(st.lastFilePath)) {
          targetPath = st.lastFilePath;
        } else if (availableFiles.length > 0) {
          targetPath = availableFiles[0].fullPath;
        }
      }
    }
    if (!targetPath) {
      return { model: null, availableFiles, workspaceDir: wsDir };
    }
    const model = await compileToStl({
      filePath: targetPath,
      workspaceDir: wsDir,
      dataDir: opts.dataDir,
      overrides: args.overrides
    });
    latestModel = model;
    if (!args.skipSaveState) {
      await saveState({
        lastFilePath: model.filePath,
        lastWorkspaceDir: wsDir,
        lastOverrides: args.overrides ?? {}
      });
    }
    if (!availableFiles.some((f) => f.fullPath.toLowerCase() === model.filePath.toLowerCase())) {
      availableFiles = await listScadFiles(wsDir);
    }
    return { model, availableFiles, workspaceDir: wsDir };
  }
  return {
    async getHtml(injectPreload) {
      const raw = await fs2.readFile(opts.previewHtmlPath, "utf-8");
      return injectPreload ? raw.replace("<script>", '<script src="/preload.js"></script><script>') : raw;
    },
    async handleApi(apiName, data) {
      switch (apiName) {
        case "app_get_state": {
          const st = await loadState();
          const wsDir = typeof data.workspaceDir === "string" ? data.workspaceDir : void 0;
          const validTabs = [];
          for (const tp of st.openTabs ?? []) {
            if (typeof tp === "string" && await fileExists2(tp)) validTabs.push(tp);
          }
          if (latestModel && (!st.lastFilePath || st.lastFilePath.toLowerCase() === latestModel.filePath.toLowerCase())) {
            const availableFiles = await listScadFiles(wsDir ?? latestModel.workspaceDir);
            return {
              structuredContent: {
                model: latestModel,
                availableFiles,
                workspaceDir: wsDir ?? latestModel.workspaceDir,
                openTabs: validTabs,
                mcpUpdateSeq: st.mcpUpdateSeq ?? 0,
                ...st.lastAgentMeta ? { agentMeta: st.lastAgentMeta } : {},
                ...st.lastAgentMeta?.cameraPreset ? { cameraPreset: st.lastAgentMeta.cameraPreset } : {}
              }
            };
          }
          const payload = await compileAndTrack({
            workspaceDir: wsDir,
            overrides: st.lastOverrides
          });
          return {
            structuredContent: {
              ...payload,
              openTabs: validTabs,
              mcpUpdateSeq: st.mcpUpdateSeq ?? 0,
              ...st.lastAgentMeta ? { agentMeta: st.lastAgentMeta } : {},
              ...st.lastAgentMeta?.cameraPreset ? { cameraPreset: st.lastAgentMeta.cameraPreset } : {}
            }
          };
        }
        case "app_get_mesh": {
          const modelId = String(data.modelId ?? "");
          const entry = getCachedStl(modelId);
          if (!entry) {
            return { isError: true, structuredContent: { missing: true } };
          }
          const buf = entry.buffer;
          const offset = Number(data.offset ?? 0);
          const maxChunk = 2 * 1024 * 1024;
          const len = Math.min(Number(data.length ?? maxChunk), buf.length - offset);
          const slice = buf.subarray(offset, offset + len);
          return {
            structuredContent: {
              modelId,
              totalBytes: buf.length,
              offset,
              chunkBytes: len,
              hasMore: offset + len < buf.length,
              base64: slice.toString("base64")
            }
          };
        }
        case "app_compile": {
          const payload = await compileAndTrack({
            filePath: typeof data.filePath === "string" ? data.filePath : void 0,
            workspaceDir: typeof data.workspaceDir === "string" ? data.workspaceDir : void 0,
            overrides: data.overrides ?? {}
          });
          return { structuredContent: payload };
        }
        case "app_poll_watch": {
          const filePath = String(data.filePath ?? "");
          const lastMtimeMs = Number(data.lastMtimeMs ?? 0);
          const lastMcpSeq = typeof data.lastMcpSeq === "number" ? data.lastMcpSeq : void 0;
          const watchedIncludes = Array.isArray(data.watchedIncludes) ? data.watchedIncludes.filter((x) => typeof x === "string") : [];
          const lastIncludeMaxMs = Number(data.lastIncludeMaxMs ?? 0);
          const tabs = Array.isArray(data.tabs) ? data.tabs : [];
          const persisted = await loadState();
          const mcpSeq = persisted.mcpUpdateSeq ?? 0;
          if (lastMcpSeq !== void 0 && mcpSeq !== lastMcpSeq && persisted.lastFilePath && await fileExists2(persisted.lastFilePath)) {
            const payload = await compileAndTrack({
              filePath: persisted.lastFilePath,
              workspaceDir: typeof data.workspaceDir === "string" ? data.workspaceDir : persisted.lastWorkspaceDir,
              overrides: persisted.lastOverrides ?? {},
              skipSaveState: true
            });
            return {
              structuredContent: {
                changed: true,
                mcpSwitched: true,
                mcpUpdateSeq: mcpSeq,
                ...persisted.lastAgentMeta ? { agentMeta: persisted.lastAgentMeta } : {},
                ...persisted.lastAgentMeta?.cameraPreset ? { cameraPreset: persisted.lastAgentMeta.cameraPreset } : {},
                ...payload
              }
            };
          }
          const scanWs = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const newlyCreated = await detectNewlyCreatedScadFile(scanWs);
          if (newlyCreated) {
            const payload = await compileAndTrack({
              filePath: newlyCreated.fullPath,
              workspaceDir: scanWs,
              overrides: {}
            });
            const autoMeta = {
              seq: Date.now(),
              timestamp: Date.now(),
              stepSummary: `Opened newly created ${newlyCreated.name}`,
              active: true
            };
            return {
              structuredContent: {
                changed: true,
                mcpSwitched: true,
                mcpUpdateSeq: mcpSeq,
                agentMeta: autoMeta,
                ...payload
              }
            };
          }
          const stalePaths = [];
          for (const t of tabs) {
            if (typeof t.filePath !== "string" || typeof t.lastMtimeMs !== "number") continue;
            if (filePath && t.filePath.toLowerCase() === filePath.toLowerCase()) continue;
            try {
              const stOther = await fs2.stat(t.filePath);
              if (Math.abs(stOther.mtimeMs - t.lastMtimeMs) >= 1) {
                stalePaths.push(t.filePath);
              }
            } catch {
            }
          }
          if (!filePath) {
            return {
              structuredContent: { changed: false, stalePaths, mcpUpdateSeq: mcpSeq }
            };
          }
          try {
            const stFile = await fs2.stat(filePath);
            let curIncMax = 0;
            for (const incPath of watchedIncludes) {
              try {
                const stInc = await fs2.stat(incPath);
                if (stInc.mtimeMs > curIncMax) curIncMax = stInc.mtimeMs;
              } catch {
              }
            }
            const rootChanged = Math.abs(stFile.mtimeMs - lastMtimeMs) >= 1;
            const incChanged = curIncMax > 0 && lastIncludeMaxMs > 0 && Math.abs(curIncMax - lastIncludeMaxMs) >= 1;
            if (!rootChanged && !incChanged) {
              return {
                structuredContent: {
                  changed: false,
                  stalePaths,
                  mcpUpdateSeq: mcpSeq,
                  ...curIncMax > 0 ? { maxIncludeMtimeMs: curIncMax } : {}
                }
              };
            }
            const payload = await compileAndTrack({
              filePath,
              workspaceDir: typeof data.workspaceDir === "string" ? data.workspaceDir : void 0,
              overrides: data.overrides ?? {}
            });
            return {
              structuredContent: {
                changed: true,
                stalePaths,
                mcpUpdateSeq: mcpSeq,
                ...curIncMax > 0 ? { maxIncludeMtimeMs: curIncMax } : {},
                ...payload
              }
            };
          } catch {
            return {
              structuredContent: { changed: false, stalePaths, mcpUpdateSeq: mcpSeq }
            };
          }
        }
        case "app_export": {
          const filePath = String(data.filePath ?? "");
          const format = data.format === "3mf" ? "3mf" : "stl";
          const returnBytes = Boolean(data.returnBytes);
          const pickSavePath = Boolean(data.pickSavePath);
          let targetOut = typeof data.outputPath === "string" && data.outputPath.trim() ? data.outputPath.trim() : void 0;
          if (pickSavePath && !targetOut) {
            const stem = path2.basename(filePath, path2.extname(filePath));
            const chosen = await pickSaveFileDialog(
              path2.dirname(filePath),
              `${stem}.${format}`,
              format
            );
            if (!chosen) {
              return { structuredContent: { cancelled: true } };
            }
            targetOut = chosen;
          }
          if (returnBytes && !targetOut) {
            targetOut = path2.join(opts.dataDir, `tmp_export_${Date.now()}.${format}`);
          }
          const res = await exportModelFile({
            filePath,
            outputPath: targetOut,
            format,
            workspaceDir: path2.dirname(filePath),
            lazyUnion: format === "3mf",
            overrides: data.overrides ?? {}
          });
          if (returnBytes && res.bytes > 0 && res.errors.length === 0) {
            const raw = await fs2.readFile(res.outputPath);
            await fs2.unlink(res.outputPath).catch(() => {
            });
            return {
              structuredContent: {
                ...res,
                base64: raw.toString("base64")
              }
            };
          }
          return {
            isError: res.bytes === 0 || res.errors.length > 0,
            structuredContent: res
          };
        }
        case "app_save_params": {
          const filePath = String(data.filePath ?? "");
          const overrides = data.overrides ?? {};
          const res = await saveParamsToScad(filePath, overrides);
          return { structuredContent: res };
        }
        case "app_get_source": {
          const filePath = String(data.filePath ?? "");
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const res = await readScadSource(filePath, wsDir);
          return { structuredContent: res };
        }
        case "app_sync_tabs": {
          const openTabs = Array.isArray(data.openTabs) ? data.openTabs.filter((x) => typeof x === "string") : [];
          const activeFilePath = typeof data.activeFilePath === "string" ? data.activeFilePath : void 0;
          await saveState({
            openTabs,
            ...activeFilePath ? { lastFilePath: activeFilePath } : {}
          });
          return { structuredContent: { ok: true } };
        }
        case "app_open_standalone": {
          const port = 43210;
          const url = `http://127.0.0.1:${port}/`;
          const wsDir = typeof data.workspaceDir === "string" ? data.workspaceDir : void 0;
          const fPath = typeof data.filePath === "string" ? data.filePath : void 0;
          const openTabs = Array.isArray(data.openFiles) ? data.openFiles.filter((x) => typeof x === "string") : void 0;
          if (fPath || wsDir || openTabs) {
            await saveState({
              ...fPath ? { lastFilePath: fPath } : {},
              ...wsDir ? { lastWorkspaceDir: wsDir } : {},
              ...openTabs ? { openTabs } : {}
            });
          }
          const standaloneJs = path2.join(path2.dirname(opts.previewHtmlPath), "standalone.mjs");
          let diskMtimeMs = 0;
          try {
            diskMtimeMs = (await fs2.stat(standaloneJs)).mtimeMs;
          } catch {
            diskMtimeMs = 0;
          }
          let running = false;
          try {
            const r = await fetch(`${url}healthz`, { signal: AbortSignal.timeout(600) });
            if (r.ok) {
              const info = await r.json().catch(() => ({}));
              if (diskMtimeMs > 0 && info.mtimeMs !== diskMtimeMs) {
                await fetch(`${url}__shutdown`, { method: "POST", signal: AbortSignal.timeout(600) }).catch(() => {
                });
                await new Promise((res) => setTimeout(res, 250));
                running = false;
              } else {
                running = true;
              }
            }
          } catch {
            running = false;
          }
          if (!running) {
            const args = [standaloneJs, `--port=${port}`];
            if (wsDir) args.push(`--workspace=${wsDir}`);
            if (fPath) args.push(`--file=${fPath}`);
            const srv = spawn(process.execPath, args, {
              detached: true,
              windowsHide: true,
              stdio: "ignore"
            });
            srv.unref();
            for (let i = 0; i < 15; i++) {
              await new Promise((r) => setTimeout(r, 150));
              try {
                const r = await fetch(`${url}healthz`, { signal: AbortSignal.timeout(400) });
                if (r.ok) {
                  running = true;
                  break;
                }
              } catch {
              }
            }
          }
          const browserCandidates = [
            path2.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
            path2.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
            path2.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe")
          ];
          let browserBin = null;
          for (const b of browserCandidates) {
            if (await fileExists2(b)) {
              browserBin = b;
              break;
            }
          }
          if (browserBin) {
            const profileDir = path2.join(opts.dataDir, "browser_profile");
            const win = spawn(
              browserBin,
              [
                `--app=${url}`,
                `--user-data-dir=${profileDir}`,
                "--force-dark-mode",
                "--no-first-run",
                "--no-default-browser-check"
              ],
              {
                detached: true,
                windowsHide: false,
                stdio: "ignore"
              }
            );
            win.unref();
          } else {
            const fallback = spawn("cmd.exe", ["/c", "start", "", url], {
              detached: true,
              windowsHide: true,
              stdio: "ignore"
            });
            fallback.unref();
          }
          return { structuredContent: { ok: true, url, serverRunning: running } };
        }
        default:
          return { isError: true, error: `Unknown endpoint: ${apiName}` };
      }
    }
  };
}

// ../../../.gemini/config/plugins/openscad/server/src/standalone.ts
var __dirname = path3.dirname(fileURLToPath(import.meta.url));
var BUILD_MTIME_MS = (() => {
  try {
    return fs3.statSync(fileURLToPath(import.meta.url)).mtimeMs;
  } catch {
    return 0;
  }
})();
var PLUGIN_ROOT = path3.resolve(__dirname, "..", "..");
var DATA_DIR = path3.join(os3.homedir(), ".gemini", "antigravity", "plugin_data", "openscad");
var PREVIEW_HTML_PATH = path3.join(PLUGIN_ROOT, "server", "dist", "preview.html");
function argVal(prefix) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : void 0;
}
var PORT = Number(argVal("--port=") ?? "43210");
var WORKSPACE = argVal("--workspace=");
var FILE = argVal("--file=");
var handlers = createViewerHandlers({
  dataDir: DATA_DIR,
  previewHtmlPath: PREVIEW_HTML_PATH,
  defaultWorkspace: WORKSPACE,
  defaultFile: FILE
});
var ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="24" fill="#14161a"/>
  <g transform="translate(14,14) scale(0.78125)" fill="none">
    <polygon points="64,8 114,36 114,92 64,120 14,92 14,36" fill="#FACC15" fill-opacity="0.22" stroke="#EAB308" stroke-width="6" stroke-linejoin="round"/>
    <polyline points="14,36 64,64 114,36" stroke="#EAB308" stroke-width="6" stroke-linejoin="round"/>
    <line x1="64" y1="64" x2="64" y2="120" stroke="#EAB308" stroke-width="6" stroke-linecap="round"/>
    <circle cx="64" cy="64" r="14" fill="#3B82F6" stroke="#FFFFFF" stroke-width="4"/>
  </g>
</svg>`;
var server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/") {
    try {
      const html = (await handlers.getHtml(false)).replace(
        "</head>",
        `<link rel="manifest" href="/manifest.webmanifest" />
</head>`
      );
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(String(err));
    }
    return;
  }
  if (req.method === "GET" && (url.pathname === "/icon.svg" || url.pathname === "/favicon.ico")) {
    res.writeHead(200, { "Content-Type": "image/svg+xml" });
    res.end(ICON_SVG);
    return;
  }
  if (req.method === "GET" && url.pathname === "/manifest.webmanifest") {
    res.writeHead(200, { "Content-Type": "application/manifest+json; charset=utf-8" });
    res.end(
      JSON.stringify({
        name: "OpenSCAD 3D Live Preview",
        short_name: "OpenSCAD 3D",
        start_url: "/",
        display: "standalone",
        theme_color: "#14161a",
        background_color: "#14161a",
        icons: [
          {
            src: "/icon.svg",
            sizes: "any",
            type: "image/svg+xml"
          }
        ]
      })
    );
    return;
  }
  if (req.method === "GET" && url.pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, mtimeMs: BUILD_MTIME_MS }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/__shutdown") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 200);
    return;
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/")) {
    const apiName = url.pathname.slice("/api/".length);
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", async () => {
      try {
        const data = body ? JSON.parse(body) : {};
        const result = await handlers.handleApi(apiName, data);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ isError: true, error: String(err) }));
      }
    });
    return;
  }
  res.writeHead(404);
  res.end("Not found");
});
server.listen(PORT, "127.0.0.1", () => {
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : PORT;
  console.log(`OPENSCAD_VIEWER_URL=http://127.0.0.1:${actualPort}/`);
});
