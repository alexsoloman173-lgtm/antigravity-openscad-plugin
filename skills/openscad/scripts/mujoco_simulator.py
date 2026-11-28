#!/usr/bin/env python3
"""
Tier 2: Rigid-Body Multi-Body Physics Simulator (DeepMind MuJoCo + FCL)
Simulates gravity, joint torque, hinge swing, sliding motion, and drop-in seating
using physically scaled SI units (mm -> m, PLA 1240 kg/m^3), cross-checking
concave mesh contacts with FCL/Manifold3D.
"""

import argparse
import json
import math
import sys
import tempfile
from pathlib import Path

import manifold3d
import mujoco
import numpy as np
import trimesh


def parse_vec3(s: str) -> np.ndarray:
    return np.array([float(x.strip()) for x in s.split(",")], dtype=np.float64)


def parse_range(s: str):
    parts = [float(x.strip()) for x in s.split(",")]
    return parts[0], parts[1]


def build_mjcf(base_stls, moving_stl, joint_type, origin_m, axis, slide_dir, range_vals, damping=0.05):
    asset_lines = []
    base_geoms = []
    for i, path in enumerate(base_stls):
        asset_lines.append(f'<mesh name="base_{i}" file="{path}" scale="0.001 0.001 0.001"/>')
        base_geoms.append(f'<geom type="mesh" mesh="base_{i}" rgba="0.2 0.25 0.33 1" contype="1" conaffinity="1"/>')

    asset_lines.append(f'<mesh name="moving_mesh" file="{moving_stl}" scale="0.001 0.001 0.001"/>')

    ox, oy, oz = origin_m
    ax, ay, az = axis
    sx, sy, sz = slide_dir

    if joint_type == "revolute":
        r0, r1 = math.radians(range_vals[0]), math.radians(range_vals[1])
        joint_xml = (
            f'<joint name="act_joint" type="hinge" pos="0 0 0" '
            f'axis="{ax} {ay} {az}" limited="true" range="{min(r0, r1)} {max(r0, r1)}" solreflimit="0.002 1" damping="{damping}"/>'
        )
        body_pos = f"{ox} {oy} {oz}"
        geom_pos = f"{-ox} {-oy} {-oz}"
        act_xml = '<motor name="act" joint="act_joint" gear="1"/>'
    elif joint_type == "prismatic":
        r0, r1 = range_vals[0] * 0.001, range_vals[1] * 0.001
        joint_xml = (
            f'<joint name="act_joint" type="slide" pos="0 0 0" '
            f'axis="{sx} {sy} {sz}" limited="true" range="{min(r0, r1)} {max(r0, r1)}" damping="{damping}"/>'
        )
        body_pos = "0 0 0"
        geom_pos = "0 0 0"
        act_xml = '<motor name="act" joint="act_joint" gear="1"/>'
    else:
        joint_xml = '<freejoint name="free_joint"/>'
        body_pos = f"{ox} {oy} {oz}"
        geom_pos = "0 0 0"
        act_xml = ""

    xml = f"""<mujoco model="assembly_sim">
  <option timestep="0.002" gravity="0 0 -9.81" integrator="implicitfast"/>
  <asset>
    {''.join(asset_lines)}
  </asset>
  <worldbody>
    <geom name="floor" type="plane" size="1 1 0.01" rgba="0.9 0.9 0.9 1"/>
    <body name="base_body" pos="0 0 0">
      {''.join(base_geoms)}
    </body>
    <body name="moving_body" pos="{body_pos}">
      {joint_xml}
      <geom name="moving_geom" type="mesh" mesh="moving_mesh" pos="{geom_pos}" density="1240" rgba="0.92 0.7 0.03 1"/>
    </body>
  </worldbody>
  <actuator>
    {act_xml}
  </actuator>
</mujoco>"""
    return xml


def main():
    parser = argparse.ArgumentParser(description="MuJoCo Rigid-Body Assembly Simulator")
    parser.add_argument("--base", nargs="+", required=True, help="Static base STL path(s)")
    parser.add_argument("--moving", required=True, help="Moving component STL path")
    parser.add_argument("--joint-type", choices=["revolute", "prismatic", "free"], required=True)
    parser.add_argument("--origin", default="0,0,0", help="Joint origin x,y,z (mm)")
    parser.add_argument("--axis", default="1,0,0", help="Revolute axis")
    parser.add_argument("--slide", default="0,0,1", help="Prismatic axis")
    parser.add_argument("--range", default="0,115", help="Joint limits min,max (deg or mm)")
    parser.add_argument("--start", type=float, default=None, help="Initial joint angle/offset (deg or mm)")
    parser.add_argument("--torque", type=float, default=0.0, help="Applied motor torque/force (N*m or N)")
    parser.add_argument("--duration", type=float, default=1.5, help="Simulation duration (seconds)")
    parser.add_argument("--check-exact-fcl", action="store_true", default=True, help="Cross-check exact concave mesh contact with FCL/Manifold")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    base_stls = [str(Path(p).resolve()) for p in args.base]
    moving_stl = str(Path(args.moving).resolve())
    origin_mm = parse_vec3(args.origin)
    axis = parse_vec3(args.axis)
    axis = axis / np.linalg.norm(axis)
    slide = parse_vec3(args.slide)
    slide = slide / np.linalg.norm(slide)
    r_min, r_max = parse_range(args.range)

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        bin_base_stls = []
        for i, bp in enumerate(base_stls):
            out_b = str(tmp_dir / f"base_{i}.stl")
            trimesh.load(bp, force="mesh").export(out_b, file_type="stl")
            bin_base_stls.append(out_b)
        bin_moving_stl = str(tmp_dir / "moving.stl")
        trimesh.load(moving_stl, force="mesh").export(bin_moving_stl, file_type="stl")

        xml = build_mjcf(
            bin_base_stls, bin_moving_stl, args.joint_type,
            origin_mm * 0.001, axis, slide, (r_min, r_max)
        )
        xml_path = tmp_dir / "model.xml"
        xml_path.write_text(xml, encoding="utf-8")
        model = mujoco.MjModel.from_xml_path(str(xml_path))
        data = mujoco.MjData(model)

    if args.start is not None and args.joint_type != "free":
        data.qpos[0] = math.radians(args.start) if args.joint_type == "revolute" else args.start * 0.001
    mujoco.mj_forward(model, data)

    # Load exact FCL + Manifold meshes for concave contact verification
    cm = trimesh.collision.CollisionManager()
    base_mfs = []
    for i, bp in enumerate(base_stls):
        bm = trimesh.load(bp, force="mesh")
        cm.add_object(f"base_{i}", bm)
        base_mfs.append(manifold3d.Manifold(manifold3d.Mesh(
            vert_properties=np.asarray(bm.vertices, dtype=np.float32),
            tri_verts=np.asarray(bm.faces, dtype=np.uint32),
        )))
    combined_base_mf = base_mfs[0]
    for mf in base_mfs[1:]:
        combined_base_mf = combined_base_mf + mf

    mov_mesh = trimesh.load(moving_stl, force="mesh")
    mov_mf = manifold3d.Manifold(manifold3d.Mesh(
        vert_properties=np.asarray(mov_mesh.vertices, dtype=np.float32),
        tri_verts=np.asarray(mov_mesh.faces, dtype=np.uint32),
    ))

    steps = int(round(args.duration / model.opt.timestep))
    sample_every = max(1, steps // 50)
    trajectory = []
    exact_collisions = []

    for step in range(steps):
        if args.joint_type != "free":
            data.ctrl[0] = args.torque
        mujoco.mj_step(model, data)

        if step % sample_every == 0 or step == steps - 1:
            if args.joint_type == "revolute":
                val = math.degrees(float(data.qpos[0]))
                mat = trimesh.transformations.rotation_matrix(math.radians(val), axis, point=origin_mm)
            elif args.joint_type == "prismatic":
                val = float(data.qpos[0]) * 1000.0
                mat = np.eye(4)
                mat[:3, 3] = slide * val
            else:
                val = float(data.qpos[2]) * 1000.0
                mat = np.eye(4)
                mat[:3, 3] = np.array(data.qpos[:3]) * 1000.0

            trajectory.append(round(val, 2))
            # Only flag true path collisions inside the valid joint range (ignore <0.2 deg / <0.1 mm soft endstop compliance)
            tol_end = 0.2 if args.joint_type == "revolute" else 0.1
            in_valid_path = (args.joint_type == "free") or (r_min + tol_end <= val <= r_max - tol_end)
            if args.check_exact_fcl and in_valid_path and cm.in_collision_single(mov_mesh, transform=mat):
                inter = combined_base_mf ^ mov_mf.transform(mat[:3, :])
                vol = float(inter.volume())
                if vol > 0.05:
                    exact_collisions.append({"t": round(float(data.time), 3), "param": round(val, 2), "vol_mm3": round(vol, 3)})

    final_val = trajectory[-1] if trajectory else 0.0
    result = {
        "status": "PASS" if len(exact_collisions) == 0 else "FAIL",
        "engine": f"MuJoCo {mujoco.mj_versionString()}",
        "joint_type": args.joint_type,
        "duration_s": args.duration,
        "start_param": trajectory[0] if trajectory else None,
        "final_param": final_val,
        "exact_collision_events": len(exact_collisions),
        "collisions": exact_collisions[:5],
    }

    if args.json:
        print(json.dumps(result, indent=2))
    else:
        unit = "deg" if args.joint_type == "revolute" else "mm"
        print(f"[{result['status']}] MuJoCo {mujoco.mj_versionString()} | {args.joint_type}: {result['start_param']} -> {final_val} {unit} over {args.duration}s | exact_collisions={len(exact_collisions)}")
        for c in exact_collisions[:5]:
            print(f"  - t={c['t']}s ({c['param']} {unit}): {c['vol_mm3']} mm^3 interference")

    sys.exit(0 if result["status"] == "PASS" else 1)


if __name__ == "__main__":
    main()
