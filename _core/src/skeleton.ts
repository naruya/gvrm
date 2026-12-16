// The humanoid as a node tree with three-vrm's normalized rig on it: a bone's raw local rotation = P^-1 N P rest, N the
// normalized bone's rotation (identity at rest) and P its parent's rest world rotation. VRMA clips drive the N.
import { compose, IDENTITY, invert, mul, qinv, qmul, qnorm, rotationOf, scaleOf, transformPoint, translationOf, type M4, type Q, type V3 } from './math.ts';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Node = { name?: string; parent: number; t: V3; r: Q; s: V3 };

export function readGlb(glb: Uint8Array): { json: Json; bin: Uint8Array } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('not a glb');
  const end = 20 + view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, end)));
  return { json, bin: end + 8 <= glb.length ? glb.subarray(end + 8, end + 8 + view.getUint32(end, true)) : new Uint8Array(0) };
}

/** a glTF's nodes; parents come before their children in `order` */
export function readNodes(json: Json): { nodes: Node[]; order: number[]; world: M4[] } {
  const nodes: Node[] = json.nodes.map((n: Json) => {
    const m = n.matrix && (n.matrix as number[]);
    return { name: n.name, parent: -1, t: n.translation ?? (m ? translationOf(m) : [0, 0, 0]), r: n.rotation ?? (m ? rotationOf(m) : IDENTITY), s: n.scale ?? (m ? scaleOf(m) : [1, 1, 1]) };
  });
  json.nodes.forEach((n: Json, i: number) => n.children?.forEach((c: number) => (nodes[c].parent = i)));
  const order: number[] = [], world: M4[] = [];
  const visit = (i: number) => {
    const n = nodes[i], local = compose(n.t, n.r, n.s);
    order.push(i);
    world[i] = n.parent < 0 ? local : mul(world[n.parent], local);
    json.nodes[i].children?.forEach(visit);
  };
  nodes.forEach((n, i) => n.parent < 0 && visit(i));
  return { nodes, order, world };
}

export class Skeleton {
  /** the humanoid hips' rest position */
  readonly hipsRest: V3;
  private readonly local: { t: V3; r: Q }[];
  private readonly parentRest: Q[] = [];
  private readonly hipsParentInverse: M4;
  private readonly rotations = new Map<string, Q>();
  private hips: V3 | null = null;

  /** `humanoid`: VRM 1.0 bone name -> node. `facesBack`: a VRM 0.x (its rest pose faces -Z; VRM 1.0's +Z) */
  constructor(readonly nodes: Node[], private readonly order: number[], readonly humanoid: Map<string, number>, readonly facesBack = false) {
    this.local = nodes.map((n) => ({ t: n.t, r: n.r }));
    const rest = this.worldMatrices();
    nodes.forEach((n, i) => (this.parentRest[i] = n.parent < 0 ? IDENTITY : rotationOf(rest[n.parent])));
    const hips = humanoid.get('hips');
    if (hips === undefined) throw new Error('gvrm: no hips');
    this.hipsRest = translationOf(rest[hips]);
    this.hipsParentInverse = nodes[hips].parent < 0 ? compose() : invert(rest[nodes[hips].parent]);
  }

  setNormalizedRotation(bone: string, q: Q) { this.rotations.set(bone, q); }
  setNormalizedHipsPosition(p: V3 | null) { this.hips = p; }
  resetNormalizedPose() { this.rotations.clear(); this.hips = null; }

  /** the normalized pose onto the nodes */
  apply() {
    for (const [bone, i] of this.humanoid) {
      const P = this.parentRest[i];
      this.local[i].r = qmul(qmul(qmul(qinv(P), this.rotations.get(bone) ?? IDENTITY), P), this.nodes[i].r);
    }
    this.local[this.humanoid.get('hips')!].t = transformPoint(this.hipsParentInverse, this.hips ?? this.hipsRest);
  }

  worldMatrices(): M4[] {
    const world: M4[] = [];
    for (const i of this.order) {
      const n = this.nodes[i], local = compose(this.local[i].t, this.local[i].r, n.s);
      world[i] = n.parent < 0 ? local : mul(world[n.parent], local);
    }
    return world;
  }
}
