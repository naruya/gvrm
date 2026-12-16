// Reading a .gvrm (SPEC.md) and posing it: what every engine needs, and nothing of any engine.
import { compose, dot, fromRotationVector, invert, mul, normalize, qinv, qmul, qnorm, qrot, rotationOf, toRotationVector, transformPoint, translationOf, type M4, type Q, type Rigid, type V3 } from './math.ts';
import { readGlb, readNodes, Skeleton, type Node } from './skeleton.ts';
import { decodeSpz, type Splats } from './spz.ts';
import { readV2 } from './v2.ts';

/** a helper bone: it turns about `pivot`, riding on `parent`, by the summed swings of other joints (SPEC 7) */
export type Helper = { joint: number; parent: number; pivot: V3; terms: { source: number; twistAxis: V3; swingAxis?: V3; weight: number }[] };

export type GvrmFile = {
  skeleton: Skeleton;
  /** the skeleton's place in the avatar's frame (metres, +Y up, facing +Z, the floor between the feet at the origin) */
  root: M4;
  /** per joint of the skin: its node (-1: a helper) and the inverse of its bind matrix in the avatar's frame */
  joints: { name: string; node: number; inverseBind: M4 }[];
  helpers: Helper[];
  spz: Uint8Array;
  /** the stored splats' frame in the avatar's */
  place: Rigid;
  /** per splat four joints and four weights (bytes) */
  skinJoints: Uint8Array;
  skinWeights: Uint8Array;
};

const SPLAT = 'KHR_gaussian_splatting', SPZ = 'KHR_gaussian_splatting_compression_spz_2';

export function readGvrm(bytes: Uint8Array): GvrmFile {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readV2(bytes);
  const { json, bin } = readGlb(bytes), { nodes, order, world } = readNodes(json), avatar = json.extensions?.GVRM_avatar;
  if (!avatar?.specVersion?.startsWith('3.')) throw new Error(`gvrm: version ${avatar?.specVersion} is not supported`);
  const primitive = json.meshes[avatar.splatMesh].primitives[0];
  const view = (i: number, offset = 0) => { const v = json.bufferViews[i]; return bin.subarray((v.byteOffset ?? 0) + offset, (v.byteOffset ?? 0) + v.byteLength); };
  const accessor = (i: number) => view(json.accessors[i].bufferView, json.accessors[i].byteOffset);
  const blob = primitive.extensions[SPLAT].extensions?.[SPZ];
  if (!blob) throw new Error('gvrm: only SPZ-compressed splats are supported');

  const humanoid = new Map(Object.entries<{ node: number }>(json.extensions.VRMC_vrm.humanoid.humanBones).map(([bone, b]) => [bone, b.node]));
  const humanoidNode = new Map([...humanoid].map(([bone, node]) => [node, bone]));
  const skin = json.skins[0], matrices = accessor(skin.inverseBindMatrices).slice();
  const ibm = new Float32Array(matrices.buffer, 0, skin.joints.length * 16);
  const joints = (skin.joints as number[]).map((node, j) => ({ name: humanoidNode.get(node) ?? nodes[node].name ?? `${node}`, node: humanoidNode.has(node) ? node : -1, inverseBind: Array.from(ibm.subarray(j * 16, j * 16 + 16)) }));

  const helpers: Helper[] = [];
  (skin.joints as number[]).forEach((node, j) => {
    if (joints[j].node >= 0) return;
    const constraints = json.nodes[node].extensions?.GVRM_node_constraint?.constraints ?? [];
    helpers.push({
      joint: j, parent: skin.joints.indexOf(nodes[node].parent), pivot: translationOf(invert(joints[j].inverseBind)),
      terms: constraints.map((c: { source: number; twistAxis: V3; swingAxis?: V3; weight: number }) => ({ ...c, source: skin.joints.indexOf(c.source) })),
    });
  });

  // motions turn the hips in the avatar's upright frame: their rest rotation (how the person stood) goes to the root
  const hips = humanoid.get('hips')!, stand = rotationOf(world[hips]);
  nodes[hips] = { ...nodes[hips], parent: -1, t: qrot(qinv(stand), translationOf(world[hips])), r: [0, 0, 0, 1] };

  return {
    skeleton: new Skeleton(nodes, order, humanoid), root: compose([0, 0, 0], stand), joints, helpers, spz: view(blob.bufferView),
    // SPZ stores RUB, glTF is LUF: half a turn about Y
    place: { q: [0, 1, 0, 0], t: [0, 0, 0] },
    skinJoints: accessor(primitive.attributes.JOINTS_0), skinWeights: accessor(primitive.attributes.WEIGHTS_0),
  };
}

/** A loaded avatar: pose `skeleton` (its normalized rig, or a MotionClip), then update() */
export class GvrmRig {
  readonly skeleton: Skeleton;
  readonly splats: Splats;
  readonly place: Rigid;
  readonly file: GvrmFile;
  /** per joint, its motion since the bind pose in the avatar's frame */
  readonly motions: Rigid[];
  /** the same in the stored splats' frame as dual quaternions (real, dual: 8 floats a joint), for skinning */
  readonly dualQuaternions: Float32Array;

  constructor(bytes: Uint8Array) {
    this.file = readGvrm(bytes);
    this.skeleton = this.file.skeleton;
    this.splats = decodeSpz(this.file.spz);
    this.place = this.file.place;
    this.motions = this.file.joints.map(() => ({ q: [0, 0, 0, 1], t: [0, 0, 0] }));
    this.dualQuaternions = new Float32Array(this.motions.length * 8);
    this.update();
  }

  update() {
    const { skeleton, motions, place, file: { root, joints, helpers } } = this;
    skeleton.apply();
    const world = skeleton.worldMatrices();
    joints.forEach(({ node, inverseBind }, j) => {
      if (node < 0) return;
      const m = mul(mul(root, world[node]), inverseBind);
      motions[j] = { q: rotationOf(m), t: translationOf(m) };
    });
    for (const { joint, parent, pivot, terms } of helpers) {
      const p = motions[parent], turn: V3 = [0, 0, 0];
      for (const { source, twistAxis, swingAxis, weight } of terms) {
        const q = qmul(qinv(p.q), motions[source].q), d = normalize(twistAxis), along = dot([q[0], q[1], q[2]], d);
        const v = toRotationVector(qmul(q, qinv(qnorm([d[0] * along, d[1] * along, d[2] * along, q[3]]))));
        const a = swingAxis && normalize(swingAxis), k = a ? dot(v, a) * weight : weight;
        (a ?? v).forEach((x, i) => (turn[i] += x * k));
      }
      const q = qmul(p.q, fromRotationVector(turn)), held = qrot(p.q, pivot), moved = qrot(q, pivot);
      motions[joint] = { q, t: [held[0] + p.t[0] - moved[0], held[1] + p.t[1] - moved[1], held[2] + p.t[2] - moved[2]] };
    }
    const back = qinv(place.q);
    motions.forEach(({ q, t }, j) => {
      const r = qmul(qmul(back, q), place.q), m = qrot(q, place.t);
      const [x, y, z] = qrot(back, [m[0] + t[0] - place.t[0], m[1] + t[1] - place.t[1], m[2] + t[2] - place.t[2]]), d = qmul([x / 2, y / 2, z / 2, 0], r);
      this.dualQuaternions.set([...r, ...d], j * 8);
    });
  }

  /** the splats' centres by linear blending, `stride` floats a splat: near enough for a CPU sort */
  blendCentres(out: Float32Array, stride: number) {
    const { splats: { count, positions }, file: { skinJoints, skinWeights }, motions, place } = this;
    const P = compose(place.t, place.q), inverse = invert(P);
    const M = motions.map(({ q, t }) => mul(mul(inverse, compose(t, q)), P));
    for (let i = 0; i < count; i++) {
      const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      let a = 0, b = 0, c = 0;
      for (let k = i * 4; k < i * 4 + 4; k++) {
        const w = skinWeights[k] / 255;
        if (w === 0) continue;
        const m = M[skinJoints[k]];
        a += w * (m[0] * x + m[4] * y + m[8] * z + m[12]); b += w * (m[1] * x + m[5] * y + m[9] * z + m[13]); c += w * (m[2] * x + m[6] * y + m[10] * z + m[14]);
      }
      out[i * stride] = a; out[i * stride + 1] = b; out[i * stride + 2] = c;
    }
  }

  /** a humanoid bone's position in the avatar's frame, as of the last update() */
  bonePosition(bone: string): V3 {
    return transformPoint(mul(this.file.root, this.skeleton.worldMatrices()[this.skeleton.humanoid.get(bone)!]), [0, 0, 0]);
  }
}

export type { Node };
export { MotionClip } from './motion.ts';
