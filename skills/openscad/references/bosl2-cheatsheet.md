# BOSL2 Quick Reference

Verified against the local `BOSL2` (`[2, 0, 751]`) library in `libraries/BOSL2/`.

## Preamble

```openscad
include <BOSL2/std.scad>
// Optional extras (not in std.scad):
// include <BOSL2/rounding.scad>   // offset_sweep, rounded_prism, join_prism
// include <BOSL2/gears.scad>
// include <BOSL2/threading.scad>
// include <BOSL2/joiners.scad>
```

Note: Native `cube()` defaults to `center=false`, whereas BOSL2 `cuboid()` defaults to centered (`anchor=CENTER`). Always pass `anchor=` explicitly (e.g. `anchor=BOTTOM`). If your top-level file imports another file via `use <...>` that uses BOSL2 internally, still add `include <BOSL2/std.scad>` in the top-level file so BOSL2's global `$`-variables (`$tags_shown`, `$transform`) are initialized.

## Core 3D Primitives (`shapes3d.scad`)

| Module | Key Parameters | Notes |
| --- | --- | --- |
| `cuboid(size, ...)` | `rounding=`, `chamfer=`, `edges=`, `except=`, `anchor=`, `spin=`, `orient=` | BOSL2 forbids passing both `rounding=` and `chamfer=` in the same `cuboid()` call (`assert(is_undef(rounding) \|\| is_undef(chamfer))`). Stack a `prismoid()` chamfer + `cuboid(rounding=)` if you need both. |
| `cyl(d=, h=, ...)` | `d=`, `r=`, `d1=`, `d2=`, `h=`, `l=`, `chamfer=`, `chamfer1=`, `chamfer2=`, `rounding=`, `rounding1=`, `rounding2=`, `anchor=` | Also `xcyl()`, `ycyl()`, `zcyl()` for axis-aligned cylinders. |
| `prismoid(size1, size2, h, ...)` | `shift=`, `rounding=`, `chamfer=`, `anchor=` | Tapered box / frustum. |
| `rect_tube(h, size, wall, ...)` | `isize=`, `rounding=`, `irounding=`, `chamfer=`, `anchor=` | Hollow rectangular tube. |
| `tube(h, od, id, ...)` | `or=`, `ir=`, `wall=`, `od1=`, `od2=`, `anchor=` | Hollow cylindrical tube. |
| `wedge(size, ...)` | `anchor=`, `spin=`, `orient=` | Right triangular prism. |
| `teardrop(d=, h=, ...)` | `ang=45`, `cap_h=`, `anchor=` | Horizontal print-friendly holes without top overhang sag. |
| `text3d(text, h, size, ...)` | `font=`, `halign=`, `valign=`, `anchor=` | 3D extruded text ready for embossing/debossing. |

## Transforms & Positioning (`transforms.scad`)

- Translation: `move([x, y, z])`, `left(x)`, `right(x)`, `fwd(y)`, `back(y)`, `down(z)`, `up(z)`
- Rotation: `rot(a=...)`, `rot(from=v1, to=v2)`, `xrot(a)`, `yrot(a)`, `zrot(a)`, `tilt(to)`
- Reflection: `xflip()`, `yflip()`, `zflip()`, `mirror(v)`

## Distributors (`distributors.scad`)

Repeat child geometry cleanly without verbose nested `for` loops:

- `xcopies(spacing, n)` / `ycopies(spacing, n)` / `zcopies(spacing, n)`
- `grid_copies(spacing=[sx, sy], n=[nx, ny])`
- `zrot_copies(n=6, r=20)` / `arc_copies(n=5, r=20, sa=0, ea=180)`
- `xflip_copy(offset=...)` / `yflip_copy(offset=...)` / `zflip_copy(offset=...)` / `mirror_copy(v)`

## Anchors & Attachments

Common anchor constants: `CENTER`, `TOP`, `BOTTOM` (`BOT`), `LEFT`, `RIGHT`, `FRONT` (`FWD`), `BACK` — combinable with `+` (e.g. `anchor=BOTTOM+LEFT+FRONT`).

Attachment flow:
```openscad
cuboid([60, 40, 10], anchor=BOTTOM) {
    attach(TOP, BOTTOM)
        cyl(d=20, h=15);
    position(TOP+RIGHT)
        left(8) cyl(d=4, h=5, anchor=BOTTOM);
}
```

Use `diff()` with `tag("remove")` on attached children when subtracting features from a parent `attachable` shape.

## Rounding (`rounding.scad`)

- **Tier 1**: Built-in `chamfer=` / `rounding=` on `cuboid()`, `cyl()`, `prismoid()`. Fastest and cleanest.
- **Tier 2**: `offset_sweep(path, height, top=os_circle(r=2), bottom=os_chamfer(width=1))` for arbitrary 2D profiles.
- **Tier 3**: `rounded_prism(shape, ...)` for fully custom 3D rounded prisms.

## Manifold Fast Paths & `fast_prims.scad`

The local `BOSL2/shapes3d.scad` includes native Manifold optimizations:
- `cuboid(..., rounding=r, edges="Z")` / `cuboid(..., chamfer=c, edges="Z")` use C++ `linear_extrude() polygon(rect(...))` instead of 8 octants + 3D `hull()`. (Use 3D rounding `edges=EDGES_ALL` only where true 3D corner spheres are required.)
- `prismoid()` lofts directly via `vnf_vertex_array()` in $O(N)$ when bottom and top corner masks match, skipping interpreted Quickhull `hull(points)`.
- `rect_tube()` with matching top/bottom dimensions uses a single 2D `difference()` extrusion.
- `cyl()` with roundings/chamfers (without textures) uses native C++ `rotate_extrude()`.

For zero-BOSL2 scripts or multi-tier chamfered shells/enclosures, `use <fast_prims.scad>` from `libraries/`:
- `fast_rbox(size, r = 0, center_z = false)`
- `fast_tiered_rbox(tiers)` (`tiers = [[w0, d0, r0, z0], ...]`, strictly increasing `z`)
- `fast_rfrustum(size1, size2, h, r1 = 0, r2 = 0)`
- `chamfered_rounded_box(size, r, chamfer_bot = 0, chamfer_top = 0, center_z = false)`
- `rounded_ring(outer_xy, inner_xy, h, r_out, r_in, center_z = false)`
