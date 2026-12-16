import { readMixamo } from './fbx.ts';
import { compose, IDENTITY, qinv, qmul, qnorm, rotationOf, transformPoint, type M4, type Q, type V3 } from './math.ts';
import { readGlb, readNodes, type Skeleton } from './skeleton.ts';

export type Track = { times: Float32Array; values: Float32Array };

/** A motion for a skeleton: a .vrma (VRMC_vrm_animation 1.0), or a Mixamo .fbx. Applied as three-vrm-animation does. */
export class MotionClip {
  readonly duration: number = 0;
  private readonly rotations: { bone: string; track: Track; parent: Q; inverse: Q }[] = [];
  private hips: { track: Track; parent: M4; height: number } | null = null;

  static async load(url: string) { return new MotionClip(new Uint8Array(await (await fetch(url)).arrayBuffer())); }

  constructor(bytes: Uint8Array) {
    if (bytes[0] !== 0x67) { // not "glTF"
      const { rotations, hips } = readMixamo(bytes);
      this.rotations = rotations; this.hips = hips && { ...hips, parent: compose() };
      this.duration = Math.max(1 / 30, ...rotations.map(({ track: { times } }) => times[times.length - 1]));
      return;
    }
    const { json, bin } = readGlb(bytes), { nodes, world } = readNodes(json);
    const bones = json.extensions.VRMC_vrm_animation.humanoid.humanBones as Record<string, { node: number }>;
    const boneOf = new Map(Object.entries(bones).map(([bone, b]) => [b.node, bone]));
    const read = (i: number) => {
      const a = json.accessors[i], v = json.bufferViews[a.bufferView], at = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
      return new Float32Array(bin.buffer.slice(at, at + a.count * 4 * ({ SCALAR: 1, VEC3: 3, VEC4: 4 } as Record<string, number>)[a.type]) as ArrayBuffer);
    };
    const { channels, samplers } = json.animations[0];
    for (const { sampler, target } of channels) {
      const bone = boneOf.get(target.node);
      if (!bone) continue;
      const track = { times: read(samplers[sampler].input), values: read(samplers[sampler].output) }, p = nodes[target.node].parent;
      this.duration = Math.max(this.duration, track.times[track.times.length - 1]);
      if (target.path === 'rotation') this.rotations.push({ bone, track, parent: p < 0 ? IDENTITY : rotationOf(world[p]), inverse: qinv(rotationOf(world[target.node])) });
      else if (bone === 'hips') this.hips = { track, parent: p < 0 ? compose() : world[p], height: world[target.node][13] };
    }
  }

  /** set the skeleton's normalized pose to the clip at t seconds */
  apply(skeleton: Skeleton, t: number) {
    const f = skeleton.facesBack ? -1 : 1;
    for (const { bone, track, parent, inverse } of this.rotations) {
      const q = qmul(qmul(parent, sampleRotation(track, t)), inverse);
      skeleton.setNormalizedRotation(bone, [f * q[0], q[1], f * q[2], q[3]]);
    }
    if (!this.hips) return;
    const { track: { times, values: v }, parent, height } = this.hips, [a, b, w] = frameAt(times, t);
    const p = transformPoint(parent, [0, 1, 2].map((k) => v[a * 3 + k] * (1 - w) + v[b * 3 + k] * w) as V3), k = skeleton.hipsRest[1] / height;
    skeleton.setNormalizedHipsPosition([f * k * p[0], k * p[1], f * k * p[2]]);
  }
}

function frameAt(times: Float32Array, t: number): [number, number, number] {
  let lo = 0, hi = times.length - 1;
  if (t <= times[0]) return [0, 0, 0];
  if (t >= times[hi]) return [hi, hi, 0];
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (times[mid] <= t) lo = mid; else hi = mid; }
  return [lo, hi, (t - times[lo]) / (times[hi] - times[lo])];
}

function sampleRotation({ times, values }: Track, t: number): Q {
  const [a, b, w] = frameAt(times, t), p = values.subarray(a * 4, a * 4 + 4), q = values.subarray(b * 4, b * 4 + 4);
  const c = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3], angle = Math.acos(Math.min(1, Math.abs(c)));
  const s = Math.sin(angle), k = s > 1e-4 ? Math.sin((1 - w) * angle) / s : 1 - w, l = (c < 0 ? -1 : 1) * (s > 1e-4 ? Math.sin(w * angle) / s : w);
  return qnorm([p[0] * k + q[0] * l, p[1] * k + q[1] * l, p[2] * k + q[2] * l, p[3] * k + q[3] * l]);
}
