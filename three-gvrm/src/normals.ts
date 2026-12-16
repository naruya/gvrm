// Per-splat normals: octahedral, two bytes each, in the stored splats' frame and the bind pose; and as the texture the
// relighting reads.
import * as THREE from 'three';
import type { SplatMesh } from '@sparkjsdev/spark';

const WIDTH = 2048;
const signNotZero = (v: number) => (v < 0 ? -1 : 1);

export function encodeNormals(normals: Float32Array): Uint8Array {
  const n = normals.length / 3;
  const out = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    let x = normals[i * 3];
    let y = normals[i * 3 + 1];
    const z = normals[i * 3 + 2];
    const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
    x /= l1;
    y /= l1;
    if (z < 0) {
      const ox = x;
      x = (1 - Math.abs(y)) * signNotZero(ox);
      y = (1 - Math.abs(ox)) * signNotZero(y);
    }
    out[i * 2] = Math.round((x * 0.5 + 0.5) * 255);
    out[i * 2 + 1] = Math.round((y * 0.5 + 0.5) * 255);
  }
  return out;
}

export function decodeNormals(bytes: Uint8Array): Float32Array {
  const n = bytes.length / 2;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    let x = (bytes[i * 2] / 255) * 2 - 1;
    let y = (bytes[i * 2 + 1] / 255) * 2 - 1;
    const z = 1 - Math.abs(x) - Math.abs(y);
    if (z < 0) {
      const ox = x;
      x = (1 - Math.abs(y)) * signNotZero(ox);
      y = (1 - Math.abs(ox)) * signNotZero(y);
    }
    const l = Math.hypot(x, y, z) || 1;
    out[i * 3] = x / l;
    out[i * 3 + 1] = y / l;
    out[i * 3 + 2] = z / l;
  }
  return out;
}

/** the normals in each splat's own frame (which the skinning turns), xyz; w: `extra` */
export function normalTexture(normals: Float32Array, splats: Pick<SplatMesh, 'numSplats' | 'forEachSplat'>, extra?: Float32Array): { texture: THREE.DataTexture; width: number } {
  const data = new Float32Array(WIDTH * Math.max(1, Math.ceil(splats.numSplats / WIDTH)) * 4), v = new THREE.Vector3(), inverse = new THREE.Quaternion();
  splats.forEachSplat((i, _centre, _scales, q) => {
    v.fromArray(normals, i * 3).applyQuaternion(inverse.copy(q).normalize().invert()).toArray(data, i * 4);
    data[i * 4 + 3] = extra ? extra[i] : 1;
  });
  const texture = new THREE.DataTexture(data, WIDTH, data.length / WIDTH / 4, THREE.RGBAFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return { texture, width: WIDTH };
}
