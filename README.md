# OpenSCAD 3D Studio Plugin (`v1.1.0`)

A self-contained **Google Antigravity** plugin — and portable **MCP server + standalone 3D Studio web app + Python CAD toolchain** — providing parametric OpenSCAD modeling skills, workspace rules, MCP tools, headless slicer validation, photorealistic Blender studio rendering, named multi-object 3MF export, and multi-part physics/kinematic simulation.

---

## Features

- **Interactive Three.js Z-Up 3D Live Preview**:
  - Runs inside Antigravity's Auxiliary Pane (`OpenSCAD 3D` sidecar) **and** as a standalone browser pop-out window (`standalone.mjs`) with zero IDE lock-in.
  - **Multi-Color CMSH Mesh Rendering**: Faithful multi-part/multi-color visualization directly from OpenSCAD `color()` definitions.
  - **Live Playback Sidebar (`openscad_stream_preview`)**: Dockable sidebar tracking AI build steps (`stepIndex`/`totalSteps`), step summaries, code & parameter diffs, and smart camera framing (`focusBox`).
  - **Customizer Sliders & Presets**: Automatic UI controls parsed from `.scad` Customizer annotations with direct save-back into `.scad` files.
  - **Z-Section Slice Inspector & Build Plate Presets**: Real-time Z cross-section clipping slider, wireframe/edge toggles, and bed overlays (`180 mm` Bambu A1 Mini, `256 mm` P1/X1/P2S).
- **Automated Geometry & Visual QA**:
  - `openscad_validate` & `openscad_preview` verify bounding box, volume, facet count, and watertight manifold status.
  - `openscad_render_views` renders multi-angle PNG snapshots (`iso`, `top`, `front`, `right`, etc.).
  - `openscad_studio_render` produces photorealistic Blender Eevee/Cycles studio renders.
- **Headless Slicer Dry-Run Check (`openscad_slicer_check`)**:
  - Automatically exports and dry-run slices `.scad` models using installed **Bambu Studio**, **OrcaSlicer**, and/or **PrusaSlicer**, catching bed-fit errors, floating parts, overhang issues, and zero-layer islands while reporting print time and filament weight.
- **Named Multi-Object 3MF Export (`export_named_3mf.py`)**:
  - Pairs with `tag_part("Object_Name")` (from `fast_prims.scad`) so multi-part plates export with human-readable object names in Bambu Studio / OrcaSlicer's **Objects** panel.
- **3-Tier Multi-Part Physics & Kinematic Simulation (`skills/openscad/scripts/`)**:
  - `kinematic_checker.py` — Exact continuous collision sweeps along revolute hinges or prismatic slide/insert paths (`FCL` + `Manifold3D`).
  - `mujoco_simulator.py` — Rigid-body gravity/torque simulation using DeepMind MuJoCo.
  - `snap_fit_analyzer.py` — Euler-Bernoulli cantilever beam strain and push-in force checks for PLA/PETG/ABS/ASA/Nylon snap-fits.
- **Automatic Library Discovery**: Automatically configures `OPENSCADPATH` for workspace `libraries/` and user library folders (`BOSL2`, `gridfinity-rebuilt`) across Windows, macOS, and Linux, preferring OpenSCAD Nightly (`Manifold` backend) when installed.

---

## Quick Installation (Inside Antigravity)

Because pre-built server bundles (`server/dist/` and `sidecars/openscad_3d/main.mjs`) are included in the repository, end users do **not** need to run `npm install` or build anything.

### Option 1: Antigravity CLI (Recommended)
```bash
agy plugin install https://github.com/alexsoloman173-lgtm/antigravity-openscad-plugin
```

### Option 2: Manual Git Clone
Clone directly into your global Antigravity plugins directory:
- **macOS / Linux**:
  ```bash
  git clone https://github.com/alexsoloman173-lgtm/antigravity-openscad-plugin ~/.gemini/config/plugins/openscad
  ```
- **Windows (PowerShell)**:
  ```powershell
  git clone https://github.com/alexsoloman173-lgtm/antigravity-openscad-plugin "$env:USERPROFILE\.gemini\config\plugins\openscad"
  ```

---

## Using Outside of Antigravity

Every part of this plugin — the standalone browser 3D viewer, the stdio MCP server, the AI skill/rules docs, and the Python CLI scripts — works independently outside of Antigravity.

### 1. Clone the Repository Anywhere
```bash
git clone https://github.com/alexsoloman173-lgtm/antigravity-openscad-plugin
cd antigravity-openscad-plugin
```
No `npm install` or compilation step is required (`server/dist/` is pre-bundled). You only need **Node.js `>= 18`** and **OpenSCAD** installed.

---

### 2. Standalone 3D Live Viewer (No AI or Antigravity Needed)

Run the local Three.js OpenSCAD Studio web server directly against any `.scad` file or folder:

- **macOS / Linux**:
  ```bash
  node /path/to/antigravity-openscad-plugin/server/dist/standalone.mjs \
    --port=43210 \
    --workspace="/path/to/your/scad-folder" \
    --file="/path/to/your/model.scad" \
    --data_dir="/path/to/openscad-data"
  ```
- **Windows (PowerShell)**:
  ```powershell
  node C:\path\to\antigravity-openscad-plugin\server\dist\standalone.mjs `
    --port=43210 `
    --workspace="C:\path\to\your\scad-folder" `
    --file="C:\path\to\your\model.scad" `
    --data_dir="$env:TEMP\openscad-data"
  ```

Then open **`http://127.0.0.1:43210/`** in any browser (Chrome, Edge, Firefox, Safari) to edit parameters via Customizer sliders, inspect Z-slices, view multi-color CMSH meshes, check Bambu bed fit, and export `.stl` / `.3mf`.

---

### 3. Any MCP Client (Claude Desktop, Claude Code, Cursor, VS Code, Windsurf, Gemini CLI, Codex)

Because `server/dist/server.mjs` is a standard **Model Context Protocol (MCP)** stdio server, any MCP-compatible coding assistant or desktop app can use all `openscad_*` tools (`openscad_preview`, `openscad_stream_preview`, `openscad_validate`, `openscad_render_views`, `openscad_export`, `openscad_list_files`, `openscad_studio_render`, `openscad_slicer_check`).

#### Generic MCP JSON Configuration
Add this to your client's MCP config file:
- **Claude Code / Gemini CLI / Cursor** (`~/.cursor/mcp.json`, `.mcp.json`, etc.)
- **Claude Desktop** (`claude_desktop_config.json`)
- **VS Code Copilot** (`.vscode/mcp.json`)

```json
{
  "mcpServers": {
    "openscad_studio": {
      "command": "node",
      "args": [
        "/ABSOLUTE/PATH/TO/antigravity-openscad-plugin/server/dist/server.mjs",
        "--data_dir=/ABSOLUTE/PATH/TO/openscad-studio-data"
      ],
      "env": {
        "OPENSCAD_BIN": "/OPTIONAL/PATH/TO/openscad"
      }
    }
  }
}
```

> **Windows path note:** Use forward slashes or escaped backslashes, e.g. `"C:/tools/antigravity-openscad-plugin/server/dist/server.mjs"` and `"--data_dir=C:/Users/YOURNAME/.openscad-studio"`. Omit `OPENSCAD_BIN` if OpenSCAD is installed in a standard folder or on `PATH`.

#### Bonus: Live Browser Streaming Alongside Claude Code / Cursor / Codex
If your MCP client doesn't render MCP Apps inline (`ui://openscad/preview.html`), simply start `standalone.mjs` in a terminal pointing to the **exact same `--data_dir`** as your MCP config:

```bash
node /path/to/antigravity-openscad-plugin/server/dist/standalone.mjs \
  --port=43210 \
  --data_dir=/ABSOLUTE/PATH/TO/openscad-studio-data
```
Open `http://127.0.0.1:43210/` in a browser window. Whenever Claude/Cursor/Codex calls `openscad_stream_preview` or `openscad_preview`, the browser viewer automatically updates live with code diffs, parameter diffs, smart camera zoom, and step narration!

---

### 4. Reusing the OpenSCAD Skill & Rules in Other AI Agents

All CAD heuristics (Manifold speed rules, void-free boolean modeling, `tag_part()` 3MF conventions, BOSL2/Gridfinity references, and Bambu printing clearances) are plain Markdown files:

- Main skill prompt: `skills/openscad/SKILL.md`
- Always-on agent rules: `rules/AGENTS.md`
- Reference guides (`skills/openscad/references/`):
  - `bosl2-cheatsheet.md`
  - `fasteners-and-hardware.md`
  - `gridfinity-guide.md`
  - `customizer.md`
  - `printing-bambu.md`
  - `assembly-simulation.md`

You can reference or symlink `skills/openscad/` into `~/.claude/skills/openscad`, `.cursor/rules/`, or include `SKILL.md` / `rules/AGENTS.md` from your project's `CLAUDE.md` / `AGENTS.md`.

---

### 5. Standalone Python CLI Tools (No Node / No MCP Required)

All helper scripts in `skills/openscad/scripts/` run directly from any terminal with Python `>= 3.10`.

#### Named Multi-Object 3MF Export (`export_named_3mf.py` — Stdlib Only!)
Requires only Python `>= 3.10` and `openscad` on `PATH` (or in standard install paths). Rewrites OpenSCAD's `ECHO: "3MF_TAG:<name>"` markers into real Bambu Studio / OrcaSlicer object names inside the `.3mf`:

```bash
python skills/openscad/scripts/export_named_3mf.py my_assembly.scad -o plate.3mf \
  -D 'part="plate"' -D 'clearance=0.2'
```

#### 3-Tier Multi-Part Physics & Snap-Fit Simulation
Install the optional simulation packages once:
```bash
pip install trimesh python-fcl manifold3d mujoco numpy
```

Then run checks directly on exported `.stl` files:
```bash
# Tier 1: Continuous collision sweep along a hinge arc or slide path
python skills/openscad/scripts/kinematic_checker.py \
  --base box_base.stl --moving box_lid.stl \
  --joint-type revolute --origin "0,55.1,30.8" --axis "1,0,0" \
  --range "0,115" --step 2 --export-debug collision.stl

python skills/openscad/scripts/kinematic_checker.py \
  --base wall_cassette.stl --moving wall_insert.stl \
  --joint-type prismatic --slide "0,0,1" --range="-20,0" --step 1

# Tier 2: Rigid-body gravity / torque simulation in DeepMind MuJoCo
python skills/openscad/scripts/mujoco_simulator.py \
  --base box_base.stl --moving box_lid.stl \
  --joint-type revolute --origin "0,55.1,30.8" --axis "1,0,0" \
  --range "0,115" --start 90 --torque -0.5 --duration 1.5

# Tier 3: Euler-Bernoulli cantilever snap-fit strain & push force calculator
python skills/openscad/scripts/snap_fit_analyzer.py \
  --length 5.8 --thickness 0.85 --width 1.30 --deflection 0.27 \
  --material pla --lead-angle 45
```

---

## Environment Variables & Prerequisites

### Prerequisites
- **Node.js** `>= 18` (Node 20+ recommended)
- **OpenSCAD** installed (OpenSCAD Nightly / development snapshot is strongly recommended for fast `Manifold` and `--enable=lazy-union` support)
- *(Optional)* **BOSL2** / **gridfinity-rebuilt** in your OpenSCAD `libraries/` directory
- *(Optional)* **Bambu Studio**, **OrcaSlicer**, or **PrusaSlicer** (for `openscad_slicer_check`)
- *(Optional)* **Blender** (for `openscad_studio_render`)
- *(Optional)* **Python `>= 3.10`** with `trimesh`, `python-fcl`, `manifold3d`, `mujoco` (for assembly simulation)

### Environment Variables
- `OPENSCAD_BIN` — Explicit path to `openscad.com`, `openscad.exe`, or `openscad` binary.
- `OPENSCADPATH` — Semicolon-delimited (Windows) or colon-delimited (macOS/Linux) additional OpenSCAD library paths.
- `OPENSCAD_DATA_DIR` — Data directory for shared state between `server.mjs` and `standalone.mjs` (overridden by `--data_dir=...`).
- `OPENSCAD_VIEWER_HTML` — Custom path to built `preview.html` (overridden by `--viewer_html=...`).
- `BLENDER_BIN` — Explicit path to Blender executable for `openscad_studio_render`.

---

## Included Components

### MCP Tools (`openscad_studio`)
| Tool | Purpose |
| :--- | :--- |
| `openscad_preview` | Compile `.scad` and push updated 3D mesh, playback metadata, stats, & parameters to the live viewer (revealing panel if idle) |
| `openscad_stream_preview` | Stream incremental build playback (`stepSummary`, diffs, `focusBox`) to an open viewer without stealing focus |
| `openscad_validate` | Headless syntax, bounding box (`mm`), volume (`cm³`), facet count, and watertight manifold verification |
| `openscad_render_views` | Render multi-angle PNG snapshots (`iso`, `top`, `front`, `right`, `back`, `left`, `bottom`) |
| `openscad_export` | Export `.stl` (binary) or `.3mf` (`lazyUnion`) with optional `-D` parameter overrides |
| `openscad_list_files` | List workspace `.scad` files and report OpenSCAD version / `Manifold` capability |
| `openscad_slicer_check` | Headless dry-run slice in Bambu Studio / OrcaSlicer / PrusaSlicer with Markdown diagnostic reports |
| `openscad_studio_render` | Headless photorealistic Blender studio render of `.scad` or `.stl` models |

### Skill, Rules & Scripts
- `skills/openscad/SKILL.md` — Core modeling workflow, void prevention, Manifold speed rules, & tagging rules.
- `rules/AGENTS.md` — Always-on workspace rules for Antigravity/agent coding loops.
- `skills/openscad/scripts/` — `export_named_3mf.py`, `kinematic_checker.py`, `mujoco_simulator.py`, `snap_fit_analyzer.py`.

---

## Building from Source (Developers)

If you modify TypeScript or UI files under `server/src/`:

```bash
cd server
npm install
npm run build
```

This bundles `server/dist/server.mjs`, `server/dist/standalone.mjs`, `server/dist/preview.html`, and `sidecars/openscad_3d/main.mjs`.
