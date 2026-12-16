// What the engines' demo pages share: ?gvrm=a.gvrm,b.gvrm&anim=dance.fbx&n=10 (n avatars, the files in turn, five a row).
import { MotionClip, type GvrmRig } from './gvrm.ts';

export async function loadCrowd<A extends GvrmRig>(load: (url: string) => Promise<A>, place: (avatar: A, x: number, z: number) => void) {
  const query = new URLSearchParams(location.search), files = (query.get('gvrm') ?? new URL('../../_assets/sample.gvrm', import.meta.url).href).split(','), anim = query.get('anim') ?? (query.has('gvrm') ? null : new URL('../../_assets/dance.fbx', import.meta.url).href);
  const n = Number(query.get('n') ?? files.length), columns = Math.min(n, 5), rows = Math.ceil(n / 5), avatars: A[] = [];
  for (let i = 0; i < n; i++) {
    avatars.push(await load(files[i % files.length]));
    place(avatars[i], (i % 5) - (columns - 1) / 2, 1.2 * ((rows - 1) / 2 - Math.floor(i / 5)));
  }
  const clip = anim ? await MotionClip.load(anim) : null;
  let time = 0;
  return {
    avatars,
    /** how far back a 45 degree camera sees all of them */
    distance: Math.max(3.2, columns + 1.5),
    /** pose every avatar, each a little further into the clip */
    update(seconds: number) {
      time += seconds;
      avatars.forEach((a, i) => { clip?.apply(a.skeleton, (time + i * 0.37) % clip.duration); a.update(); });
    },
  };
}
