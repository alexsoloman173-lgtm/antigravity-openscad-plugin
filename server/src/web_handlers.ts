import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import {
  AgentStreamMeta,
  CompileResult,
  LibraryFolderEntry,
  ScadFileEntry,
  autoOrganizeScadWorkspace,
  compileToStl,
  createLibraryFolder,
  createNewScadFile,
  deleteScadFiles,
  exportModelFile,
  getCachedStl,
  getOrRenderScadThumbnail,
  importScadFromDialog,
  listLibraryFolders,
  listScadFiles,
  moveScadFiles,
  pickSaveFileDialog,
  pickSingleModelFileDialog,
  pickSingleStlDialog,
  prepareStudioModel,
  readScadSource,
  renderStudioScene,
  saveParamsToScad,
  saveScadSource,
} from "./openscad.js";
import {
  SlicerId,
  discoverSlicers,
  getSlicerCheckRun,
  openFolderInExplorer,
  startSlicerCheckRun,
} from "./slicer_check.js";

export interface ViewerHandlerOptions {
  dataDir: string;
  previewHtmlPath: string;
  defaultWorkspace?: string;
  defaultFile?: string;
}

interface PersistedState {
  lastFilePath?: string;
  lastWorkspaceDir?: string;
  lastOverrides?: Record<string, unknown>;
  openTabs?: string[];
  mcpUpdateSeq?: number;
  lastAgentMeta?: AgentStreamMeta;
}

async function dirExists(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function fileExists(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}

export function createViewerHandlers(opts: ViewerHandlerOptions) {
  const stateFile = path.join(opts.dataDir, "state.json");
  const downloadsDir = path.join(os.homedir(), "Downloads");
  let latestModel: CompileResult | null = null;
  const knownWsFiles = new Map<string, { paths: Set<string>; initMs: number; lastScanMs: number }>();

  async function detectNewlyCreatedScadFile(wsDir: string): Promise<ScadFileEntry | null> {
    const key = path.resolve(wsDir).toLowerCase();
    let tracker = knownWsFiles.get(key);
    const now = Date.now();
    if (!tracker) {
      const initial = await listScadFiles(wsDir);
      knownWsFiles.set(key, {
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

  function isPathInside(rootDir: string, targetPath: string): boolean {
    const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  }

  async function loadState(): Promise<PersistedState> {
    try {
      return JSON.parse(await fs.readFile(stateFile, "utf-8")) as PersistedState;
    } catch {
      return {};
    }
  }

  async function saveState(patch: PersistedState): Promise<void> {
    try {
      await fs.mkdir(opts.dataDir, { recursive: true });
      const prev = await loadState();
      const tmp = `${stateFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ ...prev, ...patch }, null, 2), "utf-8");
      await fs.rename(tmp, stateFile);
    } catch {
      // non-fatal
    }
  }

  async function resolveWorkspaceDir(explicit?: string): Promise<string> {
    if (explicit && (await dirExists(explicit))) return path.resolve(explicit);
    if (opts.defaultWorkspace && (await dirExists(opts.defaultWorkspace))) {
      return path.resolve(opts.defaultWorkspace);
    }
    const st = await loadState();
    if (st.lastWorkspaceDir && (await dirExists(st.lastWorkspaceDir))) {
      return st.lastWorkspaceDir;
    }
    const candidates = [
      path.join(os.homedir(), "OneDrive", "Documents", "OpenSCAD"),
      path.join(os.homedir(), "Documents", "OpenSCAD"),
    ];
    for (const c of candidates) {
      if (await dirExists(c)) return c;
    }
    return os.homedir();
  }

  async function compileAndTrack(args: {
    filePath?: string;
    workspaceDir?: string;
    overrides?: Record<string, unknown>;
    skipSaveState?: boolean;
  }): Promise<{
    model: CompileResult | null;
    availableFiles: ScadFileEntry[];
    folders: LibraryFolderEntry[];
    workspaceDir: string;
  }> {
    let wsDir = await resolveWorkspaceDir(args.workspaceDir);
    let targetPath = args.filePath;
    if (targetPath && !path.isAbsolute(targetPath)) {
      targetPath = path.resolve(wsDir, targetPath);
    }
    // Keep root wsDir intact when targetPath lives inside a nested subfolder of wsDir
    if (targetPath && args.workspaceDir === undefined && !isPathInside(wsDir, targetPath)) {
      const parent = path.dirname(targetPath);
      if (await dirExists(parent)) wsDir = parent;
    }

    let availableFiles = await listScadFiles(wsDir);
    if (!targetPath) {
      if (opts.defaultFile && (await fileExists(opts.defaultFile))) {
        targetPath = path.resolve(opts.defaultFile);
      } else {
        const st = await loadState();
        if (st.lastFilePath && (await fileExists(st.lastFilePath))) {
          targetPath = st.lastFilePath;
        } else if (availableFiles.length > 0) {
          targetPath = availableFiles[0].fullPath;
        }
      }
    }

    if (!targetPath) {
      const folders = await listLibraryFolders(wsDir, availableFiles);
      return { model: null, availableFiles, folders, workspaceDir: wsDir };
    }

    const model = await compileToStl({
      filePath: targetPath,
      workspaceDir: wsDir,
      dataDir: opts.dataDir,
      overrides: args.overrides,
    });
    latestModel = model;

    if (!args.skipSaveState) {
      await saveState({
        lastFilePath: model.filePath,
        lastWorkspaceDir: wsDir,
        lastOverrides: args.overrides ?? {},
      });
    }

    if (!availableFiles.some((f) => f.fullPath.toLowerCase() === model.filePath.toLowerCase())) {
      availableFiles = await listScadFiles(wsDir);
    }
    const folders = await listLibraryFolders(wsDir, availableFiles);

    return { model, availableFiles, folders, workspaceDir: wsDir };
  }

  return {
    async getHtml(injectPreload: boolean): Promise<string> {
      const raw = await fs.readFile(opts.previewHtmlPath, "utf-8");
      return injectPreload
        ? raw.replace("<script>", '<script src="/preload.js"></script><script>')
        : raw;
    },

    async handleApi(apiName: string, data: Record<string, unknown>): Promise<unknown> {
      switch (apiName) {
        case "app_get_state": {
          const st = await loadState();
          const wsDir = typeof data.workspaceDir === "string" ? data.workspaceDir : undefined;
          const validTabs: string[] = [];
          for (const tp of st.openTabs ?? []) {
            if (typeof tp === "string" && (await fileExists(tp))) validTabs.push(tp);
          }
          if (
            latestModel &&
            (!st.lastFilePath || st.lastFilePath.toLowerCase() === latestModel.filePath.toLowerCase())
          ) {
            const effectiveWs = wsDir ?? latestModel.workspaceDir;
            const availableFiles = await listScadFiles(effectiveWs);
            const folders = await listLibraryFolders(effectiveWs, availableFiles);
            return {
              structuredContent: {
                model: latestModel,
                availableFiles,
                folders,
                workspaceDir: effectiveWs,
                downloadsDir,
                openTabs: validTabs,
                mcpUpdateSeq: st.mcpUpdateSeq ?? 0,
                ...(st.lastAgentMeta ? { agentMeta: st.lastAgentMeta } : {}),
                ...(st.lastAgentMeta?.cameraPreset
                  ? { cameraPreset: st.lastAgentMeta.cameraPreset }
                  : {}),
              },
            };
          }
          const payload = await compileAndTrack({
            workspaceDir: wsDir,
            overrides: st.lastOverrides,
          });
          return {
            structuredContent: {
              ...payload,
              downloadsDir,
              openTabs: validTabs,
              mcpUpdateSeq: st.mcpUpdateSeq ?? 0,
              ...(st.lastAgentMeta ? { agentMeta: st.lastAgentMeta } : {}),
              ...(st.lastAgentMeta?.cameraPreset
                ? { cameraPreset: st.lastAgentMeta.cameraPreset }
                : {}),
            },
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
              base64: slice.toString("base64"),
            },
          };
        }

        case "app_compile": {
          const payload = await compileAndTrack({
            filePath: typeof data.filePath === "string" ? data.filePath : undefined,
            workspaceDir: typeof data.workspaceDir === "string" ? data.workspaceDir : undefined,
            overrides: (data.overrides as Record<string, unknown> | undefined) ?? {},
          });
          return { structuredContent: payload };
        }

        case "app_poll_watch": {
          const filePath = String(data.filePath ?? "");
          const lastMtimeMs = Number(data.lastMtimeMs ?? 0);
          const lastMcpSeq =
            typeof data.lastMcpSeq === "number" ? data.lastMcpSeq : undefined;
          const watchedIncludes = Array.isArray(data.watchedIncludes)
            ? (data.watchedIncludes.filter((x): x is string => typeof x === "string"))
            : [];
          const lastIncludeMaxMs = Number(data.lastIncludeMaxMs ?? 0);
          const tabs = Array.isArray(data.tabs)
            ? (data.tabs as Array<{ filePath?: unknown; lastMtimeMs?: unknown }>)
            : [];
          const persisted = await loadState();
          const mcpSeq = persisted.mcpUpdateSeq ?? 0;

          if (
            lastMcpSeq !== undefined &&
            mcpSeq !== lastMcpSeq &&
            persisted.lastFilePath &&
            (await fileExists(persisted.lastFilePath))
          ) {
            const payload = await compileAndTrack({
              filePath: persisted.lastFilePath,
              workspaceDir:
                typeof data.workspaceDir === "string"
                  ? data.workspaceDir
                  : persisted.lastWorkspaceDir,
              overrides: persisted.lastOverrides ?? {},
              skipSaveState: true,
            });
            return {
              structuredContent: {
                changed: true,
                mcpSwitched: true,
                mcpUpdateSeq: mcpSeq,
                ...(persisted.lastAgentMeta ? { agentMeta: persisted.lastAgentMeta } : {}),
                ...(persisted.lastAgentMeta?.cameraPreset
                  ? { cameraPreset: persisted.lastAgentMeta.cameraPreset }
                  : {}),
                ...payload,
              },
            };
          }

          const scanWs = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : undefined
          );
          const newlyCreated = await detectNewlyCreatedScadFile(scanWs);
          if (newlyCreated) {
            const payload = await compileAndTrack({
              filePath: newlyCreated.fullPath,
              workspaceDir: scanWs,
              overrides: {},
            });
            const autoMeta = {
              seq: Date.now(),
              timestamp: Date.now(),
              stepSummary: `Opened newly created ${newlyCreated.name}`,
              active: true,
            };
            return {
              structuredContent: {
                changed: true,
                mcpSwitched: true,
                mcpUpdateSeq: mcpSeq,
                agentMeta: autoMeta,
                ...payload,
              },
            };
          }

          const stalePaths: string[] = [];
          for (const t of tabs) {
            if (typeof t.filePath !== "string" || typeof t.lastMtimeMs !== "number") continue;
            if (filePath && t.filePath.toLowerCase() === filePath.toLowerCase()) continue;
            try {
              const stOther = await fs.stat(t.filePath);
              if (Math.abs(stOther.mtimeMs - t.lastMtimeMs) >= 1) {
                stalePaths.push(t.filePath);
              }
            } catch {
              // ignore missing file
            }
          }

          if (!filePath) {
            return {
              structuredContent: { changed: false, stalePaths, mcpUpdateSeq: mcpSeq },
            };
          }

          try {
            const stFile = await fs.stat(filePath);
            let curIncMax = 0;
            for (const incPath of watchedIncludes) {
              try {
                const stInc = await fs.stat(incPath);
                if (stInc.mtimeMs > curIncMax) curIncMax = stInc.mtimeMs;
              } catch {
                // ignore missing include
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
                  ...(curIncMax > 0 ? { maxIncludeMtimeMs: curIncMax } : {}),
                },
              };
            }

            const payload = await compileAndTrack({
              filePath,
              workspaceDir:
                typeof data.workspaceDir === "string" ? data.workspaceDir : undefined,
              overrides: (data.overrides as Record<string, unknown> | undefined) ?? {},
            });
            return {
              structuredContent: {
                changed: true,
                stalePaths,
                mcpUpdateSeq: mcpSeq,
                ...(curIncMax > 0 ? { maxIncludeMtimeMs: curIncMax } : {}),
                ...payload,
              },
            };
          } catch {
            return {
              structuredContent: { changed: false, stalePaths, mcpUpdateSeq: mcpSeq },
            };
          }
        }

        case "app_export": {
          const filePath = String(data.filePath ?? "");
          const format: "stl" | "asciistl" | "3mf" =
            data.format === "3mf"
              ? "3mf"
              : data.format === "asciistl"
                ? "asciistl"
                : "stl";
          const ext = format === "3mf" ? "3mf" : "stl";
          const returnBytes = Boolean(data.returnBytes);
          const pickSavePath = Boolean(data.pickSavePath);
          const lazyUnion =
            typeof data.lazyUnion === "boolean" ? data.lazyUnion : format === "3mf";
          const groupByColorAssembly =
            typeof data.groupByColorAssembly === "boolean" ? data.groupByColorAssembly : true;
          const slicerTarget = data.slicerTarget === "prusa" ? "prusa" : "bambu";
          const maxExtruders =
            typeof data.maxExtruders === "number" && Number.isFinite(data.maxExtruders)
              ? data.maxExtruders
              : undefined;
          const printerProfile =
            typeof data.printerProfile === "string" ? data.printerProfile : undefined;
          const nozzleDiameter =
            typeof data.nozzleDiameter === "string" ? data.nozzleDiameter : undefined;
          const filamentType =
            typeof data.filamentType === "string" ? data.filamentType : undefined;
          const includeProjectConfig =
            typeof data.includeProjectConfig === "boolean" ? data.includeProjectConfig : true;
          const rawSuggested =
            typeof data.suggestedName === "string" && data.suggestedName.trim()
              ? data.suggestedName.trim().replace(/[<>:"/\\|?*]+/g, "_").replace(/\.(stl|3mf)$/i, "")
              : path.basename(filePath, path.extname(filePath));
          const suggestedFile = `${rawSuggested || "model"}.${ext}`;
          const outputDir =
            typeof data.outputDir === "string" && data.outputDir.trim()
              ? data.outputDir.trim()
              : undefined;
          let targetOut =
            typeof data.outputPath === "string" && data.outputPath.trim()
              ? data.outputPath.trim()
              : undefined;

          if (pickSavePath && !targetOut) {
            const chosen = await pickSaveFileDialog(
              outputDir || downloadsDir,
              suggestedFile,
              ext
            );
            if (!chosen) {
              return { structuredContent: { cancelled: true } };
            }
            targetOut = chosen;
          }

          if (!pickSavePath && !returnBytes && !targetOut) {
            targetOut = path.join(outputDir || downloadsDir, suggestedFile);
          }

          if (returnBytes && !targetOut) {
            targetOut = path.join(opts.dataDir, `tmp_export_${Date.now()}.${ext}`);
          }

          const res = await exportModelFile({
            filePath,
            outputPath: targetOut,
            format,
            workspaceDir: path.dirname(filePath),
            lazyUnion,
            groupByColorAssembly,
            slicerTarget,
            maxExtruders,
            printerProfile,
            nozzleDiameter,
            filamentType,
            includeProjectConfig,
            overrides: (data.overrides as Record<string, unknown> | undefined) ?? {},
          });

          if (returnBytes && res.bytes > 0 && res.errors.length === 0) {
            const raw = await fs.readFile(res.outputPath);
            await fs.unlink(res.outputPath).catch(() => {});
            return {
              structuredContent: {
                ...res,
                base64: raw.toString("base64"),
              },
            };
          }

          return {
            isError: res.bytes === 0 || res.errors.length > 0,
            structuredContent: res,
          };
        }

        case "app_save_params": {
          const filePath = String(data.filePath ?? "");
          const overrides = (data.overrides as Record<string, unknown> | undefined) ?? {};
          const res = await saveParamsToScad(filePath, overrides);
          return { structuredContent: res };
        }

        case "app_get_source": {
          const filePath = String(data.filePath ?? "");
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : undefined
          );
          const res = await readScadSource(filePath, wsDir);
          return { structuredContent: res };
        }

        case "app_save_source": {
          const filePath = String(data.filePath ?? "");
          const content = String(data.content ?? "");
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : undefined
          );
          const res = await saveScadSource(filePath, content, wsDir);
          return { isError: !res.ok, structuredContent: res };
        }

        case "app_sync_tabs": {
          const openTabs = Array.isArray(data.openTabs)
            ? data.openTabs.filter((x): x is string => typeof x === "string")
            : [];
          const activeFilePath =
            typeof data.activeFilePath === "string" ? data.activeFilePath : undefined;
          await saveState({
            openTabs,
            ...(activeFilePath ? { lastFilePath: activeFilePath } : {}),
          });
          return { structuredContent: { ok: true } };
        }

        case "app_import_scad": {
          const mode = data.mode === "folder" ? "folder" : "file";
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : undefined
          );
          const targetFolder =
            typeof data.targetFolder === "string" && data.targetFolder.trim()
              ? data.targetFolder.trim()
              : undefined;
          const res = await importScadFromDialog({
            mode,
            workspaceDir: wsDir,
            targetFolder,
          });
          const folders = await listLibraryFolders(wsDir, res.files);
          return { structuredContent: { ...res, folders, workspaceDir: wsDir } };
        }

        case "app_library_action": {
          const action = String(data.action ?? "list");
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : undefined
          );
          if (action === "create_folder") {
            const folderPath = String(data.folderPath ?? "");
            const created = await createLibraryFolder(wsDir, folderPath);
            const files = await listScadFiles(wsDir);
            const folders = await listLibraryFolders(wsDir, files);
            return {
              isError: !created.ok,
              structuredContent: {
                ...created,
                files,
                folders,
                workspaceDir: wsDir,
              },
            };
          }
          if (action === "create_file") {
            const fileName = String(data.fileName ?? "untitled.scad");
            const targetFolder = typeof data.targetFolder === "string" ? data.targetFolder : "";
            const initialContent =
              typeof data.initialContent === "string" ? data.initialContent : undefined;
            const created = await createNewScadFile(wsDir, fileName, targetFolder, initialContent);
            const files = await listScadFiles(wsDir);
            const folders = await listLibraryFolders(wsDir, files);
            return {
              isError: !created.ok,
              structuredContent: {
                ...created,
                files,
                folders,
                workspaceDir: wsDir,
              },
            };
          }
          if (action === "move_files") {
            const filePaths = Array.isArray(data.filePaths)
              ? data.filePaths.filter((x): x is string => typeof x === "string")
              : [];
            const targetFolder = String(data.targetFolder ?? "");
            const movedRes = await moveScadFiles(wsDir, filePaths, targetFolder);
            const files = await listScadFiles(wsDir);
            const folders = await listLibraryFolders(wsDir, files);
            return {
              structuredContent: {
                ...movedRes,
                files,
                folders,
                workspaceDir: wsDir,
              },
            };
          }
          if (action === "delete_files") {
            const filePaths = Array.isArray(data.filePaths)
              ? data.filePaths.filter((x): x is string => typeof x === "string")
              : [];
            const delRes = await deleteScadFiles(wsDir, filePaths);
            const files = await listScadFiles(wsDir);
            const folders = await listLibraryFolders(wsDir, files);
            return {
              isError: delRes.deleted.length === 0 && delRes.errors.length > 0,
              structuredContent: {
                ...delRes,
                files,
                folders,
                workspaceDir: wsDir,
              },
            };
          }
          if (action === "auto_organize") {
            const orgRes = await autoOrganizeScadWorkspace(wsDir);
            const files = await listScadFiles(wsDir);
            const folders = await listLibraryFolders(wsDir, files);
            return {
              structuredContent: {
                ...orgRes,
                files,
                folders,
                workspaceDir: wsDir,
              },
            };
          }
          const files = await listScadFiles(wsDir);
          const folders = await listLibraryFolders(wsDir, files);
          return {
            structuredContent: { files, folders, workspaceDir: wsDir },
          };
        }

        case "app_get_thumbnail": {
          const filePath = String(data.filePath ?? "");
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : undefined
          );
          const force = Boolean(data.force);
          const res = await getOrRenderScadThumbnail({
            filePath,
            workspaceDir: wsDir,
            dataDir: opts.dataDir,
            force,
          });
          return { structuredContent: res };
        }

        case "app_open_standalone": {
          const port = 43210;
          const url = `http://127.0.0.1:${port}/`;
          const wsDir = typeof data.workspaceDir === "string" ? data.workspaceDir : undefined;
          const fPath = typeof data.filePath === "string" ? data.filePath : undefined;
          const openTabs = Array.isArray(data.openFiles)
            ? data.openFiles.filter((x): x is string => typeof x === "string")
            : undefined;
          if (fPath || wsDir || openTabs) {
            await saveState({
              ...(fPath ? { lastFilePath: fPath } : {}),
              ...(wsDir ? { lastWorkspaceDir: wsDir } : {}),
              ...(openTabs ? { openTabs } : {}),
            });
          }

          const standaloneJs = path.join(path.dirname(opts.previewHtmlPath), "standalone.mjs");
          let diskMtimeMs = 0;
          try {
            diskMtimeMs = (await fs.stat(standaloneJs)).mtimeMs;
          } catch {
            diskMtimeMs = 0;
          }

          let running = false;
          try {
            const r = await fetch(`${url}healthz`, { signal: AbortSignal.timeout(600) });
            if (r.ok) {
              const info = (await r.json().catch(() => ({}))) as { mtimeMs?: number };
              if (diskMtimeMs > 0 && info.mtimeMs !== diskMtimeMs) {
                await fetch(`${url}__shutdown`, { method: "POST", signal: AbortSignal.timeout(600) }).catch(() => {});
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
              stdio: "ignore",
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
                // wait for startup
              }
            }
          }

          const browserCandidates = [
            path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
            path.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
            path.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
          ];
          let browserBin: string | null = null;
          for (const b of browserCandidates) {
            if (await fileExists(b)) {
              browserBin = b;
              break;
            }
          }

          if (browserBin) {
            const profileDir = path.join(opts.dataDir, "browser_profile");
            const win = spawn(
              browserBin,
              [
                `--app=${url}`,
                `--user-data-dir=${profileDir}`,
                "--force-dark-mode",
                "--no-first-run",
                "--no-default-browser-check",
              ],
              {
                detached: true,
                windowsHide: false,
                stdio: "ignore",
              }
            );
            win.unref();
          } else {
            const fallback = spawn("cmd.exe", ["/c", "start", "", url], {
              detached: true,
              windowsHide: true,
              stdio: "ignore",
            });
            fallback.unref();
          }

          return { structuredContent: { ok: true, url, serverRunning: running } };
        }

        case "app_pick_stl": {
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : undefined
          );
          const defaultDir =
            typeof data.defaultDir === "string" && data.defaultDir.trim()
              ? data.defaultDir.trim()
              : wsDir;
          const title =
            typeof data.title === "string" && data.title.trim()
              ? data.title.trim()
              : "Select an STL file";
          const picked = Boolean(data.allowMultiFormat)
            ? await pickSingleModelFileDialog(defaultDir, title)
            : await pickSingleStlDialog(defaultDir, title);
          return {
            structuredContent: picked
              ? { cancelled: false, filePath: picked, fileName: path.basename(picked) }
              : { cancelled: true },
          };
        }

        case "app_studio_prepare": {
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : undefined
          );
          const filePath = typeof data.filePath === "string" ? data.filePath.trim() : "";
          try {
            const res = await prepareStudioModel({
              filePath: filePath || undefined,
              workspaceDir: wsDir,
              dataDir: opts.dataDir,
              overrides: (data.overrides as Record<string, unknown> | undefined) ?? undefined,
              scaleFigurePath:
                typeof data.scaleFigurePath === "string" ? data.scaleFigurePath : undefined,
            });
            return { structuredContent: { ...res } };
          } catch (err: unknown) {
            return {
              isError: true,
              error: err instanceof Error ? err.message : String(err),
              structuredContent: {
                ok: false,
                parts: [],
                error: err instanceof Error ? err.message : String(err),
              },
            };
          }
        }

        case "app_studio_render": {
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : undefined
          );
          const filePath = typeof data.filePath === "string" ? data.filePath.trim() : "";
          const parts = Array.isArray(data.parts)
            ? (data.parts as Array<Record<string, unknown>>).map((p) => ({
                id: typeof p.id === "string" ? p.id : undefined,
                name: typeof p.name === "string" ? p.name : undefined,
                stlPath: String(p.stlPath ?? ""),
                color: typeof p.color === "string" ? p.color : undefined,
                finish:
                  typeof p.finish === "string"
                    ? (p.finish as "matte" | "satin" | "metallic" | "resin")
                    : undefined,
                layerLines: p.layerLines !== undefined ? Boolean(p.layerLines) : undefined,
                visible: p.visible !== undefined ? Boolean(p.visible) : true,
              }))
            : undefined;
          const parseVec3 = (v: unknown): [number, number, number] | undefined =>
            Array.isArray(v) &&
            v.length === 3 &&
            v.every((n) => typeof n === "number" && Number.isFinite(n))
              ? (v as [number, number, number])
              : undefined;
          const cameraDir = parseVec3(data.cameraDir);
          const cameraPos = parseVec3(data.cameraPos);
          const cameraTarget = parseVec3(data.cameraTarget);

          if (!filePath && (!parts || parts.length === 0)) {
            return { isError: true, error: "No SCAD/STL/3MF file or parts specified." };
          }
          try {
            const res = await renderStudioScene({
              filePath: filePath || undefined,
              parts,
              workspaceDir: wsDir,
              dataDir: opts.dataDir,
              overrides: (data.overrides as Record<string, unknown> | undefined) ?? undefined,
              modelColor: typeof data.modelColor === "string" ? data.modelColor : undefined,
              modelFinish:
                typeof data.modelFinish === "string"
                  ? (data.modelFinish as "matte" | "satin" | "metallic" | "resin")
                  : undefined,
              layerLines: data.layerLines !== undefined ? Boolean(data.layerLines) : true,
              tabletop:
                typeof data.tabletop === "string"
                  ? (data.tabletop as "oak" | "walnut" | "slate" | "mat" | "studio")
                  : undefined,
              includeScaleFigure:
                data.includeScaleFigure !== undefined ? Boolean(data.includeScaleFigure) : true,
              scaleFigurePath:
                typeof data.scaleFigurePath === "string" ? data.scaleFigurePath : undefined,
              scaleFigureSide: data.scaleFigureSide === "left" ? "left" : "right",
              scaleFigureColor:
                typeof data.scaleFigureColor === "string" ? data.scaleFigureColor : undefined,
              cameraAngle:
                typeof data.cameraAngle === "string"
                  ? (data.cameraAngle as "hero" | "low" | "front" | "top")
                  : undefined,
              cameraDir,
              cameraPos,
              cameraTarget,
              aspectRatio:
                typeof data.aspectRatio === "string"
                  ? (data.aspectRatio as "4:3" | "3:4" | "16:9" | "1:1")
                  : undefined,
              quality: data.quality === "high" ? "high" : "fast",
            });
            return { structuredContent: { ...res } };
          } catch (err: unknown) {
            return {
              isError: true,
              error: err instanceof Error ? err.message : String(err),
              structuredContent: {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
            };
          }
        }

        case "app_save_studio_render": {
          const srcPath = String(data.sourcePngPath ?? "").trim();
          if (!srcPath || !(await fileExists(srcPath))) {
            return { isError: true, error: "Rendered image file no longer exists on disk." };
          }
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : undefined
          );
          const defaultName =
            typeof data.defaultName === "string" && data.defaultName.trim()
              ? data.defaultName.trim()
              : "studio_render.png";
          const chosen = await pickSaveFileDialog(wsDir, defaultName, "png");
          if (!chosen) {
            return { structuredContent: { cancelled: true } };
          }
          await fs.mkdir(path.dirname(chosen), { recursive: true });
          await fs.copyFile(srcPath, chosen);
          return { structuredContent: { cancelled: false, savedPath: chosen } };
        }

        case "app_slicer_list": {
          const force = Boolean(data.force);
          const slicers = await discoverSlicers(force);
          const reportDir = path.join(opts.dataDir, "slicer_reports");
          return { structuredContent: { slicers, reportDir } };
        }

        case "app_slicer_check": {
          const filePath = String(data.filePath ?? "").trim();
          if (!filePath) {
            return { isError: true, error: "No .scad file specified for Slice Check." };
          }
          const validIds: SlicerId[] = ["bambu", "orca", "prusa"];
          const slicers = Array.isArray(data.slicers)
            ? (data.slicers.filter((x): x is SlicerId =>
                typeof x === "string" && validIds.includes(x as SlicerId)
              ) as SlicerId[])
            : undefined;
          const report = await startSlicerCheckRun({
            filePath,
            dataDir: opts.dataDir,
            overrides: (data.overrides as Record<string, unknown> | undefined) ?? {},
            slicers,
            printerProfile:
              typeof data.printerProfile === "string" ? data.printerProfile : undefined,
            nozzleDiameter:
              typeof data.nozzleDiameter === "string" ? data.nozzleDiameter : undefined,
            filamentType:
              typeof data.filamentType === "string" ? data.filamentType : undefined,
            layerHeightMm:
              typeof data.layerHeightMm === "number" && Number.isFinite(data.layerHeightMm)
                ? data.layerHeightMm
                : undefined,
            timeoutSec:
              typeof data.timeoutSec === "number" && Number.isFinite(data.timeoutSec)
                ? data.timeoutSec
                : 120,
          });
          return { structuredContent: report };
        }

        case "app_slicer_check_status": {
          const runId = String(data.runId ?? "").trim();
          const report = getSlicerCheckRun(runId);
          if (!report) {
            return { isError: true, error: `Unknown slicer check runId: ${runId}` };
          }
          return { structuredContent: report };
        }

        case "app_open_folder": {
          const folderPath = String(data.folderPath ?? "").trim();
          if (!folderPath) {
            return { isError: true, error: "No folderPath specified." };
          }
          await fs.mkdir(folderPath, { recursive: true }).catch(() => {});
          openFolderInExplorer(folderPath);
          return { structuredContent: { ok: true, folderPath } };
        }

        default:
          return { isError: true, error: `Unknown endpoint: ${apiName}` };
      }
    },
  };
}
