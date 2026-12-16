// Driving Spark's SplatSkinning from a three.js skeleton.
//
// SplatSkinning evaluates x' = R x + (p_cur - p_rest) with R = q_rest^-1 q_cur, which is only a
// correct bone transform when the rest pose is the identity. So every bone gets an identity rest
// pose and we feed the delta M_cur * M_rest^-1 (in SplatMesh-local space) ourselves, every frame.
import * as THREE from 'three';
import { dyno, SplatSkinning, SplatSkinningMode, type SplatMesh } from '@sparkjsdev/spark';

/** per splat four bones (indices into Skinned.bones) and their weights */
export type Top4 = { idx: Uint8Array; w: Float32Array; n: number };

export type Skinned = { skinning: SplatSkinning; bones: THREE.Bone[]; splatInv: THREE.Matrix4; boneRestInv: THREE.Matrix4[]; /** see GVRM.turnSh */ turnSh: boolean };

/** Create the skinning for `splatMesh` bound to `bones` (current pose = rest) with per-splat top-4 weights. */
export function attachSkinning(splatMesh: SplatMesh, bones: THREE.Bone[], top4: Top4, mode = SplatSkinningMode.DUAL_QUATERNION): Skinned {
  if (bones.length > 256) throw new Error(`too many bones for SplatSkinning: ${bones.length}`);
  // A SplatMesh built from a PackedSplats reports numSplats = 0 until Spark's first update, and
  // SplatSkinning sizes its skin texture from that: pass the count explicitly or nothing moves.
  const numSplats = splatMesh.numSplats || top4.n;
  if (numSplats !== top4.n) throw new Error(`attachSkinning: ${top4.n} weights for ${numSplats} splats`);
  const skinning = new SplatSkinning({ mesh: splatMesh, numSplats, numBones: bones.length, mode });
  splatMesh.updateMatrixWorld(true);
  const splatInv = splatMesh.matrixWorld.clone().invert();
  const identityQ = new THREE.Quaternion();
  const zero = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const boneRestInv: THREE.Matrix4[] = [];
  for (let i = 0; i < bones.length; i++) {
    skinning.setRestQuatPos(i, identityQ, zero);
    m.multiplyMatrices(splatInv, bones[i].matrixWorld);
    boneRestInv.push(m.clone().invert());
  }
  const idx4 = new THREE.Vector4();
  const w4 = new THREE.Vector4();
  for (let i = 0; i < top4.n; i++) {
    idx4.set(top4.idx[i * 4], top4.idx[i * 4 + 1], top4.idx[i * 4 + 2], top4.idx[i * 4 + 3]);
    w4.set(top4.w[i * 4], top4.w[i * 4 + 1], top4.w[i * 4 + 2], top4.w[i * 4 + 3]);
    skinning.setSplatBones(i, idx4, w4);
  }
  skinning.skinTexture.needsUpdate = true;
  splatMesh.skinning = skinning;
  const skinned: Skinned = { skinning, bones, splatInv, boneRestInv, turnSh: mode === SplatSkinningMode.DUAL_QUATERNION };
  turnSh(splatMesh, skinned);
  splatMesh.updateGenerator();
  return skinned;
}

/**
 * Spark evaluates a splat's spherical harmonics before it skins it, seen from the view's origin. Given that origin as the
 * splat's own bones would have it, moved back by their motion, the direction is the skinned splat's, turned into its rest frame.
 */
function turnSh(splatMesh: SplatMesh, skinned: Skinned): void {
  const source = splatMesh.packedSplats;
  if (!source) return;
  const fetch = source.fetchSplat.bind(source);
  source.fetchSplat = ({ index, viewOrigin }) => {
    if (!viewOrigin || !skinned.turnSh || !source.hasRgbDir()) return fetch({ index, viewOrigin });
    // the bones' motion: where they take a splat at the origin, and how they turn it
    const still = dyno.combineGsplat({ flags: dyno.dynoConst('uint', 1), index });
    const { center, quaternion } = dyno.splitGsplat(skinned.skinning.modify(still)).outputs;
    const back = new dyno.Dyno({
      inTypes: { origin: 'vec3', t: 'vec3', q: 'vec4' }, outTypes: { origin: 'vec3' }, inputs: { origin: viewOrigin, t: center, q: quaternion },
      statements: ({ inputs: i, outputs: o }) => [`${o.origin} = quatVec(vec4(-${i.q}.xyz, ${i.q}.w), ${i.origin} - ${i.t});`],
    });
    return fetch({ index, viewOrigin: back.outputs.origin });
  };
}

const bq = new THREE.Quaternion();
const bp = new THREE.Vector3();
const bs = new THREE.Vector3();
const bm = new THREE.Matrix4();
const BONE_TEX_UNIT = 15;

/** Per frame, after the skeleton moved: push the bone deltas into the skinning texture. */
export function updateSkinning(renderer: THREE.WebGLRenderer, sk: SplatSkinning, bones: THREE.Bone[], splatInv: THREE.Matrix4, boneRestInv: THREE.Matrix4[]): void {
  for (let i = 0; i < bones.length; i++) {
    // delta = (splat-local current) * (splat-local rest)^-1
    bm.multiplyMatrices(splatInv, bones[i].matrixWorld).multiply(boneRestInv[i]).decompose(bp, bq, bs);
    sk.setBoneQuatPos(i, bq, bp);
  }
  // Upload the bone matrices without going through texture.needsUpdate: Spark binds textures for
  // its own passes in a way that leaves three's binding cache stale, and three's deferred upload
  // then lands on an unbound unit. Doing the upload through renderer.state keeps the cache coherent.
  const gl = renderer.getContext();
  const props = renderer.properties.get(sk.boneTexture) as { __webglTexture?: WebGLTexture };
  if (!props.__webglTexture) {
    renderer.initTexture(sk.boneTexture); // first time: let three allocate it
    sk.mesh.needsUpdate = true;
    return;
  }
  renderer.state.bindTexture(gl.TEXTURE_2D, props.__webglTexture, gl.TEXTURE0 + BONE_TEX_UNIT);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, sk.numBones, gl.RGBA, gl.FLOAT, sk.boneData);
  renderer.state.unbindTexture();
  sk.mesh.needsUpdate = true;
}
