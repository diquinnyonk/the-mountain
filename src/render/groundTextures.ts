import * as THREE from 'three';
import { Rng } from '../core/rng';

/**
 * Generated tiling relief for the ground, sampled triplanar at several scales by the
 * terrain shader. Each texel holds R = height, G/B = its gradient (0.5 = flat) and
 * A = cavity (0 in cracks, 1 on open faces). Storing the gradient means bumps come from
 * filtered texture reads rather than screen-space derivatives, so they stay crisp up close,
 * average away with distance through the mips, and never sparkle.
 */
const SIZE = 512;

type Field = Float32Array;

/** Tiling value noise with independent cell counts each way. */
function addNoise(out: Field, rng: Rng, cx: number, cy: number, amp: number, shape: (v: number) => number = (v) => v) {
  const g = new Float32Array(cx * cy);
  for (let i = 0; i < g.length; i++) g[i] = rng.next();
  for (let y = 0; y < SIZE; y++) {
    const fy = (y / SIZE) * cy, iy = Math.floor(fy), ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
    const r0 = (iy % cy) * cx, r1 = ((iy + 1) % cy) * cx;
    for (let x = 0; x < SIZE; x++) {
      const fx = (x / SIZE) * cx, ix = Math.floor(fx), tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
      const a = ix % cx, b = (ix + 1) % cx;
      const v = (g[r0 + a] * (1 - sx) + g[r0 + b] * sx) * (1 - sy) + (g[r1 + a] * (1 - sx) + g[r1 + b] * sx) * sy;
      out[y * SIZE + x] += shape(v) * amp;
    }
  }
}

/**
 * Fractured blocks: every cell is its own tilted face. The grid is bent by noise so no edge
 * runs straight for long, and only some joints gape open; most just step from face to face
 * (cracks round every cell would read as dried mud).
 */
function addBlocks(out: Field, cavity: Field, rng: Rng, cx: number, cy: number, amp: number, crack: number) {
  const px: number[] = [], py: number[] = [], h: number[] = [], tx: number[] = [], ty: number[] = [];
  for (let i = 0; i < cx * cy; i++) {
    px.push(rng.next()); py.push(rng.next()); h.push(rng.next());
    tx.push(rng.range(-0.9, 0.9)); ty.push(rng.range(-0.9, 0.9));
  }
  const wx = new Float32Array(SIZE * SIZE), wy = new Float32Array(SIZE * SIZE), open_ = new Float32Array(SIZE * SIZE);
  for (const w of [wx, wy]) { addNoise(w, rng, 5, 5, 0.9); addNoise(w, rng, 17, 17, 0.45); addNoise(w, rng, 50, 50, 0.2); }
  addNoise(open_, rng, 5, 7, 1);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const m = y * SIZE + x;
    const fx = (x / SIZE) * cx + wx[m], fy = (y / SIZE) * cy + wy[m], ix = Math.floor(fx), iy = Math.floor(fy);
    let d1 = 9, d2 = 9, v = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const k = ((iy + j + cy) % cy) * cx + ((ix + i + cx) % cx);
      const dx = fx - (ix + i + px[k]), dy = fy - (iy + j + py[k]);
      const d = Math.hypot(dx, dy);
      if (d < d1) { d2 = d1; d1 = d; v = h[k] + dx * tx[k] + dy * ty[k]; } else if (d < d2) d2 = d;
    }
    const e = Math.min(1, (d2 - d1) / crack), gape = Math.min(1, Math.max(0, (open_[m] - 0.55) * 5));
    const open = 1 - (1 - e * e * (3 - 2 * e)) * gape;
    const n = y * SIZE + x;
    out[n] += v * amp - (1 - open) * amp * 0.5;
    cavity[n] *= 0.35 + 0.65 * open;
  }
}

function pack(h: Field, cavity: Field, slope: number): THREE.DataTexture {
  let lo = Infinity, hi = -Infinity;
  for (const v of h) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const data = new Uint8Array(SIZE * SIZE * 4);
  const at = (x: number, y: number) => (h[((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)] - lo) / (hi - lo);
  const enc = (v: number) => Math.round(Math.min(1, Math.max(0, v * 0.5 + 0.5)) * 255);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const k = (y * SIZE + x) * 4;
    data[k] = Math.round(at(x, y) * 255);
    data[k + 1] = enc((at(x + 1, y) - at(x - 1, y)) * slope);
    data[k + 2] = enc((at(x, y + 1) - at(x, y - 1)) * slope);
    data[k + 3] = Math.round(cavity[y * SIZE + x] * 255);
  }
  const t = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

let rock: THREE.DataTexture | null = null;
let snow: THREE.DataTexture | null = null;

/** Fractured, bedded rock: wide blocks split into smaller ones, with a gritty surface. */
export function rockReliefTexture(): THREE.DataTexture {
  if (rock) return rock;
  const rng = new Rng('rock-relief');
  const h = new Float32Array(SIZE * SIZE), c = new Float32Array(SIZE * SIZE).fill(1);
  addBlocks(h, c, rng, 4, 11, 0.8, 0.08); // wider than tall: broken along the beds
  addBlocks(h, c, rng, 11, 27, 0.4, 0.12);
  addBlocks(h, c, rng, 34, 60, 0.16, 0.15);
  const ridge = (v: number) => 1 - Math.abs(v * 2 - 1);
  addNoise(h, rng, 5, 8, 0.7, ridge);
  addNoise(h, rng, 14, 22, 0.3, ridge);
  addNoise(h, rng, 48, 60, 0.14);
  addNoise(h, rng, 128, 128, 0.08);
  return (rock = pack(h, c, 9));
}

/** Wind-worked snow: long low ripples with a fine crust. */
export function snowReliefTexture(): THREE.DataTexture {
  if (snow) return snow;
  const rng = new Rng('snow-relief');
  const h = new Float32Array(SIZE * SIZE), c = new Float32Array(SIZE * SIZE).fill(1);
  const ridge = (v: number) => (1 - Math.abs(v * 2 - 1)) ** 2;
  addNoise(h, rng, 3, 10, 1, ridge);
  addNoise(h, rng, 7, 23, 0.45, ridge);
  addNoise(h, rng, 40, 60, 0.12);
  addNoise(h, rng, 128, 128, 0.07);
  return (snow = pack(h, c, 14));
}
