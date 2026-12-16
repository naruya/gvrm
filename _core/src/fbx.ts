// A Mixamo FBX (text or binary) as the tracks of a motion: its joints by Mixamo's names, its rest the T-pose it was exported in.
import { unzlibSync } from 'fflate';
import { IDENTITY, qinv, qmul, type Q } from './math.ts';
import type { Track } from './motion.ts';

type Value = number | string | number[];
type Node = { name: string; values: Value[]; children: Node[] };

const TICKS = 46186158000; // a second

function parseText(text: string): Node[] {
  const open: Node[] = [{ name: '', values: [], children: [] }];
  let last = open[0];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line[0] === ';') continue;
    const inside = open[open.length - 1];
    if (line[0] === '}') {
      open.pop();
      if (inside.children[0]?.name === 'a') inside.values = [inside.children[0].values as number[]]; // an array: "*3 { a: 1,2,3 }"
      continue;
    }
    const [, name, rest] = /^(\w+):(.*)$/.exec(line) ?? [null, '', line]; // without a name: more of the array above
    if (name) inside.children.push((last = { name, values: [], children: [] }));
    for (const [word, quoted] of rest.matchAll(/"([^"]*)"|[^\s,{]+/g)) last.values.push(quoted ?? (Number.isNaN(Number(word)) ? word : Number(word)));
    if (name && line.endsWith('{')) open.push(last);
  }
  return open[0].children;
}

function parseBinary(bytes: Uint8Array): Node[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), text = new TextDecoder();
  const wide = view.getUint32(23, true) >= 7500, long = (v: DataView, o: number) => Number(v.getBigInt64(o, true));
  let at = 27;
  const u32 = () => { at += 4; return view.getUint32(at - 4, true); }, size = () => { if (!wide) return u32(); at += 8; return long(view, at - 8); };
  const readers: Record<string, [number, (v: DataView, o: number) => number]> = {
    C: [1, (v, o) => v.getUint8(o)], B: [1, (v, o) => v.getUint8(o)], Y: [2, (v, o) => v.getInt16(o, true)], I: [4, (v, o) => v.getInt32(o, true)],
    F: [4, (v, o) => v.getFloat32(o, true)], D: [8, (v, o) => v.getFloat64(o, true)], L: [8, long],
  };
  const value = (): Value => {
    const type = String.fromCharCode(bytes[at++]), scalar = readers[type];
    if (scalar) { at += scalar[0]; return scalar[1](view, at - scalar[0]); }
    if (type === 'S' || type === 'R') { const n = u32(); at += n; return type === 'S' ? text.decode(bytes.subarray(at - n, at)) : ''; }
    const [width, read] = readers[type.toUpperCase()], n = u32(), packed = u32(), stored = u32(), raw = bytes.subarray(at, at + stored);
    at += stored;
    const data = packed ? unzlibSync(raw) : raw, v = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return Array.from({ length: n }, (_, i) => read(v, i * width));
  };
  const nodes = (end: number): Node[] => {
    const out: Node[] = [];
    while (at < end) {
      const stop = size(), count = size();
      size();
      const n = bytes[at++];
      if (!stop) break;
      at += n;
      const node: Node = { name: text.decode(bytes.subarray(at - n, at)), values: [], children: [] };
      for (let i = 0; i < count; i++) node.values.push(value());
      node.children = nodes(stop);
      at = stop;
      out.push(node);
    }
    return out;
  };
  return nodes(bytes.length);
}

/** FBX's Euler angles in degrees, about x, then y, then z */
function euler([x, y, z]: number[]): Q {
  const turn = (k: number, a: number): Q => { const q: Q = [0, 0, 0, Math.cos(a * Math.PI / 360)]; q[k] = Math.sin(a * Math.PI / 360); return q; };
  return qmul(turn(2, z), qmul(turn(1, y), turn(0, x)));
}

/** Mixamo's joint -> VRM's humanoid bone */
const BONES: Record<string, string> = { Hips: 'hips', Spine: 'spine', Spine1: 'chest', Spine2: 'upperChest', Neck: 'neck', Head: 'head' };
for (const [Side, side] of [['Left', 'left'], ['Right', 'right']]) {
  Object.assign(BONES, {
    [`${Side}Shoulder`]: `${side}Shoulder`, [`${Side}Arm`]: `${side}UpperArm`, [`${Side}ForeArm`]: `${side}LowerArm`, [`${Side}Hand`]: `${side}Hand`,
    [`${Side}UpLeg`]: `${side}UpperLeg`, [`${Side}Leg`]: `${side}LowerLeg`, [`${Side}Foot`]: `${side}Foot`, [`${Side}ToeBase`]: `${side}Toes`,
  });
  for (const [finger, name] of [['Thumb', 'Thumb'], ['Index', 'Index'], ['Middle', 'Middle'], ['Ring', 'Ring'], ['Pinky', 'Little']]) {
    (finger === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal']).forEach((part, i) => { BONES[`${Side}Hand${finger}${i + 1}`] = `${side}${name}${part}`; });
  }
}

export function readMixamo(bytes: Uint8Array) {
  const start = new TextDecoder().decode(bytes.subarray(0, 18));
  if (!/^; FBX|^Kaydara FBX/.test(start)) throw new Error('gvrm: neither a .vrma nor an .fbx');
  const top = start[0] === ';' ? parseText(new TextDecoder().decode(bytes)) : parseBinary(bytes), all = (name: string) => top.find((n) => n.name === name)?.children ?? [];
  const objects = new Map(all('Objects').map((n) => [n.values[0] as number, n])), links = all('Connections').map(({ values: [, from, to, what] }) => ({ from: from as number, to: to as number, what: what as string | undefined }));
  const of = (name: string) => [...objects].filter(([, n]) => n.name === name), child = (n: Node, name: string) => n.children.find((c) => c.name === name)!.values[0] as number[];
  const title = (n: Node) => (n.values[1] as string).split('\0')[0].replace(/^\w+::/, ''); // "name\0\1Class", in text "Class::name"
  const property = (n: Node, name: string) => n.children.find((c) => c.name === 'Properties70')?.children.find((p) => p.values[0] === name)?.values.slice(4) as number[] | undefined;

  const stacks = of('AnimationStack'), stack = (stacks.find(([, n]) => title(n) === 'mixamo.com') ?? stacks[0])?.[0];
  if (stack === undefined) throw new Error('gvrm: the .fbx has no animation');
  const layers = new Set(links.filter((l) => l.to === stack).map((l) => l.from)), moving = new Set(links.filter((l) => layers.has(l.to)).map((l) => l.from));

  const joints = new Map(of('Model').filter(([, n]) => n.values[2] === 'LimbNode').map(([id, n]) => [id, n]));
  const parents = new Map(links.filter((l) => !l.what && joints.has(l.from) && joints.has(l.to)).map((l) => [l.from, l.to]));
  const before = (id: number) => euler(property(joints.get(id)!, 'PreRotation') ?? [0, 0, 0]);
  const rest = (id: number | undefined): Q => (id === undefined ? IDENTITY : qmul(rest(parents.get(id)), qmul(before(id), euler(property(joints.get(id)!, 'Lcl Rotation') ?? [0, 0, 0]))));

  /** a joint's property over time: its three curves at the times of the longest */
  const curves = (id: number, what: string) => {
    const node = links.find((l) => l.to === id && l.what === what && moving.has(l.from))?.from;
    if (node === undefined) return null;
    const still = property(joints.get(id)!, what) ?? [0, 0, 0];
    const axes = ['d|X', 'd|Y', 'd|Z'].map((axis) => objects.get(links.find((l) => l.to === node && l.what === axis)?.from as number)).map((c) => c && { times: child(c, 'KeyTime').map((t) => t / TICKS), values: child(c, 'KeyValueFloat') });
    const times = axes.reduce<number[]>((a, c) => (c && c.times.length > a.length ? c.times : a), []);
    if (!times.length) return null;
    const at = (k: number, t: number) => {
      const c = axes[k];
      if (!c) return still[k];
      const i = c.times.findIndex((s) => s >= t);
      if (i <= 0) return c.values[i < 0 ? c.values.length - 1 : 0];
      return c.values[i - 1] + (c.values[i] - c.values[i - 1]) * (t - c.times[i - 1]) / (c.times[i] - c.times[i - 1]);
    };
    return { times: Float32Array.from(times), keys: times.map((t) => [at(0, t), at(1, t), at(2, t)]) };
  };

  const rotations: { bone: string; track: Track; parent: Q; inverse: Q }[] = [];
  let hips: { track: Track; height: number } | null = null;
  for (const [id, n] of joints) {
    const bone = BONES[title(n).replace(/^mixamorig\d*:?/, '')];
    if (!bone) continue;
    const turns = curves(id, 'Lcl Rotation'), moves = bone === 'hips' ? curves(id, 'Lcl Translation') : null;
    if (turns) rotations.push({ bone, track: { times: turns.times, values: Float32Array.from(turns.keys.flatMap((e) => qmul(before(id), euler(e)))) }, parent: rest(parents.get(id)), inverse: qinv(rest(id)) });
    if (moves) hips = { track: { times: moves.times, values: Float32Array.from(moves.keys.flat()) }, height: (property(n, 'Lcl Translation') ?? [0, 1, 0])[1] };
  }
  if (!rotations.length) throw new Error("gvrm: the .fbx has no joints by Mixamo's names");
  return { rotations, hips };
}
