// Niantic's SPZ, the gzip form (versions 2 and 3), in the coordinates and the row order it is stored in.
import { gunzipSync } from 'fflate';

export type Splats = {
  count: number;
  shDegree: number;
  antialiased: boolean;
  positions: Float32Array; // 3 a splat
  scales: Float32Array; // 3, linear
  rotations: Float32Array; // 4: x, y, z, w
  colors: Float32Array; // 4: the degree-0 colour (0..1 and beyond), opacity
  sh: Uint8Array; // ((degree + 1)^2 - 1) * 3, coefficient-major, (b - 128) / 128
};

const SH0 = 0.28209479177387814;

export function decodeSpz(spz: Uint8Array): Splats {
  const d = gunzipSync(spz), view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const version = view.getUint32(4, true), n = view.getUint32(8, true), shDegree = d[12], step = 1 / (1 << d[13]);
  if (view.getUint32(0, true) !== 0x5053474e || version < 2 || version > 3) throw new Error(`spz: version ${version} is not supported`);
  const rotBytes = version === 3 ? 4 : 3, shBytes = ((shDegree + 1) ** 2 - 1) * 3;
  const alphaAt = 16 + n * 9, colorAt = alphaAt + n, scaleAt = colorAt + n * 3, rotAt = scaleAt + n * 3, shAt = rotAt + n * rotBytes;
  const positions = new Float32Array(n * 3), scales = new Float32Array(n * 3), rotations = new Float32Array(n * 4), colors = new Float32Array(n * 4);
  for (let i = 0; i < n * 3; i++) {
    const o = 16 + i * 3;
    positions[i] = ((d[o] << 8 | d[o + 1] << 16 | d[o + 2] << 24) >> 8) * step;
    scales[i] = Math.exp(d[scaleAt + i] / 16 - 10);
  }
  const q = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) colors[i * 4 + k] = 0.5 + SH0 * (d[colorAt + i * 3 + k] / 255 - 0.5) / 0.15;
    colors[i * 4 + 3] = d[alphaAt + i] / 255;
    // all but one component are stored (version 3: all but the largest, 9 bits and a sign each); it makes the length 1
    let left = 3, sum = 0;
    if (version === 3) {
      let bits = view.getUint32(rotAt + i * 4, true);
      left = bits >>> 30;
      for (let k = 3; k >= 0; k--) if (k !== left) {
        q[k] = (bits & 512 ? -1 : 1) * Math.SQRT1_2 * (bits & 511) / 511;
        bits >>>= 10; sum += q[k] * q[k];
      }
    } else for (let k = 0; k < 3; k++) { q[k] = d[rotAt + i * 3 + k] / 127.5 - 1; sum += q[k] * q[k]; }
    q[left] = Math.sqrt(Math.max(0, 1 - sum));
    rotations.set(q, i * 4);
  }
  return { count: n, shDegree, antialiased: (d[14] & 1) !== 0, positions, scales, rotations, colors, sh: d.subarray(shAt, shAt + n * shBytes) };
}
