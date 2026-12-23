import * as THREE from 'three';
import { haze } from './haze';

/**
 * Lamplight in the tents after dark: about half of them have someone awake, and the fabric
 * glows in its own colour, brightest low down around the lamp. Wraps whatever shader changes
 * the material already carries. Expects an instanced tent fly.
 */
export function addTentGlow<T extends THREE.MeshStandardMaterial>(mat: T): T {
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    sh.uniforms.uTentNight = haze.night;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTentPos;\nvarying float vTentLit;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vTentPos = position;
vTentLit = 0.0;
#ifdef USE_INSTANCING
{
  float h = fract(sin(dot(floor(instanceMatrix[3].xz), vec2(12.9898, 78.233))) * 43758.5453);
  vTentLit = step(0.45, h) * (0.6 + 0.4 * fract(h * 17.0));
}
#endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTentNight;\nvarying vec3 vTentPos;\nvarying float vTentLit;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  float d = length(vTentPos - vec3(0.15, 0.35, 0.1));
  float glow = 0.35 + 1.1 / (1.0 + 5.0 * d * d);
  totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.72, 0.42) * glow * vTentLit * uTentNight * 1.5;
}`);
  };
  mat.customProgramCacheKey = () => key() + '-glow';
  return mat;
}
