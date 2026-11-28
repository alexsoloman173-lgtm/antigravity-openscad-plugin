import * as http from "node:http";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { fileURLToPath } from "node:url";
import { createViewerHandlers } from "./web_handlers.js";

function argVal(prefix: string): string | undefined {
  const hit = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILD_MTIME_MS = (() => {
  try {
    return fs.statSync(fileURLToPath(import.meta.url)).mtimeMs;
  } catch {
    return 0;
  }
})();
const PLUGIN_ROOT = path.resolve(__dirname, "..", "..");
const DATA_DIR =
  argVal("--data_dir=") ??
  process.env.OPENSCAD_DATA_DIR ??
  path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "openscad");
const PREVIEW_HTML_PATH = path.join(PLUGIN_ROOT, "server", "dist", "preview.html");
const ICON_PNG_PATH = path.join(PLUGIN_ROOT, "server", "assets", "icon-256.png");
const ICON_ICO_PATH = path.join(PLUGIN_ROOT, "server", "assets", "icon.ico");
const ICON_PNG_BUF = fs.existsSync(ICON_PNG_PATH) ? fs.readFileSync(ICON_PNG_PATH) : null;
const ICON_ICO_BUF = fs.existsSync(ICON_ICO_PATH) ? fs.readFileSync(ICON_ICO_PATH) : null;

const PORT = Number(argVal("--port=") ?? "43210");
const WORKSPACE = argVal("--workspace=");
const FILE = argVal("--file=");

const handlers = createViewerHandlers({
  dataDir: DATA_DIR,
  previewHtmlPath: PREVIEW_HTML_PATH,
  defaultWorkspace: WORKSPACE,
  defaultFile: FILE,
});

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="24" fill="#14161a"/>
  <g transform="translate(14,14) scale(0.78125)" fill="none">
    <polygon points="64,8 114,36 114,92 64,120 14,92 14,36" fill="#FACC15" fill-opacity="0.22" stroke="#EAB308" stroke-width="6" stroke-linejoin="round"/>
    <polyline points="14,36 64,64 114,36" stroke="#EAB308" stroke-width="6" stroke-linejoin="round"/>
    <line x1="64" y1="64" x2="64" y2="120" stroke="#EAB308" stroke-width="6" stroke-linecap="round"/>
    <circle cx="64" cy="64" r="14" fill="#3B82F6" stroke="#FFFFFF" stroke-width="4"/>
  </g>
</svg>`;

let lastClientActivityMs = 0;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  if (req.method === "GET" && url.pathname === "/") {
    lastClientActivityMs = Date.now();
    try {
      const iconLinks = [
        `<link rel="icon" type="image/png" sizes="256x256" href="/icon-256.png" />`,
        `<link rel="shortcut icon" type="image/x-icon" href="/favicon.ico" />`,
        `<link rel="manifest" href="/manifest.webmanifest" />`,
      ].join("\n");
      const rawHtml = await handlers.getHtml(false);
      // Replace SVG-only favicon with raster PNG + ICO so Edge --app= displays the custom Windows taskbar icon
      const html = rawHtml
        .replace(/<link\s+rel="icon"[^>]*\/>/i, iconLinks)
        .replace("</head>", rawHtml.includes('rel="icon"') ? "</head>" : `${iconLinks}\n</head>`);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(String(err));
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/icon-256.png" && ICON_PNG_BUF) {
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" });
    res.end(ICON_PNG_BUF);
    return;
  }

  if (req.method === "GET" && url.pathname === "/favicon.ico") {
    if (ICON_ICO_BUF) {
      res.writeHead(200, { "Content-Type": "image/x-icon", "Cache-Control": "public, max-age=86400" });
      res.end(ICON_ICO_BUF);
    } else {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      res.end(ICON_SVG);
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/icon.svg") {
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
            src: "/icon-256.png",
            sizes: "256x256",
            type: "image/png",
            purpose: "any maskable",
          },
          {
            src: "/icon.svg",
            sizes: "any",
            type: "image/svg+xml",
          },
        ],
      })
    );
    return;
  }

  if (req.method === "GET" && url.pathname === "/healthz") {
    const popoutActive =
      lastClientActivityMs > 0 && Date.now() - lastClientActivityMs < 8000;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        mtimeMs: BUILD_MTIME_MS,
        popoutActive,
        lastClientActivityMs,
      })
    );
    return;
  }

  if (req.method === "POST" && url.pathname === "/__heartbeat") {
    lastClientActivityMs = Date.now();
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "POST" && url.pathname === "/__popout_closed") {
    lastClientActivityMs = 0;
    res.writeHead(204);
    res.end();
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
    lastClientActivityMs = Date.now();
    const apiName = url.pathname.slice("/api/".length);
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", async () => {
      try {
        const data = body ? (JSON.parse(body) as Record<string, unknown>) : {};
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
