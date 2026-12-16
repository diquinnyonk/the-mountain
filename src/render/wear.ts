import * as THREE from 'three';
import { Rng } from '../core/rng';

/**
 * Generated wear for gear that has been on the mountain a while: grime that gathers in
 * patches, fine scratches, and chips where paint has come off to bare metal. One small
 * tiling texture (R = grime, G = scratches, B = chips) is sampled three ways in the object's
 * own coordinates (triplanar), so it needs no UVs, rides with the object, and does not
 * stretch on any face. It changes colour, roughness and metalness only, so it costs three
 * texture reads a pixel and nothing else.
 */
export interface WearOptions {
  /** Darkening in grimy patches, 0..1. */
  grime?: number;
  /** Bright fine scratches, 0..1 (strongest on metal and paint). */
  scratches?: number;
  /** Paint chipped to bare metal, 0..1 (painted metal only). */
  chips?: number;
  /** Sun fading: washes colour toward grey, 0..1 (fabric). */
  fade?: number;
  /** Metres per texture repeat. */
  scale?: number;
}

const SIZE = 256;
let shared: THREE.DataTexture | null = null;

/** The shared grain texture: R = grime noise, G = scratches, B = chips. */
export function wearTexture(): THREE.DataTexture {
  if (shared) return shared;
  const rng = new Rng('wear');
  const n = SIZE * SIZE;
  const grime = new Float32Array(n), scratch = new Float32Array(n), chip = new Float32Array(n);
  // Tiling value noise, summed over octaves.
  const octave = (cells: number, amp: number) => {
    const g = new Float32Array(cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rng.next();
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const fx = (x / SIZE) * cells, fy = (y / SIZE) * cells;
      const ix = Math.floor(fx), iy = Math.floor(fy);
      const tx = fx - ix, ty = fy - iy;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const at = (a: number, b: number) => g[(b % cells) * cells + (a % cells)];
      const v = (at(ix, iy) * (1 - sx) + at(ix + 1, iy) * sx) * (1 - sy) + (at(ix, iy + 1) * (1 - sx) + at(ix + 1, iy + 1) * sx) * sy;
      grime[y * SIZE + x] += v * amp;
    }
  };
  octave(4, 0.5); octave(8, 0.25); octave(16, 0.15); octave(64, 0.1);
  // Scratches: short straight strokes, mostly along a few directions (how gear gets handled).
  const plot = (buf: Float32Array, x: number, y: number, v: number) => {
    const i = (((Math.round(y) % SIZE) + SIZE) % SIZE) * SIZE + (((Math.round(x) % SIZE) + SIZE) % SIZE);
    buf[i] = Math.max(buf[i], v);
  };
  for (let k = 0; k < 220; k++) {
    const x0 = rng.next() * SIZE, y0 = rng.next() * SIZE;
    const a = (Math.floor(rng.next() * 3) * Math.PI) / 3 + (rng.next() - 0.5) * 0.5;
    const len = 6 + rng.next() * 40, v = 0.35 + rng.next() * 0.65;
    for (let t = 0; t < len; t += 0.5) plot(scratch, x0 + Math.cos(a) * t, y0 + Math.sin(a) * t, v * (1 - t / len * 0.6));
  }
  // Chips: irregular blobs, more of them where the grime noise is high (exposed edges).
  for (let k = 0; k < 70; k++) {
    const cx = rng.next() * SIZE, cy = rng.next() * SIZE;
    const r = 1.5 + rng.next() * rng.next() * 7;
    for (let dy = -r - 2; dy <= r + 2; dy++) for (let dx = -r - 2; dx <= r + 2; dx++) {
      const ang = Math.atan2(dy, dx);
      const rr = r * (0.7 + 0.3 * Math.sin(ang * 3 + k) + 0.15 * Math.sin(ang * 7 + k * 2));
      if (dx * dx + dy * dy <= rr * rr) plot(chip, cx + dx, cy + dy, 1);
    }
  }
  const data = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    data[i * 4] = Math.round(Math.min(1, grime[i]) * 255);
    data[i * 4 + 1] = Math.round(scratch[i] * 255);
    data[i * 4 + 2] = Math.round(chip[i] * 255);
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  shared = tex;
  return tex;
}

const f = (v: number) => v.toFixed(3);

/** Add wear to a standard or physical material, keeping any shader changes it already has. */
export function addWear<M extends THREE.MeshStandardMaterial>(m: M, o: WearOptions = {}): M {
  const grime = o.grime ?? 0.5, scr = o.scratches ?? 0.3, chips = o.chips ?? 0, fade = o.fade ?? 0, scale = o.scale ?? 0.6;
  const prev = m.onBeforeCompile.bind(m);
  const prevKey = m.customProgramCacheKey.bind(m);
  const key = `wear-${f(grime)}-${f(scr)}-${f(chips)}-${f(fade)}-${f(scale)}`;
  m.onBeforeCompile = (sh, r) => {
    prev(sh, r);
    sh.uniforms.uWear = { value: wearTexture() };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWearP;\nvarying vec3 vWearN;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vWearP = position;
#ifdef USE_INSTANCING
// Each copy gets its own patch of the pattern.
vWearP += instanceMatrix[3].xyz * 0.618;
#endif
vWearN = objectNormal;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D uWear;
varying vec3 vWearP;
varying vec3 vWearN;
float wearRough, wearChip;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 bw = pow(abs(normalize(vWearN)), vec3(4.0));
  bw /= bw.x + bw.y + bw.z;
  vec3 q = vWearP / ${f(scale)};
  vec4 g = texture2D(uWear, q.yz) * bw.x + texture2D(uWear, q.xz + 0.37) * bw.y + texture2D(uWear, q.xy + 0.71) * bw.z;
  // A second, larger sample breaks up the repeat.
  float big = texture2D(uWear, q.xz * 0.23 + q.y * 0.11).r;
  float grimeM = smoothstep(0.36, 0.75, g.r * 0.7 + big * 0.5) * ${f(grime)};
  float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(lum) * 0.9 + 0.08, ${f(fade)} * (0.5 + 0.5 * big));
  diffuseColor.rgb *= 1.0 - grimeM * 0.6;
  float scr = g.g * ${f(scr)} * smoothstep(0.25, 0.6, big + 0.2);
  diffuseColor.rgb = mix(diffuseColor.rgb, max(diffuseColor.rgb, vec3(0.55)) * 1.1, scr * 0.6);
  wearChip = smoothstep(0.45, 0.6, g.b) * ${f(chips)} * smoothstep(0.35, 0.65, big);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.56, 0.57, 0.58), wearChip);
  wearRough = grimeM * 0.25 - scr * 0.25 - wearChip * 0.25;
}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + wearRough, 0.05, 1.0);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.9, wearChip);');
  };
  m.customProgramCacheKey = () => prevKey() + key;
  m.needsUpdate = true;
  return m;
}

/**
 * Per-vertex wear for the fixed ropes (drawn as lines, so no texture): old rope is sun-faded
 * and dirtier near anchors, where hands and jumars work it. Returns RGB per vertex.
 */
export function ropeWearColours(base: THREE.ColorRepresentation, count: number, anchorEvery: number, seed: string): Float32Array {
  const c = new THREE.Color(base);
  const lum = c.r * 0.299 + c.g * 0.587 + c.b * 0.114;
  const rng = new Rng(seed);
  const out = new Float32Array(count * 3);
  // Each stretch between anchors was fixed in a different season: some ropes are new, some faded.
  let age = rng.next();
  let soil = 0;
  for (let k = 0; k < count; k++) {
    if (k % anchorEvery === 0) age = Math.min(1, Math.max(0, age + (rng.next() - 0.5) * 0.8));
    soil += (rng.next() - 0.5) * 0.3;
    soil *= 0.9;
    const u = (k % anchorEvery) / anchorEvery;
    const nearAnchor = Math.exp(-Math.min(u, 1 - u) * 12);
    const fadeK = age * 0.55;
    const dirt = Math.min(0.6, nearAnchor * 0.45 + Math.abs(soil) * 0.4);
    for (let ch = 0; ch < 3; ch++) {
      const v = [c.r, c.g, c.b][ch];
      const faded = v + (lum * 0.9 + 0.12 - v) * fadeK;
      out[k * 3 + ch] = faded * (1 - dirt) + 0.18 * dirt * 0.5;
    }
  }
  return out;
}
