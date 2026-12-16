// A .gvrm avatar in PlayCanvas: a GSplatContainer whose read code skins the splats on the GPU. On WebGPU PlayCanvas also
// sorts on the GPU, from the skinned splats; on WebGL2 its sort gets centres from the CPU.
import {
  ADDRESS_CLAMP_TO_EDGE, BoundingBox, Entity, FILTER_NEAREST, FloatPacking, GSplatContainer, GSplatFormat, Mat4, PIXELFORMAT_RGBA16F, PIXELFORMAT_RGBA32F, PIXELFORMAT_RGBA32U,
  PIXELFORMAT_RGBA8U, Texture, Vec3, WORKBUFFER_UPDATE_ALWAYS, type AppBase, type CameraComponent,
} from 'playcanvas';
import { GvrmRig } from '../../_core/src/gvrm.ts';
import { SKIN_GLSL, SKIN_WGSL } from './skin.ts';

export class GvrmAvatar extends GvrmRig {
  /** move and turn this: the floor between the feet, facing +Z */
  readonly root = new Entity('gvrm');
  private readonly entity = new Entity('gvrm splats');
  private readonly container: GSplatContainer;
  private readonly bones: Texture;

  static async load(app: AppBase, url: string) {
    return new GvrmAvatar(app, new Uint8Array(await (await fetch(url)).arrayBuffer()));
  }

  constructor(private readonly app: AppBase, bytes: Uint8Array) {
    super(bytes);
    const device = app.graphicsDevice, { count, shDegree, positions, scales, rotations, colors, sh, antialiased } = this.splats;
    const define = `#define GVRM_SH_DEGREE ${shDegree}\n`, shStreams = shDegree ? ['sh0', 'sh1', 'sh2'] : [];
    const format = new GSplatFormat(device, [
      { name: 'dataColor', format: PIXELFORMAT_RGBA16F }, { name: 'dataCenter', format: PIXELFORMAT_RGBA32F }, { name: 'dataScale', format: PIXELFORMAT_RGBA16F }, { name: 'dataRotation', format: PIXELFORMAT_RGBA32F },
      { name: 'skinSlots', format: PIXELFORMAT_RGBA8U }, { name: 'skinWeights', format: PIXELFORMAT_RGBA32F }, ...shStreams.map((name) => ({ name, format: PIXELFORMAT_RGBA32U })),
    ], { readGLSL: define + SKIN_GLSL, readWGSL: define + SKIN_WGSL });
    this.container = new GSplatContainer(device, count, format);
    const fill = (name: string, write: (data: any) => void) => { const t = this.container.getTexture(name)!; write(t.lock()); t.unlock(); }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const half = FloatPacking.float2Half, spread = (data: Float32Array | Uint16Array, from: Float32Array, to = (v: number) => v) => { for (let i = 0; i < count * 3; i++) data[i + Math.floor(i / 3)] = to(from[i]); };
    fill('dataColor', (d: Uint16Array) => colors.forEach((v, i) => (d[i] = half(shDegree ? v : Math.max(0, v)))));
    fill('dataCenter', (d: Float32Array) => spread(d, positions));
    fill('dataScale', (d: Uint16Array) => spread(d, scales, half));
    fill('dataRotation', (d: Float32Array) => d.set(rotations));
    fill('skinSlots', (d: Uint8Array) => d.set(this.file.skinJoints));
    fill('skinWeights', (d: Float32Array) => this.file.skinWeights.forEach((w, i) => (d[i] = w / 255)));
    const bytesPer = ((shDegree + 1) ** 2 - 1) * 3;
    shStreams.forEach((name, part) => fill(name, (d: Uint32Array) => {
      const out = new Uint8Array(d.buffer, d.byteOffset, d.byteLength).fill(128);
      for (let i = 0; i < count; i++) out.set(sh.subarray(i * bytesPer + part * 16, i * bytesPer + Math.min(bytesPer, part * 16 + 16)), i * 16);
    }));

    this.bones = new Texture(device, { name: 'gvrmBones', width: 2 * this.motions.length, height: 1, format: PIXELFORMAT_RGBA32F, mipmaps: false, minFilter: FILTER_NEAREST, magFilter: FILTER_NEAREST, addressU: ADDRESS_CLAMP_TO_EDGE, addressV: ADDRESS_CLAMP_TO_EDGE });
    this.container.aabb = new BoundingBox(new Vec3(0, 1, 0), new Vec3(2.5, 2.5, 2.5)); // a body's reach

    this.root.addChild(this.entity);
    this.entity.setLocalPosition(...this.place.t);
    this.entity.setLocalRotation(...this.place.q);
    const splat = this.entity.addComponent('gsplat', { unified: true }) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    splat.setParameter('gvrmBones', this.bones);
    splat.setParameter('gvrmCamera', [0, 0, 0]);
    splat.resource = this.container;
    splat.workBufferUpdate = WORKBUFFER_UPDATE_ALWAYS;
    app.root.addChild(this.root);
    // scene-wide in PlayCanvas: gsplat's 0.3 px blur with its opacity compensation, and no culling of faint splats
    Object.assign((app.scene as any).gsplat, { minContribution: 0, ...(antialiased ? { antiAlias: true, antiAliasFilterSize: 0.3 } : {}) }); // eslint-disable-line @typescript-eslint/no-explicit-any
    this.update();
  }

  /** pose the splats as the skeleton is: call once a frame, after posing it */
  override update() {
    super.update();
    if (!this.bones) return; // GvrmRig's constructor
    (this.bones.lock() as Float32Array).set(this.dualQuaternions); this.bones.unlock();
    const camera = this.app.root.findComponent('camera') as CameraComponent | null;
    if (camera) {
      const p = new Mat4().copy(this.entity.getWorldTransform()).invert().transformPoint(camera.entity.getPosition());
      (this.entity as any).gsplat.setParameter('gvrmCamera', [p.x, p.y, p.z]); // eslint-disable-line @typescript-eslint/no-explicit-any
    }
    if (!this.app.graphicsDevice.isWebGPU) {
      this.blendCentres(this.container.centers, 3);
      this.container.update(this.splats.count, true);
    }
  }

  destroy() {
    this.root.destroy(); this.container.destroy(); this.bones.destroy();
  }
}
