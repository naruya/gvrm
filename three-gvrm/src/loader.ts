import type * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import { SplatMesh, SplatSkinningMode } from '@sparkjsdev/spark';
import { decodeRig, unpackGvrm, type GvrmFile, type HelperBoneSpec } from './format.ts';
import { GVRM, type GVRMParts, type Helpers } from './gvrm.ts';
import { HelperBones } from './helperBones.ts';
import { decodeNormals } from './normals.ts';
import { boneSlot, loadVrm, poseVrm, skeletonBones } from './skeleton.ts';
import { attachSkinning } from './skinning.ts';

export type GVRMLoaderOptions = {
  /** the spherical harmonics' degree to draw, 0..3, whatever the file has (default 2) */
  shDegree?: number;
  /** dual quaternions (default) keep limbs from thinning; linear blending needs SparkRenderer({ covSplats: true }) */
  skinningMode?: SplatSkinningMode;
  /** the download's progress, 0..1 */
  onProgress?: (fraction: number) => void;
};

export class GVRMLoader {
  constructor(public options: GVRMLoaderOptions = {}) {}

  async loadAsync(url: string, onProgress = this.options.onProgress): Promise<GVRM> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
    const total = Number(response.headers.get('content-length') ?? 0);
    let got = 0;
    const counted = onProgress && total && response.body
      ? response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, out) { got += chunk.length; onProgress(Math.min(1, got / total)); out.enqueue(chunk); } }))
      : response.body;
    const bytes = new Uint8Array(await new Response(counted).arrayBuffer());
    if (!total) onProgress?.(1);
    return this.parse(bytes, new URL(url, globalThis.location?.href).href);
  }

  /** from the bytes of a .gvrm (version 3 or 2) */
  async parse(bytes: Uint8Array, baseUrl?: string): Promise<GVRM> {
    const file = unpackGvrm(bytes), { manifest } = file;
    const vrm = await this.skeleton(file, baseUrl);
    poseVrm(vrm, manifest.vrm);
    vrm.scene.visible = false;

    const splats = new SplatMesh({ fileBytes: file.splats, fileName: manifest.files.splats });
    splats.position.fromArray(manifest.splats.transform.position);
    splats.quaternion.fromArray(manifest.splats.transform.quaternion);
    await splats.initialized;
    splats.maxSh = this.options.shDegree ?? 2;
    splats.updateGenerator();
    splats.updateMatrixWorld(true);

    const skeleton = skeletonBones(vrm), slotOf = (name: string) => boneSlot(vrm, skeleton, name);
    const helpers = manifest.helpers?.length ? this.helperBones(manifest.helpers, skeleton, slotOf) : undefined;
    const slot = (name: string) => {
      const helper = manifest.helpers?.findIndex((h) => h.name === name) ?? -1;
      return helper >= 0 ? skeleton.length + helper : slotOf(name);
    };
    const rig = decodeRig(manifest.skin, file.skin, slot);
    return this.create({
      manifest, vrm, splats, rig, helpers,
      rigRaw: manifest.rigRaw && file.rigRaw ? decodeRig(manifest.rigRaw, file.rigRaw, slot) : undefined,
      skinned: attachSkinning(splats, [...skeleton, ...(helpers?.bones ?? [])], rig, this.options.skinningMode ?? SplatSkinningMode.DUAL_QUATERNION),
      normals: file.normals?.length === manifest.splats.count * 2 ? decodeNormals(file.normals) : undefined,
    });
  }

  // what a subclass may make otherwise

  protected async skeleton(file: GvrmFile, _baseUrl?: string): Promise<VRM> {
    if (!file.vrm) throw new Error('gvrm: the file has no skeleton');
    return loadVrm(file.vrm);
  }

  protected helperBones(specs: HelperBoneSpec[], skeleton: THREE.Bone[], slotOf: (name: string) => number): Helpers {
    return new HelperBones(specs, skeleton, slotOf);
  }

  protected create(parts: GVRMParts): GVRM {
    return new GVRM(parts);
  }
}
