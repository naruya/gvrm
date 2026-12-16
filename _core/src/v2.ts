// Version 2 files (a zip, 2026-10 to 2026-12): SPEC.md, "Reading older files". Helper bones of the kinds version 3 has no
// words for follow their parent.
import { strFromU8, unzipSync } from 'fflate';
import type { GvrmFile, Helper } from './gvrm.ts';
import { compose, IDENTITY, invert, mul, qmul, qrot, transformPoint, type Q, type V3 } from './math.ts';
import { readGlb, readNodes, Skeleton } from './skeleton.ts';

type Xyz = { x: number; y: number; z: number };
type Term = { driver?: string; swing?: V3; axis?: V3; share: number };
type HelperV2 = Term & { name: string; parent: string; driver: string; joint: V3; second?: Term; third?: Term; more?: Term[]; mean?: unknown; fbMean?: unknown; angleShare?: unknown };

const VRM0_THUMBS: Record<string, string> = { leftThumbProximal: 'leftThumbMetacarpal', leftThumbIntermediate: 'leftThumbProximal', rightThumbProximal: 'rightThumbMetacarpal', rightThumbIntermediate: 'rightThumbProximal' };

export function readV2(bytes: Uint8Array): GvrmFile {
  const files = unzipSync(bytes);
  if (!files['manifest.json']) throw new Error('gvrm: gaussian-vrm v1 files are not supported (three-gvrm reads them)');
  const m = JSON.parse(strFromU8(files['manifest.json'])), skinTable = m.skin ?? m.rig, skin = files[m.files.skin ?? m.files.rig];
  const { json } = readGlb(files[m.files.vrm]), { nodes, order } = readNodes(json), v1 = json.extensions.VRMC_vrm;
  const humanoid = new Map<string, number>(v1
    ? Object.entries<{ node: number }>(v1.humanoid.humanBones).map(([bone, b]) => [bone, b.node])
    : json.extensions.VRM.humanoid.humanBones.map((b: { bone: string; node: number }) => [VRM0_THUMBS[b.bone] ?? b.bone, b.node]));

  // the shape is in the operations' offsets, the bind pose in their rotations
  for (const { boneName, position: p } of m.vrm.boneOperations as { boneName: string; position?: Xyz }[]) {
    const i = humanoid.get(boneName);
    if (i !== undefined && p && boneName !== 'hips') nodes[i] = { ...nodes[i], t: [nodes[i].t[0] + p.x, nodes[i].t[1] + p.y, nodes[i].t[2] + p.z] };
  }
  const skeleton = new Skeleton(nodes, order, humanoid, !v1), { scale: s, position, quaternion } = m.vrm;
  const root = compose(position ?? [0, 0, 0], quaternion, [s, s, s]), place = { q: m.splats.transform.quaternion as Q, t: m.splats.transform.position as V3 };
  for (const { boneName, rotation: r } of m.vrm.boneOperations as { boneName: string; rotation?: Xyz }[]) if (r) skeleton.setNormalizedRotation(boneName, eulerXYZ(r));
  skeleton.apply();
  const bind = skeleton.worldMatrices();
  skeleton.resetNormalizedPose();

  const helpersV2 = (m.helpers ?? []) as HelperV2[], names: string[] = [...skinTable.bones];
  for (const h of helpersV2) if (!names.includes(h.name)) names.push(h.name);
  const joints: GvrmFile['joints'] = names.map((name) => ({ name, node: humanoid.get(name) ?? -1, inverseBind: compose() }));
  for (const j of joints) if (j.node >= 0) j.inverseBind = invert(mul(root, bind[j.node]));
  const turn = (a: V3) => qrot(place.q, a);
  const helpers: Helper[] = helpersV2.map((h) => {
    const swings = h.swing && !h.mean && !h.fbMean && !h.angleShare;
    const terms = swings ? [h, ...(h.more ?? []), h.second, h.third].filter((t): t is Term => !!t) : [];
    return {
      joint: names.indexOf(h.name), parent: names.indexOf(h.parent), pivot: transformPoint(compose(place.t, place.q), h.joint),
      terms: terms.map((t) => ({ source: names.indexOf(t.driver ?? h.driver), twistAxis: turn(t.swing ?? h.swing!), swingAxis: turn(t.axis!), weight: t.share })),
    };
  });

  const n = skinTable.numSplats, skinJoints = new Uint8Array(n * 4), skinWeights = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    skinJoints.set(skin.subarray(i * 8, i * 8 + 4), i * 4);
    skinWeights.set(skin.subarray(i * 8 + 4, i * 8 + 8), i * 4);
    if (!skin[i * 8 + 4] && !skin[i * 8 + 5] && !skin[i * 8 + 6] && !skin[i * 8 + 7]) skinWeights[i * 4] = 255;
  }
  return { skeleton, root, joints, helpers, spz: files[m.files.splats], place, skinJoints, skinWeights };
}

/** three.js's Euler 'XYZ', in degrees */
function eulerXYZ({ x, y, z }: Xyz): Q {
  const about = (k: number, deg: number): Q => { const q: Q = [...IDENTITY]; q[k] = Math.sin((deg * Math.PI) / 360); q[3] = Math.cos((deg * Math.PI) / 360); return q; };
  return qmul(qmul(about(0, x), about(1, y)), about(2, z));
}
