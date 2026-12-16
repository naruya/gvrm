// A .gvrm avatar in Babylon.js: a GaussianSplattingMesh whose centres, covariances and colours two render passes make every frame. On
// WebGPU Babylon also sorts on the GPU, straight from the pass; on WebGL2 its sort worker gets centres from the CPU.
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { EffectRenderer, EffectWrapper } from '@babylonjs/core/Materials/effectRenderer.js';
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage.js';
import { MultiRenderTarget } from '@babylonjs/core/Materials/Textures/multiRenderTarget.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { GaussianSplattingMesh } from '@babylonjs/core/Meshes/GaussianSplatting/gaussianSplattingMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import '@babylonjs/core/ShadersWGSL/postprocess.vertex.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { GvrmRig } from '../../_core/src/gvrm.ts';
import { colorGlsl, colorWgsl, SKIN_GLSL, SKIN_WGSL } from './skin.ts';

const WIDTH = 1024;

export class GvrmAvatar extends GvrmRig {
  /** move and turn this: the floor between the feet, facing +Z */
  readonly root: TransformNode;
  readonly mesh: GaussianSplattingMesh;
  private readonly webgpu: boolean;
  private readonly inputs: Record<string, RawTexture>;
  private readonly renderer: EffectRenderer;
  private readonly passes: { effect: EffectWrapper; target: MultiRenderTarget }[];
  private readonly centres: Float32Array;
  private readonly bounds: [Vector3, Vector3];

  static async load(scene: Scene, url: string) {
    return new GvrmAvatar(scene, new Uint8Array(await (await fetch(url)).arrayBuffer()));
  }

  constructor(scene: Scene, bytes: Uint8Array) {
    super(bytes);
    if (!scene.useRightHandedSystem) throw new Error('gvrm: set scene.useRightHandedSystem = true');
    const engine = scene.getEngine(), { count, shDegree, positions, colors, sh, antialiased } = this.splats;
    const height = Math.ceil(count / WIDTH), texels = WIDTH * height * 4, { FLOAT, HALF, BYTE } = { FLOAT: Constants.TEXTURETYPE_FLOAT, HALF: Constants.TEXTURETYPE_HALF_FLOAT, BYTE: Constants.TEXTURETYPE_UNSIGNED_BYTE }, NEAREST = Constants.TEXTURE_NEAREST_SAMPLINGMODE;
    this.webgpu = engine.isWebGPU;

    const rest = new Float32Array(texels), sigmaA = new Float32Array(texels), sigmaB = new Float32Array(texels), color = new Float32Array(texels);
    const joints = new Float32Array(texels), weights = new Float32Array(texels);
    this.bounds = [new Vector3(Infinity, Infinity, Infinity), new Vector3(-Infinity, -Infinity, -Infinity)];
    for (let i = 0; i < count; i++) {
      const o = i * 4, [xx, xy, xz, yy, yz, zz] = this.covariance(i);
      rest.set(positions.subarray(i * 3, i * 3 + 3), o);
      sigmaA.set([xx, xy, xz, yy], o); sigmaB.set([yz, zz], o);
      const p = Vector3.FromArray(rest, o);
      this.bounds[0].minimizeInPlace(p); this.bounds[1].maximizeInPlace(p);
    }
    // the SH's bytes, 12 texels a splat in a block of 4 x 3
    const bytesPer = ((shDegree + 1) ** 2 - 1) * 3, shBytes = new Uint8Array(shDegree ? texels * 12 : 4);
    if (shDegree) for (let i = 0; i < count; i++) for (let b = 0; b < bytesPer; b++) shBytes[((((i / WIDTH) | 0) * 3 + (b >> 4)) * WIDTH * 4 + (i % WIDTH) * 4 + ((b >> 2) & 3)) * 4 + (b & 3)] = sh[i * bytesPer + b];
    color.set(colors);
    joints.set(this.file.skinJoints);
    this.file.skinWeights.forEach((w, i) => (weights[i] = w / 255));
    this.centres = rest;

    const texture = (data: ArrayBufferView, type: number, w = WIDTH, h = height) => new RawTexture(data, w, h, Constants.TEXTUREFORMAT_RGBA, scene, false, false, NEAREST, type);
    this.inputs = {
      gvrmRest: texture(rest.slice(), FLOAT), gvrmSigmaA: texture(sigmaA, FLOAT), gvrmSigmaB: texture(sigmaB, FLOAT), gvrmSlots: texture(joints, FLOAT), gvrmWeights: texture(weights, FLOAT),
      gvrmBones: texture(this.dualQuaternions, FLOAT, this.motions.length * 2, 1), gvrmColor: texture(color, FLOAT), gvrmSh: shDegree ? texture(shBytes, BYTE, WIDTH * 4, height * 3) : texture(shBytes, BYTE, 1, 1),
    };
    this.renderer = new EffectRenderer(engine);
    const pass = (name: string, types: number[], textures: () => Record<string, BaseTexture>, fragmentShader: string) => {
      const target = new MultiRenderTarget(name, { width: WIDTH, height }, types.length, scene, {
        types, samplingModes: types.map(() => NEAREST), generateMipMaps: false, generateDepthBuffer: false, generateStencilBuffer: false, doNotChangeAspectRatio: true,
      });
      const effect = new EffectWrapper({ engine, name, samplerNames: Object.keys(textures()), uniformNames: ['gvrmCamera'], useShaderStore: false, fragmentShader, shaderLanguage: this.webgpu ? ShaderLanguage.WGSL : ShaderLanguage.GLSL });
      effect.onApplyObservable.add(() => {
        for (const [key, t] of Object.entries(textures())) effect.effect.setTexture(key, t);
        effect.effect.setVector3('gvrmCamera', Vector3.TransformCoordinates(scene.activeCamera?.globalPosition ?? Vector3.Zero(), Matrix.Invert(this.mesh.computeWorldMatrix(true))));
      });
      return { effect, target };
    };
    const { gvrmRest, gvrmSigmaA, gvrmSigmaB, gvrmSlots, gvrmWeights, gvrmBones } = this.inputs;
    const skin = pass('gvrm skin', [FLOAT, HALF, HALF], () => ({ gvrmRest, gvrmSigmaA, gvrmSigmaB, gvrmSlots, gvrmWeights, gvrmBones }), this.webgpu ? SKIN_WGSL : SKIN_GLSL);
    this.passes = [skin];
    if (shDegree) {
      const { gvrmColor, gvrmSh } = this.inputs;
      this.passes.push(pass('gvrm colour', [HALF], () => ({ gvrmCentres: skin.target.textures[0], gvrmColor, gvrmSh, gvrmSlots, gvrmWeights, gvrmBones }), this.webgpu ? colorWgsl(shDegree) : colorGlsl(shDegree)));
    }

    this.root = new TransformNode('gvrm', scene);
    this.mesh = new GaussianSplattingMesh('gvrm splats', null, scene);
    this.mesh.parent = this.root;
    this.mesh.position = new Vector3(...this.place.t);
    this.mesh.rotationQuaternion = new Quaternion(...this.place.q);
    // gsplat's 0.3 px blur with its opacity compensation (Babylon's covariances are of twice the scale: 4 x 0.3)
    if (antialiased) Object.assign(this.mesh.material!, { kernelSize: 1.2, compensation: true });

    const mesh = this.mesh as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const [centres, covA, covB] = skin.target.textures, colours = this.passes[1]?.target.textures[0] ?? this.inputs.gvrmColor;
    mesh._setExternalWorkBuffer(centres, covA, covB, colours, this.centres, count);
    if (this.webgpu) {
      // Babylon keeps external work buffers off its GPU sorter, but the sorter reads exactly this centre texture
      mesh._gpuSortForbidden = false; mesh.useGpuSort = true; mesh._splatIndex = null;
      mesh._textureSize.set(WIDTH, height);
      mesh._enterGpuMode(); mesh._instantiateWorker();
    }
    this.update();
  }

  /** pose the splats as the skeleton is: call once a frame, after posing it */
  override update() {
    super.update();
    if (!this.passes) return; // GvrmRig's constructor
    const { renderer } = this, engine = renderer.engine;
    this.inputs.gvrmBones.update(this.dualQuaternions);
    if (this.passes.every(({ effect }) => effect.effect.isReady())) for (const pass of this.passes) {
      if (this.webgpu) renderer.render(pass.effect, pass.target);
      else {
        const target = pass.target.renderTarget!;
        renderer.saveStates(); renderer.setViewport();
        engine.bindFramebuffer(target);
        engine.bindAttachments((target as unknown as { _attachments: number[] })._attachments);
        renderer.applyEffectWrapper(pass.effect); renderer.draw();
        engine.unBindFramebuffer(target);
        renderer.restoreStates();
      }
    }
    const mesh = this.mesh as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (this.webgpu) {
      const [lo, hi] = this.reach();
      mesh._gpuBoundsMin?.copyFrom(lo); mesh._gpuBoundsMax?.copyFrom(hi);
      mesh._gpuSorter?._boundsMin?.set(lo.asArray()); mesh._gpuSorter?._boundsMax?.set(hi.asArray());
      mesh._gpuDataRevision++;
    } else {
      this.blendCentres(this.centres, 4);
      mesh._worker?.postMessage({ command: 'positionsUpdate', data: this.centres, offset: 0 });
      mesh._forcedSortPending = true;
    }
  }

  dispose() {
    this.root.dispose();
    this.renderer.dispose();
    for (const { effect, target } of this.passes) { effect.dispose(); target.dispose(); }
    Object.values(this.inputs).forEach((t) => t.dispose());
  }

  /** Babylon's covariance of a splat: of twice its scale */
  private covariance(i: number) {
    const { rotations, scales } = this.splats, [x, y, z, w] = rotations.subarray(i * 4, i * 4 + 4), s = scales.subarray(i * 3, i * 3 + 3);
    const m = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)].map((v, k) => v * 2 * s[k % 3]);
    const at = (a: number, b: number) => m[a * 3] * m[b * 3] + m[a * 3 + 1] * m[b * 3 + 1] + m[a * 3 + 2] * m[b * 3 + 2];
    return [at(0, 0), at(0, 1), at(0, 2), at(1, 1), at(1, 2), at(2, 2)];
  }

  /** a box around every place the joints can take the splats to: the sorter's depth range */
  private reach(): [Vector3, Vector3] {
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity), p = new Vector3(), q = new Quaternion(), [a, b] = this.bounds, d = this.dualQuaternions;
    for (let o = 0; o < d.length; o += 8) {
      const [x, y, z, w, X, Y, Z, W] = d.subarray(o, o + 8);
      const t = new Vector3(2 * (X * w - W * x + Z * y - Y * z), 2 * (Y * w - W * y + X * z - Z * x), 2 * (Z * w - W * z + Y * x - X * y));
      q.set(x, y, z, w);
      for (let c = 0; c < 8; c++) {
        p.set(c & 1 ? b.x : a.x, c & 2 ? b.y : a.y, c & 4 ? b.z : a.z).applyRotationQuaternionInPlace(q).addInPlace(t);
        lo.minimizeInPlace(p); hi.maximizeInPlace(p);
      }
    }
    return [lo, hi];
  }
}
