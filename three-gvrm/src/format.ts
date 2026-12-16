// A .gvrm in memory, read from either container: version 3, a GLB (gvrm3.ts), or version 2, a zip (SPEC.md, "Older files").
// The manifest is version 2's; a version 3 file's is rebuilt from its standard fields.
import { strFromU8, unzipSync } from 'fflate';
import { isGvrm3, unpackGvrm3 } from './gvrm3.ts';
import type { Top4 } from './skinning.ts';

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

/** a bone's place in the bind pose: an offset of its local position, and the normalized bone's rotation (Euler XYZ, degrees) */
export type BoneOperation = { boneName: string; position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number } };

/** skin.bin's table: per splat four indices into `bones` (VRM 1.0 names and helpers), then four weights, a byte each */
export type RigJson = { version: 1; method: string; options?: Record<string, unknown>; numSplats: number; bones: string[] };

type SwingTerm = { axis: Vec3; share: number; driver?: string; swing?: Vec3 };
/**
 * A helper bone: it turns about `joint` (in the stored splats' frame), riding on `parent`, by `share` of the swing of `driver`
 * about `axis`; `swing` is the driver's own direction, the twist about which is left out (SPEC.md 6), `more`, `second` and
 * `third` are further terms. A spec of another kind (older files) follows its parent.
 */
export type HelperBoneSpec = { name: string; parent: string; driver: string; joint: Vec3; share: number; axis?: Vec3; swing?: Vec3; more?: SwingTerm[]; second?: SwingTerm; third?: SwingTerm };

export type GvrmManifest = {
  format: 'gvrm';
  version: 2;
  generator: string;
  files: { vrm?: string; splats: string; skin: string; normals?: string; rigRaw?: string };
  /** `transform`: the stored splats' place in the avatar's frame */
  splats: { count: number; transform: { position: Vec3; quaternion: Quat } };
  /** the skeleton's place in the avatar's frame, and the bind pose */
  vrm: { skeleton?: boolean; scale: number; position: Vec3; quaternion: Quat; boneOperations: BoneOperation[]; shape?: Record<string, number>; url?: string };
  skin: RigJson;
  helpers?: HelperBoneSpec[];
  /** `floorY`: the soles' height in the skeleton's frame; `scale`: how large the avatar is shown */
  body?: { floorY: number; scale?: number };
  /** what tools record besides */
  rigRaw?: RigJson;
  conversion?: Record<string, unknown>;
};

export type GvrmFile = {
  manifest: GvrmManifest;
  vrm?: Uint8Array;
  splats: Uint8Array;
  skin: Uint8Array;
  normals?: Uint8Array;
  /** analysis data of some files: the skin before smoothing */
  rigRaw?: Uint8Array;
  container?: 2 | 3;
};

/** the origin at the skeleton's root, between the feet: files from before 2026-11-20 had it elsewhere */
export function groundAtOrigin(manifest: GvrmManifest): GvrmManifest {
  const p = manifest.vrm.position ?? [0, 0, 0];
  if (p[0] === 0 && p[1] === 0 && p[2] === 0) return manifest;
  const t = manifest.splats.transform.position;
  const before = (manifest.conversion?.originShift as Vec3 | undefined) ?? [0, 0, 0];
  return {
    ...manifest,
    vrm: { ...manifest.vrm, position: [0, 0, 0] },
    splats: { ...manifest.splats, transform: { ...manifest.splats.transform, position: [t[0] - p[0], t[1] - p[1], t[2] - p[2]] } },
    conversion: { ...(manifest.conversion ?? {}), originShift: [before[0] + p[0], before[1] + p[1], before[2] + p[2]] },
  };
}

/** from the bytes of a .gvrm, or the entries of a version 2 zip */
export function unpackGvrm(bytes: Uint8Array | Record<string, Uint8Array>): GvrmFile {
  if (bytes instanceof Uint8Array && isGvrm3(bytes)) return { ...unpackGvrm3(bytes), container: 3 };
  const entries = bytes instanceof Uint8Array ? unzipSync(bytes) : bytes;
  const m = entries['manifest.json'];
  if (!m) throw new Error('gvrm: not a version 2 or 3 file');
  const manifest = JSON.parse(strFromU8(m)) as GvrmManifest & { rig?: GvrmManifest['skin']; files: { rig?: string } };
  // before 2026-11-20: `rig` for `skin`
  if (!manifest.skin && manifest.rig) manifest.skin = manifest.rig;
  const skinEntry = manifest.files.skin ?? manifest.files.rig;
  if (!skinEntry) throw new Error('gvrm: no skin (files.skin) in the manifest');
  delete manifest.rig;
  delete manifest.files.rig;
  manifest.files.skin = 'skin.bin';
  if (manifest.format !== 'gvrm' || manifest.version !== 2) throw new Error(`gvrm: unsupported ${manifest.format} v${manifest.version}`);
  const get = (name: string) => {
    const e = entries[name];
    if (!e) throw new Error(`gvrm: ${name} missing`);
    return e;
  };
  const normals = manifest.files.normals ? entries[manifest.files.normals] : undefined;
  const rigRaw = manifest.files.rigRaw ? entries[manifest.files.rigRaw] : undefined;
  const vrm = manifest.files.vrm ? get(manifest.files.vrm) : undefined;
  return { manifest: groundAtOrigin(manifest), vrm, splats: get(manifest.files.splats), skin: get(skinEntry), normals, rigRaw, container: 2 };
}

/** Decode into Top4 whose indices are skeleton slots, via `slotOf(boneName)` (-1 = unknown -> dropped). */
export function decodeRig(json: RigJson, bin: Uint8Array, slotOf: (name: string) => number): Top4 {
  if (json.version !== 1) throw new Error(`rig: unsupported version ${json.version}`);
  if (bin.length !== json.numSplats * 8) throw new Error(`rig: bin size ${bin.length} != ${json.numSplats * 8}`);
  const slots = json.bones.map(slotOf);
  const n = json.numSplats;
  const idx = new Uint8Array(n * 4);
  const w = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      const slot = slots[bin[i * 8 + k]];
      const ww = bin[i * 8 + 4 + k] / 255;
      if (slot < 0 || ww <= 0) continue;
      idx[i * 4 + k] = slot;
      w[i * 4 + k] = ww;
      sum += ww;
    }
    if (sum > 0) for (let k = 0; k < 4; k++) w[i * 4 + k] /= sum;
    else w[i * 4] = 1; // unbound splat: pin to whatever slot 0 is rather than vanish
  }
  return { idx, w, n };
}
