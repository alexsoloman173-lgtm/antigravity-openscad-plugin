#!/usr/bin/env python3
"""
Tier 1: Exact Kinematic Trajectory & Continuous Collision Checker
Sweeps multi-part 3D-printed STL assemblies along revolute (hinge) or prismatic
(sliding dovetail / insert) trajectories using FCL broadphase + Manifold3D exact
boolean intersection volume.
"""

import argparse
import json
import math
import sys
from pathlib import Path

import manifold3d
import numpy as np
import trimesh


def load_stl_manifold(path: str):
    mesh = trimesh.load(path, force="mesh")
    if isinstance(mesh, trimesh.Scene):
        mesh = trimesh.util.concatenate(list(mesh.geometry.values()))
    verts = np.asarray(mesh.vertices, dtype=np.float32)
    faces = np.asarray(mesh.faces, dtype=np.uint32)
    mf_mesh = manifold3d.Mesh(vert_properties=verts, tri_verts=faces)
    mf = manifold3d.Manifold(mf_mesh)
    return mesh, mf


def rotation_matrix_about_axis(origin: np.ndarray, axis: np.ndarray, angle_deg: float) -> np.ndarray:
    axis = axis / np.linalg.norm(axis)
    rad = math.radians(angle_deg)
    rot = trimesh.transformations.rotation_matrix(rad, axis, point=origin)
    return rot


def translation_matrix(vec: np.ndarray, dist_mm: float) -> np.ndarray:
    vec = vec / np.linalg.norm(vec)
    mat = np.eye(4)
    mat[:3, 3] = vec * dist_mm
    return mat


def parse_vec3(s: str) -> np.ndarray:
    parts = [float(x.strip()) for x in s.split(",")]
    if len(parts) != 3:
        raise ValueError(f"Expected 3 comma-separated floats, got: {s}")
    return np.array(parts, dtype=np.float64)


def parse_range(s: str):
    parts = [float(x.strip()) for x in s.split(",")]
    if len(parts) != 2:
        raise ValueError(f"Expected 2 comma-separated floats, got: {s}")
    return parts[0], parts[1]


def main():
    parser = argparse.ArgumentParser(description="Kinematic Sweep & Interference Checker for STLs")
    parser.add_argument("--base", nargs="+", required=True, help="Static base STL path(s)")
    parser.add_argument("--moving", required=True, help="Moving component STL path")
    parser.add_argument("--joint-type", choices=["revolute", "prismatic"], required=True)
    parser.add_argument("--origin", default="0,0,0", help="Revolute joint origin x,y,z (mm)")
    parser.add_argument("--axis", default="1,0,0", help="Revolute joint axis ax,ay,az")
    parser.add_argument("--slide", default="0,0,1", help="Prismatic slide direction vx,vy,vz")
    parser.add_argument("--range", required=True, help="Motion range min,max (deg or mm)")
    parser.add_argument("--step", type=float, default=None, help="Step size (deg or mm)")
    parser.add_argument("--clearance-tol", type=float, default=0.05, help="Min interference volume (mm^3) to flag")
    parser.add_argument("--export-debug", default=None, help="Optional STL path to export worst collision volume")
    parser.add_argument("--json", action="store_true", help="Output JSON summary")
    args = parser.parse_args()

    base_meshes = []
    base_mfs = []
    for bp in args.base:
        m, mf = load_stl_manifold(bp)
        base_meshes.append(m)
        base_mfs.append(mf)

    combined_base_mf = base_mfs[0]
    for mf in base_mfs[1:]:
        combined_base_mf = combined_base_mf + mf

    moving_mesh, moving_mf = load_stl_manifold(args.moving)

    cm = trimesh.collision.CollisionManager()
    for i, bm in enumerate(base_meshes):
        cm.add_object(f"base_{i}", bm)

    r_min, r_max = parse_range(args.range)
    step = args.step if args.step is not None else (2.0 if args.joint_type == "revolute" else 1.0)
    origin = parse_vec3(args.origin)
    axis = parse_vec3(args.axis)
    slide = parse_vec3(args.slide)

    n_steps = max(1, int(round(abs(r_max - r_min) / step)))
    values = np.linspace(r_min, r_max, n_steps + 1)

    collisions = []
    worst_vol = 0.0
    worst_val = None
    worst_mf = None

    for val in values:
        if args.joint_type == "revolute":
            mat = rotation_matrix_about_axis(origin, axis, float(val))
        else:
            mat = translation_matrix(slide, float(val))

        is_hit = cm.in_collision_single(moving_mesh, transform=mat)
        if is_hit:
            moved_mf = moving_mf.transform(mat[:3, :])
            inter = combined_base_mf ^ moved_mf
            vol = float(inter.volume())
            if vol > args.clearance_tol:
                bbox = inter.bounding_box()
                bmin = np.array(bbox[:3])
                bmax = np.array(bbox[3:])
                center = ((bmin + bmax) / 2.0).round(2).tolist()
                size = (bmax - bmin).round(2).tolist()
                collisions.append({
                    "param": round(float(val), 3),
                    "volume_mm3": round(vol, 3),
                    "focus_center": center,
                    "focus_size": size,
                })
                if vol > worst_vol:
                    worst_vol = vol
                    worst_val = float(val)
                    worst_mf = inter

    if worst_mf is not None and args.export_debug:
        m_out = worst_mf.to_mesh()
        out_tri = trimesh.Trimesh(vertices=m_out.vert_properties, faces=m_out.tri_verts)
        Path(args.export_debug).parent.mkdir(parents=True, exist_ok=True)
        out_tri.export(args.export_debug)

    unit = "deg" if args.joint_type == "revolute" else "mm"
    result = {
        "status": "PASS" if len(collisions) == 0 else "FAIL",
        "joint_type": args.joint_type,
        "unit": unit,
        "steps_tested": len(values),
        "range": [r_min, r_max],
        "clearance_tol_mm3": args.clearance_tol,
        "collision_count": len(collisions),
        "worst_param": round(worst_val, 3) if worst_val is not None else None,
        "worst_volume_mm3": round(worst_vol, 3),
        "collisions": collisions[:10],
    }

    if args.json:
        print(json.dumps(result, indent=2))
    else:
        if result["status"] == "PASS":
            print(f"[PASS] 0 collisions across {len(values)} {args.joint_type} steps ({r_min}..{r_max} {unit}).")
        else:
            print(f"[FAIL] {len(collisions)}/{len(values)} steps collided! Worst at {worst_val:.2f} {unit}: {worst_vol:.3f} mm^3")
            for c in collisions[:5]:
                print(f"  - {c['param']} {unit}: {c['volume_mm3']} mm^3 at center={c['focus_center']} size={c['focus_size']}")
            if args.export_debug:
                print(f"  Exported worst interference mesh to: {args.export_debug}")

    sys.exit(0 if result["status"] == "PASS" else 1)


if __name__ == "__main__":
    main()
