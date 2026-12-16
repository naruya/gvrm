// The upper arms' twist taken out of a clip, so that a loose sleeve does not roll with the arm.
//
// An arm bone's rotation since the captured pose is its swing (the least rotation taking the
// bone's captured direction to its current one) followed by a twist about the bone. The twist is
// what rolls a sleeve round the arm. Here it is moved one bone down: the upper arm keeps only its
// swing, and the forearm's rotation takes the upper arm's twist on top of its own, so the forearm,
// the hand and everything below are exactly where the clip had them; only the upper arm no longer
// rolls about its own line. Done once per clip, on its keys.
import * as THREE from 'three';
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm';

const PAIRS: [VRMHumanBoneName, VRMHumanBoneName][] = [
  ['leftUpperArm', 'leftLowerArm'],
  ['rightUpperArm', 'rightLowerArm'],
];

/** `track` sampled at `times` (its own keys when they are the same) */
function sample(track: THREE.KeyframeTrack, times: ArrayLike<number>): Float32Array {
  const size = track.getValueSize();
  const same = track.times.length === times.length && Array.prototype.every.call(times, (t: number, i: number) => t === track.times[i]);
  if (same) return Float32Array.from(track.values);
  const interp = (track as unknown as { createInterpolant(result: Float32Array): THREE.Interpolant }).createInterpolant(new Float32Array(size));
  const out = new Float32Array(times.length * size);
  for (let i = 0; i < times.length; i++) out.set(interp.evaluate(times[i]) as Float32Array, i * size);
  return out;
}

/**
 * A copy of `clip` (tracks on the VRM's normalized bones, as the retargeting makes them) with the
 * upper arms' twist moved to the forearms. `captured`: the normalized bones' rotations in the pose
 * the splats were bound in (absent: the T-pose); the twist is measured from there.
 */
export function untwistArms(clip: THREE.AnimationClip, vrm: VRM, captured?: ReadonlyMap<VRMHumanBoneName, THREE.Quaternion>): THREE.AnimationClip {
  const h = vrm.humanoid;
  const tracks = clip.tracks.slice();
  const find = (bone: VRMHumanBoneName) => {
    const node = h.getNormalizedBoneNode(bone);
    return node ? tracks.findIndex((t) => t.name === `${node.name}.quaternion`) : -1;
  };
  const q = new THREE.Quaternion();
  const m = new THREE.Quaternion();
  const swing = new THREE.Quaternion();
  const twist = new THREE.Quaternion();
  const lower = new THREE.Quaternion();
  const a1 = new THREE.Vector3();
  for (const [upper, child] of PAIRS) {
    const iu = find(upper);
    const node = h.getNormalizedBoneNode(child);
    const offset = h.normalizedRestPose[child]?.position;
    if (iu < 0 || !node || !offset) continue;
    const cap = captured?.get(upper) ?? new THREE.Quaternion();
    const capInv = cap.clone().invert();
    const capChild = captured?.get(child) ?? new THREE.Quaternion();
    // the bone's own line (towards its child) in its own frame, and in its parent's in the captured pose
    const axis = new THREE.Vector3().fromArray(offset).normalize();
    const a0 = axis.clone().applyQuaternion(cap);
    const tu = tracks[iu];
    const times = tu.times;
    const U = Float32Array.from(tu.values);
    let il = find(child);
    const L = il >= 0 ? sample(tracks[il], times) : Float32Array.from({ length: times.length * 4 }, (_, i) => capChild.toArray()[i % 4]);
    for (let i = 0; i < times.length; i++) {
      q.fromArray(U, i * 4);
      // the motion since the captured pose, in the parent's frame: q = m * cap
      m.copy(q).multiply(capInv);
      a1.copy(a0).applyQuaternion(m);
      if (a0.dot(a1) < -0.99) continue; // the bone turned right round: the split is not defined, leave the key
      swing.setFromUnitVectors(a0, a1);
      // what the bone loses, in its own frame: (swing * cap)^-1 * q
      q.copy(swing).multiply(cap);
      twist.copy(q).invert().multiply(m.multiply(cap));
      q.toArray(U, i * 4);
      lower.fromArray(L, i * 4).premultiply(twist).normalize();
      // keep neighbouring keys on the same side of the sphere (the interpolation is a plain slerp)
      if (i > 0 && lower.x * L[i * 4 - 4] + lower.y * L[i * 4 - 3] + lower.z * L[i * 4 - 2] + lower.w * L[i * 4 - 1] < 0) lower.set(-lower.x, -lower.y, -lower.z, -lower.w);
      lower.toArray(L, i * 4);
      if (i > 0 && U[i * 4] * U[i * 4 - 4] + U[i * 4 + 1] * U[i * 4 - 3] + U[i * 4 + 2] * U[i * 4 - 2] + U[i * 4 + 3] * U[i * 4 - 1] < 0) for (let k = 0; k < 4; k++) U[i * 4 + k] = -U[i * 4 + k];
    }
    tracks[iu] = new THREE.QuaternionKeyframeTrack(tu.name, Array.from(times), Array.from(U));
    const lt = new THREE.QuaternionKeyframeTrack(`${node.name}.quaternion`, Array.from(times), Array.from(L));
    if (il >= 0) tracks[il] = lt;
    else (il = tracks.length), tracks.push(lt);
  }
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}
