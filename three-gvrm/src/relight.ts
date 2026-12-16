// The splats relit by an environment (envLight.ts), in Spark's world modifier: after the skinning, so the normals turn with the
// body. Relative to the light already in the scan: it moves light to where the environment is brighter.
import * as THREE from 'three';
import { dyno, type SplatMesh } from '@sparkjsdev/spark';
import type { EnvSH } from './envLight.ts';

/** what GVRM.setLighting drives */
export type Relighting = {
  /** 0: the scan as captured .. 1 */
  readonly amount: { value: number };
  readonly exposure: { value: number };
  /** how much of the environment's colour to keep */
  readonly tint: { value: number };
  setEnvironment(env: EnvSH): void;
  setMode(mode: 'env' | 'off'): void;
};

export class Relight implements Relighting {
  readonly amount = dyno.dynoFloat(0.5);
  readonly exposure = dyno.dynoFloat(1);
  readonly tint = dyno.dynoFloat(0.35);
  private readonly on = dyno.dynoInt(0);
  private readonly mean = dyno.dynoFloat(1);
  private readonly sh = Array.from({ length: 9 }, () => dyno.dynoVec3(new THREE.Vector3()));

  /** `normals`: normalTexture()'s */
  constructor(private readonly mesh: SplatMesh, normals: { texture: THREE.DataTexture; width: number }) {
    const inputs = { on: this.on, normals: dyno.dynoSampler2D(normals.texture as THREE.Texture), width: dyno.dynoInt(normals.width), mean: this.mean, amount: this.amount, exposure: this.exposure, tint: this.tint, sh0: this.sh[0], sh1: this.sh[1], sh2: this.sh[2], sh3: this.sh[3], sh4: this.sh[4], sh5: this.sh[5], sh6: this.sh[6], sh7: this.sh[7], sh8: this.sh[8] };
    mesh.worldModifier = dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
      if (!gsplat) throw new Error('no gsplat');
      const lit = new dyno.Dyno({
        inTypes: { gsplat: dyno.Gsplat, on: 'int', normals: 'sampler2D', width: 'int', mean: 'float', amount: 'float', exposure: 'float', tint: 'float', sh0: 'vec3', sh1: 'vec3', sh2: 'vec3', sh3: 'vec3', sh4: 'vec3', sh5: 'vec3', sh6: 'vec3', sh7: 'vec3', sh8: 'vec3' },
        outTypes: { gsplat: dyno.Gsplat },
        inputs: { gsplat, ...inputs },
        statements: ({ inputs: i, outputs: o }) => dyno.unindentLines(`
          ${o.gsplat} = ${i.gsplat};
          if (isGsplatActive(${o.gsplat}.flags) && ${i.on} != 0) {
            int index = ${o.gsplat}.index;
            vec3 n = normalize(quatVec(${o.gsplat}.quaternion, texelFetch(${i.normals}, ivec2(index % ${i.width}, index / ${i.width}), 0).xyz));
            vec3 light = ${i.sh0} + ${i.sh1} * n.y + ${i.sh2} * n.z + ${i.sh3} * n.x
                + ${i.sh4} * (n.x * n.y) + ${i.sh5} * (n.y * n.z) + ${i.sh6} * (3.0 * n.z * n.z - 1.0)
                + ${i.sh7} * (n.x * n.z) + ${i.sh8} * (n.x * n.x - n.y * n.y);
            light = max(light, vec3(0.0)) / max(${i.mean}, 1e-6);
            light = mix(vec3(dot(light, vec3(0.2126, 0.7152, 0.0722))), light, ${i.tint});
            ${o.gsplat}.rgba.rgb *= mix(vec3(1.0), ${i.exposure} * light, ${i.amount});
          }
        `),
      });
      return { gsplat: lit.outputs.gsplat };
    });
    mesh.updateGenerator();
  }

  setEnvironment({ coeffs, mean }: EnvSH) {
    coeffs.forEach((c, k) => (this.sh[k].value = c.clone()));
    this.mean.value = mean;
    this.mesh.updateVersion();
  }

  setMode(mode: 'env' | 'off') {
    this.on.value = mode === 'env' ? 1 : 0;
    this.mesh.updateVersion();
  }
}
