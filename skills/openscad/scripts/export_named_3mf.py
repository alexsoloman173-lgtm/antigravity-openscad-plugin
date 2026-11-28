#!/usr/bin/env python3
"""
Named 3MF Exporter for OpenSCAD Nightly (--enable=lazy-union)
Runs openscad.com with --backend=Manifold --enable=lazy-union, captures all
ECHO: "3MF_TAG:<name>" lines in exact evaluation order, and rewrites the
<object name="..."> attributes inside 3D/3dmodel.model so Bambu Studio /
OrcaSlicer / PrusaSlicer display human-readable object names.
"""

import argparse
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path
import xml.etree.ElementTree as ET

OPENSCAD_DEFAULT = r"C:\Program Files\OpenSCAD (Nightly)\openscad.com"
OPENSCADPATH_DEFAULT = (
    r"C:\Users\aslom\.gemini\config\plugins\openscad\libraries;"
    r"c:\Users\aslom\OneDrive\Documents\OpenSCAD;"
    r"C:\Users\aslom\OneDrive\Documents\OpenSCAD\libraries"
)

NS_CORE = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
NS_MAT  = "http://schemas.microsoft.com/3dmanufacturing/material/2015/02"
NS_PROD = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06"
NS_BEAM = "http://schemas.microsoft.com/3dmanufacturing/beamlattice/2017/02"
NS_SLICE = "http://schemas.microsoft.com/3dmanufacturing/slice/2015/07"


def register_3mf_namespaces():
    ET.register_namespace("", NS_CORE)
    ET.register_namespace("m", NS_MAT)
    ET.register_namespace("p", NS_PROD)
    ET.register_namespace("b", NS_BEAM)
    ET.register_namespace("s", NS_SLICE)


def format_override(k: str, v: str) -> str:
    vl = v.strip()
    if vl in ("true", "false"):
        return f"{k}={vl}"
    try:
        float(vl)
        return f"{k}={vl}"
    except ValueError:
        pass
    if (vl.startswith('"') and vl.endswith('"')) or (vl.startswith("[") and vl.endswith("]")):
        return f"{k}={vl}"
    return f'{k}="{vl}"'


def main():
    parser = argparse.ArgumentParser(description="Export OpenSCAD .scad to Named 3MF for Bambu Studio")
    parser.add_argument("scad_file", help="Path to .scad file")
    parser.add_argument("-o", "--output", required=True, help="Output .3mf path")
    parser.add_argument("-D", "--define", action="append", default=[], help="Parameter override key=value")
    parser.add_argument("--openscad", default=OPENSCAD_DEFAULT, help="Path to openscad.com")
    args = parser.parse_args()

    scad_path = Path(args.scad_file).resolve()
    out_path = Path(args.output).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    cmd = [args.openscad, "--backend=Manifold", "--enable=lazy-union", "-o", str(out_path)]
    for d in args.define:
        if "=" in d:
            k, v = d.split("=", 1)
            cmd.extend(["-D", format_override(k.strip(), v)])
    cmd.append(str(scad_path))

    env = os.environ.copy()
    env["OPENSCADPATH"] = OPENSCADPATH_DEFAULT + (";" + env["OPENSCADPATH"] if env.get("OPENSCADPATH") else "")

    proc = subprocess.run(cmd, capture_output=True, text=True, env=env)
    combined_log = (proc.stdout or "") + "\n" + (proc.stderr or "")
    if proc.returncode != 0:
        print(combined_log, file=sys.stderr)
        sys.exit(proc.returncode)

    tags = re.findall(r'ECHO:\s*"3MF_TAG:([^"]+)"', combined_log)

    register_3mf_namespaces()
    with zipfile.ZipFile(out_path, "r") as zin:
        entries = {name: zin.read(name) for name in zin.namelist()}

    model_xml = entries["3D/3dmodel.model"]
    root = ET.fromstring(model_xml)
    ns = {"m": NS_CORE}
    objects = root.findall(".//m:resources/m:object", ns)

    if tags:
        if len(tags) != len(objects):
            print(
                f"[WARN] Tag count ({len(tags)}) != 3MF object count ({len(objects)}). "
                "Ensure tag_part() is called at top-level (not inside a single wrapper module).",
                file=sys.stderr,
            )
        for idx, obj in enumerate(objects):
            if idx < len(tags):
                obj.set("name", tags[idx])
        entries["3D/3dmodel.model"] = ET.tostring(root, encoding="utf-8", xml_declaration=True)
        with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zout:
            for name, data in entries.items():
                zout.writestr(name, data)

    print(f"Exported Named 3MF: {out_path} ({len(objects)} object(s))")
    for obj in objects:
        tris = len(obj.findall(".//m:triangle", ns))
        print(f"  - id={obj.attrib.get('id')} name=\"{obj.attrib.get('name')}\" ({tris} tris)")


if __name__ == "__main__":
    main()
