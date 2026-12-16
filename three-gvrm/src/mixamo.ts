// A Mixamo FBX as a clip for this avatar's own proportions (retarget.ts).
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import type { VRM } from '@pixiv/three-vrm';
import { bind, retarget, rigOfVrm, sampleSource, toClip } from './retarget.ts';

/** `source`: its URL, its bytes, or FBXLoader's group of it. `floorY`: the floor in the VRM's own space. `floor`: keep hands, toes and head out of it (default true). */
export async function mixamoClip(source: string | ArrayBuffer | THREE.Group, vrm: VRM, { floorY = 0, floor = true } = {}): Promise<THREE.AnimationClip> {
  const fbx = typeof source === 'string' ? await new FBXLoader().loadAsync(source) : source instanceof ArrayBuffer ? new FBXLoader().parse(source, '') : source;
  const clip = THREE.AnimationClip.findByName(fbx.animations, 'mixamo.com') ?? fbx.animations[0];
  if (!clip) throw new Error('gvrm: the FBX has no animation');
  const target = rigOfVrm(vrm, floorY), motion = sampleSource(fbx, clip);
  return toClip('vrmAnimation', motion, target, retarget(motion, target, bind(motion.rig, target), { floor }));
}
