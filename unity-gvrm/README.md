# unity-gvrm

`.gvrm` avatars in Unity 6.3, on [UnityGaussianSplatting](https://github.com/aras-p/UnityGaussianSplatting) (MIT) with a
patch. Built-in render pipeline, **Linear** colour space, Direct3D 12.

## Install

Into the project's `Packages/`:

1. `org.nesnausk.gaussian-splatting`: the `package/` folder of UnityGaussianSplatting at `0cc0bf8`, after
   `git apply patches/0001-gvrm.patch`.
2. `dev.gvrm.unity`: the folder `Packages/dev.gvrm.unity` from here.

The patch skins the splats on the GPU with dual quaternions, blends them in sRGB, and adds the opacity compensation for
splats trained antialiased.

## Use

Add the component **`GvrmAvatar`** and set `gvrmPath`, and `motionPath` (a Mixamo `.fbx` or a `.vrma`), to files in
`StreamingAssets` (or absolute paths). The avatar stands on the object's origin and faces +Z.

To pose it yourself, leave `motionPath` empty:

```csharp
avatar.rig.file.skeleton.SetNormalizedRotation("leftUpperArm", rotation); // as three-vrm's normalized humanoid
avatar.Pose();
```

The skeleton's coordinates are glTF's (right-handed); `BonePosition(bone)` gives a bone's place in Unity's world.

## Limits

- The built-in render pipeline only: no URP or HDRP yet.
- No Mecanim avatar yet.
