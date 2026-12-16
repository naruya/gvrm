"""The splats drawn by KIRI's 3DGS Render with our skinning patch (../patches): one of its Gaussian objects, with four joints
and weights a splat and a dual quaternion a joint for its shader, and the moved splats' depths for its sort."""
import sys

import bpy
import numpy as np

from .avatar import AVATARS
from .rig import compose, qinv, qmul


def module():
    return next((m for name, m in sys.modules.items() if name.endswith("dgs_render_by_kiri_engine") and hasattr(m, "src")), None)


def build(a, context, name):
    s, n = a.splats, a.splats["count"]
    mesh = bpy.data.meshes.new(name + " centres")
    mesh.vertices.add(n)
    mesh.vertices.foreach_set("co", s["positions"].astype(np.float32).ravel())
    alpha, coefficients = np.clip(s["alpha"], 1e-6, 1 - 1e-6), s["sh"].shape[1]
    # the attributes of a 3DGS PLY, which its loader reads
    columns = {f"f_dc_{k}": s["dc"][:, k] for k in range(3)} | {f"scale_{k}": s["log_scales"][:, k] for k in range(3)}
    columns |= {f"rot_{k}": s["rotations"][:, (k + 3) % 4] for k in range(4)} | {"opacity": np.log(alpha / (1 - alpha))}
    columns |= {f"f_rest_{c * coefficients + j}": s["sh"][:, j, c] for c in range(3) for j in range(coefficients)}
    for key, v in columns.items(): mesh.attributes.new(key, "FLOAT", "POINT").data.foreach_set("value", v.astype(np.float32))
    source = bpy.data.objects.new(mesh.name, mesh)
    a.adopt_splats(context, source)
    context.view_layer.update()
    for o in context.view_layer.objects: o.select_set(o == source)
    context.view_layer.objects.active = source
    before = set(bpy.data.objects)
    module().src.b2_load_from_blender_object.sna_b2_load_from_blender_object_F0CCB(name + " splats")
    proxy = next(o for o in bpy.data.objects if o not in before and o.get("is_gaussian_splat"))
    a.adopt_splats(context, proxy)
    a.own(proxy)
    bpy.data.objects.remove(source)
    bpy.data.meshes.remove(mesh)

    bpy.gaussian_skin_prepare = prepare
    bpy.gaussian_skin_antialiased = int(s["antialiased"])


class Depths:
    """the splats' depths by linear blending, near enough for a sort: for each joint its splats' weighted centres times one
    row of its matrix, summed by splat"""
    def __init__(self, a):
        self.a, self.count = a, a.splats["count"]
        order = np.argsort(a.slots.ravel(), kind="stable")
        order = order[a.weights.ravel()[order] > 0]
        self.splats, joints = order // 4, a.slots.ravel()[order]
        centres = np.column_stack([a.splats["positions"], np.ones(self.count)]).astype(np.float32)
        self.centres = centres[self.splats] * a.weights.ravel()[order, None].astype(np.float32)
        starts = np.flatnonzero(np.diff(joints, prepend=-1))
        self.joints = list(zip(joints[starts], starts, [*starts[1:], len(joints)]))
        self.parts = np.empty(len(joints), np.float32)

    def __call__(self, row):
        """`row`: the third row of the matrix from the stored splats' frame to the camera's"""
        q, d = self.a.dual[:, :4], self.a.dual[:, 4:]
        rows = (row @ compose(2 * qmul(d.T, qinv(q.T))[:3].T, q)).astype(np.float32)
        for joint, start, end in self.joints: np.dot(self.centres[start:end], rows[joint], self.parts[start:end])
        return np.bincount(self.splats, self.parts, self.count).astype(np.float32)


def update(a, scene, depsgraph=None):
    a.dual = a.pose()
    if not hasattr(bpy, "gaussian_skinned_depths"): bpy.gaussian_skinned_depths = {}
    if a.splats_object not in bpy.gaussian_skinned_depths: bpy.gaussian_skinned_depths[a.splats_object] = Depths(a)
    bpy.gaussian_needs_depth_sort = True


_layout = None


def prepare():
    """called by the patched 3DGS Render before it draws: the skin of every splat it holds, and the joints"""
    import gpu
    global _layout
    texture = lambda data, w: gpu.types.GPUTexture((w, len(data) // w), format="RGBA32F", data=gpu.types.Buffer("FLOAT", data.size, data.ravel()))
    objects = getattr(bpy, "gaussian_object_metadata", None) or []
    ours = [(m, AVATARS[m["name"]]) for m in objects if hasattr(AVATARS.get(m["name"]), "dual")]
    if not ours:
        bpy.gaussian_skin_texture = bpy.gaussian_bones_texture = None
        return
    layout = [(m["name"], m["start_idx"], m["gaussian_count"]) for m in objects]
    if layout != _layout or getattr(bpy, "gaussian_skin_texture", None) is None:
        width, first = 4096, 0
        skin = np.zeros((width * -(-2 * bpy.gaussian_count // width), 4), np.float32)
        for m, a in ours:
            rows = skin[2 * m["start_idx"]:2 * (m["start_idx"] + m["gaussian_count"])]
            rows[::2], rows[1::2] = a.slots + first, a.weights
            first += len(a.dual)
        bpy.gaussian_skin_texture, _layout = texture(skin, width), layout
    joints = np.concatenate([a.dual for _, a in ours]).reshape(-1, 4).astype(np.float32)
    bpy.gaussian_bones_texture = texture(joints, len(joints))
