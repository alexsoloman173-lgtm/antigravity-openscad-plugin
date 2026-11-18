import * as esbuild from "esbuild";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, "dist");

async function build() {
  await fs.mkdir(distDir, { recursive: true });

  // 1. Bundle the MCP server
  await esbuild.build({
    entryPoints: [path.join(__dirname, "src", "server.ts")],
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    outfile: path.join(distDir, "server.mjs"),
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
  });

  // 1b. Bundle the Sidecar backend
  const sidecarOut = path.resolve(__dirname, "..", "sidecars", "openscad_3d", "main.mjs");
  await fs.mkdir(path.dirname(sidecarOut), { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(__dirname, "src", "sidecar.ts")],
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    outfile: sidecarOut,
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
  });

  // 1c. Bundle the Standalone HTTP server
  await esbuild.build({
    entryPoints: [path.join(__dirname, "src", "standalone.ts")],
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    outfile: path.join(distDir, "standalone.mjs"),
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
  });

  // 2. Bundle the Three.js + MCP App client into an in-memory JS string
  const clientRes = await esbuild.build({
    entryPoints: [path.join(__dirname, "src", "app", "viewer.ts")],
    bundle: true,
    platform: "browser",
    target: "es2022",
    format: "iife",
    minify: true,
    write: false,
  });

  const jsCode = clientRes.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  const htmlTemplate = await fs.readFile(
    path.join(__dirname, "src", "app", "preview.html"),
    "utf-8"
  );

  const singleHtml = htmlTemplate.replace(
    "<!-- INLINE_SCRIPT_PLACEHOLDER -->",
    () => `<script>${jsCode}</script>`
  );

  const outHtmlPath = path.join(distDir, "preview.html");
  await fs.writeFile(outHtmlPath, singleHtml, "utf-8");

  const htmlStat = await fs.stat(outHtmlPath);
  const srvStat = await fs.stat(path.join(distDir, "server.mjs"));
  console.log(
    `Built dist/server.mjs (${Math.round(srvStat.size / 1024)} KB) and dist/preview.html (${Math.round(htmlStat.size / 1024)} KB)`
  );
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
