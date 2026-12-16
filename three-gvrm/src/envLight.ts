// Lighting from a whole environment (a panorama, or a simple sun and sky), as 9 spherical-harmonic
// coefficients of irradiance: E(n) = sum_k c_k * b_k(n), with the basis
//   b = [1, y, z, x, xy, yz, 3z^2 - 1, xz, x^2 - y^2]
// (Ramamoorthi & Hanrahan 2001: irradiance is smooth enough that these 9 terms carry ~99% of it).
// The coefficients already include the cosine-lobe convolution and the SH normalisation constants,
// so the shader only evaluates the polynomial.
//
// Directions are world directions. A panorama is laid out the way the home page shows it: an
// equirectangular picture on the inside of a sphere mirrored in x (SphereGeometry's UVs with
// scale.x = -1), turned by `turnDeg` clockwise seen from above.
import * as THREE from 'three';

export type EnvSH = {
  /** 9 RGB irradiance coefficients */
  coeffs: THREE.Vector3[];
  /** mean irradiance over all directions (luminance), what a neutral surface would get on average */
  mean: number;
  /** where the light comes from overall: direction of the linear (l = 1) band, for looking at */
  dominant: THREE.Vector3;
};

const Y = [0.282095, 0.488603, 0.488603, 0.488603, 1.092548, 1.092548, 0.315392, 1.092548, 0.546274];
const BAND = [0, 1, 1, 1, 2, 2, 2, 2, 2];
const A_HAT = [Math.PI, (2 * Math.PI) / 3, Math.PI / 4];

function basis(x: number, y: number, z: number, out: number[]) {
  out[0] = 1;
  out[1] = y;
  out[2] = z;
  out[3] = x;
  out[4] = x * y;
  out[5] = y * z;
  out[6] = 3 * z * z - 1;
  out[7] = x * z;
  out[8] = x * x - y * y;
}

/**
 * Project radiance given on a W x H equirectangular grid (row 0 = straight up) into irradiance SH.
 * `radiance(col, row, dir, out)` writes linear RGB for the texel whose centre looks along `dir`.
 */
function project(W: number, H: number, turnDeg: number, radiance: (col: number, row: number, dir: THREE.Vector3, out: THREE.Vector3) => void): EnvSH {
  const L = Array.from({ length: 9 }, () => new THREE.Vector3());
  const b: number[] = new Array(9);
  const dir = new THREE.Vector3();
  const rgb = new THREE.Vector3();
  const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -THREE.MathUtils.degToRad(turnDeg));
  const dPhi = (2 * Math.PI) / W;
  const dTheta = Math.PI / H;
  for (let r = 0; r < H; r++) {
    const theta = (r + 0.5) * dTheta;
    const sinT = Math.sin(theta);
    const dOmega = sinT * dTheta * dPhi;
    for (let c = 0; c < W; c++) {
      const phi = (c + 0.5) * dPhi;
      // SphereGeometry: (-cos phi sin theta, cos theta, sin phi sin theta); mirrored in x by the dome
      dir.set(Math.cos(phi) * sinT, Math.cos(theta), Math.sin(phi) * sinT).applyQuaternion(turn);
      radiance(c, r, dir, rgb);
      basis(dir.x, dir.y, dir.z, b);
      for (let k = 0; k < 9; k++) L[k].addScaledVector(rgb, Y[k] * b[k] * dOmega);
    }
  }
  const coeffs = L.map((l, k) => l.clone().multiplyScalar(A_HAT[BAND[k]] * Y[k]));
  const lum = (v: THREE.Vector3) => 0.2126 * v.x + 0.7152 * v.y + 0.0722 * v.z;
  // b_0 = 1 is the only basis term with a non-zero mean over the sphere
  const mean = lum(coeffs[0]);
  const dominant = new THREE.Vector3(lum(coeffs[3]), lum(coeffs[1]), lum(coeffs[2]));
  if (dominant.lengthSq() > 0) dominant.normalize();
  return { coeffs, mean, dominant };
}

const srgbToLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

/** Pixels of a panorama, kept small: irradiance has no detail worth more than this. */
export type PanoramaPixels = { data: Uint8ClampedArray; width: number; height: number };

export async function loadPanoramaPixels(url: string, width = 256): Promise<PanoramaPixels> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const height = width / 2;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, width, height);
  return { data: ctx.getImageData(0, 0, width, height).data, width, height };
}

/**
 * The panoramas are tonemapped JPGs: the sun and other bright light sources are clipped at white,
 * so they carry far too little of the light. Texels at (or within a hair of) white in any channel
 * are multiplied by `sunBoost` to give some of it back.
 */
export type PanoramaOptions = {
  /** how far the panorama is turned about the vertical, in degrees (default 0) */
  turn?: number;
  /** how much brighter than white the clipped highlights (the sun) count: 1 = as stored (default 4) */
  sunBoost?: number;
};

export function panoramaSH(p: PanoramaPixels, options?: PanoramaOptions): EnvSH;
export function panoramaSH(p: PanoramaPixels, turnDeg?: number, sunBoost?: number): EnvSH;
export function panoramaSH(p: PanoramaPixels, turnOrOptions: number | PanoramaOptions = 0, sunBoost = 4): EnvSH {
  const turnDeg = typeof turnOrOptions === 'number' ? turnOrOptions : (turnOrOptions.turn ?? 0);
  const highlightBoost = typeof turnOrOptions === 'number' ? sunBoost : (turnOrOptions.sunBoost ?? 4);
  return project(p.width, p.height, turnDeg, (c, r, _dir, out) => {
    const k = (r * p.width + c) * 4;
    const R = p.data[k] / 255;
    const G = p.data[k + 1] / 255;
    const B = p.data[k + 2] / 255;
    const boost = Math.max(R, G, B) > 0.97 ? highlightBoost : 1;
    out.set(srgbToLinear(R) * boost, srgbToLinear(G) * boost, srgbToLinear(B) * boost);
  });
}

export type SunSky = {
  /** sun direction: degrees around (0 = from the camera side, 90 = from screen right) and above the horizon */
  azimuth: number;
  elevation: number;
  /** sun irradiance relative to the sky's */
  sun: number;
  /** angular radius of the sun's disc in degrees: larger is a softer, hazier sun */
  size: number;
};

/** A clear day: warm sun, blue sky brighter towards the horizon, grey-brown ground. */
export function sunSkySH(s: SunSky): EnvSH {
  const sunDir = new THREE.Vector3(
    Math.sin(THREE.MathUtils.degToRad(s.azimuth)) * Math.cos(THREE.MathUtils.degToRad(s.elevation)),
    Math.sin(THREE.MathUtils.degToRad(s.elevation)),
    Math.cos(THREE.MathUtils.degToRad(s.azimuth)) * Math.cos(THREE.MathUtils.degToRad(s.elevation)),
  );
  const cosSize = Math.cos(THREE.MathUtils.degToRad(s.size));
  const discSolidAngle = 2 * Math.PI * (1 - cosSize);
  const sunColour = new THREE.Vector3(1.0, 0.92, 0.8);
  const zenith = new THREE.Vector3(0.25, 0.42, 0.8);
  const horizon = new THREE.Vector3(0.7, 0.8, 0.95);
  const ground = new THREE.Vector3(0.22, 0.2, 0.17);
  // sky radiance is ~0.5 on average, so the disc's radiance is set to give `sun` times that much irradiance
  const sunRadiance = (s.sun * 0.5 * Math.PI) / discSolidAngle;
  return project(256, 128, 0, (_c, _r, dir, out) => {
    if (dir.y >= 0) out.lerpVectors(horizon, zenith, Math.pow(dir.y, 0.6));
    else out.copy(ground);
    if (dir.dot(sunDir) > cosSize) out.addScaledVector(sunColour, sunRadiance);
  });
}
