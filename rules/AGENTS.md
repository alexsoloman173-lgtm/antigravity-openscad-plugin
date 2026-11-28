# OpenSCAD Workspace Guidelines

When working with `.scad` files or designing 3D models in OpenSCAD:

- Activate the `openscad` skill before designing or modifying `.scad` scripts.
- After each meaningful edit or build step on any `.scad` model, call `openscad_stream_preview` with a short 1-line `stepSummary` (and `stepIndex`/`totalSteps` for multi-step builds) to stream live playback updates (code diffs, parameter diffs, smart 3D camera zoom, and step narration) to the standalone popout window or any open 3D pane without revealing the Antigravity sidebar. Only call `openscad_preview` once if `openscad_stream_preview` reports that no standalone popout or open pane is active. Run `openscad_render_views` + `read_file` on key camera views before concluding.
- Verify numerical dimensions, bounding box, and watertight manifold status via `openscad_stream_preview`, `openscad_preview`, or `openscad_validate`. Never report a model as valid or printable without compiling and checking it.
- Keep Manifold compilations fast (<1s where possible): prefer `edges="Z"` on rounded `cuboid()`s, use `use <fast_prims.scad>` (`fast_rbox`, `fast_tiered_rbox`, `rounded_ring`) for multi-step shells/enclosures, and use 2D `hull()` / `offset()` + `linear_extrude()` instead of 3D `hull()` or `minkowski()` (which fall back to CGAL even under `--backend=Manifold`).
