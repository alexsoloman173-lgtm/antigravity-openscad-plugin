# Gridfinity Libraries Guide

Two Gridfinity OpenSCAD libraries are installed in `libraries/` (automatically on `OPENSCADPATH`):

1. **`gridfinity-rebuilt`** (`libraries/gridfinity-rebuilt/`) — Lightweight, fast programmatic modules for custom bins and inserts inside your own `.scad` scripts.
2. **`gridfinity_extended_openscad`** (`libraries/gridfinity_extended_openscad/`, GPL-3.0, by `ostat`) — Feature-rich Customizer generators for bins, baseplates, drawers, sliding lids, removable walls, wall patterns, and specialized item holders.

---

## Core Gridfinity Spec Constants

- **XY Pitch:** `42.0 mm` per unit (`bin outer = N * 42 - 0.5 mm`, e.g., 1U = `41.5 mm`, 2U = `83.5 mm`, 3U = `125.5 mm`)
- **Z Pitch:** `7.0 mm` per unit (plus `4.4 mm` stacking lip if enabled; base foot height = `4.75 mm`)
- **Outer corner radius:** `3.75 mm`
- **Standard base magnets:** `6 mm × 2 mm` (hole `6.5 mm × 2.4 mm`) + optional M3 screw holes

---

## Using `gridfinity_extended_openscad`

Ready-to-customize generators in `libraries/gridfinity_extended_openscad/`:
- `gridfinity_basic_cup.scad` — Bins with custom lips, finger scoops, irregular subdivisions, label tabs, hex/voronoi wall cutouts, and magnet/screw bases.
- `gridfinity_baseplate.scad` — Standard, skeletonized, weighted, magnet, and screw-down baseplates.
- `gridfinity_sliding_lid.scad` / `gridfinity_lid.scad` — Sliding and snap lids.
- `gridfinity_drawers.scad` — Modular Gridfinity drawer chests.
- `gridfinity_bin_removable_walls.scad` — Bins with removable internal dividers.
- `gridfinity_item_holder.scad` / `gridfinity_tray.scad` — Tool/battery/card/item holders and flat trays.

### Programmatic Use in a Custom Script
```openscad
include <gridfinity_extended_openscad/modules/gridfinity_constants.scad>
use <gridfinity_extended_openscad/modules/module_gridfinity_cup.scad>
use <gridfinity_extended_openscad/modules/module_gridfinity_baseplate.scad>
```

- **Note on `textmetrics` warning:** `gridfinity_basic_cup.scad` may emit a harmless warning if OpenSCAD's experimental `textmetrics` feature isn't enabled; geometry still compiles watertight.
- **Performance:** `gridfinity_extended_openscad` uses 3D `hull()` in a few corner features; keep `$fn` reasonable or use `gridfinity-rebuilt` / `fast_tiered_rbox()` from `fast_prims.scad` when you want sub-second Manifold compiles for custom tabletop trays.

---

## Using `Round-Anything` (`libraries/Round-Anything/`, MIT)

Useful alongside Gridfinity/enclosures for arbitrary 2D/3D fillets:
```openscad
use <Round-Anything/polyround.scad>
// polyRound(radiipoints, fn) -> smooth 2D polygon with per-vertex corner radii
```
