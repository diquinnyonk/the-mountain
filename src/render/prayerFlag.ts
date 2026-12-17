import * as THREE from 'three';
import { Rng } from '../core/rng';

/**
 * Prayer flags as cloth rather than coloured squares: a block-printed panel (border, a
 * round emblem, rows of script) whose ink and colour fade in the sun, whose free edge has
 * frayed into threads and whose body has worn holes. Hanging flags ripple in the wind on
 * the GPU; flags lying on the snow are crumpled and partly drifted over. Everything lives in
 * one small generated texture (R = ink, G = cloth/alpha, B = grain) and two materials, so
 * hundreds of flags are two instanced draws.
 */

const SIZE = 128;
let tex: THREE.DataTexture | null = null;

/** The shared flag texture: R = ink (0 = printed), G = cloth coverage, B = grain noise. */
export function flagTexture(): THREE.DataTexture {
  if (tex) return tex;
  const rng = new Rng('prayer-flag');
  const data = new Uint8Array(SIZE * SIZE * 4);
  const ink = new Float32Array(SIZE * SIZE).fill(1);
  const cloth = new Float32Array(SIZE * SIZE).fill(1);
  const grain = new Float32Array(SIZE * SIZE);
  const idx = (x: number, y: number) => y * SIZE + x;
  const dab = (buf: Float32Array, x: number, y: number, r: number, v: number) => {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const px = Math.round(x + dx), py = Math.round(y + dy);
      if (px < 0 || py < 0 || px >= SIZE || py >= SIZE || dx * dx + dy * dy > r * r + 0.5) continue;
      buf[idx(px, py)] = Math.min(buf[idx(px, py)], v);
    }
  };
  // Grain: weave plus blotchy noise, used for print unevenness and where snow sits.
  const cells = 8, g: number[] = [];
  for (let i = 0; i < cells * cells; i++) g.push(rng.next());
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const fx = (x / SIZE) * cells, fy = (y / SIZE) * cells, ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const at = (a: number, b: number) => g[(b % cells) * cells + (a % cells)];
    const v = (at(ix, iy) * (1 - sx) + at(ix + 1, iy) * sx) * (1 - sy) + (at(ix, iy + 1) * (1 - sx) + at(ix + 1, iy + 1) * sx) * sy;
    grain[idx(x, y)] = v * 0.8 + 0.2 * ((x + y) % 2);
  }
  // Print: a border, a round emblem in the upper middle, and rows of script around it.
  // (Row 0 is the bottom edge, v = 0; the string runs along the top, v = 1.)
  for (let i = 6; i < SIZE - 6; i++) {
    dab(ink, i, 8, 1, 0.1); dab(ink, i, SIZE - 12, 1, 0.1);
    dab(ink, 7, Math.max(8, i), 1, 0.1); dab(ink, SIZE - 8, Math.min(SIZE - 12, i), 1, 0.1);
  }
  const ex = SIZE / 2, ey = SIZE * 0.6, er = 17;
  for (let a = 0; a < Math.PI * 2; a += 0.02) dab(ink, ex + Math.cos(a) * er, ey + Math.sin(a) * er, 1, 0.05);
  for (let k = 0; k < 26; k++) {
    // The emblem's figure: a loose cluster of strokes inside the ring.
    const a = rng.next() * Math.PI * 2, r = rng.next() * er * 0.75;
    const x = ex + Math.cos(a) * r, y = ey + Math.sin(a) * r * 0.7;
    const d = rng.next() * Math.PI, len = 3 + rng.next() * 6;
    for (let t = 0; t < len; t += 0.5) dab(ink, x + Math.cos(d) * t, y + Math.sin(d) * t, 1, 0.08);
  }
  const script = (y0: number, x0: number, x1: number) => {
    let x = x0;
    while (x < x1) {
      const w = 2 + Math.floor(rng.next() * 4);
      dab(ink, x, y0 + 3, 0, 0.15); // the headline each letter hangs from
      for (let k = 0; k < w; k++) dab(ink, x + k, y0 + 3, 0, 0.15);
      for (let k = 0; k < 2; k++) {
        const sx = x + rng.next() * w, len = 2 + rng.next() * 3;
        for (let t = 0; t < len; t += 0.5) dab(ink, sx + t * 0.3, y0 + 3 - t, 0, 0.2);
      }
      x += w + 1 + (rng.chance(0.15) ? 3 : 0);
    }
  };
  for (let y = 14; y < ey - er - 6; y += 7) script(y, 12, SIZE - 12);
  for (let y = Math.round(ey - er); y < ey + er; y += 7) { script(y, 12, ex - er - 4); script(y, ex + er + 4, SIZE - 12); }
  // Wear: the bottom (free) edge frays into threads, and the wind has worn a few holes.
  for (let x = 0; x < SIZE; x++) {
    const fray = 2 + Math.floor(Math.pow(rng.next(), 2) * 14 + 4 * Math.sin(x * 0.11 + 1.3) ** 2);
    const thread = x % 2 === 0 && rng.chance(0.45);
    for (let y = 0; y < fray; y++) if (!thread || y < fray * 0.25) cloth[idx(x, y)] = 0;
  }
  for (let k = 0; k < 5; k++) {
    const hx = 14 + rng.next() * (SIZE - 28), hy = 10 + rng.next() * (SIZE * 0.5), hr = 1.5 + rng.next() * 4;
    for (let y = -8; y <= 8; y++) for (let x = -8; x <= 8; x++) {
      const px = Math.round(hx + x), py = Math.round(hy + y);
      if (px < 0 || py < 0 || px >= SIZE || py >= SIZE) continue;
      if (Math.hypot(x, y * 1.4) < hr * (0.7 + 0.6 * grain[idx(px, py)])) cloth[idx(px, py)] = 0;
    }
  }
  for (let i = 0; i < SIZE * SIZE; i++) {
    // Uneven printing: ink thins where the block didn't press.
    const v = ink[i] < 1 ? Math.min(1, ink[i] + Math.max(0, grain[i] - 0.55) * 1.6) : 1;
    data[i * 4] = Math.round(v * 255);
    data[i * 4 + 1] = cloth[i] * 255;
    data[i * 4 + 2] = Math.round(grain[i] * 255);
    data[i * 4 + 3] = 255;
  }
  tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Seconds, shared by every flag material; advanced as flag meshes are drawn. */
export const flagTime = { value: 0 };
let lastFrame = -1;

/** Flag geometry: hanging from its top edge at the origin, or lying flat (y up). */
export function flagGeometry(kind: 'hang' | 'lie'): THREE.BufferGeometry {
  if (kind === 'hang') return new THREE.PlaneGeometry(0.28, 0.32, 6, 5).translate(0, -0.16, 0);
  return new THREE.PlaneGeometry(0.3, 0.26, 5, 4).rotateX(-Math.PI / 2);
}

/**
 * A flag material. Per instance, `aFlag` (x = sun fading 0..1, y = snow cover 0..1) ages it.
 * Faceted shading (normals from the displaced surface) makes ripples and creases catch light.
 */
export function flagMaterial(kind: 'hang' | 'lie'): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    map: flagTexture(), side: THREE.DoubleSide, roughness: 0.95, alphaTest: 0.5, flatShading: true,
  });
  if (kind === 'lie') { mat.polygonOffset = true; mat.polygonOffsetFactor = -2; mat.polygonOffsetUnits = -2; }
  mat.defines = { [kind === 'hang' ? 'FLAG_HANG' : 'FLAG_LIE']: '' };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uFlagTime = flagTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uFlagTime;\nattribute vec2 aFlag;\nvarying vec2 vFlag;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vFlag = aFlag;
#ifdef USE_INSTANCING
float flagPh = instanceMatrix[3].x * 1.7 + instanceMatrix[3].z * 2.3;
#else
float flagPh = 0.0;
#endif
#ifdef FLAG_HANG
  // Ripples run from the string to the free edge, growing as they go; gusts come and go.
  float hang = clamp(-position.y / 0.32, 0.0, 1.0);
  float gust = 0.6 + 0.4 * sin(uFlagTime * 0.7 + flagPh * 0.3);
  float wave = sin(uFlagTime * 8.0 - hang * 6.0 + position.x * 9.0 + flagPh) * 0.05
             + sin(uFlagTime * 13.0 - hang * 11.0 + position.x * 17.0 + flagPh * 1.3) * 0.02;
  transformed.z += hang * wave * gust;
  transformed.z += hang * hang * 0.1 * gust;
  transformed.y += hang * hang * 0.05 * gust;
#endif
#ifdef FLAG_LIE
  // Creases: the cloth has been wind-crumpled and frozen where it lies.
  transformed.y += 0.012 + (sin(position.x * 31.0 + flagPh) * sin(position.z * 27.0 + flagPh * 1.7)) * 0.016
                 + sin(position.x * 13.0 - position.z * 9.0 + flagPh * 0.6) * 0.01;
#endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFlag;')
      .replace('#include <map_fragment>', `
  vec4 flagTx = texture2D(map, vMapUv);
  // Sun-bleached colour; the ink fades with it.
  vec3 cloth = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15))), 0.18);
  cloth = mix(cloth, vec3(0.8, 0.78, 0.72) * (0.85 + 0.15 * flagTx.b), vFlag.x * vFlag.x * 0.8);
  float inkAmt = (1.0 - flagTx.r) * (1.0 - 0.6 * vFlag.x);
  diffuseColor.rgb = cloth * (1.0 - inkAmt * 0.82) * (0.9 + 0.2 * flagTx.b);
  // Drifted snow lying over part of it.
  float snow = smoothstep(1.0 - vFlag.y, 1.0 - vFlag.y + 0.15, flagTx.b);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.95, 0.98), snow);
  diffuseColor.a = flagTx.g;`);
  };
  return mat;
}

/**
 * Makes an instanced mesh of flags with per-instance colour and age, and keeps the shared
 * wind clock running while it is on screen.
 */
export function flagMesh(kind: 'hang' | 'lie', items: { m: THREE.Matrix4; colour: number; fade: number; snow: number }[]): THREE.InstancedMesh {
  const geo = flagGeometry(kind);
  const ages = new Float32Array(items.length * 2);
  items.forEach((it, i) => { ages[i * 2] = it.fade; ages[i * 2 + 1] = it.snow; });
  geo.setAttribute('aFlag', new THREE.InstancedBufferAttribute(ages, 2));
  const mesh = new THREE.InstancedMesh(geo, flagMaterial(kind), items.length);
  const c = new THREE.Color();
  items.forEach((it, i) => {
    mesh.setMatrixAt(i, it.m);
    mesh.setColorAt(i, c.setHex(it.colour));
  });
  mesh.computeBoundingSphere();
  mesh.onBeforeRender = (renderer) => {
    const f = renderer.info.render.frame;
    if (f !== lastFrame) { lastFrame = f; flagTime.value = performance.now() / 1000; }
  };
  return mesh;
}
