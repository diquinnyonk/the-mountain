import * as THREE from 'three';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Terrain } from '../src/world/heightmap';
import { TerrainMesh, colorNoise } from '../src/world/terrainMesh';
import { TerrainKernel } from '../src/wasm/terrainKernel';

const dir = new URL('../public/terrain/', import.meta.url);
const meta = JSON.parse(readFileSync(new URL('everest.json', dir), 'utf8'));
const bin = readFileSync(new URL('everest.bin', dir));
const routeData = JSON.parse(readFileSync(new URL('route.json', dir), 'utf8'));
const terrain = new Terrain(meta, new Uint16Array(bin.buffer, bin.byteOffset, bin.length / 2), routeData);
const kernel = TerrainKernel.createSync(terrain, colorNoise);

type Builder = { buildChunk(ci: number, cj: number, step: number): THREE.BufferGeometry; stats: { wasm: number; js: number } };
const withWasm = new TerrainMesh(terrain, 1, kernel) as unknown as Builder;
const jsOnly = new TerrainMesh(terrain, 1) as unknown as Builder;

function maxDiff(a: THREE.BufferGeometry, b: THREE.BufferGeometry, attr: string) {
  const x = a.getAttribute(attr).array, y = b.getAttribute(attr).array;
  expect(x.length).toBe(y.length);
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - y[i]));
  return m;
}

describe('WebAssembly terrain kernel', () => {
  it('samples the DEM and detail exactly as the TypeScript terrain does', () => {
    for (let i = 0; i < 2000; i++) {
      const x = (Math.sin(i * 12.9898) * 0.5) * terrain.halfW * 2;
      const z = (Math.cos(i * 78.233) * 0.5) * terrain.halfH * 2;
      expect(kernel.demAt(x, z)).toBeCloseTo(terrain.demAt(x, z), 6);
      expect(kernel.detailAt(x, z)).toBeCloseTo(terrain.detailAt(x, z), 6);
    }
  });

  it('builds chunks that match the TypeScript mesher, at every LOD', () => {
    // Base Camp, the Icefall, the Western Cwm, the Lhotse Face, and coarse far chunks.
    const chunks = [[4, 8], [7, 7], [10, 6], [12, 5], [15, 3], [0, 0], [20, 12]];
    for (const [ci, cj] of chunks) {
      for (const step of [0.5, 1, 2, 4, 8]) {
        const a = withWasm.buildChunk(ci, cj, step), b = jsOnly.buildChunk(ci, cj, step);
        expect(maxDiff(a, b, 'position')).toBeLessThan(1e-3);
        expect(maxDiff(a, b, 'normal')).toBeLessThan(1e-5);
        expect(maxDiff(a, b, 'color')).toBeLessThan(1e-4);
      }
    }
    expect(withWasm.stats.wasm).toBeGreaterThan(0);
  });

  it('leaves chunks on the sculpted summit ridge to the TypeScript path', () => {
    const [sx, sz] = terrain.route.points[terrain.route.points.length - 1];
    const ci = Math.floor((sx + terrain.halfW) / terrain.mpp / 64), cj = Math.floor((sz + terrain.halfH) / terrain.mpp / 64);
    const before = withWasm.stats.js;
    withWasm.buildChunk(ci, cj, 1);
    expect(withWasm.stats.js).toBe(before + 1);
  });

  it('is faster than the TypeScript mesher', () => {
    const time = (m: Builder) => {
      const t0 = performance.now();
      for (let r = 0; r < 3; r++) for (const [ci, cj] of [[4, 8], [7, 7], [10, 6]]) m.buildChunk(ci, cj, 0.5);
      return performance.now() - t0;
    };
    time(withWasm); time(jsOnly); // warm up
    const w = time(withWasm), j = time(jsOnly);
    console.log(`full-detail chunks: wasm ${w.toFixed(1)} ms, ts ${j.toFixed(1)} ms (${(j / w).toFixed(2)}x)`);
    expect(w).toBeLessThan(j);
  });
});
