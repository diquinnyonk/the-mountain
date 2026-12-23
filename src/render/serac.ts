import * as THREE from 'three';
import { mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Rng } from '../core/rng';

/**
 * One serac: a tower of glacier ice standing on y = 0, about 1.8 across and 1.7 high before
 * instancing. A finely divided block is bent by smooth noise, stepped where layers have
 * broken away, then cleaved by a few steep planes, which leaves clean calved faces beside
 * slumped ones. Edges sharper than about 35 degrees stay crisp; the rest is rounded by melt.
 */
export function seracGeometry(seed: string): THREE.BufferGeometry {
  const rng = new Rng(seed);
  let geo: THREE.BufferGeometry = new THREE.BoxGeometry(1, 1, 1, 5, 8, 5);
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  geo = mergeVertices(geo);
  const N = 6, lattice = Float32Array.from({ length: N * N * N * 3 }, () => rng.range(-1, 1));
  const s = (t: number) => t * t * (3 - 2 * t);
  const noise = (x: number, y: number, z: number, ch: number) => {
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    const at = (i: number, j: number, k: number) => lattice[((((X + i) % N + N) % N) * N * N + (((Y + j) % N + N) % N) * N + (((Z + k) % N + N) % N)) * 3 + ch];
    const u = s(x - X), v = s(y - Y), w = s(z - Z);
    const l = THREE.MathUtils.lerp;
    return l(l(l(at(0, 0, 0), at(1, 0, 0), u), l(at(0, 1, 0), at(1, 1, 0), u), v), l(l(at(0, 0, 1), at(1, 0, 1), u), l(at(0, 1, 1), at(1, 1, 1), u), v), w);
  };
  const cuts = Array.from({ length: 5 }, () => {
    const a = rng.range(0, Math.PI * 2);
    return { n: new THREE.Vector3(Math.cos(a), rng.range(-0.05, 0.45), Math.sin(a)).normalize(), d: rng.range(0.34, 0.5) };
  });
  const lean = [rng.range(-0.15, 0.15), rng.range(-0.15, 0.15)];
  const p = geo.getAttribute('position') as THREE.BufferAttribute, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const h = v.y + 0.5;
    const nx = noise(v.x * 2.2 + 9, v.y * 2.2 + 9, v.z * 2.2 + 9, 0), nz = noise(v.x * 2.2 + 9, v.y * 2.2 + 9, v.z * 2.2 + 9, 1);
    const f = noise(v.x * 5 + 9, v.y * 5 + 9, v.z * 5 + 9, 2);
    // Layers that have slid or broken off leave the tower stepped.
    const step = 0.07 * noise(3.5, Math.floor(h * 4.5) + 0.5, 7.5, 0);
    const taper = 1 - h * 0.26 + f * 0.05 + step;
    const top = v.y > 0.49 ? 0.12 * (1 - 3 * (v.x * v.x + v.z * v.z)) + 0.1 * noise(v.x * 3 + 9, 2.5, v.z * 3 + 9, 1) : 0;
    v.set(v.x * taper + nx * 0.13 + lean[0] * h, v.y + top, v.z * taper + nz * 0.13 + lean[1] * h);
    for (const c of cuts) {
      const over = v.dot(c.n) - c.d;
      if (over > 0) v.addScaledVector(c.n, -over * 0.92);
    }
    p.setXYZ(i, v.x, v.y + 0.5, v.z);
  }
  geo.scale(1.8, 1.7, 1.8);
  return toCreasedNormals(geo, 0.6);
}
