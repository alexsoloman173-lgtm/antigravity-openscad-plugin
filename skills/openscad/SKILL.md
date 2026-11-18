---
name: openscad
description: >-
  Create, validate, live-preview, visually inspect, and export parametric
  OpenSCAD (.scad) 3D models using BOSL2, gridfinity-rebuilt, and OpenSCAD
  Manifold. Use whenever the user wants to design a 3D-printable part, modify a
  .scad script, view a 3D live preview inside Antigravity, or export STL/3MF.
---

# OpenSCAD 3D Design & Live Preview

Design parametric CAD models in OpenSCAD, stream interactive 3D previews into Antigravity's side pane, verify geometry numerically and visually, and export print-ready `.3mf` or `.stl` files.

## Available MCP Tools (`openscad_studio`)

Tools exposed by the bundled MCP server (match by suffix if prefixed):

- `openscad_preview` — Compiles the `.scad` file (or inline `scadCode`), updates the interactive 3D live preview pane (`OpenSCAD 3D`), and returns bounding box (`mm`), volume (`cm³`), facet count, watertightness, Customizer parameters, and compile logs.
- `openscad_render_views` — Renders PNGs (`iso`, `top`, `front`, `right`, `back`, `left`, `bottom`) via OpenSCAD CLI for visual inspection with `read_file`.
- `openscad_validate` — Headless syntax, bounding box, volume, and watertight manifold check without changing the active viewer pane.
- `openscad_export` — Exports `.3mf` (supports `lazyUnion: true` for multi-object assemblies) or binary `.stl`, optionally with `-D` parameter overrides.
- `openscad_list_files` — Lists `.scad` files in the workspace and reports the active OpenSCAD version and backend (`Manifold` / `CGAL`).

The server automatically injects local `libraries/` (including `BOSL2` and `gridfinity-rebuilt`) via `OPENSCADPATH` and selects OpenSCAD Nightly (`Manifold` backend) when installed.

## Standard Workflow

1. **Clarify critical constraints** (only if missing):
   - Units (default `mm`), target fit/clearance dimensions, mounting/hardware sizes, and whether the part is structural vs. cosmetic.
   - Check printer limits (e.g. Bambu Lab A1 Mini `180 × 180 × 180 mm` or `256 × 256 × 256 mm` for larger Bambu beds).
2. **Draft parametric `.scad` code**:
   - Put all user-facing Customizer parameters at the top before the first `{`, `module`, or `function`. See [customizer.md](./references/customizer.md).
   - Keep internal constants (`$fn`, `epsilon`, `layer_height`) inside `/* [Hidden] */`.
   - Use `epsilon = 0.01` to extend cutters past faces in `difference()` so faces never z-fight.
   - Prefer `include <BOSL2/std.scad>` (`cuboid`, `cyl`, `up`/`right`/`fwd`, `attach`, `diff`) for mechanical parts and rounded edges. See [bosl2-cheatsheet.md](./references/bosl2-cheatsheet.md).
   - Echo key derived dimensions (`echo(str(...));`) so clearance math is auditable.
3. **Update Live 3D Preview Step-by-Step**:
   - Call `openscad_preview` with `filePath` after each incremental change so the live 3D viewer switches into **Agent Live Playback** mode in Antigravity's side pane.
   - Always pass a concise 1-line `stepSummary` (plus `stepIndex` and `totalSteps` for multi-step builds, and optional `focusBox: { center: [x,y,z], size: [dx,dy,dz] }` for small local details) so the viewer streams your progress summary, highlights code & parameter diffs, and automatically flies the camera to the changed geometry.
4. **Verify Numerically & Visually (Required)**:
   - Check `openscad_preview` output: confirm `0` errors, expected `Size: X × Y × Z mm`, positive volume, and `Watertight manifold`.
   - Call `openscad_render_views` (at minimum `["iso", "top", "front", "right"]`) and inspect the PNG files with `read_file` to catch inverted cutouts, floating parts, misaligned holes, or clipped walls.
   - For tight internal clearances or hollow walls, add a temporary `projection(cut = true)` slice or tell the user to scrub the **Section** Z-slice slider in the live 3D viewer.
5. **Iterate & Export**:
   - Fix only what visual/numeric checks reveal, re-preview, and re-inspect.
   - Export `.3mf` (or `.stl`) via `openscad_export` once verified, and summarize print orientation + slicer settings. See [printing-bambu.md](./references/printing-bambu.md).

## Minimal Script Skeleton (BOSL2 + Customizer)

```openscad
include <BOSL2/std.scad>

/* [Dimensions] */
// Outer width (mm)
width = 60;             // [20:1:200]
// Outer depth (mm)
depth = 40;             // [20:1:200]
// Total height (mm)
height = 20;            // [5:1:150]
// Wall thickness (mm)
wall = 2.4;             // [1.2:0.4:6.0]
// Corner radius (mm)
corner_r = 3;           // [0:0.5:12]

/* [Hidden] */
$fn = 96;               // 64-96 for fast Manifold drafts, 128-256 for fine final curves
epsilon = 0.01;
layer_height = 0.2;

echo(str("Inner cavity: ", width - 2*wall, " x ", depth - 2*wall, " mm"));

difference() {
    cuboid([width, depth, height], anchor=BOTTOM, rounding=corner_r, edges="Z", chamfer=0.5);
    up(4 * layer_height)
        cuboid(
            [width - 2*wall, depth - 2*wall, height],
            anchor=BOTTOM,
            rounding=max(0, corner_r - wall),
            edges="Z"
        );
}
```

## Manifold Performance Guidelines

To keep `--backend=Manifold` compiles sub-second:
- **Avoid 3D `hull()` and `minkowski()`**: In OpenSCAD, 3D `hull()` and `minkowski()` still evaluate via CGAL even under `--backend=Manifold`. Use **2D `hull()` / `offset()` + `linear_extrude()`** for brackets, hinge ears, latches, and profiles.
- **On BOSL2 `cuboid()`**: Specify `edges="Z"` whenever only vertical edges need rounding/chamfering — the local `BOSL2/shapes3d.scad` fast path extrudes that cleanly via `linear_extrude()` without 3D `hull()`. Straight `rect_tube()`, untextured `cyl()`, and equal-corner `prismoid()` also run on native C++ / $O(N)$ Manifold fast paths.
- **Zero-BOSL2 / multi-step shells**: Use `use <fast_prims.scad>` (on `OPENSCADPATH`) for pure C++ primitives with zero library parse overhead:
  - `fast_rbox(size, r, center_z)` — 2D-offset extruded rounded box.
  - `fast_tiered_rbox(tiers)` — single closed `polyhedron()` lofted stack (`[[w, d, r, z], ...]`) for chamfered enclosures and Gridfinity sockets.
  - `fast_rfrustum(size1, size2, h, r1, r2)` — single-polyhedron tapered rounded frustum.
  - `chamfered_rounded_box(size, r, chamfer_bot, chamfer_top, center_z)` — box with Z-corner rounding and top/bottom 45° perimeter chamfers.
  - `rounded_ring(outer_xy, inner_xy, h, r_out, r_in, center_z)` — single 2D difference extrusion for grooves, rims, and gaskets.

## Reference Guides

- [BOSL2 Cheatsheet](./references/bosl2-cheatsheet.md) — Verified primitives, transforms, distributors, rounding, and anchors from your local `BOSL2` installation.
- [Customizer Annotations](./references/customizer.md) — Slider, dropdown, checkbox, vector, and tab group syntax parsed by OpenSCAD and the live viewer.
- [3D Printing & Bambu Studio Tips](./references/printing-bambu.md) — Clearances, print orientation, overhangs, PLA/PETG selection, and multi-object 3MF export.
