import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exportModelFile } from "./openscad.js";

export type SlicerId = "bambu" | "orca" | "prusa";

export interface SlicerInfo {
  id: SlicerId;
  name: string;
  exe: string | null;
  version: string | null;
  installed: boolean;
  cliCapable: boolean;
}

export interface SlicerFinding {
  slicer: SlicerId | "preflight";
  severity: "error" | "warn" | "info";
  code: string;
  message: string;
  hint?: string;
}

export interface SlicerStats {
  estimatedTimeSec?: number;
  estimatedTimeText?: string;
  filamentGrams?: number;
  filamentMeters?: number;
  filamentCm3?: number;
  layerCount?: number;
  layerHeightMm?: number;
  openEdges?: number;
  manifold?: boolean;
  partsCount?: number;
  overhangTimeSec?: number;
  bridgeTimeSec?: number;
}

export interface SlicerRunResult {
  id: SlicerId;
  name: string;
  exe?: string | null;
  status:
    | "queued"
    | "running"
    | "passed"
    | "warn"
    | "failed"
    | "crashed"
    | "timeout"
    | "unavailable";
  durationMs: number;
  exitCode: number | null;
  findings: SlicerFinding[];
  stats?: SlicerStats;
  rawExcerpt?: string;
  crashDumpPath?: string;
}

export interface BedSpec {
  profileName: string;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  nozzleMm: number;
  filamentType: string;
  layerHeightMm: number;
}

export interface SlicerCheckReport {
  runId: string;
  createdAt: string;
  status: "running" | "done";
  stage: string;
  filePath: string;
  modelName: string;
  overrides: Record<string, unknown>;
  bed: BedSpec;
  preflight: {
    sizeMm: [number, number, number];
    minZ: number;
    maxZ: number;
    triangles: number;
    volumeCm3: number;
    manifold: boolean;
    findings: SlicerFinding[];
  } | null;
  slicers: SlicerRunResult[];
  overallStatus: "running" | "passed" | "warn" | "failed";
  errorCount: number;
  warnCount: number;
  reportDir: string;
  reportMdPath: string | null;
  reportJsonPath: string | null;
  latestMdPath: string | null;
  latestJsonPath: string | null;
  summaryText: string;
}

export interface SlicerCheckOptions {
  filePath: string;
  dataDir: string;
  overrides?: Record<string, unknown>;
  slicers?: SlicerId[];
  printerProfile?: string;
  nozzleDiameter?: string;
  filamentType?: string;
  layerHeightMm?: number;
  timeoutSec?: number;
}

const activeRuns = new Map<string, SlicerCheckReport>();

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function resolveExecutable(candidates: string[]): Promise<string | null> {
  for (const c of candidates) {
    if (!c) continue;
    if (await pathExists(c)) return c;
  }
  return null;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0s";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function parseTimeStringToSeconds(text: string): number | undefined {
  let total = 0;
  let matched = false;
  const d = text.match(/(\d+)\s*d/i);
  const h = text.match(/(\d+)\s*h/i);
  const m = text.match(/(\d+)\s*m(?!m)/i);
  const s = text.match(/(\d+)\s*s/i);
  if (d) {
    total += Number(d[1]) * 86400;
    matched = true;
  }
  if (h) {
    total += Number(h[1]) * 3600;
    matched = true;
  }
  if (m) {
    total += Number(m[1]) * 60;
    matched = true;
  }
  if (s) {
    total += Number(s[1]);
    matched = true;
  }
  return matched ? total : undefined;
}

function filamentDensityForType(filamentType: string): number {
  const ft = (filamentType || "PLA").toUpperCase();
  if (ft.includes("PETG")) return 1.27;
  if (ft.includes("ABS") || ft.includes("ASA")) return 1.05;
  if (ft.includes("TPU") || ft.includes("TPE")) return 1.21;
  if (ft.includes("PA") || ft.includes("NYLON")) return 1.14;
  return 1.24; // PLA default
}

async function detectLocalBambuPrinterName(): Promise<string | null> {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  const confPath = path.join(appData, "BambuStudio", "BambuStudio.conf");
  try {
    const raw = await fs.readFile(confPath, "utf-8");
    const parsed = JSON.parse(raw) as { presets?: { machine?: string } };
    return typeof parsed?.presets?.machine === "string" ? parsed.presets.machine : null;
  } catch {
    return null;
  }
}

export async function resolveBedSpec(opts: {
  printerProfile?: string;
  nozzleDiameter?: string;
  filamentType?: string;
  layerHeightMm?: number;
}): Promise<BedSpec> {
  let rawProfile = (opts.printerProfile ?? "auto").trim();
  if (!rawProfile || rawProfile.toLowerCase() === "auto") {
    const detected = await detectLocalBambuPrinterName();
    rawProfile = detected || "Bambu Lab A1 Mini";
  }

  const key = rawProfile.toLowerCase();
  let widthMm = 180;
  let depthMm = 180;
  let heightMm = 180;

  if (key.includes("a1 mini") || key.includes("a1m") || key.includes("180")) {
    widthMm = 180;
    depthMm = 180;
    heightMm = 180;
  } else if (key.includes("h2d") || key.includes("h2s") || key.includes("h2c")) {
    widthMm = 350;
    depthMm = 320;
    heightMm = 325;
  } else if (key.includes("xl-5t") || key.includes("xl-2t") || key.includes("prusa xl")) {
    widthMm = 360;
    depthMm = 360;
    heightMm = 360;
  } else if (key.includes("mk4") || key.includes("mk3")) {
    widthMm = 250;
    depthMm = 210;
    heightMm = 220;
  } else if (key.includes("coreone") || key.includes("core one")) {
    widthMm = 250;
    depthMm = 220;
    heightMm = 270;
  } else if (
    key.includes("x1") ||
    key.includes("p1") ||
    key.includes("p2") ||
    key.includes("a1") ||
    key.includes("256")
  ) {
    widthMm = 256;
    depthMm = 256;
    heightMm = 256;
  }

  const nozzleMm = Number.parseFloat(opts.nozzleDiameter || "0.4") || 0.4;
  const filamentType = (opts.filamentType || "PLA").trim() || "PLA";
  const layerHeightMm =
    typeof opts.layerHeightMm === "number" && Number.isFinite(opts.layerHeightMm) && opts.layerHeightMm > 0
      ? opts.layerHeightMm
      : Math.max(0.08, Math.min(0.32, Number((nozzleMm * 0.5).toFixed(2))));

  return {
    profileName: rawProfile,
    widthMm,
    depthMm,
    heightMm,
    nozzleMm,
    filamentType,
    layerHeightMm,
  };
}

function spawnWithTimeout(
  exe: string,
  args: string[],
  timeoutMs: number
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(exe, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 200_000) stdout += chunk.toString("utf-8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 200_000) stderr += chunk.toString("utf-8");
    });

    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32" && child.pid) {
        const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
        killer.unref();
      } else {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }, timeoutMs);

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    };

    child.on("error", (err) => {
      stderr += `\nSpawn error: ${err.message}`;
      finish(-1);
    });
    child.on("close", (code) => finish(code));
  });
}

let cachedSlicers: { at: number; list: SlicerInfo[] } | null = null;

export async function discoverSlicers(force = false): Promise<SlicerInfo[]> {
  if (!force && cachedSlicers && Date.now() - cachedSlicers.at < 30_000) {
    return cachedSlicers.list;
  }

  const pf = process.env["ProgramFiles"] || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const localApp = process.env["LOCALAPPDATA"] || "";

  const isWin = process.platform === "win32";
  const isMac = process.platform === "darwin";

  const bambuExe = await resolveExecutable(
    isWin
      ? [
          path.join(pf, "Bambu Studio", "bambu-studio.exe"),
          path.join(localApp, "Programs", "Bambu Studio", "bambu-studio.exe"),
          path.join(pf86, "Bambu Studio", "bambu-studio.exe"),
        ]
      : isMac
        ? ["/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"]
        : ["/usr/bin/bambu-studio", "/usr/local/bin/bambu-studio"]
  );

  const orcaExe = await resolveExecutable(
    isWin
      ? [
          path.join(pf, "OrcaSlicer", "orca-slicer.exe"),
          path.join(localApp, "Programs", "OrcaSlicer", "orca-slicer.exe"),
          path.join(pf86, "OrcaSlicer", "orca-slicer.exe"),
        ]
      : isMac
        ? ["/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer"]
        : ["/usr/bin/orca-slicer", "/usr/local/bin/orca-slicer"]
  );

  const prusaExe = await resolveExecutable(
    isWin
      ? [
          path.join(pf, "Prusa3D", "PrusaSlicer", "prusa-slicer-console.exe"),
          path.join(pf, "Prusa3D", "PrusaSlicer", "prusa-slicer.exe"),
          path.join(pf86, "Prusa3D", "PrusaSlicer", "prusa-slicer-console.exe"),
        ]
      : isMac
        ? ["/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer"]
        : ["/usr/bin/prusa-slicer", "/usr/local/bin/prusa-slicer"]
  );

  let prusaVersion: string | null = null;
  if (prusaExe) {
    const res = await spawnWithTimeout(prusaExe, ["--help"], 6000);
    const firstLine = (res.stdout || res.stderr).split(/\r?\n/)[0] || "";
    const m = firstLine.match(/PrusaSlicer-([\d.]+[^\s]*)/i);
    if (m) prusaVersion = m[1];
  }

  const list: SlicerInfo[] = [
    {
      id: "bambu",
      name: "Bambu Studio",
      exe: bambuExe,
      version: bambuExe ? "installed" : null,
      installed: Boolean(bambuExe),
      cliCapable: Boolean(bambuExe),
    },
    {
      id: "orca",
      name: "OrcaSlicer",
      exe: orcaExe,
      version: orcaExe ? "installed" : null,
      installed: Boolean(orcaExe),
      cliCapable: Boolean(orcaExe),
    },
    {
      id: "prusa",
      name: "PrusaSlicer",
      exe: prusaExe,
      version: prusaVersion ?? (prusaExe ? "installed" : null),
      installed: Boolean(prusaExe),
      cliCapable: Boolean(prusaExe),
    },
  ];

  cachedSlicers = { at: Date.now(), list };
  return list;
}

function parseGcodeStats(gcodeText: string, defaultLayerHeight: number): SlicerStats {
  const stats: SlicerStats = { layerHeightMm: defaultLayerHeight };
  // Check header (first 8KB) and footer (last 16KB)
  const sample =
    gcodeText.length <= 28_000
      ? gcodeText
      : `${gcodeText.slice(0, 10_000)}\n${gcodeText.slice(-18_000)}`;

  const timeMatch = sample.match(/;\s*estimated printing time(?:\s*\(normal mode\))?\s*[=:]\s*([^\r\n]+)/i);
  if (timeMatch) {
    stats.estimatedTimeText = timeMatch[1].trim();
    stats.estimatedTimeSec = parseTimeStringToSeconds(stats.estimatedTimeText);
  }

  const layersMatch = sample.match(/;\s*total layer(?:s| number)\s*[=:]\s*(\d+)/i);
  if (layersMatch) {
    stats.layerCount = Number.parseInt(layersMatch[1], 10);
  }

  const gramsMatch =
    sample.match(/;\s*total filament (?:used|weight)\s*\[g\]\s*[=:]\s*([\d.]+)/i) ||
    sample.match(/;\s*filament used\s*\[g\]\s*[=:]\s*([\d.]+)/i);
  if (gramsMatch) {
    const g = Number.parseFloat(gramsMatch[1]);
    if (Number.isFinite(g) && g > 0) stats.filamentGrams = Number(g.toFixed(2));
  }

  const mmMatch =
    sample.match(/;\s*total filament length\s*\[mm\]\s*[=:]\s*([\d.]+)/i) ||
    sample.match(/;\s*filament used\s*\[mm\]\s*[=:]\s*([\d.]+)/i);
  if (mmMatch) {
    const mm = Number.parseFloat(mmMatch[1]);
    if (Number.isFinite(mm) && mm > 0) stats.filamentMeters = Number((mm / 1000).toFixed(2));
  }

  const cm3Match = sample.match(/;\s*filament used\s*\[cm3\]\s*[=:]\s*([\d.]+)/i);
  if (cm3Match) {
    const cm3 = Number.parseFloat(cm3Match[1]);
    if (Number.isFinite(cm3) && cm3 > 0) stats.filamentCm3 = Number(cm3.toFixed(2));
  }

  const lhMatch = sample.match(/;\s*layer_height\s*[=:]\s*([\d.]+)/i);
  if (lhMatch) {
    const lh = Number.parseFloat(lhMatch[1]);
    if (Number.isFinite(lh) && lh > 0) stats.layerHeightMm = lh;
  }

  return stats;
}

async function findRecentCrashDump(logDir: string, sinceMs: number): Promise<string | undefined> {
  try {
    const entries = await fs.readdir(logDir);
    let newest: { file: string; mtime: number } | null = null;
    for (const f of entries) {
      if (!f.toLowerCase().endsWith(".dmp")) continue;
      const full = path.join(logDir, f);
      const st = await fs.stat(full).catch(() => null);
      if (st && st.mtimeMs >= sinceMs - 2000) {
        if (!newest || st.mtimeMs > newest.mtime) newest = { file: full, mtime: st.mtimeMs };
      }
    }
    return newest?.file;
  } catch {
    return undefined;
  }
}

async function writeBambuOrcaConfigFiles(
  cfgDir: string,
  bed: BedSpec
): Promise<{ machineJson: string; processJson: string; filamentJson: string }> {
  await fs.mkdir(cfgDir, { recursive: true });
  const machineJson = path.join(cfgDir, "machine.json");
  const processJson = path.join(cfgDir, "process.json");
  const filamentJson = path.join(cfgDir, "filament.json");
  const density = filamentDensityForType(bed.filamentType);

  await fs.writeFile(
    machineJson,
    JSON.stringify(
      {
        type: "machine",
        name: "DryRun Printer",
        from: "system",
        instantiation: "true",
        printable_area: [
          "0x0",
          `${bed.widthMm}x0`,
          `${bed.widthMm}x${bed.depthMm}`,
          `0x${bed.depthMm}`,
        ],
        printable_height: String(bed.heightMm),
        nozzle_diameter: [String(bed.nozzleMm)],
        use_relative_e_distances: "0",
      },
      null,
      2
    ),
    "utf-8"
  );

  await fs.writeFile(
    processJson,
    JSON.stringify(
      {
        type: "process",
        name: "DryRun Process",
        from: "system",
        instantiation: "true",
        compatible_printers: ["DryRun Printer"],
        layer_height: String(bed.layerHeightMm),
        initial_layer_print_height: String(bed.layerHeightMm),
      },
      null,
      2
    ),
    "utf-8"
  );

  await fs.writeFile(
    filamentJson,
    JSON.stringify(
      {
        type: "filament",
        name: `DryRun ${bed.filamentType}`,
        from: "system",
        instantiation: "true",
        compatible_printers: ["DryRun Printer"],
        filament_type: [bed.filamentType],
        filament_density: [String(density)],
        filament_diameter: ["1.75"],
      },
      null,
      2
    ),
    "utf-8"
  );

  return { machineJson, processJson, filamentJson };
}

async function runPrusaAdapter(
  info: SlicerInfo,
  stlPath: string,
  outDir: string,
  bed: BedSpec,
  timeoutMs: number
): Promise<SlicerRunResult> {
  const t0 = Date.now();
  if (!info.exe) {
    return {
      id: "prusa",
      name: info.name,
      exe: null,
      status: "unavailable",
      durationMs: 0,
      exitCode: null,
      findings: [
        {
          slicer: "prusa",
          severity: "info",
          code: "NOT_INSTALLED",
          message: "PrusaSlicer CLI was not found on this machine.",
        },
      ],
    };
  }

  await fs.mkdir(outDir, { recursive: true });
  const findings: SlicerFinding[] = [];
  const stats: SlicerStats = { layerHeightMm: bed.layerHeightMm };

  // Step 1: --info mesh diagnostics
  const infoRes = await spawnWithTimeout(info.exe, ["--info", stlPath], Math.min(30_000, timeoutMs));
  const infoText = `${infoRes.stdout}\n${infoRes.stderr}`;
  const mManifold = infoText.match(/manifold\s*=\s*(yes|no)/i);
  const mOpenEdges = infoText.match(/open_edges\s*=\s*(\d+)/i);
  const mParts = infoText.match(/number_of_parts\s*=\s*(\d+)/i);

  if (mManifold) stats.manifold = mManifold[1].toLowerCase() === "yes";
  if (mOpenEdges) stats.openEdges = Number.parseInt(mOpenEdges[1], 10);
  if (mParts) stats.partsCount = Number.parseInt(mParts[1], 10);

  if (stats.manifold === false || (stats.openEdges ?? 0) > 0) {
    findings.push({
      slicer: "prusa",
      severity: "warn",
      code: "OPEN_EDGES",
      message: `Mesh reported non-manifold with ${stats.openEdges ?? 0} open edge(s) (${stats.partsCount ?? 1} part(s)).`,
      hint: "Check for coplanar boolean faces or tiny overlaps in the .scad script; use epsilon=0.02mm overlaps in union()/difference().",
    });
  }

  // Step 2: --slice dry-run
  const gcodePath = path.join(outDir, "plate_1.gcode");
  const density = filamentDensityForType(bed.filamentType);
  const sliceArgs = [
    "--slice",
    "--bed-shape",
    `0x0,${bed.widthMm}x0,${bed.widthMm}x${bed.depthMm},0x${bed.depthMm}`,
    "--center",
    `${(bed.widthMm / 2).toFixed(2)},${(bed.depthMm / 2).toFixed(2)}`,
    "--layer-height",
    String(bed.layerHeightMm),
    "--nozzle-diameter",
    String(bed.nozzleMm),
    "--filament-density",
    String(density),
    "--output",
    gcodePath,
    stlPath,
  ];

  const sliceRes = await spawnWithTimeout(info.exe, sliceArgs, timeoutMs);
  const durationMs = Date.now() - t0;
  const combined = `${sliceRes.stdout}\n${sliceRes.stderr}`.trim();

  if (sliceRes.timedOut) {
    findings.push({
      slicer: "prusa",
      severity: "error",
      code: "TIMEOUT",
      message: `PrusaSlicer exceeded the ${Math.round(timeoutMs / 1000)}s dry-run timeout.`,
      hint: "Reduce mesh triangle count ($fn) or slice a single piece instead of a full plate.",
    });
    return {
      id: "prusa",
      name: info.name,
      exe: info.exe,
      status: "timeout",
      durationMs,
      exitCode: sliceRes.exitCode,
      findings,
      stats,
      rawExcerpt: combined.slice(-1500),
    };
  }

  // Parse warnings & errors from PrusaSlicer output
  if (/outside of the print volume|exceeds the maximum/i.test(combined)) {
    findings.push({
      slicer: "prusa",
      severity: "error",
      code: "OUTSIDE_BED",
      message: `Model does not fit inside the ${bed.widthMm}×${bed.depthMm}×${bed.heightMm} mm print volume.`,
      hint: "Compact the plate layout or split the model so its X/Y/Z footprint fits within the selected build volume.",
    });
  }
  if (/empty layers/i.test(combined)) {
    findings.push({
      slicer: "prusa",
      severity: "error",
      code: "EMPTY_LAYER",
      message: "PrusaSlicer detected empty layers (floating geometry or vertical gap).",
      hint: "Ensure all parts are grounded on Z=0 or connected cleanly with solid overlap.",
    });
  }
  if (/low bed adhesion/i.test(combined)) {
    findings.push({
      slicer: "prusa",
      severity: "warn",
      code: "LOW_BED_ADHESION",
      message: "PrusaSlicer flagged low bed adhesion / stability risk.",
      hint: "Widen the Z=0 base footprint, add a flange, or enable a brim in the slicer.",
    });
  }
  if (/consider enabling supports|floating bridge|unsupported/i.test(combined)) {
    findings.push({
      slicer: "prusa",
      severity: "warn",
      code: "SUPPORTS_RECOMMENDED",
      message: "PrusaSlicer recommended supports for overhanging or low-stability regions.",
      hint: "Add 45° self-supporting chamfers/corbels under overhangs or lower bridge spans.",
    });
  }
  if (/auto-?repaired/i.test(combined)) {
    findings.push({
      slicer: "prusa",
      severity: "warn",
      code: "AUTO_REPAIRED",
      message: "PrusaSlicer had to auto-repair mesh errors before slicing.",
      hint: "Inspect boolean intersections and polyhedron winding order in the .scad file.",
    });
  }

  const hasGcode = await pathExists(gcodePath);
  if (hasGcode) {
    const gcodeText = await fs.readFile(gcodePath, "utf-8");
    const parsed = parseGcodeStats(gcodeText, bed.layerHeightMm);
    Object.assign(stats, parsed);
    if (!stats.filamentGrams && stats.filamentCm3) {
      stats.filamentGrams = Number((stats.filamentCm3 * density).toFixed(2));
    }
  } else if (!findings.some((f) => f.severity === "error")) {
    findings.push({
      slicer: "prusa",
      severity: "error",
      code: "SLICE_ERROR",
      message: `PrusaSlicer exited (code ${sliceRes.exitCode}) without producing G-code.`,
      hint: "Check the raw slicer output excerpt for details.",
    });
  }

  const hasError = findings.some((f) => f.severity === "error") || !hasGcode;
  const hasWarn = findings.some((f) => f.severity === "warn");

  return {
    id: "prusa",
    name: info.name,
    exe: info.exe,
    status: hasError ? "failed" : hasWarn ? "warn" : "passed",
    durationMs,
    exitCode: sliceRes.exitCode,
    findings,
    stats,
    rawExcerpt: combined.slice(-1500) || undefined,
  };
}

async function runBambuOrOrcaAdapter(
  info: SlicerInfo,
  stlPath: string,
  outDir: string,
  cfgFiles: { machineJson: string; processJson: string; filamentJson: string },
  bed: BedSpec,
  timeoutMs: number
): Promise<SlicerRunResult> {
  const t0 = Date.now();
  if (!info.exe) {
    return {
      id: info.id,
      name: info.name,
      exe: null,
      status: "unavailable",
      durationMs: 0,
      exitCode: null,
      findings: [
        {
          slicer: info.id,
          severity: "info",
          code: "NOT_INSTALLED",
          message: `${info.name} CLI was not found on this machine.`,
        },
      ],
    };
  }

  await fs.mkdir(outDir, { recursive: true });
  const findings: SlicerFinding[] = [];
  const stats: SlicerStats = { layerHeightMm: bed.layerHeightMm };

  const args = [
    "--debug",
    "2",
    "--load-settings",
    `${cfgFiles.machineJson};${cfgFiles.processJson}`,
    "--load-filaments",
    cfgFiles.filamentJson,
    "--arrange",
    "1",
    "--slice",
    "0",
    "--outputdir",
    outDir,
    stlPath,
  ];

  const res = await spawnWithTimeout(info.exe, args, timeoutMs);
  const durationMs = Date.now() - t0;
  const signedExit = res.exitCode !== null ? res.exitCode | 0 : null;
  const combined = `${res.stdout}\n${res.stderr}`.trim();

  if (res.timedOut) {
    findings.push({
      slicer: info.id,
      severity: "error",
      code: "TIMEOUT",
      message: `${info.name} exceeded the ${Math.round(timeoutMs / 1000)}s dry-run timeout.`,
      hint: "Reduce mesh complexity or slice a single component.",
    });
    return {
      id: info.id,
      name: info.name,
      exe: info.exe,
      status: "timeout",
      durationMs,
      exitCode: signedExit,
      findings,
      stats,
      rawExcerpt: combined.slice(-1500) || undefined,
    };
  }

  // Check crash dump on Windows access violation / abnormal crash
  const appData = process.env.APPDATA || "";
  const logDir =
    info.id === "bambu"
      ? path.join(appData, "BambuStudio", "log")
      : path.join(appData, "OrcaSlicer", "log");
  const crashDumpPath = await findRecentCrashDump(logDir, t0);

  // Parse result.json if generated (Bambu Studio always emits this)
  const resultJsonPath = path.join(outDir, "result.json");
  let resultJson: {
    return_code?: number;
    error_string?: string;
    sliced_plates?: Array<{
      warning_message?: string;
      total_predication?: number;
      filaments?: Array<{ total_used_g?: number }>;
      feature_type_times?: Record<string, number>;
    }>;
  } | null = null;

  if (await pathExists(resultJsonPath)) {
    try {
      resultJson = JSON.parse(await fs.readFile(resultJsonPath, "utf-8"));
    } catch {
      resultJson = null;
    }
  }

  // Parse plate_1.gcode if generated
  const gcodePath = path.join(outDir, "plate_1.gcode");
  const hasGcode = await pathExists(gcodePath);
  if (hasGcode) {
    const gcodeText = await fs.readFile(gcodePath, "utf-8");
    Object.assign(stats, parseGcodeStats(gcodeText, bed.layerHeightMm));
  }

  if (resultJson) {
    const plate = resultJson.sliced_plates?.[0];
    if (plate) {
      if (typeof plate.total_predication === "number" && plate.total_predication > 0) {
        stats.estimatedTimeSec = Math.round(plate.total_predication);
        stats.estimatedTimeText = formatDuration(stats.estimatedTimeSec);
      }
      if (Array.isArray(plate.filaments)) {
        const totalG = plate.filaments.reduce(
          (acc, f) => acc + (typeof f.total_used_g === "number" ? f.total_used_g : 0),
          0
        );
        if (totalG > 0) stats.filamentGrams = Number(totalG.toFixed(2));
      }
      if (plate.feature_type_times) {
        const ovh = plate.feature_type_times["Overhang wall"];
        const brg = plate.feature_type_times["Bridge"];
        if (typeof ovh === "number" && ovh > 0) stats.overhangTimeSec = Number(ovh.toFixed(1));
        if (typeof brg === "number" && brg > 0) stats.bridgeTimeSec = Number(brg.toFixed(1));
      }
      if (plate.warning_message && plate.warning_message.trim()) {
        findings.push({
          slicer: info.id,
          severity: "warn",
          code: "SLICER_WARNING",
          message: plate.warning_message.trim(),
          hint: "Review the flagged region in the model geometry.",
        });
      }
    }

    if (typeof resultJson.return_code === "number" && resultJson.return_code !== 0) {
      const errStr = resultJson.error_string || `Return code ${resultJson.return_code}`;
      const isOutside = /outside|out of|too large|exceed/i.test(errStr);
      findings.push({
        slicer: info.id,
        severity: "error",
        code: isOutside ? "OUTSIDE_BED" : "SLICE_ERROR",
        message: errStr,
        hint: isOutside
          ? `Reduce model dimensions to fit within ${bed.widthMm}×${bed.depthMm}×${bed.heightMm} mm.`
          : "Inspect the model geometry or slicer error details.",
      });
    }
  }

  // Check for floating / empty / overhang messages in stdout/stderr
  if (/floating|empty layer/i.test(combined)) {
    findings.push({
      slicer: info.id,
      severity: "error",
      code: "FLOATING_REGION",
      message: `${info.name} detected floating regions or empty layers.`,
      hint: "Ground all disconnected parts to Z=0 or add structural supports/corbels.",
    });
  }
  if (/outside|out of printable|too big/i.test(combined) && !findings.some((f) => f.code === "OUTSIDE_BED")) {
    findings.push({
      slicer: info.id,
      severity: "error",
      code: "OUTSIDE_BED",
      message: `${info.name} reported geometry outside the ${bed.widthMm}×${bed.depthMm}×${bed.heightMm} mm build volume.`,
      hint: "Compact layout or split into smaller print plates.",
    });
  }

  // Detect crash
  const isCrashCode =
    signedExit !== null && (signedExit === -1073741819 || res.exitCode === 3221225477 || Boolean(crashDumpPath));

  if (isCrashCode && !hasGcode) {
    findings.push({
      slicer: info.id,
      severity: "error",
      code: "CLI_CRASHED",
      message: `${info.name} CLI crashed during headless slicing (exit ${res.exitCode}).`,
      hint: crashDumpPath
        ? `Crash dump written to ${crashDumpPath}. Try checking with PrusaSlicer or OrcaSlicer.`
        : "Check slicer application logs for crash details.",
    });
    return {
      id: info.id,
      name: info.name,
      exe: info.exe,
      status: "crashed",
      durationMs,
      exitCode: signedExit,
      findings,
      stats,
      rawExcerpt: combined.slice(-1500) || undefined,
      crashDumpPath,
    };
  }

  if (!hasGcode && !findings.some((f) => f.severity === "error")) {
    findings.push({
      slicer: info.id,
      severity: "error",
      code: "SLICE_ERROR",
      message: `${info.name} exited with code ${signedExit} without producing G-code.`,
      hint: combined ? combined.slice(0, 300) : "Check slicer logs for details.",
    });
  }

  const hasError = findings.some((f) => f.severity === "error") || !hasGcode;
  const hasWarn = findings.some((f) => f.severity === "warn");

  return {
    id: info.id,
    name: info.name,
    exe: info.exe,
    status: hasError ? "failed" : hasWarn ? "warn" : "passed",
    durationMs,
    exitCode: signedExit,
    findings,
    stats,
    rawExcerpt: combined.slice(-1500) || undefined,
    crashDumpPath,
  };
}

function buildMarkdownReport(report: SlicerCheckReport): string {
  const icon =
    report.overallStatus === "passed"
      ? "✅"
      : report.overallStatus === "warn"
        ? "⚠️"
        : "❌";
  const ovKeys = Object.keys(report.overrides);
  const ovSummary = ovKeys.length
    ? ovKeys.map((k) => `${k}=${JSON.stringify(report.overrides[k])}`).join(", ")
    : "defaults";

  const lines: string[] = [];
  lines.push(`# Slice Check Report — ${report.modelName}`);
  lines.push("");
  lines.push(`- **Timestamp:** ${report.createdAt}`);
  lines.push(`- **Source File:** \`${report.filePath}\``);
  lines.push(`- **Overrides:** \`${ovSummary}\``);
  lines.push(
    `- **Target Printer / Bed:** ${report.bed.profileName} (${report.bed.widthMm} × ${report.bed.depthMm} × ${report.bed.heightMm} mm, ${report.bed.nozzleMm} mm nozzle, ${report.bed.layerHeightMm} mm layer, ${report.bed.filamentType})`
  );
  lines.push(
    `- **Overall Verdict:** ${icon} **${report.overallStatus.toUpperCase()}** (${report.errorCount} error(s), ${report.warnCount} warning(s))`
  );
  lines.push("");

  if (report.preflight) {
    const pf = report.preflight;
    lines.push("## Geometry Preflight");
    lines.push(
      `- **Bounding Box:** ${pf.sizeMm[0].toFixed(2)} × ${pf.sizeMm[1].toFixed(2)} × ${pf.sizeMm[2].toFixed(2)} mm (Z: ${pf.minZ.toFixed(2)} .. ${pf.maxZ.toFixed(2)} mm)`
    );
    lines.push(
      `- **Mesh:** ${pf.triangles.toLocaleString()} triangles | Volume: ${pf.volumeCm3.toFixed(2)} cm³ | Manifold: ${pf.manifold ? "Yes" : "No"}`
    );
    if (pf.findings.length === 0) {
      lines.push("- ✅ Preflight checks passed (fits bed, grounded on Z=0, watertight manifold).");
    } else {
      for (const f of pf.findings) {
        lines.push(`- **${f.severity.toUpperCase()} \`${f.code}\`**: ${f.message}`);
        if (f.hint) lines.push(`  - *Hint:* ${f.hint}`);
      }
    }
    lines.push("");
  }

  lines.push("## Slicer Results");
  for (const s of report.slicers) {
    const sIcon =
      s.status === "passed"
        ? "✅"
        : s.status === "warn"
          ? "⚠️"
          : s.status === "unavailable"
            ? "➖"
            : "❌";
    const statsParts: string[] = [];
    if (s.stats?.estimatedTimeText) statsParts.push(`Est. time: ${s.stats.estimatedTimeText}`);
    if (s.stats?.filamentGrams) statsParts.push(`Filament: ${s.stats.filamentGrams} g`);
    else if (s.stats?.filamentMeters) statsParts.push(`Filament: ${s.stats.filamentMeters} m`);
    if (s.stats?.layerCount) statsParts.push(`Layers: ${s.stats.layerCount}`);
    if (typeof s.stats?.openEdges === "number") statsParts.push(`Open edges: ${s.stats.openEdges}`);
    if (typeof s.stats?.overhangTimeSec === "number" && s.stats.overhangTimeSec > 0) {
      statsParts.push(`Overhang wall time: ${s.stats.overhangTimeSec}s`);
    }

    lines.push(
      `### ${sIcon} ${s.name} — \`${s.status}\` (${(s.durationMs / 1000).toFixed(1)}s${s.exitCode !== null ? `, exit ${s.exitCode}` : ""})`
    );
    if (statsParts.length > 0) {
      lines.push(`- **Stats:** ${statsParts.join(" | ")}`);
    }
    if (s.findings.length === 0) {
      lines.push("- Sliced cleanly with 0 errors and 0 warnings.");
    } else {
      for (const f of s.findings) {
        lines.push(`- **${f.severity.toUpperCase()} \`${f.code}\`**: ${f.message}`);
        if (f.hint) lines.push(`  - *Hint:* ${f.hint}`);
      }
    }
    if (s.crashDumpPath) {
      lines.push(`- **Crash dump:** \`${s.crashDumpPath}\``);
    }
    lines.push("");
  }

  // Deduplicated agent checklist
  const allFindings = [
    ...(report.preflight?.findings ?? []),
    ...report.slicers.flatMap((s) => s.findings),
  ].filter((f) => f.severity === "error" || f.severity === "warn");

  if (allFindings.length > 0) {
    lines.push("## Suggested Fixes (Agent Checklist)");
    const seen = new Set<string>();
    let idx = 1;
    for (const f of allFindings) {
      const key = `${f.code}:${f.hint || f.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`${idx}. **[${f.severity.toUpperCase()} ${f.code}]** ${f.hint || f.message}`);
      idx++;
    }
    lines.push("");
  }

  return lines.join("\n");
}

async function executeSlicerCheckRun(
  report: SlicerCheckReport,
  opts: SlicerCheckOptions,
  installedList: SlicerInfo[]
): Promise<void> {
  const tmpDir = path.join(opts.dataDir, "slicer_check_tmp", report.runId);
  const reportsDir = report.reportDir;
  await fs.mkdir(tmpDir, { recursive: true });
  await fs.mkdir(reportsDir, { recursive: true });

  try {
    // 1. Export binary STL of current view using the exact same OpenSCAD pipeline
    report.stage = "Compiling & exporting STL for slicer dry-run…";
    const stlPath = path.join(tmpDir, `${report.modelName.replace(/[^a-zA-Z0-9_-]+/g, "_")}.stl`);
    const exp = await exportModelFile({
      filePath: opts.filePath,
      outputPath: stlPath,
      format: "stl",
      workspaceDir: path.dirname(opts.filePath),
      overrides: opts.overrides ?? {},
    });

    if (exp.bytes === 0 || exp.errors.length > 0) {
      const errMsg = exp.errors.join("; ") || "OpenSCAD produced empty geometry.";
      report.preflight = {
        sizeMm: [0, 0, 0],
        minZ: 0,
        maxZ: 0,
        triangles: 0,
        volumeCm3: 0,
        manifold: false,
        findings: [
          {
            slicer: "preflight",
            severity: "error",
            code: "OPENSCAD_COMPILE_ERROR",
            message: errMsg,
            hint: "Fix the OpenSCAD compile error before slicing.",
          },
        ],
      };
      for (const s of report.slicers) {
        s.status = "failed";
        s.findings.push({
          slicer: s.id,
          severity: "error",
          code: "EXPORT_FAILED",
          message: "Skipped because OpenSCAD STL export failed.",
        });
      }
      finalizeReportMetrics(report);
      await persistReportFiles(report);
      return;
    }

    // 2. Geometry preflight
    const pfFindings: SlicerFinding[] = [];
    const st = exp.stats;
    const sizeMm: [number, number, number] = st?.bbox?.size ?? [0, 0, 0];
    const minZ = st?.bbox?.min?.[2] ?? 0;
    const maxZ = st?.bbox?.max?.[2] ?? sizeMm[2];
    const triangles = st?.facets ?? 0;
    const volumeCm3 = st?.volumeCm3 ?? 0;
    const manifold = st?.manifold ?? true;

    const fitsXY =
      (sizeMm[0] <= report.bed.widthMm + 0.05 && sizeMm[1] <= report.bed.depthMm + 0.05) ||
      (sizeMm[1] <= report.bed.widthMm + 0.05 && sizeMm[0] <= report.bed.depthMm + 0.05);
    if (!fitsXY) {
      pfFindings.push({
        slicer: "preflight",
        severity: "error",
        code: "OUTSIDE_BED",
        message: `Footprint ${sizeMm[0].toFixed(1)} × ${sizeMm[1].toFixed(1)} mm exceeds ${report.bed.profileName} bed (${report.bed.widthMm} × ${report.bed.depthMm} mm).`,
        hint: "Compact layout spacing, rotate, or split pieces onto multiple plates.",
      });
    }
    if (sizeMm[2] > report.bed.heightMm + 0.05) {
      pfFindings.push({
        slicer: "preflight",
        severity: "error",
        code: "EXCEEDS_HEIGHT",
        message: `Model height ${sizeMm[2].toFixed(1)} mm exceeds max Z height (${report.bed.heightMm} mm).`,
        hint: "Lower Z height or split vertically into keyed sections.",
      });
    }
    if (minZ > 0.25) {
      pfFindings.push({
        slicer: "preflight",
        severity: "warn",
        code: "FLOATING_MODEL",
        message: `Lowest vertex is at Z = ${minZ.toFixed(2)} mm (above Z=0 build plate).`,
        hint: "Translate the model down so its base rests flat on Z=0.",
      });
    } else if (minZ < -0.25) {
      pfFindings.push({
        slicer: "preflight",
        severity: "warn",
        code: "BELOW_BED",
        message: `Lowest vertex dips below Z=0 (min Z = ${minZ.toFixed(2)} mm).`,
        hint: "Check tilted primitives or base transforms so geometry starts cleanly at Z=0.",
      });
    }
    if (!manifold) {
      pfFindings.push({
        slicer: "preflight",
        severity: "error",
        code: "NON_MANIFOLD",
        message: "OpenSCAD reported non-manifold geometry.",
        hint: "Ensure all polyhedra have outward winding and booleans have non-zero overlap.",
      });
    }

    report.preflight = {
      sizeMm,
      minZ,
      maxZ,
      triangles,
      volumeCm3,
      manifold,
      findings: pfFindings,
    };

    // 3. Write generated Bambu/Orca config files matching selected bed/nozzle/filament
    const cfgFiles = await writeBambuOrcaConfigFiles(path.join(tmpDir, "cfg"), report.bed);
    const timeoutMs = Math.max(15, Math.min(600, opts.timeoutSec ?? 120)) * 1000;

    // 4. Launch selected slicers in parallel
    report.stage = "Running headless slicer dry-runs…";
    await Promise.all(
      report.slicers.map(async (slot, idx) => {
        const info = installedList.find((x) => x.id === slot.id);
        if (!info || !info.installed) {
          report.slicers[idx] = {
            id: slot.id,
            name: slot.name,
            exe: null,
            status: "unavailable",
            durationMs: 0,
            exitCode: null,
            findings: [
              {
                slicer: slot.id,
                severity: "info",
                code: "NOT_INSTALLED",
                message: `${slot.name} is not installed on this machine.`,
              },
            ],
          };
          return;
        }

        report.slicers[idx].status = "running";
        const outDir = path.join(tmpDir, `out_${slot.id}`);
        const result =
          slot.id === "prusa"
            ? await runPrusaAdapter(info, stlPath, outDir, report.bed, timeoutMs)
            : await runBambuOrOrcaAdapter(info, stlPath, outDir, cfgFiles, report.bed, timeoutMs);
        report.slicers[idx] = result;
      })
    );

    finalizeReportMetrics(report);
    await persistReportFiles(report);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    report.stage = `Failed: ${msg}`;
    report.overallStatus = "failed";
    report.status = "done";
    report.errorCount += 1;
    report.summaryText = `Slice check failed: ${msg}`;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function finalizeReportMetrics(report: SlicerCheckReport): void {
  const allFindings = [
    ...(report.preflight?.findings ?? []),
    ...report.slicers.flatMap((s) => s.findings),
  ];
  const errorCount = allFindings.filter((f) => f.severity === "error").length;
  const warnCount = allFindings.filter((f) => f.severity === "warn").length;
  const anyHardFail =
    errorCount > 0 ||
    report.slicers.some(
      (s) => s.status === "failed" || s.status === "crashed" || s.status === "timeout"
    );

  report.errorCount = errorCount;
  report.warnCount = warnCount;
  report.overallStatus = anyHardFail ? "failed" : warnCount > 0 ? "warn" : "passed";
  report.status = "done";
  report.stage = "Completed";

  const slicerSummaries = report.slicers
    .map((s) => {
      const time = s.stats?.estimatedTimeText ? ` (${s.stats.estimatedTimeText})` : "";
      const grams = s.stats?.filamentGrams ? `, ${s.stats.filamentGrams}g` : "";
      return `${s.name}: ${s.status}${time}${grams}`;
    })
    .join(" | ");

  report.summaryText = `Slice Check ${report.overallStatus.toUpperCase()} (${errorCount} error(s), ${warnCount} warning(s)) — ${slicerSummaries}`;
}

async function persistReportFiles(report: SlicerCheckReport): Promise<void> {
  const safeName = report.modelName.replace(/[^a-zA-Z0-9_-]+/g, "_");
  const stamp = report.createdAt.replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
  const mdPath = path.join(report.reportDir, `${safeName}_${stamp}.md`);
  const jsonPath = path.join(report.reportDir, `${safeName}_${stamp}.json`);
  const latestMd = path.join(report.reportDir, "latest.md");
  const latestJson = path.join(report.reportDir, "latest.json");

  report.reportMdPath = mdPath;
  report.reportJsonPath = jsonPath;
  report.latestMdPath = latestMd;
  report.latestJsonPath = latestJson;

  const md = buildMarkdownReport(report);
  const jsonStr = JSON.stringify(report, null, 2);

  await fs.writeFile(mdPath, md, "utf-8");
  await fs.writeFile(jsonPath, jsonStr, "utf-8");
  await fs.writeFile(latestMd, md, "utf-8");
  await fs.writeFile(latestJson, jsonStr, "utf-8");
}

export async function startSlicerCheckRun(opts: SlicerCheckOptions): Promise<SlicerCheckReport> {
  const installedList = await discoverSlicers();
  const requestedIds: SlicerId[] =
    opts.slicers && opts.slicers.length > 0
      ? opts.slicers
      : installedList.filter((s) => s.installed).map((s) => s.id);
  const finalIds: SlicerId[] = requestedIds.length > 0 ? requestedIds : ["bambu", "orca", "prusa"];

  const bed = await resolveBedSpec({
    printerProfile: opts.printerProfile,
    nozzleDiameter: opts.nozzleDiameter,
    filamentType: opts.filamentType,
    layerHeightMm: opts.layerHeightMm,
  });

  const runId = `sc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const modelName = path.basename(opts.filePath, path.extname(opts.filePath));
  const reportDir = path.join(opts.dataDir, "slicer_reports");

  const report: SlicerCheckReport = {
    runId,
    createdAt: new Date().toISOString(),
    status: "running",
    stage: "Queued…",
    filePath: opts.filePath,
    modelName,
    overrides: opts.overrides ?? {},
    bed,
    preflight: null,
    slicers: finalIds.map((id) => {
      const info = installedList.find((x) => x.id === id);
      return {
        id,
        name: info?.name ?? id,
        exe: info?.exe ?? null,
        status: info?.installed ? "queued" : "unavailable",
        durationMs: 0,
        exitCode: null,
        findings: [],
      };
    }),
    overallStatus: "running",
    errorCount: 0,
    warnCount: 0,
    reportDir,
    reportMdPath: null,
    reportJsonPath: null,
    latestMdPath: null,
    latestJsonPath: null,
    summaryText: "Running headless slicer dry-run…",
  };

  activeRuns.set(runId, report);
  // Keep map bounded
  if (activeRuns.size > 20) {
    const oldestKey = activeRuns.keys().next().value;
    if (oldestKey) activeRuns.delete(oldestKey);
  }

  void executeSlicerCheckRun(report, opts, installedList);
  return report;
}

export function getSlicerCheckRun(runId: string): SlicerCheckReport | null {
  return activeRuns.get(runId) ?? null;
}

export async function runSlicerCheckSync(opts: SlicerCheckOptions): Promise<SlicerCheckReport> {
  const installedList = await discoverSlicers();
  const requestedIds: SlicerId[] =
    opts.slicers && opts.slicers.length > 0
      ? opts.slicers
      : installedList.filter((s) => s.installed).map((s) => s.id);
  const finalIds: SlicerId[] = requestedIds.length > 0 ? requestedIds : ["bambu", "orca", "prusa"];

  const bed = await resolveBedSpec({
    printerProfile: opts.printerProfile,
    nozzleDiameter: opts.nozzleDiameter,
    filamentType: opts.filamentType,
    layerHeightMm: opts.layerHeightMm,
  });

  const runId = `sc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const modelName = path.basename(opts.filePath, path.extname(opts.filePath));
  const reportDir = path.join(opts.dataDir, "slicer_reports");

  const report: SlicerCheckReport = {
    runId,
    createdAt: new Date().toISOString(),
    status: "running",
    stage: "Starting…",
    filePath: opts.filePath,
    modelName,
    overrides: opts.overrides ?? {},
    bed,
    preflight: null,
    slicers: finalIds.map((id) => {
      const info = installedList.find((x) => x.id === id);
      return {
        id,
        name: info?.name ?? id,
        exe: info?.exe ?? null,
        status: info?.installed ? "queued" : "unavailable",
        durationMs: 0,
        exitCode: null,
        findings: [],
      };
    }),
    overallStatus: "running",
    errorCount: 0,
    warnCount: 0,
    reportDir,
    reportMdPath: null,
    reportJsonPath: null,
    latestMdPath: null,
    latestJsonPath: null,
    summaryText: "Running headless slicer dry-run…",
  };

  activeRuns.set(runId, report);
  await executeSlicerCheckRun(report, opts, installedList);
  return report;
}

export function openFolderInExplorer(folderPath: string): void {
  if (!folderPath) return;
  if (process.platform === "win32") {
    const p = spawn("explorer.exe", [folderPath], { detached: true, stdio: "ignore" });
    p.unref();
  } else if (process.platform === "darwin") {
    const p = spawn("open", [folderPath], { detached: true, stdio: "ignore" });
    p.unref();
  } else {
    const p = spawn("xdg-open", [folderPath], { detached: true, stdio: "ignore" });
    p.unref();
  }
}
