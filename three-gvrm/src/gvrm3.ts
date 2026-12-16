// Version 3 (a GLB, SPEC.md) as a GvrmFile.
import * as THREE from 'three';
import type { BoneOperation, GvrmFile, GvrmManifest, HelperBoneSpec, RigJson } from './format.ts';
import { encodeNormals } from './normals.ts';

const GLB_MAGIC = 0x46546c67, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942, BYTE = 5120, UBYTE = 5121;
const SPLAT = 'KHR_gaussian_splatting', SPZ = 'KHR_gaussian_splatting_compression_spz_2';
const HALF_TURN = new THREE.Quaternion(0, 1, 0, 0); // SPZ stores RUB, glTF is LUF: half a turn about Y

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Node = { name?: string; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; matrix?: number[]; mesh?: number; skin?: number; extensions?: Json };

/** true for the bytes of a version 3 file (a GLB); a version 2 or v1 file is a zip ("PK") */
export function isGvrm3(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
}

export function readGlb(glb: Uint8Array): { json: Json; bin: Uint8Array } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error('gvrm: not a glb');
  let at = 12;
  let json: Json | undefined;
  let bin: Uint8Array = new Uint8Array(0);
  while (at + 8 <= glb.length) {
    const len = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    const body = glb.subarray(at + 8, at + 8 + len);
    if (type === JSON_CHUNK) json = JSON.parse(new TextDecoder().decode(body));
    else if (type === BIN_CHUNK) bin = body;
    at += 8 + len + ((4 - (len % 4)) % 4);
  }
  if (!json) throw new Error('gvrm: the glb has no JSON chunk');
  return { json, bin };
}

export function writeGlb(json: unknown, bin?: Uint8Array): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jl = text.length + ((4 - (text.length % 4)) % 4);
  const bl = bin ? bin.length + ((4 - (bin.length % 4)) % 4) : 0;
  const out = new Uint8Array(12 + 8 + jl + (bin ? 8 + bl : 0));
  const view = new DataView(out.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, jl, true);
  view.setUint32(16, JSON_CHUNK, true);
  out.fill(0x20, 20, 20 + jl);
  out.set(text, 20);
  if (bin) {
    view.setUint32(20 + jl, bl, true);
    view.setUint32(24 + jl, BIN_CHUNK, true);
    out.set(bin, 28 + jl);
  }
  return out;
}

const V = (a: number[] | undefined, d: number[]) => a ?? d;
function nodeLocal(n: Node): THREE.Matrix4 {
  if (n.matrix) return new THREE.Matrix4().fromArray(n.matrix);
  return new THREE.Matrix4().compose(new THREE.Vector3().fromArray(V(n.translation, [0, 0, 0])), new THREE.Quaternion().fromArray(V(n.rotation, [0, 0, 0, 1])), new THREE.Vector3().fromArray(V(n.scale, [1, 1, 1])));
}

export function unpackGvrm3(glb: Uint8Array): GvrmFile {
  const { json, bin } = readGlb(glb);
  const av = json.extensions?.GVRM_avatar;
  if (!av) throw new Error('gvrm: not a .gvrm (no GVRM_avatar)');
  if (String(av.specVersion).split('.')[0] !== '3') throw new Error(`gvrm: unsupported version ${av.specVersion}`);
  const nodes = json.nodes as Node[];
  const meshIndex = av.splatMesh ?? 0;
  const prim = json.meshes[meshIndex].primitives[0];
  const splatsNodeIndex = nodes.findIndex((nd) => nd.mesh === meshIndex);
  const splatsNode = nodes[splatsNodeIndex];
  const skinJson = json.skins[splatsNode.skin ?? 0];
  const viewBytes = (v: number) => {
    const bv = json.bufferViews[v];
    return bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
  };
  const accBytes = (a: number, size: number) => {
    // an accessor's elements, tightly packed (`size` bytes each)
    const ac = json.accessors[a];
    const bv = json.bufferViews[ac.bufferView];
    const stride = bv.byteStride ?? size;
    const from = (bv.byteOffset ?? 0) + (ac.byteOffset ?? 0);
    if (stride === size) return bin.subarray(from, from + ac.count * size);
    const out = new Uint8Array(ac.count * size);
    for (let i = 0; i < ac.count; i++) out.set(bin.subarray(from + i * stride, from + i * stride + size), i * size);
    return out;
  };
  const spzExt = prim.extensions?.[SPLAT]?.extensions?.[SPZ] ?? prim.extensions?.[SPLAT]?.extensions?.KHR_gaussian_splatting_compression_spz;
  if (!spzExt) throw new Error('gvrm: the splats are not SPZ-compressed (uncompressed attributes are not read yet)');
  const splats = viewBytes(spzExt.bufferView).slice();
  const n = json.accessors[prim.attributes.POSITION].count as number;

  // the mesh's frame in the avatar's, and the blob's own (the half turn taken back)
  const parentOf = new Array<number>(nodes.length).fill(-1);
  nodes.forEach((nd, i) => (nd.children ?? []).forEach((c) => (parentOf[c] = i)));
  const worldRest: THREE.Matrix4[] = [];
  const restOf = (i: number): THREE.Matrix4 => (worldRest[i] ??= parentOf[i] < 0 ? nodeLocal(nodes[i]) : restOf(parentOf[i]).clone().multiply(nodeLocal(nodes[i])));
  const mesh = restOf(splatsNodeIndex);
  const mp = new THREE.Vector3();
  const mq = new THREE.Quaternion();
  const ms = new THREE.Vector3();
  mesh.decompose(mp, mq, ms);
  const placeQ = mq.clone().multiply(HALF_TURN.clone().invert());
  const place = new THREE.Matrix4().compose(mp, placeQ, new THREE.Vector3(1, 1, 1));
  const placeInv = place.clone().invert();

  // the joints: humanoid bones by VRM name, the others (helpers) by node name
  const humanBones = (json.extensions?.VRMC_vrm?.humanoid?.humanBones ?? {}) as Record<string, { node: number }>;
  const humanName = new Map<number, string>();
  for (const [name, b] of Object.entries(humanBones)) humanName.set(b.node, name);
  const jointNodes = skinJson.joints as number[];
  const nameOf = (node: number) => humanName.get(node) ?? nodes[node].name ?? `node${node}`;
  const ibmBytes = accBytes(skinJson.inverseBindMatrices, 64);
  const ibm = new Float32Array(ibmBytes.buffer.slice(ibmBytes.byteOffset, ibmBytes.byteOffset + ibmBytes.byteLength));
  const bind = new Map<number, THREE.Matrix4>(); // node -> its world matrix in the bind pose
  jointNodes.forEach((node, j) => bind.set(node, mesh.clone().multiply(new THREE.Matrix4().fromArray(ibm, j * 16).invert())));
  const rot = (mtx: THREE.Matrix4) => {
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    mtx.decompose(p, q, s);
    return { p, q };
  };

  // the skeleton as a VRM 1.0 of its own: the humanoid nodes, the hips' rest rotation moved to the scene
  const hipsNode = humanBones.hips?.node;
  if (hipsNode === undefined) throw new Error('gvrm: no hips in the humanoid');
  const hipsRest = rot(restOf(hipsNode));
  const sceneQ = hipsRest.q.clone();
  const sceneInv = new THREE.Matrix4().makeRotationFromQuaternion(sceneQ).invert();
  const humanNodes = [...humanName.keys()].sort((a, b) => a - b);
  const newIndex = new Map(humanNodes.map((node, k) => [node, k]));
  const humanParent = (node: number) => {
    for (let p = parentOf[node]; p >= 0; p = parentOf[p]) if (humanName.has(p)) return p;
    return -1;
  };
  const restL = (node: number) => sceneInv.clone().multiply(restOf(node)); // in the scene's own frame
  const vrmNodes: Node[] = humanNodes.map((node) => {
    const hp = humanParent(node);
    const local = hp < 0 ? restL(node) : restL(hp).clone().invert().multiply(restL(node));
    const { p, q } = rot(local);
    const out: Node = { name: nodes[node].name ?? humanName.get(node), translation: p.toArray() };
    if (Math.abs(q.w) < 1 - 1e-12) out.rotation = q.toArray();
    const kids = humanNodes.filter((c) => humanParent(c) === node).map((c) => newIndex.get(c)!);
    if (kids.length) out.children = kids;
    return out;
  });
  const vrmJson = {
    asset: { version: '2.0', generator: json.asset?.generator ?? 'three-gvrm' },
    extensionsUsed: ['VRMC_vrm'],
    extensions: { VRMC_vrm: { specVersion: '1.0', meta: json.extensions.VRMC_vrm.meta, humanoid: { humanBones: Object.fromEntries([...humanName].map(([node, name]) => [name, { node: newIndex.get(node)! }])) } } },
    scene: 0,
    scenes: [{ nodes: humanNodes.filter((node) => humanParent(node) < 0).map((node) => newIndex.get(node)!) }],
    nodes: vrmNodes,
  };

  // the bind pose as bone operations: N = PW (bind local) (rest local)^-1 PW^-1, everything in the scene's own frame
  const boneOperations: BoneOperation[] = [];
  const bindL = (node: number) => sceneInv.clone().multiply(bind.get(node) ?? restOf(node));
  for (const node of humanNodes) {
    if (!bind.has(node)) continue;
    const hp = humanParent(node);
    const pw = hp < 0 ? new THREE.Quaternion() : rot(restL(hp)).q;
    const restLocal = hp < 0 ? rot(restL(node)).q : rot(restL(hp)).q.invert().multiply(rot(restL(node)).q);
    const bindLocal = hp < 0 ? rot(bindL(node)).q : rot(bindL(hp)).q.invert().multiply(rot(bindL(node)).q);
    const nq = pw.clone().multiply(bindLocal).multiply(restLocal.invert()).multiply(pw.clone().invert());
    if (Math.hypot(nq.x, nq.y, nq.z) < 1e-6) continue; // the same as at rest, to the inverse bind matrices' float32
    const e = new THREE.Euler().setFromQuaternion(nq, 'XYZ');
    boneOperations.push({ boneName: humanName.get(node)!, position: { x: 0, y: 0, z: 0 }, rotation: { x: THREE.MathUtils.radToDeg(e.x), y: THREE.MathUtils.radToDeg(e.y), z: THREE.MathUtils.radToDeg(e.z) } });
  }
  // the hips stand where the bind pose has them (the same place as at rest in files written here)
  const hipsShift = bind.has(hipsNode) ? rot(bind.get(hipsNode)!).p.sub(hipsRest.p) : new THREE.Vector3();
  const position = hipsShift.length() < 1e-6 ? [0, 0, 0] : hipsShift.toArray();

  // helpers: the joints that are not humanoid bones
  const axis = (a: number[]) => new THREE.Vector3().fromArray(a).normalize().applyQuaternion(placeQ.clone().invert()).toArray() as [number, number, number];
  const helpers: HelperBoneSpec[] = [];
  for (const node of jointNodes) {
    if (humanName.has(node)) continue;
    const p = parentOf[node];
    const pb = bind.get(p);
    if (!pb) throw new Error(`gvrm: helper bone ${nameOf(node)}: its parent is not a joint`);
    const lt = new THREE.Vector3().fromArray(V(nodes[node].translation, [0, 0, 0]));
    const joint = lt.clone().applyMatrix4(pb).applyMatrix4(placeInv).toArray() as [number, number, number];
    const cs = (nodes[node].extensions?.GVRM_node_constraint?.constraints ?? []) as { source: number; twistAxis: number[]; swingAxis?: number[]; weight: number }[];
    if (nodes[node].extensions?.VRMC_node_constraint) console.warn(`gvrm: helper bone ${nameOf(node)}: VRMC_node_constraint is not applied yet (it follows its parent)`);
    // a constraint without a swing axis takes the whole swing: its three components
    const terms = cs.flatMap((c) => (c.swingAxis ? [c] : [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((a) => ({ ...c, swingAxis: a }))));
    const spec: HelperBoneSpec = { name: nameOf(node), parent: nameOf(p), driver: terms.length ? nameOf(terms[0].source) : nameOf(p), joint, share: terms.length ? terms[0].weight : 0 };
    if (terms.length) {
      spec.swing = axis(terms[0].twistAxis);
      spec.axis = axis(terms[0].swingAxis!);
      if (terms.length > 1) spec.more = terms.slice(1).map((c) => ({ axis: axis(c.swingAxis!), share: c.weight, driver: nameOf(c.source), swing: axis(c.twistAxis) }));
    }
    helpers.push(spec);
  }

  // the skin's rows
  const jb = accBytes(prim.attributes.JOINTS_0, 4);
  const wb = accBytes(prim.attributes.WEIGHTS_0, 4);
  if (json.accessors[prim.attributes.JOINTS_0].componentType !== UBYTE || json.accessors[prim.attributes.WEIGHTS_0].componentType !== UBYTE) throw new Error('gvrm: JOINTS_0 / WEIGHTS_0 other than unsigned bytes are not read yet');
  const skinBin = new Uint8Array(n * 8);
  for (let i = 0; i < n; i++) {
    skinBin.set(jb.subarray(i * 4, i * 4 + 4), i * 8);
    skinBin.set(wb.subarray(i * 4, i * 4 + 4), i * 8 + 4);
  }
  let normals: Uint8Array | undefined;
  if (prim.attributes.NORMAL !== undefined) {
    const ac = json.accessors[prim.attributes.NORMAL];
    if (ac.componentType !== BYTE) throw new Error('gvrm: NORMAL other than normalized bytes is not read yet');
    const b = accBytes(prim.attributes.NORMAL, 3);
    const s8 = new Int8Array(b.buffer, b.byteOffset, b.length);
    const f = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const x = -s8[i * 3], y = s8[i * 3 + 1], z = -s8[i * 3 + 2];
      const l = Math.hypot(x, y, z) || 1;
      f[i * 3] = x / l;
      f[i * 3 + 1] = y / l;
      f[i * 3 + 2] = z / l;
    }
    normals = encodeNormals(f);
  }

  const conv = (json.extensions.GVRM_x_conversion ?? {}) as Json;
  const { generator, skin: skinMeta, vrm: vrmMeta, ...rest } = conv;
  const raw = json.extensions.GVRM_x_rawskin as Json | undefined;
  const jointNames = jointNodes.map(nameOf);
  const rig = (meta: Json | undefined, bones: string[]): RigJson => ({ version: 1, method: meta?.method ?? 'unknown', ...(meta?.options ? { options: meta.options } : {}), numSplats: n, bones });
  const manifest: GvrmManifest = {
    format: 'gvrm',
    version: 2,
    generator: generator ?? json.asset?.generator ?? 'unknown',
    files: { vrm: 'skeleton.vrm', splats: 'splats.spz', skin: 'skin.bin', ...(normals ? { normals: 'normals.bin' } : {}), ...(raw ? { rigRaw: 'rigRaw.bin' } : {}) },
    splats: { count: n, transform: { position: mp.toArray(), quaternion: placeQ.toArray() as [number, number, number, number] } },
    vrm: { ...(vrmMeta ?? {}), skeleton: true, scale: 1, position: position as [number, number, number], quaternion: sceneQ.toArray() as [number, number, number, number], boneOperations },
    skin: rig(skinMeta, jointNames),
    ...(raw ? { rigRaw: rig(raw, raw.bones) } : {}),
    ...(helpers.length ? { helpers } : {}),
    ...(json.extensions.GVRM_x_body ? { body: json.extensions.GVRM_x_body } : {}),
    ...rest,
  };
  return { manifest, vrm: writeGlb(vrmJson), splats, skin: skinBin, normals, rigRaw: raw ? viewBytes(raw.bufferView).slice() : undefined };
}
