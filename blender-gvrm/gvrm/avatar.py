"""A .gvrm avatar's objects in Blender: an empty (glTF's Y-up turned to Z-up; the avatar stands on it), an armature (rest =
the bind pose) and the splats (kiri.py, or quads.py without 3DGS Render)."""
import math

import bpy
import numpy as np
from mathutils import Matrix

from .rig import Gvrm, compose, rotation_of

AVATARS = {}  # splats object name -> Avatar


def to_np(m): return np.array(m, float)


def to_blender(m): return Matrix(m.tolist())


class Avatar(Gvrm):
    def __init__(self, path):
        super().__init__(open(path, "rb").read())
        self.path = path
        nodes = self.skeleton.nodes
        # the armature's bones: the skin's humanoid joints, at their bind matrices in the skeleton's frame
        self.bones = {node: (name, np.linalg.inv(self.root) @ np.linalg.inv(inverse)) for name, node, inverse in self.joints if node >= 0}
        self._after = None  # per bone, from the avatar's frame to the bone's at rest
        self.bone_parent = {}
        for node in self.bones:
            p = nodes.parent[node]
            while p >= 0 and p not in self.bones: p = nodes.parent[p]
            self.bone_parent[node] = p

    def build(self, context, name):
        """the empty and the armature"""
        root = bpy.data.objects.new(name, None)
        root.rotation_euler.x = math.pi / 2
        root["gvrm_path"] = self.path
        context.collection.objects.link(root)
        data = bpy.data.armatures.new(name + " skeleton")
        arm = bpy.data.objects.new(data.name, data)
        self.adopt(context, arm, root, self.root)
        context.view_layer.objects.active = arm
        bpy.ops.object.mode_set(mode="EDIT")
        edit = {}
        for node in (n for n in self.skeleton.nodes.order if n in self.bones):
            bone, matrix = self.bones[node]
            children = [np.linalg.norm(self.bones[c][1][:3, 3] - matrix[:3, 3]) for c, p in self.bone_parent.items() if p == node]
            edit[node] = e = data.edit_bones.new(bone)
            e.tail = 0, max(0.02, min(children, default=0.05)), 0
            e.matrix = to_blender(matrix)
            e.parent = edit.get(self.bone_parent[node])
        bpy.ops.object.mode_set(mode="OBJECT")
        for bone in arm.pose.bones: bone.rotation_mode = "QUATERNION"
        self.object, self.armature = root.name, arm.name

    def adopt(self, context, ob, root, matrix):
        """link an object under the empty, placed by `matrix` in the avatar's frame"""
        if ob.name not in context.collection.objects: context.collection.objects.link(ob)
        ob.parent, ob.matrix_parent_inverse, ob.matrix_basis = root, Matrix.Identity(4), to_blender(matrix)

    def adopt_splats(self, context, ob):
        self.adopt(context, ob, bpy.data.objects[self.object], compose(self.place[1], self.place[0]))

    def own(self, ob):
        """this object draws the avatar's splats"""
        ob["gvrm"] = self.object
        self.splats_object = ob.name
        AVATARS[ob.name] = self

    def pose(self):
        """the armature's pose as the joints' dual quaternions"""
        pose = bpy.data.objects[self.armature].pose.bones
        if self._after is None: self._after = np.linalg.inv([to_np(b.bone.matrix_local) for b in pose]) @ np.linalg.inv(self.root)
        now = np.empty(len(pose) * 16, np.float32)
        pose.foreach_get("matrix", now)
        self.last = self.motions(dict(zip(pose.keys(), self.root @ now.reshape(-1, 4, 4).transpose(0, 2, 1) @ self._after)))
        return self.dual_quaternions(self.last)

    def local_to_bind(self):
        """per bone its local matrix since the bind pose (Blender's matrix_basis), from the skeleton's normalized pose"""
        self.skeleton.apply()
        world, out = self.skeleton.world(), {}
        for node, (name, bind) in self.bones.items():
            p = self.bone_parent[node]
            now, then = (world[node], bind) if p < 0 else (np.linalg.inv(world[p]) @ world[node], np.linalg.inv(self.bones[p][1]) @ bind)
            out[name] = np.linalg.inv(then) @ now
        return out

    def bake(self, clip, fps, start=1):
        """a motion as an action on the armature"""
        arm = bpy.data.objects[self.armature]
        action = bpy.data.actions.new(arm.name + " motion")
        arm.animation_data_create().action = action
        n = math.ceil(clip.duration * fps) + 1
        keys = {name: np.empty((n, 7)) for name, _ in self.bones.values()}
        for f in range(n):
            clip.apply(self.skeleton, f / fps)
            for name, m in self.local_to_bind().items():
                q = rotation_of(m)
                keys[name][f] = *m[:3, 3], q[3], *q[:3]
        self.skeleton.reset()
        curves = _curves(action, arm)
        for name, v in keys.items():
            for c in range(7):
                path, index = ("location", c) if c < 3 else ("rotation_quaternion", c - 3)
                curve = curves.new(f'pose.bones["{name}"].{path}', index=index)
                curve.keyframe_points.add(n)
                curve.keyframe_points.foreach_set("co", np.stack([np.arange(n) + start, v[:, c]], 1).ravel())
                curve.keyframe_points.foreach_set("interpolation", np.ones(n, np.int32))  # linear
                curve.update()


def _curves(action, ob):
    if not hasattr(action, "layers"): return action.fcurves  # before Blender 4.4
    slot = ob.animation_data.action_slot = action.slots.new(id_type="OBJECT", name=ob.name)
    return action.layers.new("motion").strips.new(type="KEYFRAME").channelbag(slot, ensure=True).fcurves


def update(scene, depsgraph=None):
    """every avatar's splats after its armature"""
    from . import kiri, quads
    for ob in scene.objects:
        if "gvrm" not in ob: continue
        a = AVATARS.get(ob.name)
        if a is None:  # a saved scene reopened
            root = bpy.data.objects.get(ob["gvrm"])
            if root is None: continue
            a = Avatar(root["gvrm_path"])
            a.object, a.armature = root.name, next(c.name for c in root.children if c.type == "ARMATURE")
            a.own(ob)
        (quads if ob.type == "MESH" else kiri).update(a, scene, depsgraph)
