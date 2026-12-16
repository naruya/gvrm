// Mixamo FBX -> VRM retarget for bodies of any proportions (worked out against Mixamo's own
// per-character exports):
//   spine, head, shoulders, feet, toes : the source's rotation away from its T-pose, as is
//   arms, hands, fingers, thighs, shins: the same, after lining the bone up with the source's
//                                        T-pose direction
//   feet : each ankle goes where the source's is, times the hips-height ratio, plus the difference
//          in ankle height, so soles that are on the source's floor are on ours
//   hips : where both legs are as stretched as the source's, given the target's own leg lengths
//   then thighs and shins are re-solved (two-bone IK) to reach the feet.
// On top (opts.floor): hands, toes and the head are kept out of the floor; where the source's hand
// is on the floor, ours is put at the same scaled height (the body moves up or down by what the hands
// need, the legs are re-solved to keep the feet, each arm re-solved for what is left).
// One pass over the frames, no iteration: a few milliseconds per clip.
import * as THREE from 'three';
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm';

export type Rig = {
  names: string[];
  bones: THREE.Object3D[];
  parent: number[];
  /** offset from the parent joint, in the rig's space */
  off: THREE.Vector3[];
  /** local rotation at rest */
  restQ: THREE.Quaternion[];
  ix: Map<string, number>;
  /** T-pose world orientation and position */
  G0: THREE.Quaternion[];
  P0: THREE.Vector3[];
  /** first child, = the direction a bone points in */
  kid: number[];
  /** hips height above the floor */
  hipY: number;
  /** points of the soles (from the mesh), per foot / toes joint, in that joint's own frame */
  sole?: Map<number, THREE.Vector3[]>;
  /** a rig built in a space of its own: the hips' parent there (rotation q, offset t, scale k) */
  frame?: { q: THREE.Quaternion; qInv: THREE.Quaternion; t: THREE.Vector3; k: number };
};

export type SourceMotion = { rig: Rig; times: Float32Array; F: number; J: number; D: Float32Array; P: Float32Array; duration: number };

const LEGS = [
  ['LeftUpLeg', 'LeftLeg', 'LeftFoot'],
  ['RightUpLeg', 'RightLeg', 'RightFoot'],
] as const;
const ARMS = [
  ['LeftArm', 'LeftForeArm', 'LeftHand'],
  ['RightArm', 'RightForeArm', 'RightHand'],
] as const;
const HEAD = ['Head', 'HeadTop_End'];
const smooth = (x: number, a: number, b: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};
const short = (n: string) => n.replace(/^mixamorig\d*:?/, '');

function emptyRig(): Rig {
  return { names: [], bones: [], parent: [], off: [], restQ: [], ix: new Map(), G0: [], P0: [], kid: [], hipY: 0 };
}
function linkKids(rig: Rig) {
  rig.kid = rig.names.map(() => -1);
  rig.parent.forEach((p, j) => {
    if (p >= 0 && rig.kid[p] < 0) rig.kid[p] = j;
  });
}

/**
 * The skeleton of a loaded Mixamo FBX, parents first, with the T-pose it was exported in. FBXLoader
 * folds any PreRotation into the bones' quaternions, so the rest quaternions are the T-pose
 * whichever way the file stores its joint orientations. FBXLoader nests a same-named copy inside a
 * bone that several meshes share; the outer one, visited first, is the real joint.
 */
export function rigOfFbx(root: THREE.Object3D): Rig {
  const rig = emptyRig();
  const byObj = new Map<THREE.Object3D, number>();
  root.traverse((o) => {
    if (!(o as THREE.Bone).isBone) return;
    const name = short(o.name);
    if (rig.ix.has(name)) return;
    const j = rig.names.length;
    rig.ix.set(name, j);
    byObj.set(o, j);
    rig.names.push(name);
    rig.bones.push(o);
    const p = o.parent && byObj.has(o.parent) ? byObj.get(o.parent)! : -1;
    rig.parent.push(p);
    rig.off.push(o.position.clone());
    rig.restQ.push(o.quaternion.clone());
    rig.G0.push(p < 0 ? o.quaternion.clone() : rig.G0[p].clone().multiply(o.quaternion));
    rig.P0.push(p < 0 ? new THREE.Vector3() : o.position.clone().applyQuaternion(rig.G0[p]).add(rig.P0[p]));
  });
  linkKids(rig);
  rig.hipY = rig.off[0].y;
  return rig;
}

/** Mixamo joint -> VRM humanoid bone (three-vrm's names; VRM 0.x thumbs are mapped onto these too) */
export const MIXAMO_VRM: Record<string, VRMHumanBoneName> = {
  Hips: 'hips', Spine: 'spine', Spine1: 'chest', Spine2: 'upperChest', Neck: 'neck', Head: 'head',
  LeftShoulder: 'leftShoulder', LeftArm: 'leftUpperArm', LeftForeArm: 'leftLowerArm', LeftHand: 'leftHand',
  RightShoulder: 'rightShoulder', RightArm: 'rightUpperArm', RightForeArm: 'rightLowerArm', RightHand: 'rightHand',
  LeftUpLeg: 'leftUpperLeg', LeftLeg: 'leftLowerLeg', LeftFoot: 'leftFoot', LeftToeBase: 'leftToes',
  RightUpLeg: 'rightUpperLeg', RightLeg: 'rightLowerLeg', RightFoot: 'rightFoot', RightToeBase: 'rightToes',
};
for (const side of ['Left', 'Right']) {
  const s = side.toLowerCase();
  for (const [m, v] of [['Thumb', 'Thumb'], ['Index', 'Index'], ['Middle', 'Middle'], ['Ring', 'Ring'], ['Pinky', 'Little']]) {
    const parts = m === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal'];
    parts.forEach((p, i) => {
      MIXAMO_VRM[`${side}Hand${m}${i + 1}`] = `${s}${v}${p}` as VRMHumanBoneName;
    });
  }
}

/**
 * The skeleton of a VRM from three-vrm's normalized humanoid (T-pose, no local rotations), in the VRM's own space
 * (vrm.scene's scale and placement left out: the clip drives nodes inside it), turned to face +Z like the source (VRM 0.x
 * faces -Z) with its floor at y = `floorY`. `soles`: per foot / toes joint the points that can touch the floor, in the
 * joint's own frame (default: from the joints).
 */
export function rigOfVrm(vrm: VRM, floorY = 0, soles: (rig: Rig, space: THREE.Matrix4) => Map<number, THREE.Vector3[]> = jointSoles): Rig {
  const rig = emptyRig();
  const h = vrm.humanoid;
  const hips = h.getNormalizedBoneNode('hips')!;
  vrm.scene.updateMatrixWorld(true);
  // space <- VRM local <- the hips' parent
  const face = new THREE.Matrix4().makeRotationY(vrm.meta?.metaVersion === '0' ? Math.PI : 0);
  const space = new THREE.Matrix4().makeTranslation(0, -floorY, 0).multiply(face).multiply(vrm.scene.matrixWorld.clone().invert());
  const rel = space.clone().multiply(hips.parent!.matrixWorld);
  const t = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const sc = new THREE.Vector3();
  rel.decompose(t, q, sc);
  rig.frame = { q: q.clone(), qInv: q.clone().invert(), t: t.clone(), k: sc.x };
  const byNode = new Map<THREE.Object3D, number>();
  // Mixamo's order already is parent-first
  for (const [name, bone] of Object.entries(MIXAMO_VRM)) {
    const node = h.getNormalizedBoneNode(bone);
    if (!node) continue;
    let p = node.parent;
    while (p && !byNode.has(p)) p = p.parent;
    const pj = p ? byNode.get(p)! : -1;
    if (pj < 0 && name !== 'Hips') continue;
    const j = rig.names.length;
    byNode.set(node, j);
    rig.ix.set(name, j);
    rig.names.push(name);
    rig.bones.push(node);
    rig.parent.push(pj);
    rig.restQ.push(pj < 0 ? rig.frame.q.clone() : new THREE.Quaternion());
    const rest = h.normalizedRestPose[bone]?.position;
    const local = rest ? new THREE.Vector3().fromArray(rest) : node.position.clone();
    rig.off.push(pj >= 0 ? local.multiplyScalar(rig.frame.k) : new THREE.Vector3());
    rig.G0.push(rig.frame.q.clone());
    rig.P0.push(pj < 0 ? new THREE.Vector3() : rig.off[j].clone().applyQuaternion(rig.frame.q).add(rig.P0[pj]));
  }
  const rest = h.normalizedRestPose.hips?.position;
  const hp = (rest ? new THREE.Vector3().fromArray(rest) : hips.position.clone()).applyMatrix4(rel);
  rig.hipY = hp.y;
  rig.off[0] = hp;
  linkKids(rig);
  rig.sole = soles(rig, space);
  return rig;
}

/** the floor under the ankle and a quarter of the foot behind it, under the ball and the toes' length past it */
export function jointSoles(rig: Rig): Map<number, THREE.Vector3[]> {
  const at = (j: number) => rig.P0[j].clone().add(rig.off[0]); // joint in the space, T-pose
  const toJoint = (p: THREE.Vector3, j: number) => p.sub(at(j)).applyQuaternion(rig.G0[j].clone().invert());
  const sole = new Map<number, THREE.Vector3[]>();
  for (const [foot, toe] of [['LeftFoot', 'LeftToeBase'], ['RightFoot', 'RightToeBase']]) {
    const f = rig.ix.get(foot);
    const t = rig.ix.get(toe);
    if (f === undefined) continue;
    const ankle = at(f);
    const ball = t !== undefined ? at(t) : null;
    const len = ball ? Math.hypot(ball.x - ankle.x, ball.z - ankle.z) : 0.1;
    sole.set(f, [toJoint(new THREE.Vector3(ankle.x, 0, ankle.z - 0.25 * len), f)]);
    if (ball && t !== undefined) sole.set(t, [toJoint(new THREE.Vector3(ball.x, 0, ball.z), t), toJoint(new THREE.Vector3(ball.x, 0, ball.z + 0.4 * len), t)]);
  }
  return sole;
}

/** The source motion in its own world space, per frame and joint: rotation away from the T-pose (D) and position (P). */
export function sampleSource(srcRoot: THREE.Object3D, clip: THREE.AnimationClip): SourceMotion {
  const rig = rigOfFbx(srcRoot);
  const J = rig.names.length;
  const tracks = new Map<string, THREE.KeyframeTrack>();
  let times: Float32Array | null = null;
  let hipsTrack: THREE.KeyframeTrack | null = null;
  for (const t of clip.tracks) {
    const dot = t.name.lastIndexOf('.');
    const name = short(t.name.slice(0, dot));
    const prop = t.name.slice(dot + 1);
    if (prop === 'quaternion') {
      tracks.set(name, t);
      if (!times || t.times.length > times.length) times = t.times as Float32Array;
    } else if (prop === 'position' && name === 'Hips') hipsTrack = t;
  }
  if (!times) times = (hipsTrack?.times as Float32Array) ?? new Float32Array([0]);
  const F = times.length;
  const D = new Float32Array(F * J * 4);
  const P = new Float32Array(F * J * 3);
  // (createInterpolant is public in three, missing from its typings)
  const interpolant = (t?: THREE.KeyframeTrack | null) => (t ? (t as unknown as { createInterpolant(): THREE.Interpolant }).createInterpolant() : null);
  const interp = rig.names.map((n) => interpolant(tracks.get(n)));
  const hipsI = interpolant(hipsTrack);
  const G = rig.names.map(() => new THREE.Quaternion());
  const pos = rig.names.map(() => new THREE.Vector3());
  const q = new THREE.Quaternion();
  const inv0 = rig.G0.map((g) => g.clone().invert());
  for (let f = 0; f < F; f++) {
    const t = times[f];
    for (let j = 0; j < J; j++) {
      if (interp[j]) q.fromArray(interp[j]!.evaluate(t) as unknown as number[]);
      else q.copy(rig.restQ[j]);
      const p = rig.parent[j];
      if (p < 0) {
        G[j].copy(q);
        if (hipsI) pos[j].fromArray(hipsI.evaluate(t) as unknown as number[]);
        else pos[j].copy(rig.off[j]);
      } else {
        G[j].multiplyQuaternions(G[p], q);
        pos[j].copy(rig.off[j]).applyQuaternion(G[p]).add(pos[p]);
      }
      q.multiplyQuaternions(G[j], inv0[j]).toArray(D, (f * J + j) * 4);
      pos[j].toArray(P, (f * J + j) * 3);
    }
  }
  return { rig, times, F, J, D, P, duration: clip.duration };
}

const aligned = (n: string) => !/Shoulder|Foot|Toe/.test(n) && /^(Left|Right)/.test(n) && (/(Arm|ForeArm|UpLeg|Leg)$/.test(n) || /Hand/.test(n));

type Leg = {
  up: number; knee: number; foot: number; sUp: number; sFoot: number; v: THREE.Vector3; wide: THREE.Vector3; unrest: THREE.Quaternion; l1: number; l2: number; toe: number; toeEnd: number; sToe: number;
  /** points of the sole in the foot's and the toes' own frames, and how high the T-pose sole is */
  soleFoot: THREE.Vector3[]; soleToe: THREE.Vector3[]; soleY: number;
};
type Arm = { arm: number; fore: number; hand: number; sHand: number; l1: number; l2: number; tips: number[] };
export type Binding = { map: number[]; KG: THREE.Quaternion[]; s: number; r: number; legs: Leg[]; arms: Arm[]; head: number[] };

/** What depends on the pair of skeletons only: how each target joint follows the source. */
export function bind(src: Rig, tgt: Rig): Binding {
  const a = new THREE.Vector3();
  const c = new THREE.Vector3();
  const map: number[] = [];
  const KG: THREE.Quaternion[] = [];
  tgt.names.forEach((name, j) => {
    const i = src.ix.get(name) ?? -1;
    map.push(i);
    const K = new THREE.Quaternion();
    if (i >= 0 && aligned(name)) {
      // a hand points along its middle finger, any other bone at its first child
      const kid = /Hand$/.test(name) ? name + 'Middle1' : src.kid[i] >= 0 ? src.names[src.kid[i]] : null;
      if (kid && tgt.ix.has(kid) && src.ix.has(kid)) {
        a.subVectors(tgt.P0[tgt.ix.get(kid)!], tgt.P0[j]).normalize();
        c.subVectors(src.P0[src.ix.get(kid)!], src.P0[i]).normalize();
        K.setFromUnitVectors(a, c);
      }
    }
    KG.push(K.multiply(tgt.G0[j]));
  });
  const len = (r: Rig, n: string) => r.off[r.ix.get(n)!].length();
  const opt = (r: Rig, n: string) => r.ix.get(n) ?? -1;
  const s = tgt.hipY / src.hipY;
  const r = (len(tgt, 'LeftLeg') + len(tgt, 'LeftFoot')) / (len(src, 'LeftLeg') + len(src, 'LeftFoot'));
  const legs = LEGS.map(([up, knee, foot]) => {
    const side = foot.replace('Foot', '');
    const iFoot = tgt.ix.get(foot)!;
    const iToe = opt(tgt, side + 'ToeBase');
    const soleFoot = tgt.sole?.get(iFoot) ?? [];
    const soleToe = (iToe >= 0 && tgt.sole?.get(iToe)) || [];
    // the T-pose sole's height above the floor (the T-pose and the converted pose may stand a little
    // differently), from the points' heights as they hang off the joints
    const ys = [...soleFoot.map((p) => tgt.P0[iFoot].y + p.clone().applyQuaternion(tgt.G0[iFoot]).y), ...soleToe.map((p) => tgt.P0[iToe].y + p.clone().applyQuaternion(tgt.G0[iToe]).y)];
    const soleY = ys.length ? tgt.hipY + Math.min(...ys) : 0;
    return {
      soleFoot,
      soleToe,
      soleY,
      up: tgt.ix.get(up)!,
      knee: tgt.ix.get(knee)!,
      foot: iFoot,
      sUp: src.ix.get(up)!,
      sFoot: src.ix.get(foot)!,
      // ankle height above the sole, ours less the source's scaled one
      v: new THREE.Vector3(0, tgt.hipY + tgt.P0[iFoot].y - soleY - s * (src.hipY + src.P0[src.ix.get(foot)!].y), 0),
      // the stance, across: our T-pose ankle's sideways offset less the source's scaled one, carried with the source hips' turn
      wide: new THREE.Vector3(tgt.P0[iFoot].x - s * src.P0[src.ix.get(foot)!].x, 0, 0),
      unrest: tgt.G0[tgt.ix.get(up)!].clone().invert(), // thigh's T-pose orientation, undone
      l1: len(tgt, knee),
      l2: len(tgt, foot),
      toe: iToe,
      toeEnd: opt(tgt, side + 'Toe_End'),
      sToe: opt(src, side + 'ToeBase'),
    };
  });
  const arms = ARMS.filter((arm) => arm.every((n) => tgt.ix.has(n) && src.ix.has(n))).map(([arm, fore, hand]) => {
    const h = tgt.ix.get(hand)!;
    return {
      arm: tgt.ix.get(arm)!,
      fore: tgt.ix.get(fore)!,
      hand: h,
      sHand: src.ix.get(hand)!,
      l1: len(tgt, fore),
      l2: len(tgt, hand),
      // every finger joint of this hand
      tips: tgt.names
        .map((_, j) => j)
        .filter((j) => {
          for (let p = tgt.parent[j]; p >= 0; p = tgt.parent[p]) if (p === h) return true;
          return false;
        }),
    };
  });
  const head = HEAD.filter((n) => tgt.ix.has(n)).map((n) => tgt.ix.get(n)!);
  return { map, KG, s, r, legs, arms, head };
}

// two-bone IK: turn joints `up` and `mid` (world rotations in W) so the chain a0 -> k0 -> f0 ends at
// `goal`, bending the way it already bends. "The way it already bends" is the middle joint's offset
// from the line to the goal, which is noise when the chain points almost straight at the goal; if
// the goal is also nearer than the chain is long, the joint then pops from side to side between
// frames. `pref` (a world direction, e.g. where the knee faces) takes over as that offset vanishes.
const _n = new THREE.Vector3();
const _bend = new THREE.Vector3();
const _k1 = new THREE.Vector3();
const _f1 = new THREE.Vector3();
const _d1 = new THREE.Vector3();
const _d2 = new THREE.Vector3();
const _arc = new THREE.Quaternion();
const _p = new THREE.Vector3();
function solve2(W: THREE.Quaternion[], up: number, mid: number, a0: THREE.Vector3, k0: THREE.Vector3, f0: THREE.Vector3, goal: THREE.Vector3, l1: number, l2: number, pref?: THREE.Vector3) {
  _n.subVectors(goal, a0);
  const d = Math.min(Math.max(_n.length(), 1e-6), (l1 + l2) * 0.9999);
  _n.normalize();
  _bend.subVectors(k0, a0);
  _bend.addScaledVector(_n, -_bend.dot(_n));
  if (pref) {
    const w = smooth(_bend.length() / l1, 0.03, 0.2); // sine of the angle off the line: 2 to 12 degrees
    _p.copy(pref).addScaledVector(_n, -pref.dot(_n)).normalize();
    _bend.normalize().multiplyScalar(w).addScaledVector(_p, 1 - w);
  }
  if (_bend.lengthSq() < 1e-8) {
    _bend.subVectors(a0, f0);
    _bend.addScaledVector(_n, -_bend.dot(_n));
  }
  _bend.normalize();
  const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(l1 * l1 - x * x, 0));
  _k1.copy(a0).addScaledVector(_n, x).addScaledVector(_bend, h);
  _f1.copy(a0).addScaledVector(_n, d);
  _d1.subVectors(k0, a0).normalize();
  _d2.subVectors(_k1, a0).normalize();
  W[up].premultiply(_arc.setFromUnitVectors(_d1, _d2));
  _d1.subVectors(f0, k0).normalize();
  _d2.subVectors(_f1, _k1).normalize();
  W[mid].premultiply(_arc.setFromUnitVectors(_d1, _d2));
}

// heights are in the source's units, Mixamo's centimetres: a wrist under NEAR is on the floor, over FAR is not
const HAND_NEAR = 14;
const HAND_FAR = 40;
const TOE_NEAR = 8;
const TOE_FAR = 22;
const FOOT_NEAR = 16; // the source's ankle height: under NEAR the foot is planted
const FOOT_FAR = 45;
const LIFT_BLUR = 6; // frames either side over which the whole-body lift is smoothed (0.2 s)

/** -> per target joint its local rotations (null where the source has no such joint), and the hips' positions */
export function retarget(S: SourceMotion, tgt: Rig, b: Binding, opts: { floor?: boolean } = {}): { quat: (Float32Array | null)[]; hips: Float32Array } {
  const floor = !!opts.floor;
  const { F, J, D, P } = S;
  const N = tgt.names.length;
  const quat = tgt.names.map((_, j) => (b.map[j] >= 0 ? new Float32Array(F * 4) : null));
  const hips = new Float32Array(F * 3);
  const W = tgt.names.map(() => new THREE.Quaternion());
  const prev = tgt.names.map(() => new THREE.Quaternion());
  const Dq = new THREE.Quaternion();
  const q = new THREE.Quaternion();
  const V = () => new THREE.Vector3();
  const H = V(), t = V(), sp = V(), su = V(), a0 = V(), k0 = V(), f0 = V(), est = V();
  const tgtFoot = [V(), V()];
  const pos = tgt.names.map(V);
  const handW = [0, 0];
  const handY = [0, 0];
  const srcP = (f: number, i: number, out: THREE.Vector3) => out.fromArray(P, (f * J + i) * 3);
  const srcD = (f: number, i: number) => Dq.fromArray(D, (f * J + i) * 4);
  // steps 1-3 for frame f: joint orientations (W), foot targets, hips (H); with `joints`, also where
  // every joint then is (legs not re-solved yet; arms and head don't depend on them)
  const pose = (f: number, joints: boolean) => {
    // 1. every joint's world orientation: the source's rotation away from its T-pose, re-based
    for (let j = 0; j < N; j++) {
      const i = b.map[j];
      if (i >= 0) W[j].multiplyQuaternions(srcD(f, i), b.KG[j]);
      else if (tgt.parent[j] >= 0) W[j].multiplyQuaternions(W[tgt.parent[j]], tgt.restQ[j]);
      else W[j].copy(tgt.restQ[j]);
    }
    // 2. foot targets
    b.legs.forEach((L, k) => {
      srcP(f, L.sFoot, tgtFoot[k]).multiplyScalar(b.s).add(t.copy(L.v).applyQuaternion(srcD(f, L.sFoot)));
      if (b.map[0] >= 0) tgtFoot[k].add(t.copy(L.wide).applyQuaternion(srcD(f, b.map[0])));
    });
    // 3. hips: where both legs are as stretched as the source's
    est.set(0, 0, 0);
    b.legs.forEach((L, k) => {
      srcP(f, L.sFoot, sp);
      srcP(f, L.sUp, su);
      est.add(tgtFoot[k]).addScaledVector(sp.sub(su), -b.r).sub(t.copy(tgt.off[L.up]).applyQuaternion(W[0]));
    });
    H.copy(est).multiplyScalar(0.5);
    if (joints)
      for (let j = 0; j < N; j++) {
        const p = tgt.parent[j];
        if (p < 0) pos[j].copy(H);
        else pos[j].copy(tgt.off[j]).applyQuaternion(W[p]).add(pos[p]);
      }
  };
  // Floor, first pass: how much the whole body has to move up or down in each frame for the hands
  // that are on the floor to be at the source's (scaled) height, smoothed over time so the body
  // does not jerk as a hand comes down; and how much it must at least rise for the head.
  let lift: Float32Array | null = null;
  if (floor) {
    const raw = new Float32Array(F);
    lift = new Float32Array(F);
    const headUp = new Float32Array(F);
    for (let f = 0; f < F; f++) {
      pose(f, true);
      let sw = 0, swd = 0, wmax = 0;
      for (const A of b.arms) {
        const hs = P[(f * J + A.sHand) * 3 + 1];
        const w = 1 - smooth(hs, HAND_NEAR, HAND_FAR);
        sw += w;
        swd += w * (b.s * hs - pos[A.hand].y);
        wmax = Math.max(wmax, w);
      }
      raw[f] = sw > 1e-6 ? (wmax * swd) / sw : 0;
      headUp[f] = -1e9; // the least lift that keeps the head above the floor (may be negative)
      for (const j of b.head) headUp[f] = Math.max(headUp[f], -pos[j].y);
    }
    for (let pass = 0; pass < 2; pass++) {
      // two box blurs = a triangular window
      const from = pass ? lift : raw;
      const to = pass ? raw : lift;
      for (let f = 0; f < F; f++) {
        let a = 0, c = 0;
        for (let g = Math.max(0, f - LIFT_BLUR); g <= Math.min(F - 1, f + LIFT_BLUR); g++) {
          a += from[g];
          c++;
        }
        to[f] = a / c;
      }
    }
    // (the second blur's result is in `raw`) the head never goes under the floor; ease into that too
    for (let f = 1; f < F; f++) headUp[f] = Math.max(headUp[f], headUp[f - 1] - 1.5 * b.s);
    for (let f = F - 2; f >= 0; f--) headUp[f] = Math.max(headUp[f], headUp[f + 1] - 1.5 * b.s);
    for (let f = 0; f < F; f++) lift[f] = Math.max(raw[f], headUp[f]);
  }
  for (let f = 0; f < F; f++) {
    pose(f, floor);
    if (lift) {
      // 3b. move the whole body; note what each hand still needs
      H.y += lift[f];
      for (let j = 0; j < N; j++) pos[j].y += lift[f];
      // a foot on the floor stays there; one in the air goes with the body (held back, its leg would
      // be pulled straight and lock)
      b.legs.forEach((L, k) => {
        tgtFoot[k].y += lift![f] * smooth(P[(f * J + L.sFoot) * 3 + 1], FOOT_NEAR, FOOT_FAR);
      });
      b.arms.forEach((A, k) => {
        const hs = P[(f * J + A.sHand) * 3 + 1];
        handW[k] = 1 - smooth(hs, HAND_NEAR, HAND_FAR);
        handY[k] = b.s * hs;
      });
      // toes: raise the ankle by what the toes are short of the source's (scaled) height near the floor
      b.legs.forEach((L, k) => {
        if (L.toe < 0 || L.sToe < 0) return;
        t.copy(tgt.off[L.toe]).applyQuaternion(W[L.foot]).add(tgtFoot[k]); // toe base, with the ankle on target
        const hs = P[(f * J + L.sToe) * 3 + 1];
        let need = Math.max(b.s * hs - t.y, 0) * (1 - smooth(hs, TOE_NEAR, TOE_FAR));
        need = Math.max(need, -t.y);
        if (L.toeEnd >= 0) {
          sp.copy(tgt.off[L.toeEnd]).applyQuaternion(W[L.toe]).add(t);
          need = Math.max(need, -sp.y);
        }
        if (need > 0) tgtFoot[k].y += need;
        if (tgtFoot[k].y < 0) tgtFoot[k].y = 0;
      });
      // and no part of the sole under the floor
      b.legs.forEach((L, k) => {
        let need = 0;
        for (const p of L.soleFoot) need = Math.max(need, -sp.copy(p).applyQuaternion(W[L.foot]).add(tgtFoot[k]).y);
        if (L.toe >= 0) {
          t.copy(tgt.off[L.toe]).applyQuaternion(W[L.foot]).add(tgtFoot[k]);
          for (const p of L.soleToe) need = Math.max(need, -sp.copy(p).applyQuaternion(W[L.toe]).add(t).y);
        }
        tgtFoot[k].y += need;
      });
    }
    // 4. legs: two-bone IK to the foot target, bending the way the copied pose bends
    b.legs.forEach((L, k) => {
      a0.copy(tgt.off[L.up]).applyQuaternion(W[0]).add(H);
      k0.copy(tgt.off[L.knee]).applyQuaternion(W[L.up]).add(a0);
      f0.copy(tgt.off[L.foot]).applyQuaternion(W[L.knee]).add(k0);
      // a knee faces the way the front of its thigh does (+Z in the T-pose)
      t.set(0, 0, 1).applyQuaternion(L.unrest).applyQuaternion(W[L.up]);
      solve2(W, L.up, L.knee, a0, k0, f0, tgtFoot[k], L.l1, L.l2, t);
    });
    // 4b. arms: put each hand that is on the floor at its height (and any hand under it, on it)
    if (lift)
      b.arms.forEach((A, k) => {
        // fingers keep their world orientation, so they sit at a fixed offset from the wrist
        let low = 0;
        for (const j of A.tips) low = Math.min(low, pos[j].y - pos[A.hand].y);
        const y = pos[A.hand].y;
        const want = Math.max(y + handW[k] * (handY[k] - y), -low);
        if (Math.abs(want - y) < 1e-3) return;
        t.copy(pos[A.hand]);
        t.y = want;
        solve2(W, A.arm, A.fore, pos[A.arm], pos[A.fore], pos[A.hand], t, A.l1, A.l2);
      });
    // 5. back to local rotations, the root's in its parent's coordinates
    for (let j = 0; j < N; j++) {
      if (!quat[j]) continue;
      const p = tgt.parent[j];
      if (p < 0) {
        q.copy(W[j]);
        if (tgt.frame) q.premultiply(tgt.frame.qInv);
      } else q.copy(W[p]).invert().multiply(W[j]);
      if (f > 0 && q.dot(prev[j]) < 0) q.set(-q.x, -q.y, -q.z, -q.w); // keep keys on one side
      prev[j].copy(q);
      q.toArray(quat[j]!, f * 4);
    }
    if (tgt.frame) H.sub(tgt.frame.t).applyQuaternion(tgt.frame.qInv).divideScalar(tgt.frame.k);
    H.toArray(hips, f * 3);
  }
  return { quat, hips };
}

export function toClip(name: string, S: SourceMotion, tgt: Rig, out: { quat: (Float32Array | null)[]; hips: Float32Array }): THREE.AnimationClip {
  const tracks: THREE.KeyframeTrack[] = [new THREE.VectorKeyframeTrack(tgt.bones[0].name + '.position', S.times, out.hips)];
  out.quat.forEach((v, j) => {
    if (v) tracks.push(new THREE.QuaternionKeyframeTrack(tgt.bones[j].name + '.quaternion', S.times, v));
  });
  return new THREE.AnimationClip(name, S.duration, tracks);
}
