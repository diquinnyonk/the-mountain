import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { rockReliefTexture, snowReliefTexture } from '../src/render/groundTextures';
import { ropeMesh, ROPE_INDICES } from '../src/render/rope';
import { seracGeometry } from '../src/render/serac';

describe('ground relief textures', () => {
  it('have gradients that average to flat, so distant ground does not tilt', () => {
    for (const t of [rockReliefTexture(), snowReliefTexture()]) {
      const d = t.image.data as Uint8Array;
      for (const ch of [1, 2]) {
        let sum = 0;
        for (let i = ch; i < d.length; i += 4) sum += d[i];
        expect(Math.abs(sum / (d.length / 4) - 127.5)).toBeLessThan(2.5);
      }
    }
  });
});

describe('ropes', () => {
  it('draw one quad per span and never join separate runs', () => {
    const run = (x: number, n: number) => Array.from({ length: n }, (_, i) => new THREE.Vector3(x, 0, i));
    const m = ropeMesh([run(0, 4), run(9, 3)]);
    const idx = m.geometry.getIndex()!, pos = m.geometry.getAttribute('position');
    expect(idx.count).toBe((3 + 2) * ROPE_INDICES);
    for (let i = 0; i < idx.count; i += 3) {
      const xs = [0, 1, 2].map((k) => pos.getX(idx.getX(i + k)));
      expect(new Set(xs).size).toBe(1);
    }
  });
});

describe('seracs', () => {
  it('are finite, the same for a seed, and stay near their nominal size', () => {
    const a = seracGeometry('a').getAttribute('position').array as Float32Array;
    expect(a).toEqual(seracGeometry('a').getAttribute('position').array);
    expect(a.every((v) => Number.isFinite(v) && Math.abs(v) < 2.6)).toBe(true);
  });
});
