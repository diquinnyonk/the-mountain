import * as THREE from 'three';

/**
 * Ropes, cords and guylines. Each is a ribbon turned to face the camera and shaded as a
 * round, twisted cord by the scene's own lights, so it catches the sun, goes dark at night
 * and lights up in a headlamp. It has a real thickness up close; far away it never gets
 * thinner than a pixel but fades instead, so it does not break up into dashes.
 */
const viewportHeight = { value: 720 };
const vp = new THREE.Vector4();

function ropeMaterial(radius: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, side: THREE.DoubleSide, transparent: true, depthWrite: false });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uRopeH = viewportHeight;
    sh.uniforms.uRopeR = { value: radius };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec3 aTangent;
attribute vec2 aRope; // x = side (-1, 1), y = metres along
uniform float uRopeH, uRopeR;
varying vec2 vRope;
varying vec3 vRopeSide, vRopeOut;
varying float vRopeFade, vRopePx;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
{
  vec3 along = normalize((modelViewMatrix * vec4(aTangent, 0.0)).xyz);
  vec3 toEye = normalize(-mvPosition.xyz);
  vec3 sd = cross(along, toEye);
  sd = dot(sd, sd) > 1e-8 ? normalize(sd) : vec3(1.0, 0.0, 0.0);
  float px = max(0.01, -mvPosition.z) * 2.0 / (projectionMatrix[1][1] * uRopeH); // metres per pixel
  float hw = max(uRopeR, 0.6 * px);
  mvPosition.xyz += sd * aRope.x * hw;
  gl_Position = projectionMatrix * mvPosition;
  vRope = aRope;
  vRopeSide = sd;
  vRopeOut = normalize(cross(sd, along));
  vRopeFade = clamp(sqrt(uRopeR / hw), 0.3, 1.0);
  vRopePx = px;
}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 vRope;
varying vec3 vRopeSide, vRopeOut;
varying float vRopeFade, vRopePx;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  // The lay of the strands: diagonal grooves, gone once they are smaller than a pixel.
  float lay = sin(vRope.y * 190.0 + vRope.x * 1.6);
  diffuseColor.rgb *= 1.0 - (0.22 - 0.22 * lay) * (1.0 - smoothstep(0.003, 0.012, vRopePx));
  diffuseColor.a *= vRopeFade;
}`)
      .replace('#include <normal_fragment_begin>', `
  float ropeS = clamp(vRope.x, -0.98, 0.98);
  vec3 ropeOut = dot(vRopeOut, vViewPosition) < 0.0 ? -vRopeOut : vRopeOut;
  vec3 normal = normalize(vRopeSide * ropeS + ropeOut * sqrt(1.0 - ropeS * ropeS));
  vec3 nonPerturbedNormal = normal;`);
  };
  m.customProgramCacheKey = () => 'rope';
  return m;
}

export interface RopeOptions {
  /** Radius in metres. */
  radius?: number;
  /** One colour, or an RGB triple per point. */
  color?: THREE.ColorRepresentation;
  colors?: Float32Array;
}

/** Indices per span between two neighbouring points, for setting a draw range. */
export const ROPE_INDICES = 6;

/** Cords through one or more runs of points, as a single mesh. */
export function ropeMesh(runs: THREE.Vector3[][], o: RopeOptions = {}): THREE.Mesh {
  const total = runs.reduce((s, r) => s + r.length, 0);
  const pos = new Float32Array(total * 6), tan = new Float32Array(total * 6), nor = new Float32Array(total * 6);
  const col = new Float32Array(total * 6), rope = new Float32Array(total * 4);
  const idx: number[] = [];
  const c = new THREE.Color(o.color ?? 0xffffff), t = new THREE.Vector3();
  let k = 0;
  for (const run of runs) {
    let along = 0;
    for (let i = 0; i < run.length; i++) {
      const p = run[i];
      t.subVectors(run[Math.min(run.length - 1, i + 1)], run[Math.max(0, i - 1)]).normalize();
      if (i > 0) along += p.distanceTo(run[i - 1]);
      for (const side of [-1, 1]) {
        const v = k * 2 + (side > 0 ? 1 : 0);
        pos.set([p.x, p.y, p.z], v * 3);
        tan.set([t.x, t.y, t.z], v * 3);
        nor.set([0, 1, 0], v * 3);
        if (o.colors) col.set(o.colors.subarray(k * 3, k * 3 + 3), v * 3);
        else col.set([c.r, c.g, c.b], v * 3);
        rope.set([side, along], v * 2);
      }
      if (i < run.length - 1) idx.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 1, k * 2 + 3, k * 2 + 2);
      k++;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aTangent', new THREE.BufferAttribute(tan, 3));
  g.setAttribute('aRope', new THREE.BufferAttribute(rope, 2));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, ropeMaterial(o.radius ?? 0.006));
  mesh.renderOrder = 2;
  mesh.userData.noOcclusion = true;
  mesh.onBeforeRender = (r) => { viewportHeight.value = r.getCurrentViewport(vp).w || 720; };
  return mesh;
}
