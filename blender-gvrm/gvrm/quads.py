"""The splats as one camera-facing quad each, for EEVEE: without 3DGS Render. Rebuilt every frame in numpy from the scene
camera (gsplat's projection, its 0.3 px blur and opacity compensation), sorted back to front; no view-dependent colour."""
import math

import bpy
import numpy as np

from .avatar import to_np
from .rig import rotation

REACH = math.sqrt(8)  # a quad's half size in standard deviations
CORNERS = np.array([[-1, -1], [1, -1], [1, 1], [-1, 1]]) * REACH


def build(a, context, name):
    n, s = a.splats["count"], a.splats
    mesh = bpy.data.meshes.new(name + " splats")
    mesh.vertices.add(4 * n); mesh.loops.add(4 * n); mesh.polygons.add(n)
    mesh.loops.foreach_set("vertex_index", np.arange(4 * n, dtype=np.int32))
    mesh.polygons.foreach_set("loop_start", np.arange(0, 4 * n, 4, dtype=np.int32))
    mesh.attributes.new("gvrm_uv", "FLOAT2", "CORNER").data.foreach_set("vector", np.tile(CORNERS, (n, 1)).astype(np.float32).ravel())
    mesh.attributes.new("gvrm_color", "FLOAT_COLOR", "CORNER")
    ob = bpy.data.objects.new(mesh.name, mesh)
    mesh.materials.append(material())
    a.adopt_splats(context, ob)
    a.own(ob)


def update(a, scene, depsgraph=None):
    ob, cam, s = bpy.data.objects[a.splats_object], scene.camera, a.splats
    dual = a.pose()
    if cam is None: return
    turn, centres = a.skin(dual)
    axes = rotation(turn) @ rotation(s["rotations"]) * np.exp(s["log_scales"])[:, None, :]
    view = np.linalg.inv(to_np(ob.matrix_world.inverted() @ cam.matrix_world))
    r = scene.render
    size = np.array([r.resolution_x, r.resolution_y]) * r.resolution_percentage // 100
    projection = to_np(cam.calc_matrix_camera(depsgraph or bpy.context.evaluated_depsgraph_get(), x=size[0], y=size[1], scale_x=r.pixel_aspect_x, scale_y=r.pixel_aspect_y))
    focal = projection[[0, 1], [0, 1]] * size / 2
    p = centres @ view[:3, :3].T + view[:3, 3]
    depth = np.maximum(-p[:, 2:], 1e-3)
    axes = view[:3, :3] @ axes
    flat = (axes[:, :2] + p[:, :2, None] / depth[..., None] * axes[:, 2:]) * focal[:, None] / depth[..., None]
    x, y = flat.transpose(1, 0, 2)
    xx, xy, yy = (x * x).sum(1), (x * y).sum(1), (y * y).sum(1)
    before = xx * yy - xy * xy
    xx, yy = xx + 0.3, yy + 0.3
    # the covariance's axes, the longer first
    mean, half = (xx + yy) / 2, np.hypot((xx - yy) / 2, xy)
    angle = np.arctan2(2 * xy, xx - yy) / 2
    values, (c, sn) = np.stack([mean + half, np.maximum(mean - half, 0)], 1), (np.cos(angle), np.sin(angle))
    alpha = s["alpha"] * (np.sqrt(np.maximum(0, before / (xx * yy - xy * xy))) if s["antialiased"] else 1) * (p[:, 2] < -1e-3)
    axes = np.stack([np.stack([c, sn], 1), np.stack([-sn, c], 1)], 1) * np.sqrt(values)[..., None]
    offsets = CORNERS @ axes * depth[..., None] / focal
    corners = np.repeat(p[:, None], 4, 1)
    corners[..., :2] += offsets
    back = np.linalg.inv(view)
    order = np.argsort(p[:, 2], kind="stable")
    rgb = np.clip(0.5 + 0.28209479177387814 * s["dc"], 0, 1)
    if scene.view_settings.view_transform != "Raw":  # Raw: blended as sRGB values, as the splats were trained
        rgb = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    ob.data.attributes["position"].data.foreach_set("vector", (corners[order] @ back[:3, :3].T + back[:3, 3]).astype(np.float32).ravel())
    ob.data.attributes["gvrm_color"].data.foreach_set("color", np.repeat(np.column_stack([rgb, alpha])[order], 4, 0).astype(np.float32).ravel())
    ob.data.update()


def material():
    """emission with alpha = the quad's colour alpha x exp(-|uv|^2 / 2)"""
    m = bpy.data.materials.get("gvrm splats")
    if m: return m
    m = bpy.data.materials.new("gvrm splats")
    m.use_nodes = True
    m.surface_render_method, m.use_transparency_overlap = "BLENDED", True
    tree = m.node_tree; tree.nodes.clear()

    def node(kind, *inputs, **settings):
        n = tree.nodes.new("ShaderNode" + kind)
        for k, v in settings.items(): setattr(n, k, v)
        for i, v in enumerate(inputs):
            if hasattr(v, "links"): tree.links.new(v, n.inputs[i])
            elif v is not None: n.inputs[i].default_value = v
        return n
    uv, color = node("Attribute", attribute_name="gvrm_uv").outputs["Vector"], node("Attribute", attribute_name="gvrm_color").outputs
    square = node("VectorMath", uv, uv, operation="DOT_PRODUCT").outputs["Value"]
    falloff = node("Math", node("Math", square, -0.5, operation="MULTIPLY").outputs[0], operation="EXPONENT").outputs[0]
    inside = node("Math", square, REACH ** 2, operation="LESS_THAN").outputs[0]
    alpha = node("Math", node("Math", falloff, color["Alpha"], operation="MULTIPLY").outputs[0], inside, operation="MULTIPLY").outputs[0]
    mix = node("MixShader", alpha, node("BsdfTransparent").outputs[0], node("Emission", color["Color"]).outputs[0])
    node("OutputMaterial", mix.outputs[0])
    return m
