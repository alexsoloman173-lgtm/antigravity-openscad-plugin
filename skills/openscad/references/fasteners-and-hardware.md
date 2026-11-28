# Fasteners, Machine Bolts, Threads & Hardware Cheatsheet

Three fastener/hardware libraries are installed in `libraries/` (automatically on `OPENSCADPATH`):

1. **BOSL2 (`BOSL2/screws.scad` + `BOSL2/threading.scad`)** — Best default when already using BOSL2. Anchor-driven clearance holes, counterbores, countersinks, nut traps, and threaded holes.
2. **`threads-scad` (`threads-scad/threads.scad`, CC0)** — Lightweight, printable metric internal/external threads (`ScrewHole`, `ScrewThread`, `MetricBolt`, `MetricNut`).
3. **`NopSCADlib` (`NopSCADlib/core.scad`, GPL-3.0)** — Real-world hardware vitamins (screws, nuts, washers, heat-set inserts, magnets, bearings, PCBs) with print-ready `nut_trap()` and `insert_hole()`.

> **Important Gotchas**
> - **Never mix `BOSL2/screws.scad` and `NopSCADlib` in the same `.scad` file** — both define `screw()` and `nut()` with incompatible signatures.
> - **Always import `threads-scad` with `use <threads-scad/threads.scad>`**, NEVER `include <>` — `threads.scad` ends with a bare `Demo();` call that would inject demo bolts/nuts into your model if `include`d.

---

## 1. BOSL2 Machine Bolts & Nut Traps (Recommended Default)

```openscad
include <BOSL2/std.scad>
include <BOSL2/screws.scad>

$slop = 0.05; // Adds 4*$slop clearance to screw holes and 2*$slop to nut traps
```

- **Clearance hole + flush counterbore (socket head cap screw):**
  ```openscad
  screw_hole("M3", length = 12, head = "socket", counterbore = true, anchor = TOP);
  ```
- **Countersunk flat-head hole:**
  ```openscad
  screw_hole("M3", length = 12, head = "flat", counterbore = 0.5, anchor = TOP);
  ```
- **Horizontal (supportless teardrop) screw hole:**
  ```openscad
  screw_hole("M3", length = 12, teardrop = true, orient = FRONT);
  ```
- **Self-tapping plastic hole:**
  ```openscad
  screw_hole("M3", length = 10, tolerance = "self tap", anchor = TOP);
  ```
- **Captive hex/square nut traps:**
  ```openscad
  // Inline pocket (bottom/top face)
  nut_trap_inline(length = 3, spec = "M3", shape = "hex", anchor = BOTTOM);
  // Side-inserted nut slot
  nut_trap_side(trap_width = 10, spec = "M3", shape = "hex", anchor = BOTTOM);
  ```
- **Head types:** `"socket"`, `"button"`, `"flat"`, `"pan"`, `"hex"`, `"none"`.
- **Dimensions lookup:** `struct_val(nut_info("M3"), "width")` (`5.5 mm`), `struct_val(nut_info("M3"), "thickness")` (`2.4 mm`).
- Working demo: `fastener_library_demo/bosl2_fasteners_demo.scad`.

---

## 2. `threads-scad` (Printable Internal/External Threads)

```openscad
use <threads-scad/threads.scad> // ALWAYS use <>, never include <>
```

- **Cut a printable M6 internal thread into a child object:**
  ```openscad
  ScrewHole(6, 10, position = [0, 0, 0], tolerance = 0.4)
      cuboid([20, 20, 10], anchor = BOTTOM);
  ```
- **Standalone printable bolt / nut / washer:**
  ```openscad
  MetricBolt(6, 16, tolerance = 0.4);
  MetricNut(6, tolerance = 0.4);
  MetricWasher(6);
  ```
- For FDM 0.4 mm nozzles, `tolerance = 0.4` works cleanly for M5+ printable threads. For M2–M4, prefer metal machine screws + nut traps or heat-set inserts over printed plastic threads.

---

## 3. `NopSCADlib` (Real-World Vitamins, Heat-Set Inserts, Magnets)

```openscad
include <NopSCADlib/core.scad>             // core utils + screws
include <NopSCADlib/vitamins/nuts.scad>
include <NopSCADlib/vitamins/washers.scad>
include <NopSCADlib/vitamins/inserts.scad> // F1BM3, etc.
include <NopSCADlib/vitamins/magnets.scad>
```

- **Supportless vertical nut trap (adds a 1-layer sacrificial bridge):**
  ```openscad
  nut_trap(M3_cap_screw, M3_nut, supported = true);
  ```
- **Horizontal teardrop nut trap:**
  ```openscad
  nut_trap(M3_cap_screw, M3_nut, horizontal = true);
  ```
- **Heat-set insert pocket (e.g., M3 brass insert `F1BM3`):**
  ```openscad
  insert_hole(F1BM3, counterbore = 2);
  ```
- **Dimension queries:** `screw_clearance_radius(M3_cap_screw)` (`1.65 mm`), `nut_radius(M3_nut)` (`3.2 mm`), `nut_thickness(M3_nut)` (`2.4 mm`).
- Working demo: `fastener_library_demo/nopscadlib_hardware_demo.scad`.

---

## Quick FDM Clearance Reference (0.4 mm Nozzle, 0.2 mm Layer Height)

| Hardware | Nominal OD | Close Clearance | Loose Clearance | Hex Nut Across Flats | Heat-Set Insert Hole |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **M2** | 2.0 mm | 2.2 mm | 2.4 mm | 4.0 mm | 3.2 mm |
| **M2.5** | 2.5 mm | 2.7 mm | 2.9 mm | 5.0 mm | 3.8 mm |
| **M3** | 3.0 mm | 3.3 mm | 3.5 mm | 5.5 mm | 4.4–4.6 mm |
| **M4** | 4.0 mm | 4.3 mm | 4.6 mm | 7.0 mm | 5.6 mm |
| **M5** | 5.0 mm | 5.4 mm | 5.6 mm | 8.0 mm | 6.4 mm |
| **M6** | 6.0 mm | 6.4 mm | 6.6 mm | 10.0 mm | 8.0 mm |
