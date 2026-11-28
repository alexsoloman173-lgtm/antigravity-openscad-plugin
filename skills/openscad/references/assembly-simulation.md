# Multi-Part Assembly Physics & Kinematic Simulation

Use this 3-tier simulation toolkit to verify that multi-part 3D-printed assemblies **actually fit, slide, hinge, and snap together** without binding or cracking before printing.

## When to Run Simulation (Trigger Policy)

- **DO NOT run on every edit or on single static parts** (e.g., figurines, single-piece walls, decorative terrain, or purely cosmetic relief tweaks).
- **DO run when creating or modifying multi-part moving or mating mechanisms:**
  1. **Hinged Assemblies** (lids, doors, folding brackets): Run `kinematic_checker.py --joint-type revolute` across the full swing arc (`0°..115°`) and optionally `mujoco_simulator.py` to verify smooth closing under gravity/torque.
  2. **Sliding Fits & Cassettes** (sliding dovetails, slide-in inserts, drawers): Run `kinematic_checker.py --joint-type prismatic` along the full insertion path.
  3. **Cantilever Snap-Fit Latches & Clips**: Run `snap_fit_analyzer.py` to confirm outer-fiber strain stays below PLA/PETG yield limits and push force is ergonomic.

---

## Tool Reference (`scripts/`)

All scripts live in `skills/openscad/scripts/` inside the plugin folder (e.g. `~/.gemini/config/plugins/openscad/skills/openscad/scripts/`) and run headlessly with Python `>= 3.10` (`trimesh`, `python-fcl`, `manifold3d`, `mujoco`).

### 1. Tier 1 — `kinematic_checker.py` (Exact Continuous Collision Sweep)
Sweeps a moving STL relative to one or more static STLs and reports exact `manifold3d` interference volumes (`mm³`) plus `focusBox` coordinates.

```powershell
# Revolute hinge check (e.g. rugged_box lid from 0 to 115 deg)
python ".../scripts/kinematic_checker.py" --base base.stl --moving lid.stl --joint-type revolute --origin "0,55.1,30.8" --axis "1,0,0" --range "0,115" --step 2 --export-debug collision.stl

# Prismatic slide check (e.g. Wood Elf insert sliding into cassette)
python ".../scripts/kinematic_checker.py" --base cassette.stl --moving insert.stl --joint-type prismatic --slide "0,0,-1" --range "0,35" --step 1
```

### 2. Tier 2 — `mujoco_simulator.py` (Rigid-Body Physics with DeepMind MuJoCo)
Simulates gravity, joint torque, inertia, and damping in SI units (`mm -> m`, PLA `1240 kg/m³`) while cross-checking exact concave mesh contacts via FCL + Manifold3D.

```powershell
python ".../scripts/mujoco_simulator.py" --base base.stl --moving lid.stl --joint-type revolute --origin "0,55.1,30.8" --axis "1,0,0" --range "0,115" --start 90 --torque -0.5 --duration 1.5
```

### 3. Tier 3 — `snap_fit_analyzer.py` (Cantilever Snap-Fit Strain & Force)
Checks Euler-Bernoulli bending strain and engagement push-in force for flexible latch arms.

```powershell
python ".../scripts/snap_fit_analyzer.py" --length 16.0 --thickness 2.8 --width 16.1 --deflection 0.6 --material pla --lead-angle 45
```
