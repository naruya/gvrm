# blender-gvrm

`.gvrm` avatars in Blender 5.1+ (4.2+ without 3DGS Render): an armature that moves the splats, and motions as actions.

## Install

1. Zip the folder `gvrm/` and drop it onto Blender's window.
2. Recommended: 3DGS Render 5.1.0 by KIRI Engine (GPL, in Blender's extensions), which then draws the splats on the GPU.
   In its folder, `<user resources>/extensions/<repository>/dgs_render_by_kiri_engine`, run
   `patch -p1 --binary < 0001-3dgs-render-gvrm.patch` (in `patches/` here; it adds the skinning), and restart Blender.

## Use

- **File > Import > gvrm (.gvrm)**. Pose and animate the armature as any other; its rest pose is the avatar's bind pose.
- **File > Import > Motion onto gvrm (.vrma, Mixamo .fbx)**, with the avatar selected, bakes the motion into an action.

## Limits

- Without 3DGS Render the splats are quads that face the scene's camera, rebuilt in every frame (about 0.1 s), without
  view-dependent colour, and in their true colours under the view transform "Raw".
- The splats take no light from the scene.

## License

[GPL-3.0-or-later](LICENSE), as Blender and 3DGS Render ask for.
