# 3D Printing & Bambu Studio Guidelines

## Build Volumes to Check Against

- **Bambu Lab A1 Mini**: `180 × 180 × 180 mm`
- **Bambu Lab A1 / P1S / X1C**: `256 × 256 × 256 mm`

In the Antigravity **OpenSCAD 3D** viewer, click the **Plate** HUD pill to cycle between `Auto`, `180mm` (A1 Mini), and `256mm` build plates.

## FDM Clearances & Tolerances (0.4 mm nozzle)

- **Press / tight fit**: `+0.10` to `+0.15 mm` radial clearance (`+0.20`–`+0.30 mm` on hole diameter)
- **Sliding / slip fit**: `+0.20` to `+0.30 mm` clearance (`+0.40`–`+0.60 mm` on hole diameter)
- **Print-in-place hinge / moving gap**: `0.30`–`0.40 mm` minimum gap
- **Minimum vertical wall**: `>= 1.2 mm` (3 perimeters at `0.42 mm` line width); `>= 2.0 mm` for structural walls
- **Z-axis snapping**: Make floor thickness, lip heights, and emboss/deboss depths integer multiples of `layer_height` (typically `0.2 mm`, so `0.4`, `0.6`, `0.8`, `1.2 mm`)

## Orientation & Strength

- Layers are weakest in **Z-tension**. Orient brackets, hooks, and snap clips so primary bending/pulling forces run along XY layers rather than pulling layers apart vertically.
- Model parts in their logical design coordinates, and optionally wrap the final top-level call in an explicitly commented print-orientation `rotate()` / `up()` block so the part lands flat on `z = 0`.
- Keep overhangs `<= 45°` from vertical when possible; use `teardrop()` or `chamfer` on horizontal circular holes to avoid top sag without supports.
- Add small exterior chamfers (`0.4`–`0.8 mm`) on bottom bed-facing edges (`chamfer1=0.6`) to prevent elephant's-foot lip interference and soften sharp edges.

## Exporting `.3mf` vs `.stl` & "Split to Objects" Cleanliness

- Prefer **`.3mf`** for Bambu Studio / OrcaSlicer / PrusaSlicer (preserves units, smaller files, supports multiple distinct objects).
- For multi-part / multi-color plates in OpenSCAD Nightly, keep separate top-level objects un-unioned (each in its own top-level `module` or `union()`) and export with `openscad_export` (`format: "3mf"`, `lazyUnion: true`).
- **Avoid internal void cavities so STL "Split → To Objects" stays clean:**
  - Watertight manifoldness does **not** guarantee zero internal cavities — a closed negative-volume air pocket trapped inside a solid is still mathematically manifold, so single-STL slicing ignores it, **but** clicking **Split → To Objects** in Bambu Studio extracts every internal cavity onto the bed as a separate inverted sliver object and triggers *"Error: No layers were detected"*.
  - Always embed surface-mounted straps, hardware, buckles, lids, and slabs **deeper than the maximum relief/grain/fissure depth** (or into a continuous solid inner core), keep covered top faces flat, and overlap mating parts by `0.25–0.50 mm` instead of coplanarly kissing.
  - On multi-piece STLs, verify that `connected_shell_count == physical_piece_count` with `0` negative-volume internal shells.

## Slicer Summary Template

After delivering a validated model, summarize suggested slicer settings concisely:
- Recommended material (`PLA` for indoor/rigid display or Gridfinity bins; `PETG` for functional workshop brackets/heat/impact resistance)
- Layer height (matching `layer_height` in `.scad`, e.g., `0.2 mm`)
- Wall loops (`3`–`4`), infill (`15%`–`25%` Gyroid/Cubic/Grid), and whether supports or a brim are needed.
