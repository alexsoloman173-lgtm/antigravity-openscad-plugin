import * as path from "node:path";
import * as os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createViewerHandlers } from "./web_handlers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..", "..");
const DATA_DIR = path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "openscad");
const PREVIEW_HTML_PATH = path.join(PLUGIN_ROOT, "server", "dist", "preview.html");

async function main() {
  const sdkPath = path.join(
    os.homedir(),
    ".gemini",
    "config",
    "node_modules",
    "sidecar_sdk",
    "index.mjs"
  );
  const { SidecarApp } = (await import(pathToFileURL(sdkPath).href)) as {
    SidecarApp: new () => {
      page: (p: string, fn: () => Promise<string> | string) => void;
      api: (
        p: string,
        fn: (data: Record<string, unknown>) => Promise<unknown> | unknown,
        method?: string
      ) => void;
      run: () => Promise<unknown>;
    };
  };

  const handlers = createViewerHandlers({
    dataDir: DATA_DIR,
    previewHtmlPath: PREVIEW_HTML_PATH,
  });

  const app = new SidecarApp();
  app.page("/", () => handlers.getHtml(true));

  for (const name of [
    "app_get_state",
    "app_get_mesh",
    "app_compile",
    "app_poll_watch",
    "app_export",
    "app_save_params",
    "app_get_source",
    "app_save_source",
    "app_sync_tabs",
    "app_import_scad",
    "app_library_action",
    "app_get_thumbnail",
    "app_open_standalone",
    "app_pick_stl",
    "app_studio_prepare",
    "app_studio_render",
    "app_save_studio_render",
    "app_slicer_list",
    "app_slicer_check",
    "app_slicer_check_status",
    "app_open_folder",
  ]) {
    app.api(`/api/${name}`, (data) => handlers.handleApi(name, data));
  }

  await app.run();
}

main().catch((err) => {
  console.error("openscad sidecar fatal:", err);
  process.exit(1);
});
