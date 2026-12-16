// A loaded avatar: splats skinned by a VRM's skeleton, shaped like three-vrm's VRM.
import * as THREE from 'three';
import type { SplatMesh } from '@sparkjsdev/spark';
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm';
import type { EnvSH } from './envLight.ts';
import type { GvrmManifest } from './format.ts';
import type { HelperBones } from './helperBones.ts';
import { mixamoClip } from './mixamo.ts';
import { normalTexture } from './normals.ts';
import { Relight, type Relighting } from './relight.ts';
import { updateSkinning, type Skinned, type Top4 } from './skinning.ts';
import { untwistArms } from './untwist.ts';
import { isVrma, vrmaClip } from './vrma.ts';

/**
 * What to play: a Mixamo FBX (its URL, its bytes, or FBXLoader's group of it), retargeted to this avatar; a .vrma (its URL or
 * its bytes); a clip made for `gvrm.vrm`; or a function that makes one.
 */
export type ClipSource = string | ArrayBuffer | THREE.Group | THREE.AnimationClip | ((vrm: VRM, floorY: number, bindPose: ReadonlyMap<VRMHumanBoneName, THREE.Quaternion>) => THREE.AnimationClip);

export type ClipOptions = {
  /** a Mixamo clip: keep hands, toes and head out of the floor (default true) */
  floor?: boolean;
};

export type PlayOptions = ClipOptions & {
  /** cross-fade from the current clip, in seconds (default 0.3) */
  fade?: number;
  /** THREE.LoopRepeat (default) or THREE.LoopOnce */
  loop?: THREE.AnimationActionLoopStyles;
};

export type LightingOptions = {
  /** 0: the scan as captured .. 1: relit (default 0.5) */
  amount?: number;
  /** overall brightness (default 1) */
  exposure?: number;
  /** how much of the environment's colour to keep (default 0.35) */
  tint?: number;
};

/** Something that goes with the avatar, e.g. modifiers on its splats: see GVRM.add */
export type GVRMPart = {
  /** every frame, once the bones (the helpers included) are in place and before the splats are skinned */
  update?(delta: number, renderer: THREE.WebGLRenderer): void;
  dispose?(): void;
};

export type Helpers = Pick<HelperBones, 'specs' | 'bones' | 'update'>;

/** what the loader makes a GVRM of */
export type GVRMParts = { manifest: GvrmManifest; vrm: VRM; splats: SplatMesh; skinned: Skinned; rig: Top4; rigRaw?: Top4; normals?: Float32Array; helpers?: Helpers };

export class GVRM {
  /** add this to your scene; move, turn and scale it freely */
  readonly scene = new THREE.Group();
  readonly splats: SplatMesh;
  /** the skeleton: pose it by hand through `vrm.humanoid` */
  readonly vrm: VRM;
  readonly mixer: THREE.AnimationMixer;
  readonly manifest: GvrmManifest;
  /** per splat its four bones (indices into `skinned.bones`) and weights */
  readonly rig: Top4;
  readonly rigRaw?: Top4;
  /** the bones that move the splats, the helpers last; `boneRestInv`: the inverses of their bind matrices, in the splats' frame */
  readonly skinned: Skinned;
  readonly helpers?: Helpers;
  /** the soles' height in the VRM's own space: where retargeted clips put the feet */
  readonly floorY: number;
  /** move the upper arms' twist in Mixamo clips to the forearms, so that sleeves do not roll (set before the first clip) */
  untwistClips = true;

  /** the bind pose, as the normalized bones' rotations */
  protected readonly bindPose = new Map<VRMHumanBoneName, THREE.Quaternion>();
  protected storedNormals?: Float32Array;
  protected relighting?: Relighting;
  private readonly lighting: Required<LightingOptions> = { amount: 0.5, exposure: 1, tint: 0.35 };
  private readonly parts: GVRMPart[] = [];
  private readonly clips = new Map<string, Promise<THREE.AnimationClip>>();
  private readonly sourceIds = new Map<unknown, number>();
  private action?: THREE.AnimationAction;
  private cut = false;
  private request = 0;

  constructor(parts: GVRMParts) {
    this.manifest = parts.manifest;
    this.vrm = parts.vrm;
    this.splats = parts.splats;
    this.skinned = parts.skinned;
    this.rig = parts.rig;
    this.rigRaw = parts.rigRaw;
    this.storedNormals = parts.normals;
    this.helpers = parts.helpers;
    this.mixer = new THREE.AnimationMixer(parts.vrm.scene);
    this.scene.name = 'GVRM';
    this.scene.add(parts.splats, parts.vrm.scene);
    const { scale, floorY } = { scale: 1, floorY: 0, ...parts.manifest.body };
    if (scale > 0) this.scene.scale.setScalar(scale);
    this.floorY = floorY;
    for (const name of Object.keys(parts.vrm.humanoid.humanBones) as VRMHumanBoneName[]) {
      const node = parts.vrm.humanoid.getNormalizedBoneNode(name);
      if (node) this.bindPose.set(name, node.quaternion.clone());
    }
  }

  get splatCount(): number { return this.manifest.splats.count; }

  /** the spherical harmonics' degree to draw, 0..3 */
  get shDegree(): number { return this.splats.maxSh; }
  set shDegree(degree: number) { this.splats.maxSh = degree; this.splats.updateGenerator(); }

  /** turn the view-dependent colour with the body (default); false: leave it as in the bind pose, as Spark does */
  get turnSh(): boolean { return this.skinned.turnSh; }
  set turnSh(on: boolean) { this.skinned.turnSh = on; this.splats.updateGenerator(); }

  /** have `part` updated with the avatar every frame and disposed of with it, in the order added */
  add<T extends GVRMPart>(part: T): T { this.parts.push(part); return part; }

  /** the clip `source` gives for this avatar, not played (for `mixer`); made once per source and options */
  retargetClip(source: ClipSource, options: ClipOptions = {}): Promise<THREE.AnimationClip> {
    const key = this.clipKey(source, options);
    let clip = this.clips.get(key);
    if (!clip) {
      clip = this.makeClip(source, options);
      clip.catch(() => this.clips.delete(key));
      this.clips.set(key, clip);
    }
    return clip;
  }

  protected clipKey(source: ClipSource, options: ClipOptions): string {
    if (typeof source !== 'string' && !this.sourceIds.has(source)) this.sourceIds.set(source, this.sourceIds.size);
    return JSON.stringify([typeof source === 'string' ? source : this.sourceIds.get(source), options.floor ?? true, this.untwistClips]);
  }

  protected async makeClip(source: ClipSource, options: ClipOptions): Promise<THREE.AnimationClip> {
    if (source instanceof THREE.AnimationClip) return source;
    if (isVrma(source)) return vrmaClip(source, this.vrm);
    const clip = typeof source === 'function' ? source(this.vrm, this.floorY, this.bindPose) : await mixamoClip(source, this.vrm, { floorY: this.floorY, floor: options.floor });
    return this.untwistClips ? untwistArms(clip, this.vrm, this.bindPose) : clip;
  }

  async playAnimation(source: ClipSource, options: PlayOptions = {}): Promise<THREE.AnimationAction> {
    const request = ++this.request, clip = await this.retargetClip(source, options);
    if (request !== this.request) return this.action!; // a newer call came while this one was loading
    const still = typeof source === 'function', fade = options.fade ?? (still || this.cut ? 0 : 0.3), next = this.mixer.clipAction(clip);
    if (options.loop !== undefined) next.setLoop(options.loop, Number.POSITIVE_INFINITY);
    if (this.action && this.action !== next) this.action.fadeOut(fade);
    next.reset().setEffectiveWeight(1);
    if (fade > 0) next.fadeIn(fade);
    this.action = next.play();
    this.cut = still;
    return next;
  }

  /** stop, and stand in the bind pose */
  stopAnimation(): void {
    this.request++;
    this.action?.stop();
    this.action = undefined;
    this.resetPose();
  }

  /** every bone back to the bind pose */
  resetPose(): void {
    const { humanoid } = this.vrm;
    humanoid.resetNormalizedPose();
    for (const [name, q] of this.bindPose) humanoid.getNormalizedBoneNode(name)?.quaternion.copy(q);
    humanoid.update();
  }

  /** one bone turned by x, y, z degrees from the bind pose */
  setBoneRotation(bone: VRMHumanBoneName, x: number, y: number, z: number): void {
    const node = this.vrm.humanoid.getNormalizedBoneNode(bone), bind = this.bindPose.get(bone);
    if (!node || !bind) return;
    node.quaternion.copy(bind).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...[x, y, z].map(THREE.MathUtils.degToRad) as [number, number, number])));
    this.vrm.humanoid.update();
  }

  /**
   * Relight the avatar by an environment: `panoramaSH(await loadPanoramaPixels(url))`, or `sunSkySH(...)`; null turns it off.
   * Options left out keep their last value, and options alone change just those.
   */
  setLighting(options: LightingOptions): void;
  setLighting(env: EnvSH | null, options?: LightingOptions): void;
  setLighting(envOrOptions: EnvSH | LightingOptions | null, options: LightingOptions = {}): void {
    const env = envOrOptions && 'coeffs' in envOrOptions ? envOrOptions : undefined;
    if (envOrOptions && !env) options = envOrOptions as LightingOptions;
    for (const k of ['amount', 'exposure', 'tint'] as const) if (options[k] !== undefined) this.lighting[k] = options[k];
    if (envOrOptions === null) { this.relighting?.setMode('off'); return; }
    if (env) this.relighting ??= this.makeRelighting();
    if (!this.relighting) return;
    for (const k of ['amount', 'exposure', 'tint'] as const) this.relighting[k].value = this.lighting[k];
    if (!env) return;
    this.relighting.setEnvironment(env);
    this.relighting.setMode('env');
  }

  /** per-splat normals (n x 3), in the splats' frame and the bind pose */
  normals(): Float32Array {
    if (!this.storedNormals) throw new Error('gvrm: the file has no normals to relight it by');
    return this.storedNormals;
  }

  protected makeRelighting(): Relighting {
    const normals = normalTexture(this.normals(), this.splats);
    this.add({ dispose: () => normals.texture.dispose() });
    return new Relight(this.splats, normals);
  }

  /** once a frame, before rendering; `delta` in seconds */
  update(delta: number, renderer: THREE.WebGLRenderer): void {
    this.animate(delta);
    this.scene.updateMatrixWorld(true);
    const { skinned, splats } = this;
    // read every frame: the avatar may have been moved
    skinned.splatInv.copy(splats.matrixWorld).invert();
    this.helpers?.update(splats.matrixWorld, skinned.splatInv, skinned.bones, skinned.boneRestInv);
    for (const part of this.parts) part.update?.(delta, renderer);
    updateSkinning(renderer, skinned.skinning, skinned.bones, skinned.splatInv, skinned.boneRestInv);
  }

  /** the skeleton's pose for this frame */
  protected animate(delta: number): void {
    this.mixer.update(delta);
    this.vrm.update(delta);
  }

  /** free the GPU resources; the avatar is not to be used afterwards */
  dispose(): void {
    this.mixer.stopAllAction();
    for (const part of this.parts) part.dispose?.();
    this.scene.removeFromParent();
    this.splats.dispose();
    this.vrm.scene.traverse((o) => {
      const { geometry, material } = o as THREE.Mesh;
      geometry?.dispose();
      for (const m of [material].flat()) m?.dispose();
    });
  }
}
