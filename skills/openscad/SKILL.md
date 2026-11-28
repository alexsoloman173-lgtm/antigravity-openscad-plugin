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

- `openscad_stream_preview` — Compiles the `.scad` file (or inline `scadCode`), streams live playback updates to the standalone popout window or any already-open OpenSCAD 3D pane **without** revealing the Antigravity sidebar, and reports bounding box (`mm`), volume (`cm³`), facet count, watertightness, viewer status, and compile logs. Prefer this for all live edits.
- `openscad_preview` — Same compilation and payload as `openscad_stream_preview`, plus opens/reveals the interactive 3D live preview inside Antigravity's side pane (`OpenSCAD 3D`). Only call this when `openscad_stream_preview` reports no active viewer window is open.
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
   - **Prevent internal void cavities ("Split to Objects" cleanliness)**: A mesh can be 100% watertight manifold and still contain hidden **negative-volume internal air pockets** or coplanar kiss slivers. When a user runs **Split → To Objects** in Bambu Studio / OrcaSlicer / PrusaSlicer on an STL, the slicer splits *every* disconnected shell onto the build plate — turning microscopic internal cavities (`< 0.20 mm` tall, inverted normals) into standalone objects that fail slicing with *"No layers were detected"*. Always follow these modeling rules:
     1. **Never seal over surface relief with shallow trim/straps/caps**: Any hardware, strap, lid, bartop, or mating slab placed over grooved/textured geometry (wood grain, V-fissures, clinker laps, linenfold pleats, plank bevels) must penetrate **deeper than the deepest groove/fissure** (or all the way into a solid inner core), and surfaces that will be covered by another solid should be **flat** (`top_grained = false`).
     2. **Always include a continuous solid inner core** in multi-layer/framed assemblies (e.g., plaster-and-timber carcasses) so recessed panels, rails, and top caps never leave a sealed horizontal or vertical air gap between them.
     3. **Overlap mating parts by `0.2–0.5 mm`, never coplanarly kiss**: Placing a lid/hem/buckle at the exact Z of the surface below (`z = h` or `z = h + 0.02`) creates a disconnected floating shell or zero-thickness sliver; embed it `>= 0.25 mm` into the supporting body.
     4. **Keep lofted/recessed polyhedron rings strictly monotonic**: When building chamfered pocket cutters (`difference()`), clamp chamfer depth strictly below recess depth (`ms < reveal_d`) so rings never fold backward and self-intersect.
     5. **Verify shell count on multi-object plates**: On multi-piece plates, confirm `total_disconnected_shells == expected_physical_pieces` (zero negative-volume internal void shells and zero elevated floating micro-shells) before concluding.
   - Prefer `include <BOSL2/std.scad>` (`cuboid`, `cyl`, `up`/`right`/`fwd`, `attach`, `diff`) for mechanical parts and rounded edges. See [bosl2-cheatsheet.md](./references/bosl2-cheatsheet.md).
   - Echo key derived dimensions (`echo(str(...));`) so clearance math is auditable.
3. **Update Live 3D Preview Step-by-Step**:
   - Call `openscad_stream_preview` with `filePath` after each incremental change so the standalone popout window (or any already-open side pane) receives **Agent Live Playback** updates without unexpectedly revealing Antigravity's sidebar. Only call `openscad_preview` once if `openscad_stream_preview` reports that no standalone popout or open pane is active.
   - Always pass a concise 1-line `stepSummary` (plus `stepIndex` and `totalSteps` for multi-step builds, and optional `focusBox: { center: [x,y,z], size: [dx,dy,dz] }` for small local details) so the viewer streams your progress summary, highlights code & parameter diffs, and automatically flies the camera to the changed geometry.
4. **Verify Numerically & Visually (Required)**:
   - Check `openscad_preview` output: confirm `0` errors, expected `Size: X × Y × Z mm`, positive volume, and `Watertight manifold`.
   - Call `openscad_render_views` (at minimum `["iso", "top", "front", "right"]`) and inspect the PNG files with `read_file` to catch inverted cutouts, floating parts, misaligned holes, or clipped walls.
   - For tight internal clearances or hollow walls, add a temporary `projection(cut = true)` slice or tell the user to scrub the **Section** Z-slice slider in the live 3D viewer.
   - **Multi-Part Moving / Mating Assemblies Only**: When designing or modifying parts that hinge, slide, or snap together (e.g., box lids/hinges, snap latches, sliding dovetails, slide-in cartridges), run the 3-tier assembly simulation scripts (`kinematic_checker.py`, `mujoco_simulator.py`, `snap_fit_analyzer.py`) documented in [Assembly Simulation](./references/assembly-simulation.md) to verify collision-free motion and safe snap strain. **Skip** simulation on single static parts or cosmetic changes.
5. **Iterate & Export (Named 3MF for Multi-Part Plates)**:
   - Fix only what visual/numeric checks reveal, re-preview, and re-inspect.
   - **Always Tag Multi-Part Assemblies & Plates for 3MF**: Whenever authoring a `.scad` with multiple printable parts (`plate`, `assembly`, or multi-part kits), `use <fast_prims.scad>` and wrap each top-level part (at root level or inside top-level `if`/`for` blocks — never collapsed inside a single wrapper module) with `tag_part("Sensible_Name")`. Use matching prefixes/suffixes for paired parts (e.g. `Rugged_Box_Base`, `Rugged_Box_Lid`, `Latch_1`, `Latch_2` or `01_fence_high_cassette`, `01_fence_high_insert`) so makers can immediately identify matching parts in Bambu Studio's **Objects** panel.
   - Export multi-object plates using `python ".../scripts/export_named_3mf.py" <file.scad> -o <out.3mf>` (or `openscad_export` for single STLs/3MFs). See [printing-bambu.md](./references/printing-bambu.md).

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
- [Fasteners & Hardware](./references/fasteners-and-hardware.md) — Machine bolts, counterbores, nut traps, heat-set inserts, and printable threads using `BOSL2/screws.scad`, `threads-scad`, and `NopSCADlib`.
- [Gridfinity & Rounding Guide](./references/gridfinity-guide.md) — `gridfinity-rebuilt`, `gridfinity_extended_openscad`, and `Round-Anything` usage and specs.
- [Customizer Annotations](./references/customizer.md) — Slider, dropdown, checkbox, vector, and tab group syntax parsed by OpenSCAD and the live viewer.
- [3D Printing & Bambu Studio Tips](./references/printing-bambu.md) — Clearances, print orientation, overhangs, PLA/PETG selection, and multi-object 3MF export.
- [Assembly Simulation](./references/assembly-simulation.md) — When and how to run `kinematic_checker.py`, `mujoco_simulator.py`, and `snap_fit_analyzer.py` for multi-part hinges, sliding fits, and snap latches.
