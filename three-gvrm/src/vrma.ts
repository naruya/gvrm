// A .vrma (VRMC_vrm_animation 1.0) as a clip for a VRM's normalized bones, as three-vrm-animation makes it.
import * as THREE from 'three';
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm';
import { isGvrm3 as isGlb, readGlb } from './gvrm3.ts';

export const isVrma = (source: unknown): source is string | ArrayBuffer => (typeof source === 'string' ? /\.vrma([?#]|$)/i.test(source) : source instanceof ArrayBuffer && isGlb(new Uint8Array(source)));

export async function vrmaClip(source: string | ArrayBuffer, vrm: VRM): Promise<THREE.AnimationClip> {
  const { json, bin } = readGlb(new Uint8Array(typeof source === 'string' ? await (await fetch(source)).arrayBuffer() : source));
  const nodes: THREE.Object3D[] = json.nodes.map((n: { translation?: number[]; rotation?: number[]; scale?: number[]; matrix?: number[] }) => {
    const o = new THREE.Object3D();
    if (n.matrix) o.applyMatrix4(new THREE.Matrix4().fromArray(n.matrix));
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    if (n.scale) o.scale.fromArray(n.scale);
    return o;
  });
  json.nodes.forEach((n: { children?: number[] }, i: number) => n.children?.forEach((c) => nodes[i].add(nodes[c])));
  const bones = new Map(Object.entries(json.extensions.VRMC_vrm_animation.humanoid.humanBones as Record<string, { node: number }>).map(([bone, { node }]) => [node, bone as VRMHumanBoneName]));
  const numbers = (i: number) => {
    const a = json.accessors[i], at = bin.byteOffset + (json.bufferViews[a.bufferView].byteOffset ?? 0) + (a.byteOffset ?? 0);
    return new Float32Array(bin.buffer.slice(at, at + a.count * 4 * ({ SCALAR: 1, VEC3: 3, VEC4: 4 } as Record<string, number>)[a.type]) as ArrayBuffer);
  };
  const turned = vrm.meta.metaVersion === '0', { channels, samplers } = json.animations[0], tracks: THREE.KeyframeTrack[] = []; // a VRM 0.x faces -Z
  for (const { sampler, target } of channels) {
    const bone = bones.get(target.node), name = bone && vrm.humanoid.getNormalizedBoneNode(bone)?.name;
    if (!name) continue;
    const node = nodes[target.node], times = numbers(samplers[sampler].input), values = numbers(samplers[sampler].output), world = node.getWorldPosition(new THREE.Vector3());
    if (target.path === 'rotation') {
      const parent = node.parent?.getWorldQuaternion(new THREE.Quaternion()) ?? new THREE.Quaternion(), inverse = node.getWorldQuaternion(new THREE.Quaternion()).invert(), q = new THREE.Quaternion();
      for (let k = 0; k < values.length; k += 4) q.fromArray(values, k).premultiply(parent).multiply(inverse).toArray(values, k);
      if (turned) for (let k = 0; k < values.length; k += 2) values[k] *= -1;
      tracks.push(new THREE.QuaternionKeyframeTrack(`${name}.quaternion`, times, values));
    } else if (target.path === 'translation' && bone === 'hips') {
      const v = new THREE.Vector3(), scale = vrm.humanoid.normalizedRestPose.hips!.position![1] / world.y;
      for (let k = 0; k < values.length; k += 3) {
        v.fromArray(values, k);
        if (node.parent) v.applyMatrix4(node.parent.matrixWorld);
        v.multiplyScalar(scale).toArray(values, k);
        if (turned) { values[k] *= -1; values[k + 2] *= -1; }
      }
      tracks.push(new THREE.VectorKeyframeTrack(`${name}.position`, times, values));
    }
  }
  return new THREE.AnimationClip('vrmAnimation', -1, tracks);
}
