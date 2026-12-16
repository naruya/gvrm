import { Application, Color, createGraphicsDevice, DEVICETYPE_WEBGL2, DEVICETYPE_WEBGPU, Entity, FILLMODE_FILL_WINDOW, FILLMODE_NONE, RESOLUTION_AUTO, RESOLUTION_FIXED, Vec3 } from 'playcanvas';
import { loadCrowd } from '../../_core/src/demo.ts';
import { GvrmAvatar } from './avatar.ts';

const canvas = document.querySelector('canvas')!;
const graphicsDevice = await createGraphicsDevice(canvas, { deviceTypes: location.search.includes('webgl') ? [DEVICETYPE_WEBGL2] : [DEVICETYPE_WEBGPU, DEVICETYPE_WEBGL2], antialias: false });
const app = new Application(canvas, { graphicsDevice } as ConstructorParameters<typeof Application>[1]);
app.setCanvasFillMode(FILLMODE_FILL_WINDOW);
app.setCanvasResolution(RESOLUTION_AUTO);
app.start();

const crowd = await loadCrowd((url) => GvrmAvatar.load(app, url), (avatar, x, z) => avatar.root.setPosition(x, 0, z));

const camera = new Entity('camera'), target = new Vec3(0, 0.87, 0);
camera.addComponent('camera', { clearColor: new Color(0, 0, 0), fov: 45, nearClip: 0.01 });
app.root.addChild(camera);
let yaw = 0, pitch = 0.07, distance = crowd.distance;
const orbit = () => { camera.setPosition(distance * Math.cos(pitch) * Math.sin(yaw), target.y + distance * Math.sin(pitch), distance * Math.cos(pitch) * Math.cos(yaw)); camera.lookAt(target); };
canvas.addEventListener('pointermove', (e) => { if (e.buttons) { yaw -= e.movementX * 0.006; pitch = Math.max(-1.5, Math.min(1.5, pitch + e.movementY * 0.006)); orbit(); } });
canvas.addEventListener('wheel', (e) => { distance *= 1 + e.deltaY * 0.001; orbit(); });
orbit();

app.on('update', (seconds: number) => crowd.update(seconds));
addEventListener('resize', () => app.resizeCanvas());

// for checks from the console
Object.assign(window, { gvrm: { ...crowd, look: (p: number[], t: number[]) => { camera.setPosition(p[0], p[1], p[2]); camera.lookAt(t[0], t[1], t[2]); }, resize: (w: number, h: number) => { app.setCanvasFillMode(FILLMODE_NONE, w, h); app.setCanvasResolution(RESOLUTION_FIXED, w, h); }, device: (graphicsDevice as unknown as { wgpu?: unknown }).wgpu } });
