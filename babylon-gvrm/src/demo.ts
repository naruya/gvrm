import '@babylonjs/core/Engines/WebGPU/Extensions/index.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Scene } from '@babylonjs/core/scene.js';
import { loadCrowd } from '../../_core/src/demo.ts';
import { GvrmAvatar } from './avatar.ts';

const canvas = document.querySelector('canvas')!;
let engine: Engine | WebGPUEngine;
if (navigator.gpu && !location.search.includes('webgl')) await (engine = new WebGPUEngine(canvas)).initAsync();
else engine = new Engine(canvas, true);

const scene = new Scene(engine);
scene.useRightHandedSystem = true;
scene.clearColor = new Color4(0, 0, 0, 1);

const crowd = await loadCrowd((url) => GvrmAvatar.load(scene, url), (avatar, x, z) => avatar.root.position.set(x, 0, z));

const camera = new ArcRotateCamera('camera', Math.PI / 2, 1.5, crowd.distance, new Vector3(0, 0.87, 0), scene);
camera.fov = Math.PI / 4; camera.minZ = 0.01; camera.wheelPrecision = 100;
camera.attachControl(canvas);

engine.runRenderLoop(() => { crowd.update(engine.getDeltaTime() / 1000); scene.render(); });
addEventListener('resize', () => engine.resize());

// for checks from the console
Object.assign(window, { gvrm: { ...crowd, look: (p: number[], target: number[]) => { camera.setTarget(Vector3.FromArray(target)); camera.setPosition(Vector3.FromArray(p)); }, resize: (w: number, h: number) => engine.setSize(w, h), device: (engine as unknown as { _device?: unknown })._device } });
