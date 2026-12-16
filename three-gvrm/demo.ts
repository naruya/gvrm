// ?gvrm=a.gvrm,b.gvrm&n=10&anim=dance.fbx&sh=2&env=panorama.jpg&turnsh=0 (n avatars, the files in turn, five a row)
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SparkRenderer } from '@sparkjsdev/spark';
import { GVRMLoader, loadPanoramaPixels, panoramaSH, type GVRM } from './src/index.ts';

const query = new URLSearchParams(location.search), renderer = new THREE.WebGLRenderer({ canvas: document.querySelector('canvas')! });
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100), controls = new OrbitControls(camera, renderer.domElement), clock = new THREE.Clock();
scene.add(new SparkRenderer({ renderer, premultipliedAlpha: false }));
const resize = () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); };
resize(); addEventListener('resize', resize);

const avatars: GVRM[] = [], files = (query.get('gvrm') ?? new URL('../_assets/sample.gvrm', import.meta.url).href).split(','), anim = query.get('anim') ?? (query.has('gvrm') ? null : new URL('../_assets/dance.fbx', import.meta.url).href), env = query.get('env');
const n = Number(query.get('n') ?? files.length), columns = Math.min(n, 5), rows = Math.ceil(n / 5), distance = Math.max(3.2, columns + 1.5);
camera.position.set(0, 0.87 + distance * 0.07, distance); controls.target.set(0, 0.87, 0); controls.update();
// for checks from the console
Object.assign(window, { viewerDebug: { THREE, renderer, scene, camera, controls, gvrm: () => avatars[n - 1] } });
renderer.setAnimationLoop(() => { const delta = clock.getDelta(); for (const a of avatars) a.update(delta, renderer); renderer.render(scene, camera); });
for (let i = 0; i < n; i++) {
  const avatar = await new GVRMLoader({ shDegree: Number(query.get('sh') ?? 2) }).loadAsync(files[i % files.length]);
  if (query.get('turnsh') === '0') avatar.turnSh = false;
  avatar.scene.position.set((i % 5) - (columns - 1) / 2, 0, 1.2 * ((rows - 1) / 2 - Math.floor(i / 5)));
  scene.add(avatar.scene);
  if (env) avatar.setLighting(panoramaSH(await loadPanoramaPixels(env)));
  if (anim) await avatar.playAnimation(anim);
  avatars.push(avatar);
}
