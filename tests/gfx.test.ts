import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { installHaze, setHaze, haze } from '../src/render/haze';
import { ropeWearColours } from '../src/render/wear';

describe('sun-warmed haze', () => {
  it('extends the fog chunks and shares one uniform with every fogged material', () => {
    installHaze();
    installHaze();
    expect(THREE.ShaderChunk.fog_fragment).toContain('uHazeSun');
    expect(THREE.ShaderChunk.fog_fragment.match(/hazeColor = fogColor;/g)).toHaveLength(1);
    expect(THREE.ShaderChunk.fog_vertex).toContain('vFogView = mvPosition.xyz');
    const cloned = THREE.UniformsUtils.clone(THREE.ShaderLib.physical.uniforms);
    expect(cloned.uHazeSun.value).toBe(haze.sun);
  });

  it('glows warm toward a low sun and switches off with the sun down', () => {
    const warm = new THREE.Color(1, 0.6, 0.35);
    setHaze(new THREE.Vector3(0.9, 0.08, 0).normalize(), warm, 3, 1, 1);
    expect(haze.sun.x).toBeGreaterThan(haze.sun.z);
    const low = haze.sun.x;
    setHaze(new THREE.Vector3(0, 1, 0), warm, 3, 0, 1);
    expect(haze.sun.x).toBeLessThan(low);
    setHaze(new THREE.Vector3(0.9, -0.3, 0).normalize(), warm, 3, 1, 1);
    expect(haze.sun.x).toBe(0);
  });
});

describe('rope wear', () => {
  it('is deterministic, stays in range and is dirtier at the anchors', () => {
    const a = ropeWearColours(0xd62828, 400, 40, 'r0');
    expect(ropeWearColours(0xd62828, 400, 40, 'r0')).toEqual(a);
    for (const v of a) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
    let atAnchor = 0, between = 0;
    for (let k = 0; k < 400; k++) {
      const lum = a[k * 3] + a[k * 3 + 1] + a[k * 3 + 2];
      if (k % 40 === 0) atAnchor += lum / 10; else if (k % 40 === 20) between += lum / 10;
    }
    expect(atAnchor).toBeLessThan(between);
  });
});

describe('broken rock', async () => {
  const { rockGeometry } = await import('../src/render/rock');
  it('is a closed, deterministic shape with a flat base and no wild vertices', () => {
    const a = rockGeometry('t', 1, 6), b = rockGeometry('t', 1, 6);
    const pa = a.getAttribute('position'), pb = b.getAttribute('position');
    expect(pa.count % 3).toBe(0);
    expect(Array.from(pa.array as Float32Array)).toEqual(Array.from(pb.array as Float32Array));
    let minY = Infinity, maxR = 0, onBase = 0;
    for (let i = 0; i < pa.count; i++) minY = Math.min(minY, pa.getY(i));
    for (let i = 0; i < pa.count; i++) {
      maxR = Math.max(maxR, Math.hypot(pa.getX(i), pa.getY(i), pa.getZ(i)));
      if (pa.getY(i) < minY + 1e-4) onBase++;
    }
    expect(maxR).toBeLessThan(1.5);
    expect(onBase).toBeGreaterThan(6);
  });
});
