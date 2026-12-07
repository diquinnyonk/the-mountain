import * as THREE from 'three';
import type { Terrain } from '../world/heightmap';

/**
 * Mountain-scale sun shadows. The shadow map only covers ~140 m around the climber, so
 * on its own Lhotse never shades the Western Cwm and the Cwm never falls dark before the
 * summit at dusk. Here each lit pixel marches toward the sun through a heightfield of
 * the whole DEM on the GPU, with a soft penumbra, and dims the sun's direct light.
 */
export const terrainSunUniforms = {
  uTsHeight: { value: null as THREE.Texture | null },
  uTsOrigin: { value: new THREE.Vector2() },
  uTsSize: { value: new THREE.Vector2(1, 1) },
  uTsOffset: { value: 0 },
  uTsMax: { value: 9000 },
  uTsSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uTsEnabled: { value: 0 },
};

/** Upload the DEM as a half-float texture (heights stored relative to the middle of their range for precision). */
export function initTerrainSun(terrain: Terrain) {
  const { width: w, height: h, minHeight, maxHeight } = terrain.meta;
  const offset = Math.round((minHeight + maxHeight) / 2);
  const data = new Uint16Array(w * h);
  const src = terrain.kernelInputs().dem;
  for (let k = 0; k < w * h; k++) {
    let y = src[k];
    // On the summit ridge the drawn surface is sculpted away from the DEM (faces cut tens of
    // metres below it): shadow from the surface actually drawn, or the ridge shades itself.
    if (terrain.isRidgeCell(k)) {
      const x = ((k % w) + 0.5) * terrain.mpp - terrain.halfW, z = (Math.floor(k / w) + 0.5) * terrain.mpp - terrain.halfH;
      y = terrain.baseAt(x, z);
    }
    data[k] = THREE.DataUtils.toHalfFloat(y - offset);
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RedFormat, THREE.HalfFloatType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  const u = terrainSunUniforms;
  u.uTsHeight.value = tex;
  u.uTsOrigin.value.set(-terrain.halfW, -terrain.halfH);
  u.uTsSize.value.set(terrain.halfW * 2, terrain.halfH * 2);
  u.uTsOffset.value = offset;
  u.uTsMax.value = maxHeight + 5;
  u.uTsEnabled.value = 1;
}

const LIGHTS_CHUNK = THREE.ShaderChunk.lights_fragment_begin.replace(
  'getDirectionalLightInfo( directionalLight, directLight );',
  'getDirectionalLightInfo( directionalLight, directLight );\n\t\tdirectLight.color *= tsSun;',
);

/**
 * Add the mountain shadow to a lit material's shader (in onBeforeCompile). `worldPos` is a
 * fragment-shader expression for the world position; when omitted a varying is added.
 */
export function applyTerrainSun(shader: THREE.WebGLProgramParametersWithUniforms, steps: number, worldPos?: string) {
  Object.assign(shader.uniforms, terrainSunUniforms);
  let pos = worldPos;
  if (!pos) {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTsWorld;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvTsWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    pos = 'vTsWorld';
  }
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
${worldPos ? '' : 'varying vec3 vTsWorld;'}
uniform sampler2D uTsHeight;
uniform vec2 uTsOrigin, uTsSize;
uniform float uTsOffset, uTsMax, uTsEnabled;
uniform vec3 uTsSunDir;
float terrainSunShadow(highp vec3 p) {
  if (uTsEnabled < 0.5 || uTsSunDir.y <= -0.02) return 1.0;
  vec3 d = normalize(uTsSunDir);
  float res = 1.0;
  float t = 12.0;
  for (int i = 0; i < ${steps}; i++) {
    highp vec3 q = p + d * t;
    vec2 uv = (q.xz - uTsOrigin) / uTsSize;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0 || q.y > uTsMax) break;
    float hgt = texture2D(uTsHeight, uv).r + uTsOffset;
    // Penumbra of about a degree (the sun is half that, the DEM ~8 m coarse), biased a few metres
    // so the DEM under a slope does not shadow the finer mesh drawn on it.
    res = min(res, smoothstep(-0.006, 0.02, (q.y - hgt + 4.0) / t));
    if (res < 0.01) break;
    t *= ${(Math.pow(9000 / 12, 1 / steps)).toFixed(4)};
  }
  return res;
}`)
    .replace('#include <lights_fragment_begin>', `float tsSun = terrainSunShadow(${pos});\n${LIGHTS_CHUNK}`);
}
