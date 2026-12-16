# playcanvas-gvrm

`.gvrm` avatars in PlayCanvas 2.24+, on WebGPU or WebGL2.

## Install

Copy this folder and [`_core`](../_core) side by side into your project, and `npm install playcanvas fflate`.

## Use

```ts
import { GvrmAvatar, MotionClip } from './playcanvas-gvrm/src/index.ts';

const avatar = await GvrmAvatar.load(app, 'avatar.gvrm');
const dance = await MotionClip.load('Dance.fbx'); // a Mixamo .fbx or a .vrma

app.on('update', () => {
  dance.apply(avatar.skeleton, (performance.now() / 1000) % dance.duration);
  avatar.update();
});
```

`avatar.root` places the avatar. To pose it yourself, use `avatar.skeleton.setNormalizedRotation(bone, quaternion)` and
`setNormalizedHipsPosition(position)`, which work as three-vrm's normalized humanoid.

## Demo

`npm install` and `npm run dev` here, then http://localhost:5181. With your own files in `public/data/`:
`?gvrm=/data/avatar.gvrm&anim=/data/Dance.fbx` (`&n=10`: a crowd, `&webgl`: WebGL2).

## Limits

- On WebGL2 PlayCanvas sorts the splats on the CPU: prefer WebGPU for more than one avatar.
- Keep the camera's default gamma correction: the splats are blended as sRGB values.
