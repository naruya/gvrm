import numpy as np
import omni.usd
import usdrt
import warp as wp
from pxr import Gf, Sdf, UsdGeom, Vt

from . import kernels
from .rig import Gvrm, MotionClip, compose

DEVICE = "cpu"  # RTX reloads the splats from Fabric's CPU arrays: writing the GPU ones costs a read-back


class GvrmAvatar(Gvrm):
    """A .gvrm as a ParticleField3DGaussianSplat prim standing on the stage's origin (+Y up, facing +Z), skinned into the
    prim's Fabric arrays by update(). Kit needs --/rtx-transient/hydra/geometrystreaming/syncLoad=true (README)."""

    def __init__(self, gvrm, path="/World/Avatar", motion=None, position=(0, 0, 0)):
        super().__init__(open(gvrm, "rb").read())
        self.clip = MotionClip(open(motion, "rb").read()) if motion else None
        s, types = self.splats, Sdf.ValueTypeNames
        f32 = lambda a: np.ascontiguousarray(a, np.float32)
        prim = omni.usd.get_context().get_stage().DefinePrim(path, "ParticleField3DGaussianSplat")
        for name, kind, value in (
            ("positions", types.Point3fArray, Vt.Vec3fArray.FromNumpy(f32(s["positions"]))),
            ("orientations", types.QuatfArray, Vt.QuatfArray.FromNumpy(f32(s["rotations"]))),
            ("scales", types.Float3Array, Vt.Vec3fArray.FromNumpy(f32(np.exp(s["log_scales"])))),
            ("opacities", types.FloatArray, Vt.FloatArray.FromNumpy(f32(s["alpha"]))),
            ("radiance:sphericalHarmonicsCoefficients", types.Float3Array, Vt.Vec3fArray.FromNumpy(f32(np.concatenate([s["dc"][:, None], s["sh"]], 1).reshape(-1, 3)))),
            ("radiance:sphericalHarmonicsDegree", types.Int, int(s["sh_degree"])),
        ): prim.CreateAttribute(name, kind, custom=False).Set(value)
        place = compose(self.place[1] + position, self.place[0])
        xform = UsdGeom.Xformable(prim)
        xform.ClearXformOpOrder()
        xform.AddTransformOp().Set(Gf.Matrix4d(place.T.tolist()))
        low, high = s["positions"].min(0), s["positions"].max(0)
        reach = float((high - low).max())  # the splats move: the body's length all around it
        UsdGeom.Boundable(prim).CreateExtentAttr(Vt.Vec3fArray([Gf.Vec3f(*(low - reach).tolist()), Gf.Vec3f(*(high + reach).tolist())]))
        self.path, self._stage = path, None
        self._rest = [wp.array(f32(s["positions"]), dtype=wp.vec3f, device=DEVICE), wp.array(f32(s["rotations"]), dtype=wp.quatf, device=DEVICE),
                      wp.array(self.slots.astype(np.int32), dtype=wp.int32, device=DEVICE), wp.array(f32(self.weights), dtype=wp.float32, device=DEVICE)]

    def update(self, t=None):
        """skin the splats to the clip at t seconds, or to the skeleton's pose"""
        if self.clip and t is not None: self.clip.apply(self.skeleton, t % self.clip.duration)
        self.last = self.motions()
        dq = self.dual_quaternions(self.last).astype(np.float32)
        if self._stage is None:
            self._stage = usdrt.Usd.Stage.Attach(omni.usd.get_context().get_stage_id())
            self._stage.GetPrimAtPath(self.path).CreateAttribute(self._tag, usdrt.Sdf.ValueTypeNames.Bool, True).Set(True)
        types, write = usdrt.Sdf.ValueTypeNames, usdrt.Usd.Access.ReadWrite
        prims = self._stage.SelectPrims(require_attrs=[(types.Point3fArray, "positions", write), (types.QuatfArray, "orientations", write), (types.Bool, self._tag, usdrt.Usd.Access.Read)], device=DEVICE)
        wp.launch(kernels.skin, dim=len(self.slots), device=DEVICE, inputs=[
            wp.fabricarrayarray(data=prims, attrib="positions", dtype=wp.vec3f), wp.fabricarrayarray(data=prims, attrib="orientations", dtype=wp.quatf), *self._rest,
            wp.array(np.ascontiguousarray(dq[:, :4]), dtype=wp.quatf, device=DEVICE), wp.array(np.ascontiguousarray(dq[:, 4:]), dtype=wp.quatf, device=DEVICE)])

    @property
    def _tag(self): return "gvrm:" + self.path.strip("/").replace("/", "_")  # selects this avatar's prim alone
