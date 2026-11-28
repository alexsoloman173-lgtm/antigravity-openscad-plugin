import json
import math
import os
import sys
import time
import bpy
from mathutils import Vector, Euler


def parse_args():
    argv = sys.argv
    if "--" not in argv:
        raise ValueError("Expected config JSON path after '--'")
    idx = argv.index("--")
    cfg_path = argv[idx + 1]
    with open(cfg_path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def hex_to_rgba(hex_str, default=(0.78, 0.66, 0.42, 1.0)):
    if not isinstance(hex_str, str):
        return default
    s = hex_str.strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) != 6:
        return default
    try:
        r = int(s[0:2], 16) / 255.0
        g = int(s[2:4], 16) / 255.0
        b = int(s[4:6], 16) / 255.0
        # Convert sRGB hex to linear RGB for Blender shaders
        def to_lin(c):
            return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
        return (to_lin(r), to_lin(g), to_lin(b), 1.0)
    except Exception:
        return default


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def setup_render_engine(quality="fast"):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"

    prefs = bpy.context.preferences.addons.get("cycles")
    if prefs:
        cp = prefs.preferences
        for dev_type in ("OPTIX", "CUDA", "HIP", "ONEAPI"):
            try:
                cp.compute_device_type = dev_type
                cp.get_devices()
                gpu_devs = [d for d in cp.devices if d.type == dev_type]
                if gpu_devs:
                    for d in cp.devices:
                        d.use = (d.type == dev_type)
                    scene.cycles.device = "GPU"
                    break
            except Exception:
                continue

    scene.cycles.samples = 112 if quality == "high" else 36
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.015 if quality == "high" else 0.03
    scene.cycles.use_denoising = True
    try:
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 4
    scene.cycles.transparent_max_bounces = 4

    scene.view_settings.view_transform = "AgX" if "AgX" in [
        e.identifier for e in scene.view_settings.bl_rna.properties["view_transform"].enum_items
    ] else "Filmic"
    try:
        scene.view_settings.look = "AgX - Punchy" if quality == "high" else "AgX - Medium High Contrast"
    except Exception:
        pass
    scene.view_settings.exposure = 0.1


def import_stl_meters(filepath, name):
    prev_objs = set(bpy.data.objects)
    bpy.ops.wm.stl_import(filepath=filepath)
    new_objs = [o for o in bpy.data.objects if o not in prev_objs]
    if not new_objs:
        raise RuntimeError(f"Failed to import STL: {filepath}")
    obj = new_objs[0]
    obj.name = name
    # Convert mm -> meters
    obj.scale = (0.001, 0.001, 0.001)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.select_set(False)
    return obj


def shade_object_smart(obj, angle_deg=35.0):
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    try:
        if hasattr(bpy.ops.object, "shade_smooth_by_angle"):
            bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle_deg))
        else:
            bpy.ops.object.shade_flat()
    except Exception:
        pass
    obj.select_set(False)


def get_world_bbox(obj):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(depsgraph)
    corners = [eval_obj.matrix_world @ Vector(c) for c in eval_obj.bound_box]
    xs = [c.x for c in corners]
    ys = [c.y for c in corners]
    zs = [c.z for c in corners]
    return Vector((min(xs), min(ys), min(zs))), Vector((max(xs), max(ys), max(zs)))


def ground_and_center_xy(obj, target_x=0.0, target_y=0.0):
    bmin, bmax = get_world_bbox(obj)
    cx = (bmin.x + bmax.x) * 0.5
    cy = (bmin.y + bmax.y) * 0.5
    obj.location.x += (target_x - cx)
    obj.location.y += (target_y - cy)
    obj.location.z -= bmin.z
    bpy.context.view_layer.update()
    return get_world_bbox(obj)


def make_filament_material(name, hex_color, finish="matte", layer_lines=True):
    mat = bpy.data.materials.new(name=name)
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    bsdf = nodes.get("Principled BSDF")

    base_rgba = hex_to_rgba(hex_color)
    bsdf.inputs["Base Color"].default_value = base_rgba

    if finish == "metallic":
        bsdf.inputs["Metallic"].default_value = 0.85
        bsdf.inputs["Roughness"].default_value = 0.28
        if "Coat Weight" in bsdf.inputs:
            bsdf.inputs["Coat Weight"].default_value = 0.15
    elif finish == "satin":
        bsdf.inputs["Metallic"].default_value = 0.08
        bsdf.inputs["Roughness"].default_value = 0.34
        if "Specular IOR Level" in bsdf.inputs:
            bsdf.inputs["Specular IOR Level"].default_value = 0.55
    elif finish == "resin":
        bsdf.inputs["Metallic"].default_value = 0.0
        bsdf.inputs["Roughness"].default_value = 0.42
        if "Subsurface Weight" in bsdf.inputs:
            bsdf.inputs["Subsurface Weight"].default_value = 0.08
            bsdf.inputs["Subsurface Scale"].default_value = 0.002
    else:  # matte PLA
        bsdf.inputs["Metallic"].default_value = 0.0
        bsdf.inputs["Roughness"].default_value = 0.58
        if "Specular IOR Level" in bsdf.inputs:
            bsdf.inputs["Specular IOR Level"].default_value = 0.38

    if layer_lines:
        tex_coord = nodes.new("ShaderNodeTexCoord")
        wave = nodes.new("ShaderNodeTexWave")
        wave.wave_type = "BANDS"
        wave.bands_direction = "Z"
        wave.wave_profile = "SIN"
        # 0.2mm FDM layer lines in object meter coordinates
        wave.inputs["Scale"].default_value = 2500.0
        wave.inputs["Distortion"].default_value = 0.3
        wave.inputs["Detail"].default_value = 1.0

        noise = nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 400.0
        noise.inputs["Detail"].default_value = 3.0

        math_add = nodes.new("ShaderNodeMath")
        math_add.operation = "MULTIPLY_ADD"
        math_add.inputs[1].default_value = 0.15

        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.06 if finish != "resin" else 0.02
        bump.inputs["Distance"].default_value = 0.00018

        links.new(tex_coord.outputs["Object"], wave.inputs["Vector"])
        links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])
        links.new(noise.outputs["Fac"], math_add.inputs[0])
        links.new(wave.outputs["Fac"], math_add.inputs[2])
        links.new(math_add.outputs["Value"], bump.inputs["Height"])
        links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def make_tabletop_material(preset="oak"):
    mat = bpy.data.materials.new(name=f"Tabletop_{preset}")
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    bsdf = nodes.get("Principled BSDF")
    tc = nodes.new("ShaderNodeTexCoord")

    if preset in ("oak", "walnut"):
        # Organic butcher-block wood grain stretched along X
        mapping = nodes.new("ShaderNodeMapping")
        mapping.inputs["Scale"].default_value = (0.35, 4.5, 1.0)
        links.new(tc.outputs["Object"], mapping.inputs["Vector"])

        noise_macro = nodes.new("ShaderNodeTexNoise")
        noise_macro.inputs["Scale"].default_value = 2.2
        noise_macro.inputs["Detail"].default_value = 10.0
        noise_macro.inputs["Roughness"].default_value = 0.68
        noise_macro.inputs["Distortion"].default_value = 2.4
        links.new(mapping.outputs["Vector"], noise_macro.inputs["Vector"])

        noise_fibers = nodes.new("ShaderNodeTexNoise")
        noise_fibers.inputs["Scale"].default_value = 18.0
        noise_fibers.inputs["Detail"].default_value = 8.0
        noise_fibers.inputs["Roughness"].default_value = 0.72
        links.new(mapping.outputs["Vector"], noise_fibers.inputs["Vector"])

        wave = nodes.new("ShaderNodeTexWave")
        wave.wave_type = "BANDS"
        wave.bands_direction = "Y"
        wave.wave_profile = "SAW"
        wave.inputs["Scale"].default_value = 1.6
        wave.inputs["Distortion"].default_value = 12.0
        wave.inputs["Detail"].default_value = 8.0
        wave.inputs["Detail Scale"].default_value = 1.8
        links.new(mapping.outputs["Vector"], wave.inputs["Vector"])

        mix_grain = nodes.new("ShaderNodeMix")
        mix_grain.data_type = "FLOAT"
        mix_grain.inputs["Factor"].default_value = 0.55
        links.new(wave.outputs["Fac"], mix_grain.inputs["A"])
        links.new(noise_macro.outputs["Fac"], mix_grain.inputs["B"])

        mix_fine = nodes.new("ShaderNodeMix")
        mix_fine.data_type = "FLOAT"
        mix_fine.inputs["Factor"].default_value = 0.25
        links.new(mix_grain.outputs["Result"], mix_fine.inputs["A"])
        links.new(noise_fibers.outputs["Fac"], mix_fine.inputs["B"])

        ramp = nodes.new("ShaderNodeValToRGB")
        elems = ramp.color_ramp.elements
        if preset == "walnut":
            elems[0].position = 0.22
            elems[0].color = hex_to_rgba("#27160e")
            elems[1].position = 0.82
            elems[1].color = hex_to_rgba("#523120")
            mid = ramp.color_ramp.elements.new(0.52)
            mid.color = hex_to_rgba("#3b2316")
        else:  # warm oak
            elems[0].position = 0.24
            elems[0].color = hex_to_rgba("#875e38")
            elems[1].position = 0.82
            elems[1].color = hex_to_rgba("#c99c6b")
            mid = ramp.color_ramp.elements.new(0.54)
            mid.color = hex_to_rgba("#ad7e4f")

        links.new(mix_fine.outputs["Result"], ramp.inputs["Fac"])
        links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])

        rough_ramp = nodes.new("ShaderNodeValToRGB")
        rough_ramp.color_ramp.elements[0].color = (0.36, 0.36, 0.36, 1.0)
        rough_ramp.color_ramp.elements[1].color = (0.62, 0.62, 0.62, 1.0)
        links.new(mix_fine.outputs["Result"], rough_ramp.inputs["Fac"])
        links.new(rough_ramp.outputs["Color"], bsdf.inputs["Roughness"])

        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.04
        bump.inputs["Distance"].default_value = 0.0005
        links.new(mix_fine.outputs["Result"], bump.inputs["Height"])
        links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    elif preset == "slate":
        noise = nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 8.0
        noise.inputs["Detail"].default_value = 10.0
        noise.inputs["Roughness"].default_value = 0.72
        links.new(tc.outputs["Object"], noise.inputs["Vector"])

        ramp = nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.25
        ramp.color_ramp.elements[0].color = hex_to_rgba("#1b1f27")
        ramp.color_ramp.elements[1].position = 0.80
        ramp.color_ramp.elements[1].color = hex_to_rgba("#323846")
        links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
        links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])

        bsdf.inputs["Roughness"].default_value = 0.62
        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.16
        bump.inputs["Distance"].default_value = 0.0015
        links.new(noise.outputs["Fac"], bump.inputs["Height"])
        links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    elif preset == "mat":
        noise = nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 180.0
        noise.inputs["Detail"].default_value = 6.0
        links.new(tc.outputs["Object"], noise.inputs["Vector"])

        ramp = nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].color = hex_to_rgba("#1f2924")
        ramp.color_ramp.elements[1].color = hex_to_rgba("#2b3a33")
        links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
        links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 0.86
        if "Sheen Weight" in bsdf.inputs:
            bsdf.inputs["Sheen Weight"].default_value = 0.35

        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.12
        bump.inputs["Distance"].default_value = 0.0005
        links.new(noise.outputs["Fac"], bump.inputs["Height"])
        links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    else:  # studio sweep
        bsdf.inputs["Base Color"].default_value = hex_to_rgba("#e8eaee")
        bsdf.inputs["Roughness"].default_value = 0.68

    return mat


def build_environment(tabletop_preset, scene_span):
    size = max(3.0, scene_span * 14.0)
    if tabletop_preset == "studio":
        # Seamless curved studio cyclorama
        bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, 0))
        plane = bpy.context.active_object
        plane.name = "Studio_Floor"
        plane.data.materials.append(make_tabletop_material("studio"))
    else:
        bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, 0))
        plane = bpy.context.active_object
        plane.name = "Tabletop"
        plane.data.materials.append(make_tabletop_material(tabletop_preset))


def setup_lighting(scene_center, scene_span, tabletop_preset):
    # Subtle soft room ambient world
    world = bpy.data.worlds.new("StudioWorld")
    bpy.context.scene.world = world
    nt = world.node_tree
    bg = nt.nodes.get("Background")
    if tabletop_preset == "studio":
        bg.inputs["Color"].default_value = (0.38, 0.40, 0.44, 1.0)
        bg.inputs["Strength"].default_value = 0.55
    else:
        bg.inputs["Color"].default_value = (0.22, 0.24, 0.28, 1.0)
        bg.inputs["Strength"].default_value = 0.45

    d = max(0.35, scene_span * 2.2)

    def add_area_light(name, offset, energy_scale, color_rgb, size_factor):
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.shape = "RECTANGLE"
        ldata.size = d * size_factor
        ldata.size_y = d * size_factor * 0.75
        # Scale light power smoothly with square of distance
        ldata.energy = energy_scale * (d ** 2) * 38.0
        ldata.color = color_rgb
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = scene_center + Vector(offset) * d
        direction = (scene_center - lobj.location).normalized()
        lobj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        return lobj

    # Warm Key Light (front-right-top, casts soft contact shadows)
    add_area_light("Key_Softbox", (0.78, -0.88, 1.05), 1.0, (1.0, 0.96, 0.91), 0.75)
    # Cool Fill Light (front-left-mid, lifts shadow detail gently)
    add_area_light("Fill_Softbox", (-1.05, -0.60, 0.65), 0.42, (0.86, 0.92, 1.0), 1.1)
    # Crisp Rim/Back Light (separates dark models from backdrop)
    add_area_light("Rim_Light", (-0.45, 1.05, 0.85), 0.72, (0.98, 0.97, 1.0), 0.65)


def _is_vec3(val):
    if not isinstance(val, (list, tuple)) or len(val) != 3:
        return False
    return all(isinstance(v, (int, float)) and math.isfinite(float(v)) for v in val)


def setup_camera_and_frame(
    bbox_min,
    bbox_max,
    angle_preset="hero",
    aspect_ratio="4:3",
    camera_dir=None,
    camera_pos=None,
    camera_target=None,
):
    ratios = {
        "4:3": (1440, 1080),
        "3:4": (1080, 1440),
        "16:9": (1600, 900),
        "1:1": (1200, 1200),
    }
    res_x, res_y = ratios.get(aspect_ratio, (1440, 1080))
    scene = bpy.context.scene
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.resolution_percentage = 100

    center = (bbox_min + bbox_max) * 0.5
    size = bbox_max - bbox_min
    span = max(size.x, size.y, size.z, 0.04)

    cam_data = bpy.data.cameras.new("StudioCam")
    cam_data.lens = 65.0
    cam_data.sensor_width = 36.0
    cam_data.sensor_fit = "AUTO"
    cam_data.clip_start = 0.005
    cam_data.clip_end = 50.0
    cam_obj = bpy.data.objects.new("StudioCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    # Exact 1:1 camera position + target from Three.js viewfinder (preserves orbit, zoom, pan)
    if _is_vec3(camera_pos) and _is_vec3(camera_target):
        pos_m = Vector((float(camera_pos[0]), float(camera_pos[1]), float(camera_pos[2]))) * 0.001
        tgt_m = Vector((float(camera_target[0]), float(camera_target[1]), float(camera_target[2]))) * 0.001
        delta = tgt_m - pos_m
        if delta.length > 1e-4:
            cam_obj.location = pos_m
            cam_obj.rotation_euler = delta.normalized().to_track_quat("-Z", "Y").to_euler()
            cam_data.dof.use_dof = True
            cam_data.dof.focus_distance = delta.length
            cam_data.dof.aperture_fstop = 11.0 if span > 0.1 else 8.0
            return center, span

    # View directions looking AT center
    angles = {
        "hero": Vector((0.72, -1.00, 0.62)),
        "low": Vector((0.68, -1.05, 0.24)),
        "front": Vector((0.0, -1.0, 0.35)),
        "top": Vector((0.0, -0.25, 1.0)),
    }
    if _is_vec3(camera_dir):
        v = Vector((float(camera_dir[0]), float(camera_dir[1]), float(camera_dir[2])))
        view_dir = v.normalized() if v.length > 1e-4 else angles["hero"].normalized()
    else:
        view_dir = angles.get(angle_preset, angles["hero"]).normalized()

    # Compute exact distance so all 8 bounding-box corners fit with ~16% margin
    rot_quat = (-view_dir).to_track_quat("-Z", "Y")
    cam_obj.rotation_euler = rot_quat.to_euler()
    rot_mat = rot_quat.to_matrix()
    cam_right = rot_mat @ Vector((1, 0, 0))
    cam_up = rot_mat @ Vector((0, 1, 0))

    aspect = res_x / res_y
    fov_x = 2.0 * math.atan((cam_data.sensor_width / 2.0) / cam_data.lens)
    fov_y = 2.0 * math.atan(math.tan(fov_x * 0.5) / aspect)
    # In sensor_fit='AUTO' Blender fits horizontal when width >= height, else vertical
    if res_x < res_y:
        fov_y = 2.0 * math.atan((cam_data.sensor_width / 2.0) / cam_data.lens)
        fov_x = 2.0 * math.atan(math.tan(fov_y * 0.5) * aspect)

    tan_hx = math.tan(fov_x * 0.5)
    tan_hy = math.tan(fov_y * 0.5)

    corners = []
    for ix in (bbox_min.x, bbox_max.x):
        for iy in (bbox_min.y, bbox_max.y):
            for iz in (bbox_min.z, bbox_max.z):
                corners.append(Vector((ix, iy, iz)) - center)

    required_dist = 0.1
    margin = 1.16
    for c in corners:
        px = abs(c.dot(cam_right)) * margin
        py = abs(c.dot(cam_up)) * margin
        pz = c.dot(view_dir)  # closer to camera = positive
        dx = px / tan_hx + pz
        dy = py / tan_hy + pz
        required_dist = max(required_dist, dx, dy)

    cam_pos = center + view_dir * required_dist
    # Ensure camera never dips below tabletop
    min_cam_z = max(0.018, size.z * 0.35)
    if cam_pos.z < min_cam_z:
        cam_pos.z = min_cam_z
    cam_obj.location = cam_pos
    final_dir = (center - cam_obj.location).normalized()
    cam_obj.rotation_euler = final_dir.to_track_quat("-Z", "Y").to_euler()

    # Subtle photographic depth of field focused on the model center
    cam_data.dof.use_dof = True
    cam_data.dof.focus_distance = (center - cam_obj.location).length
    cam_data.dof.aperture_fstop = 11.0 if span > 0.1 else 8.0

    return center, span


def load_model_parts(cfg):
    raw_parts = cfg.get("parts")
    if not isinstance(raw_parts, list) or len(raw_parts) == 0:
        raw_parts = [{
            "stlPath": cfg["stlPath"],
            "name": "MainModel",
            "color": cfg.get("modelColor", "#c8a86b"),
            "finish": cfg.get("modelFinish", "matte"),
            "layerLines": bool(cfg.get("layerLines", True)),
            "visible": True,
        }]

    objs = []
    m_min = Vector((float("inf"), float("inf"), float("inf")))
    m_max = Vector((float("-inf"), float("-inf"), float("-inf")))

    for idx, p in enumerate(raw_parts):
        if p.get("visible") is False:
            continue
        p_path = p.get("stlPath")
        if not p_path or not os.path.isfile(p_path):
            continue
        obj = import_stl_meters(p_path, p.get("name") or f"Part_{idx}")
        shade_object_smart(obj, 35.0)
        finish = p.get("finish", cfg.get("modelFinish", "matte"))
        layer_lines = p.get("layerLines", cfg.get("layerLines", True))
        obj.data.materials.append(
            make_filament_material(
                f"PartMat_{idx}",
                p.get("color", cfg.get("modelColor", "#c8a86b")),
                finish=finish,
                layer_lines=bool(layer_lines),
            )
        )
        b_min, b_max = get_world_bbox(obj)
        m_min.x = min(m_min.x, b_min.x)
        m_min.y = min(m_min.y, b_min.y)
        m_min.z = min(m_min.z, b_min.z)
        m_max.x = max(m_max.x, b_max.x)
        m_max.y = max(m_max.y, b_max.y)
        m_max.z = max(m_max.z, b_max.z)
        objs.append(obj)

    if not objs:
        raise RuntimeError("No visible parts found to render.")

    # Ground and center the combined assembly in XY while preserving relative part alignment
    cx = (m_min.x + m_max.x) * 0.5
    cy = (m_min.y + m_max.y) * 0.5
    shift = Vector((-cx, -cy, -m_min.z))
    for obj in objs:
        obj.location += shift
    bpy.context.view_layer.update()

    return m_min + shift, m_max + shift


def main():
    t0 = time.time()
    cfg = parse_args()

    clear_scene()
    setup_render_engine(cfg.get("quality", "fast"))

    m_min, m_max = load_model_parts(cfg)

    scene_min = m_min.copy()
    scene_max = m_max.copy()

    scale_fig_path = cfg.get("scaleFigurePath")
    if cfg.get("includeScaleFigure", True) and scale_fig_path and os.path.isfile(scale_fig_path):
        fig_obj = import_stl_meters(scale_fig_path, "ScaleFigure32mm")
        shade_object_smart(fig_obj, 42.0)
        f_min, f_max = get_world_bbox(fig_obj)
        fig_w = f_max.x - f_min.x
        gap = max(0.012, min(0.028, (m_max.x - m_min.x) * 0.12))
        side = -1.0 if cfg.get("scaleFigureSide", "right") == "left" else 1.0
        target_fx = (m_max.x + gap + fig_w * 0.5) if side > 0 else (m_min.x - gap - fig_w * 0.5)
        # Position slightly toward the front (-Y) so figure and model read side-by-side in 3/4 view
        target_fy = m_min.y + max(0.015, (m_max.y - m_min.y) * 0.22)
        # Rotate first so off-center custom miniature STLs remain centered at (target_fx, target_fy, 0)
        fig_obj.rotation_euler = Euler((0, 0, math.radians(-18.0 if side > 0 else 18.0)), "XYZ")
        bpy.context.view_layer.update()
        f_min, f_max = ground_and_center_xy(fig_obj, target_fx, target_fy)

        fig_obj.data.materials.append(
            make_filament_material(
                "ScaleFigureMat",
                cfg.get("scaleFigureColor", "#7a828e"),
                finish="resin",
                layer_lines=False,
            )
        )
        scene_min.x = min(scene_min.x, f_min.x)
        scene_min.y = min(scene_min.y, f_min.y)
        scene_min.z = min(scene_min.z, f_min.z)
        scene_max.x = max(scene_max.x, f_max.x)
        scene_max.y = max(scene_max.y, f_max.y)
        scene_max.z = max(scene_max.z, f_max.z)

    center, span = setup_camera_and_frame(
        scene_min,
        scene_max,
        angle_preset=cfg.get("cameraAngle", "hero"),
        aspect_ratio=cfg.get("aspectRatio", "4:3"),
        camera_dir=cfg.get("cameraDir"),
        camera_pos=cfg.get("cameraPos"),
        camera_target=cfg.get("cameraTarget"),
    )
    tabletop = cfg.get("tabletop", "oak")
    build_environment(tabletop, span)
    setup_lighting(center, span, tabletop)

    scene = bpy.context.scene
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.filepath = cfg["outPath"]

    bpy.ops.render.render(write_still=True)
    elapsed_ms = int((time.time() - t0) * 1000)
    print(json.dumps({
        "ok": True,
        "outPath": cfg["outPath"],
        "renderTimeMs": elapsed_ms,
        "device": scene.cycles.device,
        "samples": scene.cycles.samples,
    }))


if __name__ == "__main__":
    main()
