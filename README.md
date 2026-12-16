# gvrm

[![Website](https://img.shields.io/badge/website-gvrm.dev%2Fpocora-8A2BE2)](https://gvrm.dev/pocora)
[![Format](https://img.shields.io/badge/format-SPEC.md-blue)](SPEC.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

`.gvrm` is an open format for avatars made of Gaussian splats on a humanoid skeleton. One file is one
avatar: it stands on the floor of any engine and dances to any Mixamo `.fbx` or `.vrma`.

<a href="https://gvrm.dev/pocora"><img src="_assets/bones.webp" width="50%" alt="Three avatars moved by their bones alone"></a>

It's all bones: ordinary joints, and a few helper bones (the light blue squares) that keep the armpits and the groin clean.

Here are the format and its readers for

| folder | engine | splats drawn by |
|---|---|---|
| [three-gvrm](three-gvrm) | three.js 0.180+ | Spark |
| [babylon-gvrm](babylon-gvrm) | Babylon.js 9.37+ | Babylon.js |
| [playcanvas-gvrm](playcanvas-gvrm) | PlayCanvas 2.24+ | PlayCanvas |
| [unity-gvrm](unity-gvrm) | Unity 6.3 | UnityGaussianSplatting + patch |
| [ue-gvrm](ue-gvrm) | Unreal Engine 5.8 | StarLightGS + patch |
| [blender-gvrm](blender-gvrm) | Blender 5.1+ | 3DGS Render + patch |
| [omniverse-gvrm](omniverse-gvrm) | Omniverse Kit 110.4 (experimental) | RTX |

[_core](_core) is what babylon-gvrm and playcanvas-gvrm share: reading the files and posing the skeleton.

## Demo

```sh
cd three-gvrm
npm install
npm run dev  # http://localhost:5182
```

shows [sample.gvrm](_assets/sample.gvrm) dancing to [dance.fbx](_assets/dance.fbx), a small hand-made loop. For more, put files
into `three-gvrm/public/data/` and open `http://localhost:5182/?gvrm=/data/avatar.gvrm&anim=/data/Dance.fbx`:

- **Avatars**: [gvrm.dev/pocora](https://gvrm.dev/pocora), under "Download Sample Avatars!".
- **Motions**: [Mixamo](https://www.mixamo.com), downloaded as FBX; a `.vrma` will do as well.

The same three lines start the demos of babylon-gvrm (port 5180) and playcanvas-gvrm (5181). Every engine here reads the same
two files; each folder's README says how.

## The format

A `.gvrm` is a glTF 2.0 binary that is also a VRM 1.0. Nothing in it is new where a standard exists:

```
avatar.gvrm                2.8 MB for 100k splats
├─ skeleton      ~0.03 MB  a VRM 1.0 humanoid in its T-pose, and a few helper bones
├─ splats         1.5 MB   KHR_gaussian_splatting, compressed as SPZ, SH degree 0 to 3
├─ skin           0.8 MB   glTF's own: four joints and weights a splat, inverse bind matrices
├─ normals        0.4 MB   optional, for relighting
└─ meta                    VRM 1.0's: the author, the license, what the avatar may be used for
```

- **The splats follow ordinary bones.** Every frame, each splat is moved by the dual quaternions of its four joints. There
  is no body mesh inside, and nothing to simulate.
- **Helper bones** at the armpits and the groin keep the folds clean. Each turns by a share of its neighbours' swing; a
  reader that does not know them still shows a working avatar.
- **Ready to place.** Metres, +Y up, facing +Z, the origin on the floor between the feet.
- **Motions stay outside**, as with any VRM.

[SPEC.md](SPEC.md) has the details, for writing a reader or a writer.

## Frame rates

Frames a second with one and with ten different dancing avatars on the screen, about 100k splats each, at 1920 x 1080 on an
RTX 4090 (2026-12-16):

| | 1 avatar | 10 avatars |
|---|---|---|
| three-gvrm (WebGL2) | 925 | 263 |
| unity-gvrm | 816 | 430 |
| ue-gvrm | 359 | 236 |
| babylon-gvrm (WebGPU) | 247 | 172 |
| playcanvas-gvrm (WebGPU) | 217 | 195 |
| blender-gvrm | 98 | 18 |
| omniverse-gvrm | 15 | 4 |

The web pages show the same scene in Chrome without vsync, each frame waited for on the GPU: medians of five rounds, which
stay within 5 %, three-gvrm's within 20 %. With ten avatars on WebGL2, where Babylon.js and PlayCanvas sort the splats on the
CPU, these two reach about 20. Unity and Unreal show a floor under one light, Unity in its editor, Unreal as a game without Lumen
and virtual shadow maps (in its default level, with them, 197 and 152). Blender plays in its viewport on a 100 Hz display.

## License

[MIT](LICENSE), except [blender-gvrm](blender-gvrm), which is [GPL-3.0-or-later](blender-gvrm/LICENSE) (its `rig.py`, which
omniverse-gvrm uses too, is also under MIT). The renderers the patches are for keep their own licenses.
