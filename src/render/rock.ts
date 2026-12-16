import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Rng } from '../core/rng';
import { wearTexture } from './wear';

/**
 * Broken rock. A rounded blob is cut by a handful of random planes, the way rock splits
 * along joints, which leaves the flat cleaved faces and sharp edges of real scree and
 * blocks (a jittered sphere reads as a lump; a dodecahedron reads as a die).
 */
export function rockGeometry(seed: string, detail = 1, cuts = 6): THREE.BufferGeometry {
  const rng = new Rng(seed);
  let geo: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  geo = mergeVertices(geo);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const planes: { n: THREE.Vector3; d: number }[] = [];
  for (let k = 0; k < cuts; k++) {
    const n = new THREE.Vector3(rng.range(-1, 1), rng.range(-0.6, 1), rng.range(-1, 1)).normalize();
    planes.push({ n, d: rng.range(0.3, 0.72) });
  }
  // The underside is flat: it sits on the ground.
  planes.push({ n: new THREE.Vector3(0, -1, 0), d: rng.range(0.25, 0.45) });
  // Lumpy before it is cut, so the cleaved faces meet at uneven angles.
  const lump = [0, 1, 2].map(() => new THREE.Vector3(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)).normalize());
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const dir = v.clone().normalize();
    v.multiplyScalar(1 + lump.reduce((a, l, i) => a + Math.max(0, dir.dot(l)) * (0.35 - i * 0.1), 0) + rng.range(-0.05, 0.05));
    for (const pl of planes) {
      const over = v.dot(pl.n) - pl.d;
      if (over > 0) v.addScaledVector(pl.n, -over);
    }
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo = geo.toNonIndexed();
  geo.computeVertexNormals();
  return geo;
}

/**
 * Rock surface for any standard material (instanced or not): grain at two scales, faint
 * bedding planes, dark fractures, darker where the rock meets the ground, and snow lying
 * on the faces that point up. Works from world position and the facet normal, so it needs
 * no UVs and does not stretch.
 */
export function rockSurface<M extends THREE.MeshStandardMaterial>(m: M, snow = 1): M {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uRockGrain = { value: wearTexture() };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRockW;\nvarying float vRockY;')
      .replace('#include <project_vertex>', `#include <project_vertex>
{
  vec4 rw = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  rw = instanceMatrix * rw;
#endif
  vRockW = (modelMatrix * rw).xyz;
  vRockY = transformed.y;
}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D uRockGrain;
varying vec3 vRockW;
varying float vRockY;
float rockSnow;
vec4 rockTri(vec3 p, vec3 w) {
  return texture2D(uRockGrain, p.yz) * w.x + texture2D(uRockGrain, p.xz + 0.31) * w.y + texture2D(uRockGrain, p.xy + 0.67) * w.z;
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  // Facet normal from view-space position (small numbers near the camera; world
  // coordinates here are thousands of metres and their derivatives are noisy), turned to world.
  vec3 fn = normalize((vec4(normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition))), 0.0) * viewMatrix).xyz);
  vec3 bw = pow(abs(fn), vec3(4.0));
  bw /= bw.x + bw.y + bw.z;
  float g1 = rockTri(vRockW / 2.7, bw).r;
  float g2 = rockTri(vRockW / 1.3, bw).r;
  float cr = rockTri(vRockW / 1.9 + 0.5, bw).r;
  float crack = smoothstep(0.93, 0.99, 1.0 - abs(cr * 2.0 - 1.0));
  float bed = sin(dot(vRockW, vec3(0.28, 0.95, 0.12)) * 3.4 + g1 * 5.0) * 0.5 + 0.5;
  vec3 c = diffuseColor.rgb * mix(0.7, 1.25, g1 * 0.55 + g2 * 0.45) * mix(0.86, 1.1, bed);
  c *= 1.0 - crack * 0.6;
  // Contact shadow and dirt where the rock sits in the ground.
  c *= mix(0.55, 1.0, smoothstep(-0.55, 0.05, vRockY));
  // Snow lies in patches on the flattest tops.
  rockSnow = smoothstep(0.72, 0.9, fn.y + (g1 - 0.5) * 0.3) * smoothstep(0.35, 0.6, g2) * ${snow.toFixed(3)}
    * (0.45 + 0.55 * smoothstep(5200.0, 5900.0, vRockW.y));
  diffuseColor.rgb = mix(c, vec3(0.86, 0.89, 0.94), rockSnow);
}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.72, rockSnow);');
  };
  m.customProgramCacheKey = () => `rock-${snow}`;
  m.needsUpdate = true;
  return m;
}
