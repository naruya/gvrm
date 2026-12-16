"""File > Import > gvrm (.gvrm), and motions onto it. The splats follow the armature."""
import bpy
from bpy.app.handlers import persistent
from bpy.props import StringProperty
from bpy_extras.io_utils import ImportHelper

from . import avatar, kiri, quads
from .rig import MotionClip


class ImportGvrm(bpy.types.Operator, ImportHelper):
    bl_idname = "import_scene.gvrm"
    bl_label = "Import gvrm"
    filename_ext = ".gvrm"
    filter_glob: StringProperty(default="*.gvrm", options={"HIDDEN"})

    def execute(self, context):
        a, name = avatar.Avatar(self.filepath), bpy.path.display_name_from_filepath(self.filepath)
        a.build(context, name)
        if kiri.module(): kiri.build(a, context, name)
        else:
            self.report({"INFO"}, "3DGS Render is not enabled: the splats are drawn as quads for the scene camera")
            quads.build(a, context, name)
        avatar.update(context.scene)
        return {"FINISHED"}


class ImportMotion(bpy.types.Operator, ImportHelper):
    bl_idname = "import_anim.gvrm_motion"
    bl_label = "Import a motion onto gvrm"
    bl_description = "Bake a .vrma or a Mixamo .fbx onto the gvrm avatar of the active object (or the only one)"
    filename_ext = ".vrma"
    filter_glob: StringProperty(default="*.vrma;*.fbx", options={"HIDDEN"})

    def execute(self, context):
        scene, active = context.scene, context.object
        avatars = [a for a in avatar.AVATARS.values() if a.splats_object in scene.objects]
        own = [a for a in avatars if active and active.name in (a.object, a.armature, a.splats_object)]
        if not (own or len(avatars) == 1):
            self.report({"ERROR"}, "select a gvrm avatar")
            return {"CANCELLED"}
        clip, fps = MotionClip(open(self.filepath, "rb").read()), scene.render.fps / scene.render.fps_base
        (own or avatars)[0].bake(clip, fps, scene.frame_start)
        scene.frame_end = scene.frame_start + int(clip.duration * fps)
        avatar.update(scene)
        return {"FINISHED"}


def menu(self, context):
    self.layout.operator(ImportGvrm.bl_idname, text="gvrm (.gvrm)")
    self.layout.operator(ImportMotion.bl_idname, text="Motion onto gvrm (.vrma, Mixamo .fbx)")


@persistent
def on_frame(scene, depsgraph=None): avatar.update(scene, depsgraph)


@persistent
def on_edit(scene, depsgraph):
    """a bone posed or a camera moved between frames"""
    if on_edit.busy or not any(isinstance(u.id, bpy.types.Object) and u.id.type in {"ARMATURE", "CAMERA"} for u in depsgraph.updates): return
    on_edit.busy = True
    try: avatar.update(scene, depsgraph)
    finally: on_edit.busy = False


on_edit.busy = False


def register():
    for c in (ImportGvrm, ImportMotion): bpy.utils.register_class(c)
    bpy.types.TOPBAR_MT_file_import.append(menu)
    bpy.app.handlers.frame_change_post.append(on_frame)
    bpy.app.handlers.depsgraph_update_post.append(on_edit)


def unregister():
    bpy.app.handlers.depsgraph_update_post.remove(on_edit)
    bpy.app.handlers.frame_change_post.remove(on_frame)
    bpy.types.TOPBAR_MT_file_import.remove(menu)
    for c in (ImportMotion, ImportGvrm): bpy.utils.unregister_class(c)
