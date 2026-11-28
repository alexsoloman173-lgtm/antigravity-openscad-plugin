#!/usr/bin/env python3
"""
Tier 3: Cantilever Snap-Fit Compliance, Strain & Engagement Force Analyzer
Evaluates 3D-printed cantilever snap latches (e.g., rugged box latches) against
material elastic yield strain limits using Euler-Bernoulli beam mechanics.
"""

import argparse
import json
import math
import sys

MATERIALS = {
    "pla":   {"E_mpa": 3200.0, "eps_allow": 0.015, "name": "PLA (Rigid, Brittle)"},
    "petg":  {"E_mpa": 2100.0, "eps_allow": 0.022, "name": "PETG (Tough, Flexible)"},
    "abs":   {"E_mpa": 2200.0, "eps_allow": 0.025, "name": "ABS"},
    "asa":   {"E_mpa": 2100.0, "eps_allow": 0.025, "name": "ASA"},
    "nylon": {"E_mpa": 1600.0, "eps_allow": 0.045, "name": "PA12 / Nylon"},
    "tpu":   {"E_mpa": 60.0,   "eps_allow": 0.150, "name": "TPU 95A"},
}


def main():
    parser = argparse.ArgumentParser(description="Cantilever Snap-Fit Strain & Force Analyzer")
    parser.add_argument("--length", type=float, required=True, help="Cantilever beam length L (mm)")
    parser.add_argument("--thickness", type=float, required=True, help="Beam thickness t at root (mm)")
    parser.add_argument("--width", type=float, required=True, help="Beam width w (mm)")
    parser.add_argument("--deflection", type=float, required=True, help="Snap undercut / flex y (mm)")
    parser.add_argument("--material", choices=list(MATERIALS.keys()), default="pla")
    parser.add_argument("--lead-angle", type=float, default=45.0, help="Ramp / cam angle (deg)")
    parser.add_argument("--friction", type=float, default=0.25, help="Layer-to-layer friction coeff mu")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    mat = MATERIALS[args.material]
    L, t, w, y = args.length, args.thickness, args.width, args.deflection
    E = mat["E_mpa"]
    eps_allow = mat["eps_allow"]

    # Maximum outer-fiber strain: eps = (3 * y * t) / (2 * L^2)
    eps = (3.0 * y * t) / (2.0 * L * L)
    safety_factor = eps_allow / max(eps, 1e-9)

    # Bending force at tip: F_bend = (E * w * t^3 * y) / (4 * L^3)  (N, since MPa = N/mm^2)
    f_bend = (E * w * (t ** 3) * y) / (4.0 * (L ** 3))

    alpha = math.radians(args.lead_angle)
    mu = args.friction
    denom = math.cos(alpha) - mu * math.sin(alpha)
    f_push = f_bend * (math.sin(alpha) + mu * math.cos(alpha)) / denom if denom > 0.05 else float("inf")

    status = "PASS" if safety_factor >= 1.25 else ("WARN" if safety_factor >= 1.0 else "FAIL")
    result = {
        "status": status,
        "material": mat["name"],
        "strain_pct": round(eps * 100.0, 3),
        "allowable_strain_pct": round(eps_allow * 100.0, 2),
        "safety_factor": round(safety_factor, 2),
        "bending_force_N": round(f_bend, 2),
        "push_force_N": round(f_push, 2),
        "push_force_kgf": round(f_push / 9.81, 2),
    }

    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(
            f"[{status}] {mat['name']} | Strain={result['strain_pct']}% (allow {result['allowable_strain_pct']}%, SF={result['safety_factor']}) "
            f"| F_bend={result['bending_force_N']} N, F_push={result['push_force_N']} N ({result['push_force_kgf']} kgf)"
        )

    sys.exit(0 if status != "FAIL" else 1)


if __name__ == "__main__":
    main()
