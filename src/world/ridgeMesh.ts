import * as THREE from 'three';
import type { Route } from './route';
import type { RouteLayout } from './sections';
import { RIDGE_STRIP_HALF, RIDGE_STRIP_PAST, Terrain } from './heightmap';
import { terrainColor } from './terrainMesh';
import { Noise2 } from './noise';

const noise = new Noise2(29029);

/** Across-ridge sample offsets (m): fine at the crest, coarser down the faces. */
const LATS = [0, 0.45, 0.9, 1.4, 2, 2.8, 3.6, 4.5, 5.5, 6.7, 8, 9, 10, 11, 12, 13.2, 14.5, 16, 17.5, 19, 20.5, 22, 24, 26, 28, 30, 32, 34, 36.5, 39, 42, 45, 48, 51, 54, 57, RIDGE_STRIP_HALF];

/**
 * The summit ridge from the Balcony up, drawn at about a metre's resolution so the
 * knife edge, the South Summit, the notch and the Hillary Step look exactly as solid
 * as they are to walk on. The regular terrain chunks (4 m and coarser) sink out of
 * sight beneath it.
 */
export function buildRidgeMesh(terrain: Terrain, route: Route, layout: RouteLayout, material: THREE.Material): THREE.Mesh {
  const lats = [...LATS.slice(1).reverse().map((l) => -l), ...LATS];
  const cols = lats.length;
  // Start below the point where the coarse terrain begins to sink (the sink is measured in
  // horizontal metres from the summit, which runs further down the route than RIDGE_LENGTH
  // of route distance), or the sunk terrain shows as an open trench across the trail.
  let s0 = Math.min(layout.landmarks.balcony.s - 80, route.length - Terrain.RIDGE_LENGTH);
  const q = new THREE.Vector3();
  while (s0 > 0 && terrain.renderSink(route.pointAt(s0, q).x, q.z) > 0) s0 -= 4;
  s0 = Math.max(0, s0 - 12);
  const end = route.length + RIDGE_STRIP_PAST;
  const rows: number[] = [];
  for (let s = s0; s < end; s += 1) rows.push(s);
  rows.push(end);
  const n = rows.length * cols;
  // Grid plus one skirt vertex per row on each long edge.
  const pos = new Float32Array((n + rows.length * 2) * 3);
  const nor = new Float32Array(pos.length);
  const col = new Float32Array(pos.length);
  const p = new THREE.Vector3(), t = new THREE.Vector3(), c = new THREE.Color();
  const lastT = route.tangentAt(route.length - 2).clone();
  const top = route.pointAt(route.length);
  const e = 0.4;
  let k = 0;
  const put = (x: number, z: number, y: number) => {
    const hx = terrain.heightAt(x + e, z) - terrain.heightAt(x - e, z);
    const hz = terrain.heightAt(x, z + e) - terrain.heightAt(x, z - e);
    const l = Math.hypot(hx, 2 * e, hz);
    pos.set([x, y, z], k * 3);
    nor.set([-hx / l, (2 * e) / l, -hz / l], k * 3);
    terrainColor(x, z, y, (2 * e) / l, terrain.routeDistance(x, z), c);
    // The Southwest Face (west) is dark rock with snow caught in patches; the Kangshung Face
    // (east) is bright fluted snow.
    const rc = terrain.ridgeCoords(x, z);
    if (rc && rc.lat < -2.5) {
      // Snow holds on the gentler ribs; the steeper rock between them shows through.
      const slope = Math.acos(Math.min(1, (2 * e) / l)) * 57.3;
      const patch = noise.fbm(x / 30, z / 30, 3) * 16;
      const rock = Math.min(1, Math.max(0, (-rc.lat - 2.5) / 8)) * Math.min(1, Math.max(0, (slope - 34 + patch) / 14));
      const tone = 0.19 + noise.noise(x / 3, z / 3) * 0.03;
      c.setRGB(c.r + (tone - c.r) * rock, c.g + (tone * 0.96 - c.g) * rock, c.b + (tone * 0.95 - c.b) * rock);
    } else if (rc && rc.lat > 2) {
      c.setRGB(Math.min(1, c.r * 1.05 + 0.02), Math.min(1, c.g * 1.05 + 0.02), Math.min(1, c.b * 1.04 + 0.03));
    }
    col.set([c.r, c.g, c.b], k * 3);
    k++;
  };
  for (const s of rows) {
    // Past the summit, carry on in the last direction so the far side falls away.
    if (s <= route.length) {
      route.pointAt(s, p);
      route.tangentAt(Math.min(s, route.length - 2), t);
    } else {
      t.copy(lastT);
      p.copy(top).addScaledVector(lastT, s - route.length);
    }
    // On the inside of a bend, narrow the strip so neighbouring cross-sections can't cross.
    let innerMax = Infinity, innerSign = 0;
    if (s > s0 + 12 && s < route.length - 12) {
      const a = route.tangentAt(s - 10), b2 = route.tangentAt(s + 10);
      const ang = Math.acos(Math.min(1, a.x * b2.x + a.z * b2.z));
      if (ang > 1e-3) {
        innerMax = 0.7 * (20 / ang);
        // Turning toward +lateral (right) puts the inside on the right.
        innerSign = a.x * b2.z - a.z * b2.x > 0 ? 1 : -1;
      }
    }
    for (const lat0 of lats) {
      const lat = Math.sign(lat0) === innerSign && Math.abs(lat0) > innerMax ? innerSign * innerMax : lat0;
      const x = p.x - t.z * lat, z = p.z + t.x * lat;
      put(x, z, terrain.heightAt(x, z));
    }
  }
  // Skirts down both long edges so no gap shows against the terrain beside it.
  const skirt0 = k;
  for (const side of [0, cols - 1]) {
    for (let r = 0; r < rows.length; r++) {
      const i = (r * cols + side) * 3;
      pos.set([pos[i], pos[i + 1] - 3, pos[i + 2]], k * 3);
      nor.set([nor[i], nor[i + 1], nor[i + 2]], k * 3);
      col.set([col[i], col[i + 1], col[i + 2]], k * 3);
      k++;
    }
  }
  const idx: number[] = [];
  // Where cross-sections fold over one another a triangle can hang above the real surface and
  // show its underside, so those must lie on the ground or go. So must everything beside the
  // trail, where people stand. Out on the faces a triangle may bridge a step in the rock: the
  // surface is closed there, and dropping it is what would leave a hole to see through.
  const facing = Math.sign((pos[3] - pos[0]) * (pos[cols * 3 + 2] - pos[2]) - (pos[5] - pos[2]) * (pos[cols * 3] - pos[0]));
  const onGround = (a: number, b: number, c: number) => {
    const cx = (pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3;
    const cy = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1]) / 3;
    const cz = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3;
    const dev = cy - terrain.heightAt(cx, cz);
    let edge = 0;
    for (const [u, v] of [[a, b], [b, c], [c, a]]) edge = Math.max(edge, Math.hypot(pos[u * 3] - pos[v * 3], pos[u * 3 + 2] - pos[v * 3 + 2]));
    const turn = (pos[b * 3] - pos[a * 3]) * (pos[c * 3 + 2] - pos[a * 3 + 2]) - (pos[b * 3 + 2] - pos[a * 3 + 2]) * (pos[c * 3] - pos[a * 3]);
    const bridge = turn * facing > 0 && terrain.routeDistance(cx, cz) > 5;
    return dev < (bridge ? 3 : 0.6) && dev > -4 && edge < 12;
  };
  for (let r = 0; r < rows.length - 1; r++) {
    for (let j = 0; j < cols - 1; j++) {
      const a = r * cols + j, b = a + 1, c2 = a + cols, d = c2 + 1;
      if (onGround(a, b, c2)) idx.push(a, b, c2);
      if (onGround(b, d, c2)) idx.push(b, d, c2);
    }
  }
  const R = rows.length;
  for (let r = 0; r < R - 1; r++) {
    const l0 = r * cols, l1 = (r + 1) * cols, s0i = skirt0 + r, s1i = skirt0 + r + 1;
    if (onGround(l0, s0i, l1)) idx.push(l0, s0i, l1);
    if (onGround(l1, s0i, s1i)) idx.push(l1, s0i, s1i);
    const g0 = r * cols + cols - 1, g1 = (r + 1) * cols + cols - 1, t0 = skirt0 + R + r, t1 = skirt0 + R + r + 1;
    if (onGround(g0, g1, t0)) idx.push(g0, g1, t0);
    if (onGround(g1, t1, t0)) idx.push(g1, t1, t0);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, k * 3), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor.subarray(0, k * 3), 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col.subarray(0, k * 3), 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  return mesh;
}

