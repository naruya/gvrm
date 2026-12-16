# three-gvrm

`.gvrm` avatars in three.js 0.180+, on [Spark](https://sparkjs.dev) (the splats) and
[three-vrm](https://github.com/pixiv/three-vrm) (the skeleton).

## Install

Copy this folder into your project, and `npm install three @sparkjsdev/spark @pixiv/three-vrm fflate`.

## Use

```ts
import { SparkRenderer } from '@sparkjsdev/spark';
import { GVRMLoader } from './three-gvrm/src/index.ts';

scene.add(new SparkRenderer({ renderer, premultipliedAlpha: false }));
const gvrm = await new GVRMLoader().loadAsync('avatar.gvrm');
scene.add(gvrm.scene);
await gvrm.playAnimation('Dance.fbx'); // a Mixamo .fbx or a .vrma

renderer.setAnimationLoop(() => {
  gvrm.update(clock.getDelta(), renderer);
  renderer.render(scene, camera);
});
```

`gvrm.scene` places the avatar. To pose it yourself, use `gvrm.vrm.humanoid`, as for any VRM.

Only here so far: a Mixamo motion is fitted to the body's proportions, its feet on the floor; relighting by a panorama,
`gvrm.setLighting(panoramaSH(await loadPanoramaPixels('sky.jpg')))`; and effects of your own, Spark modifiers on `gvrm.splats`
kept in step by `gvrm.add({ update, dispose })`.

## Demo

`npm install` and `npm run dev` here, then http://localhost:5182. With your own files in `public/data/`:
`?gvrm=/data/avatar.gvrm&anim=/data/Dance.fbx` (`&n=10`: a crowd).
