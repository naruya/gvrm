// The file's skeleton as three-vrm loads it, put in the pose the splats are bound in.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm';
import type { GvrmManifest } from './format.ts';

export async function loadVrm(bytes: Uint8Array): Promise<VRM> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser, { autoUpdateHumanBones: true }));
  const gltf = await loader.parseAsync(bytes.slice().buffer as ArrayBuffer, ''), vrm = gltf.userData.vrm as VRM;
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  VRMUtils.rotateVRM0(vrm);
  vrm.scene.traverse((o) => { o.frustumCulled = false; });
  return vrm;
}

/** the skeleton's place in the avatar's frame, and the bind pose */
export function poseVrm(vrm: VRM, { scale, position, quaternion, boneOperations }: Pick<GvrmManifest['vrm'], 'scale' | 'quaternion' | 'boneOperations'> & { position?: [number, number, number] }): void {
  vrm.scene.scale.setScalar(scale);
  vrm.scene.position.fromArray(position ?? [0, 0, 0]);
  vrm.scene.quaternion.fromArray(quaternion); // a VRM 0.x's half turn included: it replaces rotateVRM0's
  for (const op of boneOperations) {
    const raw = vrm.humanoid.getRawBoneNode(op.boneName as VRMHumanBoneName), normalized = vrm.humanoid.getNormalizedBoneNode(op.boneName as VRMHumanBoneName);
    if (!raw || !normalized) continue;
    if (op.position) raw.position.add(new THREE.Vector3(op.position.x, op.position.y, op.position.z));
    if (op.rotation) normalized.rotation.set(THREE.MathUtils.degToRad(op.rotation.x), THREE.MathUtils.degToRad(op.rotation.y), THREE.MathUtils.degToRad(op.rotation.z));
  }
  vrm.humanoid.update();
  vrm.scene.updateMatrixWorld(true);
}

/** the bones the skin refers to: the mesh's, if the VRM has one, else the humanoid's */
export function skeletonBones(vrm: VRM): THREE.Bone[] {
  let mesh: THREE.SkinnedMesh | undefined;
  vrm.scene.traverse((o) => { if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh; });
  if (mesh) { mesh.skeleton.update(); return mesh.skeleton.bones; }
  const nodes = (Object.keys(vrm.humanoid.humanBones) as VRMHumanBoneName[]).map((name) => vrm.humanoid.getRawBoneNode(name)).filter((n) => n !== null);
  return [...new Set(nodes)] as THREE.Bone[];
}

/** a humanoid bone's index among `bones`, or -1 */
export function boneSlot(vrm: VRM, bones: THREE.Bone[], name: string): number {
  const node = vrm.humanoid.getRawBoneNode(name as VRMHumanBoneName);
  return node ? bones.indexOf(node as THREE.Bone) : -1;
}
