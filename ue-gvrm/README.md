# ue-gvrm

`.gvrm` avatars in Unreal Engine 5.8, on [VRM4U](https://github.com/ruyo/VRM4U) (MIT), which brings the skeleton and the
motions, and [StarLightGS](https://github.com/CoSTAR-National-Lab/starlightgs) (MIT) with a patch, which draws the splats.

## Install

Into a C++ project's `Plugins/`:

1. `VRM4U`: its release for UE 5.8 (made with v1.2026.11.10).
2. `StarLightGS`: the repository at `8720289`, after `git apply patches/0001-gvrm.patch`.
3. `Gvrm`: the folder `Plugins/Gvrm` from here.

StarLightGS needs DirectX 12 with SM6 alone, in `Config/DefaultEngine.ini`:

```ini
[/Script/WindowsTargetPlatform.WindowsTargetSettings]
DefaultGraphicsRHI=DefaultGraphicsRHI_DX12
-D3D12TargetedShaderFormats=PCD3D_SM5
+D3D12TargetedShaderFormats=PCD3D_SM6
-D3D11TargetedShaderFormats=PCD3D_SM5
```

The patch skins the splats on the GPU with dual quaternions, adds their view-dependent colour, blends them in sRGB, adds the
opacity compensation for splats trained antialiased, and fixes shaders for UE 5.8.

## Use

1. Drop a `.gvrm` into the Content Browser. It becomes an avatar, its splats (`_Splats`) and its skeleton (`_VRM/`, with an
   IK Rig).
2. Place a **`GvrmAvatar`** actor and set `Avatar`.
3. Animate its `Skeleton` as any VRM in UE. For a Mixamo `.fbx` or a `.vrma`: import it from Python, `import_motion` below, put
   its skeletal mesh in the level with the animation (in Sequencer, say), and set the avatar's `PoseSource` to that actor and
   `PoseSourceVrm` to its `VrmAssetList`.

```python
unreal.GvrmEditorLibrary.import_gvrm("C:/avatar.gvrm", "/Game/Avatars")
unreal.GvrmEditorLibrary.import_motion("C:/Dance.fbx", "/Game/Motions/Dance")
```

## Limits

- A level shows each imported avatar once: the skin belongs to the splat asset.
- The splats write no depth and no velocity. Turn off depth of field, motion blur, TSR and Lumen's screen traces for
  reflections.
- For the splats' own colours use a fixed exposure and no tone curve.
