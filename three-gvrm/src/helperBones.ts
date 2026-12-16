// Helper bones (SPEC.md 6): bones outside the scene graph, whose world matrices are written here every frame.
import * as THREE from 'three';
import type { HelperBoneSpec, Vec3 } from './format.ts';

const A = new THREE.Matrix4(), B = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1), scale = new THREE.Vector3();
const parentT = new THREE.Vector3(), parentQ = new THREE.Quaternion(), t = new THREE.Vector3(), q = new THREE.Quaternion(), twist = new THREE.Quaternion(), turn = new THREE.Vector3(), v = new THREE.Vector3(), a = new THREE.Vector3();

/** q's swing about the direction `d`, the twist about `d` left out, as a rotation vector */
function swingVector(q: THREE.Quaternion, d: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
  const p = q.x * d.x + q.y * d.y + q.z * d.z;
  q.multiply(twist.set(d.x * p, d.y * p, d.z * p, q.w).normalize().invert());
  if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
  const s = Math.hypot(q.x, q.y, q.z);
  return out.set(q.x, q.y, q.z).multiplyScalar(s > 1e-9 ? (2 * Math.atan2(s, q.w)) / s : 0);
}

export class HelperBones {
  readonly bones: THREE.Bone[] = [];
  /** per helper its parent's slot and its terms, a slot being an index into the skeleton's bones followed by the helpers */
  readonly parents: number[];
  readonly terms: { source: number; swing: THREE.Vector3; axis: THREE.Vector3; share: number }[][];

  /** `skeleton`: the bones the skin refers to, in the bind pose; `slotOf`: a humanoid bone's index there, or -1 */
  constructor(readonly specs: HelperBoneSpec[], skeleton: THREE.Bone[], slotOf: (name: string) => number) {
    // a parent or a source may be an earlier helper
    const find = (name: string, before: number) => {
      const slot = slotOf(name), helper = specs.findIndex((s, i) => i < before && s.name === name);
      if (slot < 0 && helper < 0) throw new Error(`gvrm: helper bone ${specs[before].name}: no bone ${name}`);
      return slot >= 0 ? slot : skeleton.length + helper;
    };
    const unit = (x: Vec3) => new THREE.Vector3().fromArray(x).normalize();
    this.parents = specs.map((s, k) => find(s.parent, k));
    this.terms = specs.map((s, k) => {
      const { swing, axis } = s;
      if (!swing || !axis) return [];
      return [{ ...s, axis }, ...(s.more ?? []), s.second, s.third].flatMap((x) => (x ? [{ source: find(x.driver ?? s.driver, k), swing: unit(x.swing ?? swing), axis: unit(x.axis), share: x.share }] : []));
    });
    specs.forEach((s, k) => {
      const bone = new THREE.Bone(), parent = this.parents[k];
      bone.name = s.name;
      bone.matrixAutoUpdate = bone.matrixWorldAutoUpdate = false;
      bone.matrixWorld.copy((skeleton[parent] ?? this.bones[parent - skeleton.length]).matrixWorld);
      this.bones.push(bone);
    });
  }

  /** after the skeleton moved; `bones` and `restInv`: the skinning's, the skeleton's and then the helpers' */
  update(splatWorld: THREE.Matrix4, splatInv: THREE.Matrix4, bones: THREE.Bone[], restInv: THREE.Matrix4[]): void {
    this.specs.forEach((s, k) => {
      const parent = this.parents[k];
      A.multiplyMatrices(splatInv, bones[parent].matrixWorld).multiply(restInv[parent]).decompose(parentT, parentQ, scale);
      turn.set(0, 0, 0);
      for (const { source, swing, axis, share } of this.terms[k]) {
        B.multiplyMatrices(splatInv, bones[source].matrixWorld).multiply(restInv[source]).decompose(t, q, scale);
        turn.addScaledVector(axis, swingVector(q.premultiply(twist.copy(parentQ).invert()), swing, v).dot(axis) * share);
      }
      const angle = turn.length();
      q.setFromAxisAngle(angle > 1e-9 ? turn.divideScalar(angle) : turn.set(1, 0, 0), angle).premultiply(parentQ);
      // the joint stays where the parent carries it
      a.fromArray(s.joint);
      t.copy(a).applyMatrix4(A).sub(v.copy(a).applyQuaternion(q));
      this.bones[k].matrixWorld.multiplyMatrices(splatWorld, B.compose(t, q, one)).multiply(A.copy(restInv[parent]).invert());
    });
  }
}
