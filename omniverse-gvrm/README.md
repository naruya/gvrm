# omniverse-gvrm

`.gvrm` avatars in NVIDIA Omniverse (Kit 110.4), as `ParticleField3DGaussianSplat` prims that RTX draws. Experimental.

## Install

Copy `omniverse_gvrm/` to a folder on Kit's Python path with `cp -rL` (`rig.py` is a link to blender-gvrm's), and start Kit with
`--/rtx-transient/hydra/geometrystreaming/syncLoad=true`: otherwise a changing prim is not drawn.

## Use

```python
from omniverse_gvrm import GvrmAvatar

avatar = GvrmAvatar("avatar.gvrm", "/World/Avatar", motion="Dance.fbx")  # a Mixamo .fbx or a .vrma; +Y up, in metres
avatar.update(seconds)  # every frame
```

## Limits

- RTX reloads a splat prim whenever it changes: a moving avatar stays far below the other engines' frame rates.
- RTX does not turn the view-dependent colour with the bones, nor compensate the opacity of splats trained antialiased: the
  colours differ slightly from the other engines'.
