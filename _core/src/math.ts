// 4x4 matrices (column vectors, column-major) and (x, y, z, w) quaternions in double precision. Plain arrays: V8
// makes short typed arrays much more slowly.
export type M4 = number[];
export type Q = [number, number, number, number];
export type V3 = [number, number, number];
export type Rigid = { q: Q; t: V3 };

export const IDENTITY: Q = [0, 0, 0, 1];

export function mul(a: M4, b: M4): M4 {
  const o: M4 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let c = 0; c < 16; c += 4) {
    const x = b[c], y = b[c + 1], z = b[c + 2], w = b[c + 3];
    for (let r = 0; r < 4; r++) o[c + r] = a[r] * x + a[4 + r] * y + a[8 + r] * z + a[12 + r] * w;
  }
  return o;
}

/** the inverse of an affine matrix */
export function invert(m: M4): M4 {
  const [a, b, c, , d, e, f, , g, h, i] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, s = 1 / (a * A + b * B + c * C);
  const o = [A * s, (c * h - b * i) * s, (b * f - c * e) * s, 0, B * s, (a * i - c * g) * s, (c * d - a * f) * s, 0, C * s, (b * g - a * h) * s, (a * e - b * d) * s, 0, 0, 0, 0, 1];
  const t = transformPoint(o, [-m[12], -m[13], -m[14]]);
  o[12] = t[0]; o[13] = t[1]; o[14] = t[2];
  return o;
}

export function compose(t: V3 = [0, 0, 0], [x, y, z, w]: Q = IDENTITY, s: V3 = [1, 1, 1]): M4 {
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

export const translationOf = (m: M4): V3 => [m[12], m[13], m[14]];
export const length = (x: number, y: number, z: number, w = 0) => Math.sqrt(x * x + y * y + z * z + w * w); // Math.hypot is many times slower
export const scaleOf = (m: M4): V3 => [length(m[0], m[1], m[2]), length(m[4], m[5], m[6]), length(m[8], m[9], m[10])];

export function rotationOf(m: M4): Q {
  const [sx, sy, sz] = scaleOf(m);
  const a = m[0] / sx, d = m[1] / sx, g = m[2] / sx, b = m[4] / sy, e = m[5] / sy, h = m[6] / sy, c = m[8] / sz, f = m[9] / sz, i = m[10] / sz;
  if (a + e + i > 0) return qnorm([h - f, c - g, d - b, 1 + a + e + i]);
  if (a > e && a > i) return qnorm([1 + a - e - i, b + d, c + g, h - f]);
  if (e > i) return qnorm([b + d, 1 + e - a - i, f + h, c - g]);
  return qnorm([c + g, f + h, 1 + i - a - e, d - b]);
}

export const transformPoint = (m: M4, [x, y, z]: V3): V3 => [
  m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14],
];

export const qmul = (a: Q, b: Q): Q => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qinv = (q: Q): Q => [-q[0], -q[1], -q[2], q[3]];
export const qnorm = (q: Q): Q => { const l = length(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
export function qrot([x, y, z, w]: Q, [a, b, c]: V3): V3 {
  const tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a);
  return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
}

export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const normalize = (a: V3): V3 => { const l = length(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** a turn as a rotation vector (axis x angle, the shorter way round), and back */
export function toRotationVector(q: Q): V3 {
  const s = q[3] < 0 ? -1 : 1, v = length(q[0], q[1], q[2]);
  const k = v > 1e-9 ? (s * 2 * Math.atan2(v, s * q[3])) / v : 0;
  return [q[0] * k, q[1] * k, q[2] * k];
}
export function fromRotationVector(v: V3): Q {
  const a = length(v[0], v[1], v[2]), k = a > 1e-9 ? Math.sin(a / 2) / a : 0.5;
  return [v[0] * k, v[1] * k, v[2] * k, Math.cos(a / 2)];
}
