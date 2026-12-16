# babylon-gvrm

`.gvrm` avatars in Babylon.js 9.37+, on WebGPU or WebGL2.

## Install

Copy this folder and [`_core`](../_core) side by side into your project, and `npm install @babylonjs/core fflate`.

## Use

```ts
import { GvrmAvatar, MotionClip } from './babylon-gvrm/src/index.ts';

scene.useRightHandedSystem = true;
const avatar = await GvrmAvatar.load(scene, 'avatar.gvrm');
const dance = await MotionClip.load('Dance.fbx'); // a Mixamo .fbx or a .vrma

scene.onBeforeRenderObservable.add(() => {
  dance.apply(avatar.skeleton, (performance.now() / 1000) % dance.duration);
  avatar.update();
});
```

`avatar.root` places the avatar. To pose it yourself, use `avatar.skeleton.setNormalizedRotation(bone, quaternion)` and
`setNormalizedHipsPosition(position)`, which work as three-vrm's normalized humanoid.

## Demo

`npm install` and `npm run dev` here, then http://localhost:5180. With your own files in `public/data/`:
`?gvrm=/data/avatar.gvrm&anim=/data/Dance.fbx` (`&n=10`: a crowd, `&webgl`: WebGL2).

## Limits

- On WebGL2 Babylon.js sorts the splats on the CPU: prefer WebGPU for more than one avatar.
