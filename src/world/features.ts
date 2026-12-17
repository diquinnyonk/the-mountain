import * as THREE from 'three';
import type { Route } from './route';
import type { RouteLayout } from './sections';
import { Rng } from '../core/rng';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { tentParts } from './tent';
import { fabricMaterial } from '../render/fabric';
import { addWear, ropeWearColours, wearTexture } from '../render/wear';
import { haze } from '../render/haze';
import { rockGeometry, rockSurface } from '../render/rock';
import { flagMesh } from '../render/prayerFlag';

type FlagItem = { m: THREE.Matrix4; colour: number; fade: number; snow: number };

const PRAYER_COLOURS = [0x2a5bd7, 0xf2f2f2, 0xd62828, 0x2a9d47, 0xf4c20d];
const TENT_COLOURS = [0xf4b400, 0xff7a1a, 0xd93025, 0x1a73e8, 0x34a853, 0xffd54f];

/**
 * Hand-placed detail the DEM can't show: the boot track, fixed ropes, ladders
 * over crevasses, Icefall seracs, camps, prayer flags, the Hillary Step.
 */
export class Features {
  readonly group = new THREE.Group();
  private ropeLines: { line: THREE.Line; s0: number; spacing: number; count: number }[] = [];
  private anchors: { mesh: THREE.InstancedMesh; ss: number[] }[] = [];
  readonly ladderMeshes: THREE.Object3D[] = [];
  private rng = new Rng('features');

  constructor(private route: Route, private layout: RouteLayout) {
    this.buildTrail();
    this.buildRopes();
    this.buildCrevassesAndLadders();
    this.buildSeracs();
    this.buildCamps();
    this.buildHillaryStep();
    this.buildSummit();
  }

  /** Fixed ropes are only visible (and clippable) where the rope fixers have reached. */
  setRopesFixedTo(s: number) {
    for (const r of this.ropeLines) {
      const n = Math.max(0, Math.min(r.count, Math.floor((s - r.s0) / r.spacing)));
      r.line.geometry.setDrawRange(0, n);
      r.line.visible = n > 1;
    }
    for (const a of this.anchors) {
      let n = 0;
      while (n < a.ss.length && a.ss[n] <= s) n++;
      a.mesh.count = n;
    }
  }

  private ground(x: number, z: number) {
    return this.route.terrain.heightAt(x, z);
  }

  private buildTrail() {
    const step = 2, half = 0.55;
    const n = Math.floor(this.route.length / step);
    const pos = new Float32Array((n + 1) * 2 * 3);
    const p = new THREE.Vector3(), t = new THREE.Vector3();
    for (let k = 0; k <= n; k++) {
      const s = k * step;
      this.route.pointAt(s, p);
      this.route.tangentAt(s, t);
      const nx = -t.z, nz = t.x;
      for (let side = 0; side < 2; side++) {
        const o = side ? half : -half;
        const x = p.x + nx * o, z = p.z + nz * o;
        const i = (k * 2 + side) * 3;
        pos[i] = x; pos[i + 1] = this.ground(x, z) + 0.05; pos[i + 2] = z;
      }
    }
    const idx: number[] = [];
    for (let k = 0; k < n; k++) {
      const a = k * 2, b = a + 1, c = a + 2, d = a + 3;
      idx.push(a, c, b, b, c, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    // u across the trail (0..1), v along it in metres: for the soft edges and the boot prints.
    const uv = new Float32Array((n + 1) * 2 * 2);
    for (let k = 0; k <= n; k++) {
      uv[k * 4] = 0; uv[k * 4 + 1] = k * step;
      uv[k * 4 + 2] = 1; uv[k * 4 + 3] = k * step;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.Uint32BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    // Trodden snow: a little greyer and smoother than the fresh snow around it, fading out
    // at the edges (no hard ribbon), with the dimples of boot prints down the middle.
    const mat = new THREE.MeshStandardMaterial({
      color: 0xd9dee6, roughness: 0.8, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, side: THREE.DoubleSide,
    });
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vTrail;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvTrail = uv;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec2 vTrail;
float trailHash(float n) { return fract(sin(n) * 43758.5453); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
float across = abs(vTrail.x - 0.5) * 2.0;
float edge = 1.0 - smoothstep(0.35, 1.0, across);
// Boot prints, left and right, about 0.7 m apart, each a soft oval.
float k = floor(vTrail.y / 0.35);
float side = mod(k, 2.0) < 1.0 ? -0.22 : 0.22;
vec2 d = vec2((vTrail.x - 0.5 - side + (trailHash(k) - 0.5) * 0.08) / 0.11, (fract(vTrail.y / 0.35) - 0.5) / 0.38);
float print = (1.0 - smoothstep(0.6, 1.0, length(d))) * step(0.15, trailHash(k + 11.0));
diffuseColor.rgb *= 1.0 - print * 0.1;
diffuseColor.a *= edge * (0.55 + 0.3 * print);`);
    };
    mat.customProgramCacheKey = () => 'trail';
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildRopes() {
    const colours = [0xd62828, 0x1a73e8];
    this.layout.ropes.forEach((span, ri) => {
      const spacing = 1.5;
      const count = Math.floor((span.s1 - span.s0) / spacing);
      const pos = new Float32Array(count * 3);
      const p = new THREE.Vector3(), t = new THREE.Vector3();
      const anchorEvery = 40;
      for (let k = 0; k < count; k++) {
        const s = span.s0 + k * spacing;
        this.route.pointAt(s, p);
        this.route.tangentAt(s, t);
        const x = p.x - t.z * 0.7, z = p.z + t.x * 0.7;
        const u = ((s - span.s0) % anchorEvery) / anchorEvery;
        const sag = Math.sin(u * Math.PI) * 0.45;
        pos[k * 3] = x; pos[k * 3 + 1] = this.ground(x, z) + 0.95 - sag; pos[k * 3 + 2] = z;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(ropeWearColours(colours[ri % colours.length], count, anchorEvery / spacing, `rope${ri}`), 3));
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ vertexColors: true }));
      line.frustumCulled = false;
      this.group.add(line);
      this.ropeLines.push({ line, s0: span.s0, spacing, count });

      const ss: number[] = [];
      for (let s = span.s0; s < span.s1; s += anchorEvery) ss.push(s);
      const stake = new THREE.CylinderGeometry(0.03, 0.03, 1.1, 5);
      stake.translate(0, 0.45, 0);
      const mesh = new THREE.InstancedMesh(stake, addWear(new THREE.MeshStandardMaterial({ color: 0x8a8f99, metalness: 0.6, roughness: 0.4 }), { grime: 0.6, scratches: 0.5, scale: 0.4 }), ss.length);
      const m = new THREE.Matrix4();
      ss.forEach((s, k) => {
        this.route.pointAt(s, p);
        this.route.tangentAt(s, t);
        const x = p.x - t.z * 0.7, z = p.z + t.x * 0.7;
        m.makeTranslation(x, this.ground(x, z), z);
        mesh.setMatrixAt(k, m);
      });
      this.group.add(mesh);
      this.anchors.push({ mesh, ss });
    });
  }

  /**
   * A crevasse across the route at (cx, cz). The opening follows the snow surface; what is
   * seen through it is traced in the shader: each pixel's view ray is followed down into a
   * slot with vertical ice walls, so the walls shift with the viewpoint like a real opening.
   * Ice glows pale blue just under the lip where light comes through it and deepens to black
   * far down; the walls carry annual layers and fractures; the edges are overhanging snow.
   */
  private crevasse(cx: number, cz: number, dirX: number, dirZ: number, length: number, width: number) {
    const segs = Math.max(4, Math.round(length / 2));
    const nx = -dirZ, nz = dirX; // across the slot
    const pos: number[] = [], crev: number[] = [], along: number[] = [];
    const idx: number[] = [];
    const across = [-1, -0.9, -0.6, -0.25, 0, 0.25, 0.6, 0.9, 1];
    const W = across.length;
    const deep = 14 + width * 6;
    for (let k = 0; k <= segs; k++) {
      const u = (k / segs - 0.5) * length;
      const taper = Math.sin((k / segs) * Math.PI) ** 0.5;
      // Ragged edges.
      const rag = 1 + 0.18 * Math.sin(k * 2.3 + cx) * Math.sin(k * 0.7 + cz);
      const hw = (width / 2) * taper * rag;
      for (let a = 0; a < W; a++) {
        const w = hw * across[a];
        const x = cx + dirX * u + nx * w, z = cz + dirZ * u + nz * w;
        pos.push(x, this.ground(x, z) + 0.06, z);
        crev.push(w, u, hw, deep * (0.25 + 0.75 * taper));
        along.push(dirX, dirZ);
      }
      if (k < segs) {
        for (let a = 0; a < W - 1; a++) {
          const i0 = k * W + a, i1 = i0 + 1, j0 = i0 + W, j1 = j0 + 1;
          idx.push(i0, j0, i1, i1, j0, j1);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aCrev', new THREE.Float32BufferAttribute(crev, 4));
    geo.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 2));
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, Features.crevasseMaterial());
    mesh.renderOrder = 1;
    this.group.add(mesh);
  }

  private static crevMat: THREE.ShaderMaterial | null = null;

  private static crevasseMaterial() {
    if (Features.crevMat) return Features.crevMat;
    Features.crevMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uLight: { value: haze.light } }]),
      vertexShader: /* glsl */ `
#include <common>
#include <fog_pars_vertex>
attribute vec4 aCrev;
attribute vec2 aAlong;
varying vec4 vCrev;
varying vec2 vAlong;
varying vec3 vWorld;
void main() {
  vCrev = aCrev;
  vAlong = aAlong;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vec4 mvPosition = viewMatrix * w;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
      fragmentShader: /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform vec3 uLight;
varying vec4 vCrev;
varying vec2 vAlong;
varying vec3 vWorld;
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  vec3 vd = normalize(vWorld - cameraPosition);
  vec2 al = normalize(vAlong);
  vec2 ac = vec2(-al.y, al.x);
  float lx = dot(vd.xz, ac), lu = dot(vd.xz, al), ly = vd.y;
  float x0 = vCrev.x, u0 = vCrev.y;
  float hw = max(vCrev.z, abs(x0) + 0.02);
  float maxD = vCrev.w;
  // Follow the view ray down to the wall it meets (or the dark at the bottom).
  float t = abs(lx) > 1e-4 ? (sign(lx) * hw - x0) / lx : 1e4;
  float depth = ly < -1e-4 ? min(-ly * t, maxD) : 0.0;
  float tt = depth / max(-ly, 1e-4);
  float along = u0 + lu * tt;
  // Ice: bright under the lip, deep blue, then black.
  vec3 col = mix(vec3(0.62, 0.85, 1.0), vec3(0.1, 0.36, 0.7), smoothstep(0.0, 2.2, depth));
  col = mix(col, vec3(0.01, 0.035, 0.09), smoothstep(1.8, 12.0, depth));
  // Annual layers and vertical fractures in the walls.
  float bands = sin(depth * 4.5 + vnoise(vec2(along * 0.25, depth * 0.6)) * 6.0) * 0.5 + 0.5;
  col *= 0.78 + 0.22 * bands + 0.18 * vnoise(vec2(along * 1.3, depth * 2.0));
  col *= 1.0 - 0.45 * smoothstep(0.72, 0.9, vnoise(vec2(along * 2.2, depth * 0.12)));
  // Hanging icicles and frost catching light just under the lip.
  float icicle = smoothstep(0.55, 0.9, vnoise(vec2(along * 6.0, 0.0))) * (1.0 - smoothstep(0.0, 1.4 * vnoise(vec2(along * 3.0, 7.0)) + 0.2, depth));
  col = mix(col, vec3(0.85, 0.94, 1.0), icicle * 0.7);
  col *= uLight * 0.55;
  // The rim: overhanging snow, its edge ragged.
  float edge = abs(x0) / hw + (vnoise(vec2(u0 * 1.7, sign(x0) * 3.0)) - 0.5) * 0.12;
  col = mix(col, vec3(0.88, 0.92, 0.97) * uLight * 0.78, smoothstep(0.84, 0.95, edge));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`,
      fog: true,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
      side: THREE.DoubleSide,
    });
    return Features.crevMat;
  }

  private buildCrevassesAndLadders() {
    const p = new THREE.Vector3(), t = new THREE.Vector3();
    const rail = new THREE.BoxGeometry(0.05, 0.05, 1);
    const rung = new THREE.CylinderGeometry(0.015, 0.015, 0.45, 5);
    rung.rotateZ(Math.PI / 2);
    // Aluminium ladders: years of crampon scratches and dirt in the rungs.
    const metal = addWear(new THREE.MeshStandardMaterial({ color: 0xc8ccd2, metalness: 0.8, roughness: 0.35 }), { grime: 0.7, scratches: 0.9, scale: 0.5 });
    for (const lad of this.layout.ladders) {
      this.route.pointAt(lad.s, p);
      this.route.tangentAt(lad.s, t);
      // Crevasse runs across the route.
      const cos = Math.cos(lad.skew), sin = Math.sin(lad.skew);
      const ax = -t.z * cos - t.x * sin, az = t.x * cos - t.z * sin;
      this.crevasse(p.x, p.z, ax, az, 34 + lad.span * 4, lad.span);
      const len = lad.span + 1.6;
      const g = new THREE.Group();
      // Rails and rungs merged into one mesh per ladder.
      const parts: THREE.BufferGeometry[] = [];
      for (const side of [-0.22, 0.22]) parts.push(rail.clone().scale(1, 1, len).translate(side, 0, 0));
      for (let k = 0; k <= Math.floor(len / 0.3); k++) parts.push(rung.clone().translate(0, 0, -len / 2 + k * 0.3));
      g.add(new THREE.Mesh(mergeGeometries(parts), metal));
      // Handlines either side, the ones you clip into.
      const lines: THREE.Vector3[] = [];
      for (const side of [-0.6, 0.6]) {
        lines.push(new THREE.Vector3(side, 1.0, -len / 2 - 1), new THREE.Vector3(side, 0.85, 0));
        lines.push(new THREE.Vector3(side, 0.85, 0), new THREE.Vector3(side, 1.0, len / 2 + 1));
      }
      g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines), new THREE.LineBasicMaterial({ color: 0xf4c20d })));
      const y0 = this.route.altitudeAt(lad.s - len / 2), y1 = this.route.altitudeAt(lad.s + len / 2);
      g.position.set(p.x, Math.max(y0, y1, p.y) + 0.12, p.z);
      g.rotation.y = Math.atan2(t.x, t.z);
      g.rotateX(-Math.atan2(y1 - y0, len) * 0.5);
      g.traverse((o) => (o.castShadow = true));
      this.group.add(g);
      this.ladderMeshes.push(g);
    }
    // Open crevasses scattered across the Western Cwm, away from the trail.
    const cwm = this.layout.hiddenCrevasseZone;
    for (let s = cwm.s0 + 100; s < cwm.s1; s += 45) {
      this.route.pointAt(s, p);
      this.route.tangentAt(s, t);
      for (let k = 0; k < 2; k++) {
        const lat = (this.rng.chance(0.5) ? 1 : -1) * this.rng.range(35, 260);
        const x = p.x - t.z * lat, z = p.z + t.x * lat;
        const a = this.rng.range(-0.4, 0.4);
        this.crevasse(x, z, -t.z * Math.cos(a) - t.x * Math.sin(a), t.x * Math.cos(a) - t.z * Math.sin(a),
          this.rng.range(25, 80), this.rng.range(1.5, 5));
      }
    }
  }

  private buildSeracs() {
    const L = this.layout.landmarks;
    // A serac is a tower of glacier ice: near-vertical walls, a slumped snow cap, fractured
    // edges. Start from a subdivided box, taper it, and break its faces with deterministic noise.
    const geo = new THREE.BoxGeometry(1, 1, 1, 3, 5, 3).toNonIndexed();
    const pa = geo.getAttribute('position');
    const jit = (x: number, y: number, z: number, k: number) => {
      const v = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + k * 11.1) * 43758.5453;
      return v - Math.floor(v) - 0.5;
    };
    for (let i = 0; i < pa.count; i++) {
      const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
      // Same corner, same jitter, so the broken faces stay watertight.
      const taper = 1 - (y + 0.5) * 0.28;
      const cap = y > 0.49 ? 0.12 * (1 - 4 * (x * x + z * z)) : 0;
      pa.setXYZ(i,
        (x + jit(x, y, z, 1) * 0.16) * taper,
        y + 0.5 + jit(x, y, z, 2) * 0.12 + cap,
        (z + jit(x, y, z, 3) * 0.16) * taper + (y + 0.5) * 0.12);
    }
    // The unit box is half the size of the old icosahedron the placement sizes were tuned for.
    geo.scale(1.8, 1.7, 1.8);
    geo.computeVertexNormals();
    // Walls: blue glacier ice with horizontal annual layers, deepest blue low in the cracks.
    // Anything facing up holds snow.
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 0, flatShading: true });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uGrain = { value: wearTexture() };
      sh.uniforms.uSunDirI = { value: haze.dir };
      sh.uniforms.uSunI = { value: haze.sun };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSeracW;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvSeracW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
uniform sampler2D uGrain;
uniform vec3 uSunDirI, uSunI;
varying vec3 vSeracW;
float seracUp;
vec3 seracIce;`)
        .replace('#include <color_fragment>', `#include <color_fragment>
{
  // Facet normal from view-space position (small numbers near the camera; world
  // coordinates here are thousands of metres and their derivatives are noisy), turned to world.
  vec3 fn = normalize((vec4(normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition))), 0.0) * viewMatrix).xyz);
  // Two wall projections blended by the facet's facing (a projection along the facet
  // normal multiplies tiny normal jitter by large world coordinates and sparkles).
  float wx = clamp(abs(fn.x) / (abs(fn.x) + abs(fn.z) + 1e-4), 0.0, 1.0);
  wx = smoothstep(0.3, 0.7, wx);
  #define WALL(s, o) mix(texture2D(uGrain, vSeracW.xy / (s) + (o)), texture2D(uGrain, vSeracW.zy / (s) + (o) + 0.5), wx)
  float n1 = WALL(vec2(16.0, 24.0), 0.0).r;
  float n2 = WALL(vec2(7.0), 0.0).r;
  // Annual layers: thin, uneven, low contrast; bent by the flow of the glacier.
  float layer = smoothstep(0.55, 0.95, sin(vSeracW.y * 1.7 + n1 * 7.0) * 0.5 + 0.5) * (0.5 + n2);
  // Vertical fractures: ridges of noise stretched up the wall, deepest blue inside.
  float fr = WALL(vec2(5.0, 40.0), 0.4).r;
  float frac = smoothstep(0.9, 0.98, 1.0 - abs(fr * 2.0 - 1.0)) * smoothstep(0.3, 0.6, n1);
  vec3 ice = mix(vec3(0.3, 0.56, 0.79), vec3(0.6, 0.79, 0.92), n1 * 0.7 + n2 * 0.3);
  ice = mix(ice, vec3(0.86, 0.92, 0.97), layer * 0.35);
  ice = mix(ice, vec3(0.16, 0.4, 0.62), frac * 0.75);
  float low = 1.0 - clamp((vSeracW.y - floor(vSeracW.y / 40.0) * 40.0) / 6.0, 0.0, 1.0);
  ice *= 1.0 - 0.2 * low;
  seracIce = ice;
  // Snow on anything facing up, its edge broken and drifted.
  seracUp = smoothstep(0.4, 0.7, fn.y + (n2 - 0.5) * 0.35);
  diffuseColor.rgb *= mix(ice, vec3(0.92, 0.95, 0.98), seracUp);
}`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.16, 0.85, seracUp);')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  // Light through the ice: looking toward the sun, thin walls glow blue-green.
  vec3 vd = normalize(vViewPosition);
  vec3 sd = normalize((viewMatrix * vec4(uSunDirI, 0.0)).xyz);
  float through = pow(max(dot(vd, sd), 0.0), 3.0);
  totalEmissiveRadiance += seracIce * vec3(0.7, 1.0, 1.0) * uSunI * through * (1.0 - seracUp) * 1.6;
}`);
    };
    mat.customProgramCacheKey = () => 'serac';
    const placements: THREE.Matrix4[] = [];
    const p = new THREE.Vector3(), t = new THREE.Vector3();
    const q = new THREE.Quaternion(), sc = new THREE.Vector3(), e = new THREE.Euler();
    for (let s = L.bc.s + 220; s < L.c1.s - 20; s += 5) {
      this.route.pointAt(s, p);
      this.route.tangentAt(s, t);
      const n = this.rng.int(1, 4);
      for (let k = 0; k < n; k++) {
        const size = this.rng.range(2, 12);
        const side = this.rng.chance(0.5) ? 1 : -1;
        const lat = side * (3 + size * 0.9 + this.rng.range(0, 90) * this.rng.next());
        const x = p.x - t.z * lat + t.x * this.rng.range(-2, 2);
        const z = p.z + t.x * lat + t.z * this.rng.range(-2, 2);
        e.set(this.rng.range(-0.3, 0.3), this.rng.range(0, Math.PI * 2), this.rng.range(-0.3, 0.3));
        q.setFromEuler(e);
        sc.set(size * this.rng.range(0.6, 1.3), size * this.rng.range(0.6, 1.6), size * this.rng.range(0.6, 1.3));
        placements.push(new THREE.Matrix4().compose(new THREE.Vector3(x, this.ground(x, z) - size * 0.35, z), q, sc));
      }
    }
    const mesh = new THREE.InstancedMesh(geo, mat, placements.length);
    const tone = new THREE.Color();
    placements.forEach((m, i) => {
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, tone.setScalar(this.rng.range(0.88, 1.04)));
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildCamps() {
    const parts = tentParts();
    const counts: Record<string, [number, number, number]> = {
      // tents, spread along route (m), spread across (m)
      bc: [70, 260, 140], c1: [16, 70, 45], c2: [34, 140, 70], c3: [10, 50, 10], c4: [26, 90, 80],
    };
    const p = new THREE.Vector3(), t = new THREE.Vector3();
    const q = new THREE.Quaternion(), qy = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const nrm = { x: 0, y: 1, z: 0 }, nv = new THREE.Vector3();
    const placements: { m: THREE.Matrix4; c: number }[] = [];
    const guyPts: THREE.Vector3[] = [];
    for (const camp of this.layout.camps) {
      const [n, along, across] = counts[camp.id] ?? [10, 50, 30];
      for (let k = 0; k < n; k++) {
        const s = Math.max(0, camp.s + this.rng.range(-along * 0.3, along * 0.7));
        this.route.pointAt(s, p);
        this.route.tangentAt(s, t);
        const lat = (this.rng.chance(0.5) ? 1 : -1) * this.rng.range(4, across);
        const x = p.x - t.z * lat, z = p.z + t.x * lat;
        // Pitched on a levelled platform: mostly upright, tilted a little with the slope.
        this.route.terrain.normalAt(x, z, nrm, 1.5);
        nv.set(nrm.x * 0.35, 1, nrm.z * 0.35).normalize();
        q.setFromUnitVectors(up, nv).multiply(qy.setFromAxisAngle(up, this.rng.range(0, Math.PI * 2)));
        // Base Camp has some big mess and kitchen domes.
        const big = camp.id === 'bc' && this.rng.chance(0.12);
        const sc = big ? this.rng.range(2, 2.6) : this.rng.range(0.9, 1.15);
        const m = new THREE.Matrix4().compose(new THREE.Vector3(x, this.ground(x, z) - 0.06, z), q, new THREE.Vector3(sc, sc, sc));
        placements.push({ m, c: big ? 0xf4b400 : this.rng.pick(TENT_COLOURS) });
        for (const [a, b] of parts.guys) {
          const pa = a.clone().applyMatrix4(m), pb = b.clone().applyMatrix4(m);
          pb.y = this.ground(pb.x, pb.z) + 0.02;
          guyPts.push(pa, pb);
        }
      }
    }
    const inst = (geo: THREE.BufferGeometry, mat: THREE.Material, colour?: (i: number) => number) => {
      const mesh = new THREE.InstancedMesh(geo, mat, placements.length);
      const col = new THREE.Color();
      placements.forEach((pl, i) => {
        mesh.setMatrixAt(i, pl.m);
        if (colour) mesh.setColorAt(i, col.setHex(colour(i)));
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      return mesh;
    };
    // Tents that have stood through a season: sun-faded, grimy low down, scuffed poles.
    inst(parts.fly, addWear(fabricMaterial(0xffffff, 'ripstop', { side: THREE.DoubleSide }), { grime: 0.4, scratches: 0, fade: 0.3, scale: 1.2 }), (i) => placements[i].c);
    inst(parts.poles, addWear(new THREE.MeshStandardMaterial({ color: 0x3a3d42, roughness: 0.4, metalness: 0.6 }), { grime: 0.3, scratches: 0.6, scale: 0.4 }));
    inst(parts.door, addWear(new THREE.MeshStandardMaterial({ color: 0x23262b, roughness: 0.8, side: THREE.DoubleSide }), { grime: 0.5, scratches: 0, fade: 0.2, scale: 0.8 }));
    inst(parts.drift, new THREE.MeshStandardMaterial({ color: 0xe8edf3, roughness: 0.95 }));
    const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(guyPts), new THREE.LineBasicMaterial({ color: 0xd8c27a }));
    this.group.add(lines);

    // Base Camp puja chorten with prayer flag lines radiating from it.
    const bc = this.layout.landmarks.bc;
    this.route.pointAt(bc.s + 40, p);
    this.route.tangentAt(bc.s + 40, t);
    const cx = p.x - t.z * 18, cz = p.z + t.x * 18, cy = this.ground(cx, cz);
    const chorten = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 1.6, 2.2, 8), new THREE.MeshStandardMaterial({ color: 0x8c8378, roughness: 1 }));
    chorten.position.set(cx, cy + 1.1, cz);
    chorten.castShadow = true;
    this.group.add(chorten);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 6), new THREE.MeshStandardMaterial({ color: 0x6b4f2a }));
    pole.position.set(cx, cy + 3, cz);
    this.group.add(pole);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const ex = cx + Math.cos(a) * 28, ez = cz + Math.sin(a) * 28;
      this.prayerFlags(new THREE.Vector3(cx, cy + 5.8, cz), new THREE.Vector3(ex, this.ground(ex, ez) + 0.5, ez));
    }
    // Camp 2 and the South Col get a couple of strings too.
    for (const id of ['c2', 'c4'] as const) {
      this.route.pointAt(this.layout.landmarks[id].s + 10, p);
      const a = new THREE.Vector3(p.x + 6, this.ground(p.x + 6, p.z + 3) + 1.5, p.z + 3);
      const b = new THREE.Vector3(p.x - 14, this.ground(p.x - 14, p.z - 6) + 0.6, p.z - 6);
      this.prayerFlags(a, b);
    }
  }

  /** A string of flags slung between two points, sagging, each flag fluttering. */
  private prayerFlags(a: THREE.Vector3, b: THREE.Vector3) {
    const len = a.distanceTo(b);
    const n = Math.floor(len / 0.34);
    const pts: THREE.Vector3[] = [];
    const items: FlagItem[] = [];
    const q = new THREE.Quaternion(), e = new THREE.Euler(), one = new THREE.Vector3(1, 1, 1);
    const age = this.rng.range(0.1, 0.6);
    const at = (u: number) => new THREE.Vector3().lerpVectors(a, b, u).setY(a.y + (b.y - a.y) * u - Math.sin(u * Math.PI) * len * 0.05);
    for (let k = 0; k <= n; k++) pts.push(at(k / n));
    for (let k = 0; k < n; k++) {
      const p0 = pts[k], p1 = pts[k + 1];
      const mid = p0.clone().add(p1).multiplyScalar(0.5);
      const yaw = Math.atan2(p1.x - p0.x, p1.z - p0.z) + Math.PI / 2;
      q.setFromEuler(e.set(0, yaw, 0));
      items.push({ m: new THREE.Matrix4().compose(mid, q, one), colour: PRAYER_COLOURS[k % 5], fade: Math.min(1, age + this.rng.range(0, 0.3)), snow: 0 });
    }
    this.group.add(flagMesh('hang', items));
    this.group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x6e665c })));
  }

  private buildHillaryStep() {
    // The step itself is sculpted into the terrain; this is its rock: blocks along the
    // Southwest Face (west) side of the crest, and a few loose ones below.
    const hs = this.layout.landmarks.hillaryStep;
    const p = new THREE.Vector3(), t = new THREE.Vector3();
    const rock = rockSurface(new THREE.MeshStandardMaterial({ color: 0x625b54, roughness: 0.95, flatShading: true }));
    const geos = [0, 1, 2].map((v) => rockGeometry(`hillary${v}`, 2, 7));
    for (let k = 0; k < 14; k++) {
      const geo = geos[k % geos.length];
      const s = hs.s + this.rng.range(-14, 6);
      this.route.pointAt(s, p);
      this.route.tangentAt(s, t);
      const size = this.rng.range(0.4, 1.3);
      const lat = -(2 + size * 0.8 + this.rng.range(0, 3)); // west of the crest
      const x = p.x - t.z * lat, z = p.z + t.x * lat;
      const r = new THREE.Mesh(geo, rock);
      r.scale.set(size, size * this.rng.range(0.8, 1.5), size);
      r.position.set(x, this.ground(x, z) + size * 0.4, z);
      r.rotation.set((this.rng.next() - 0.5) * 0.6, this.rng.next() * 6, (this.rng.next() - 0.5) * 0.6);
      r.castShadow = true;
      this.group.add(r);
    }
  }

  /**
   * The top: snow cornices overhanging the Kangshung Face along the traverse, years of
   * old fixed ropes on the final ridge, and the summit itself buried in prayer flags.
   */
  private buildSummit() {
    const L = this.layout.landmarks;
    const p = new THREE.Vector3(), t = new THREE.Vector3();
    const q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3();

    // Old fixed ropes from previous seasons alongside this year's, up the last stretch.
    const ropeCols = [0xf4c20d, 0xd62828, 0x2a9d47, 0x1a73e8];
    ropeCols.forEach((c, i) => {
      const off = [-0.35, 0.25, -0.6, 0.45][i];
      const pts: THREE.Vector3[] = [];
      for (let s = L.southSummit.s + 10 + i * 15; s <= this.route.length - 1; s += 1.5) {
        this.route.pointAt(s, p);
        this.route.tangentAt(s, t);
        const wob = Math.sin(s * 0.13 + i) * 0.25;
        const x = p.x - t.z * (off + wob), z = p.z + t.x * (off + wob);
        pts.push(new THREE.Vector3(x, this.ground(x, z) + 0.04, z));
      }
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: c }));
      this.group.add(line);
    });

    // The summit: a few square metres of snow under years of prayer flags. They come in strings
    // (blue, white, red, green, yellow, over and over), so they lie in tangled heaps and runs,
    // the old ones bleached and half drifted over, the newest bright on top.
    const top = this.route.pointAt(this.route.length);
    const up = new THREE.Vector3(0, 1, 0), nrm = { x: 0, y: 1, z: 0 }, nv = new THREE.Vector3();
    const qYaw = new THREE.Quaternion(), qTilt = new THREE.Quaternion();
    const lying: FlagItem[] = [];
    const strLines: THREE.Vector3[][] = [];
    const lay = (x: number, z: number, yaw: number, lift: number, colour: number, fade: number, snow: number) => {
      this.route.terrain.normalAt(x, z, nrm, 0.4);
      qTilt.setFromUnitVectors(up, nv.set(nrm.x, nrm.y, nrm.z));
      qYaw.setFromAxisAngle(up, yaw);
      q.copy(qTilt).multiply(qYaw);
      const pos = new THREE.Vector3(x, this.ground(x, z) + 0.02 + lift, z);
      lying.push({ m: new THREE.Matrix4().compose(pos, q, sc.set(1, 1, 1)), colour, fade, snow });
      return pos;
    };
    // A string dropped on the snow: a wandering walk, flags every 0.3 m in their order.
    const dropString = (x: number, z: number, heading: number, count: number, keepIn: number, layer: number) => {
      const fade = Math.min(1, 0.15 + layer * 0.22 + this.rng.range(0, 0.2));
      const snow = Math.min(0.85, layer * 0.25 + this.rng.range(0, 0.2));
      const c0 = Math.floor(this.rng.range(0, 5));
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k < count; k++) {
        heading += this.rng.range(-0.6, 0.6);
        const dx = x - top.x, dz = z - top.z, r = Math.hypot(dx, dz);
        if (r > keepIn) heading = Math.atan2(-dx, -dz) + this.rng.range(-0.8, 0.8); // turn back toward the top
        const nx = x + Math.sin(heading) * 0.3, nz = z + Math.cos(heading) * 0.3;
        if (this.route.terrain.slopeAt(nx, nz) > 34 && r > 1.2) break; // it would slide off the faces
        x = nx; z = nz;
        const lift = Math.max(0, (keepIn - Math.hypot(x - top.x, z - top.z)) * 0.03) * (3 - layer) * 0.35;
        const pos = lay(x, z, heading + Math.PI / 2 + this.rng.range(-0.35, 0.35), lift, PRAYER_COLOURS[(c0 + k) % 5], fade, snow);
        pts.push(pos.add(new THREE.Vector3(0, 0.03, 0)));
      }
      if (pts.length > 1) strLines.push(pts);
    };
    // Oldest layers first and widest; the newest heaped on the top itself.
    for (let layer = 3; layer >= 0; layer--) {
      const strings = layer === 0 ? 5 : 4;
      for (let k = 0; k < strings; k++) {
        const a = this.rng.range(0, Math.PI * 2), r = this.rng.range(0, 0.8);
        dropString(top.x + Math.cos(a) * r, top.z + Math.sin(a) * r, this.rng.range(0, 6.3), 18 + Math.floor(this.rng.range(0, 22)), 1.1 + layer * 0.6, layer);
      }
    }
    // A few long runs blown out along the walkable crest.
    for (let k = 0; k < 4; k++) {
      const d = this.rng.range(1, 3);
      this.route.pointAt(this.route.length - d, p);
      this.route.tangentAt(this.route.length - d, t);
      const heading = Math.atan2(-t.x, -t.z) + this.rng.range(-0.4, 0.4);
      dropString(p.x, p.z, heading, 20 + Math.floor(this.rng.range(0, 20)), 7, 2 + (k % 2));
    }

    // Poles on the top carrying strings of flags slung between them and down onto the ridge.
    const poleMat = addWear(new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.6, roughness: 0.4 }), { grime: 0.4, scratches: 0.5, scale: 0.4 });
    const poles: THREE.Vector3[] = [];
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2 + 0.4;
      const x = top.x + Math.cos(a) * 0.7, z = top.z + Math.sin(a) * 0.7;
      const base = new THREE.Vector3(x, this.ground(x, z), z);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.5, 5), poleMat);
      pole.position.set(x, base.y + 0.75, z);
      pole.rotation.set(this.rng.range(-0.08, 0.08), 0, this.rng.range(-0.08, 0.08));
      this.group.add(pole);
      poles.push(base.add(new THREE.Vector3(0, 1.45, 0)));
    }
    const hanging: FlagItem[] = [];
    const hangAlong = (pts: THREE.Vector3[], c0: number, fade: number) => {
      // Flags tied along a string every ~0.32 m where it is in the air; where it rests on the
      // snow they lie along it instead.
      let acc = 0, k = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        acc += a.distanceTo(b);
        if (acc < 0.32) continue;
        acc = 0;
        const yaw = Math.atan2(b.x - a.x, b.z - a.z);
        const colour = PRAYER_COLOURS[(c0 + k++) % 5];
        const f = Math.min(1, fade + this.rng.range(0, 0.2));
        if (b.y - this.ground(b.x, b.z) > 0.25) {
          q.setFromEuler(e.set(0, yaw + Math.PI / 2, 0));
          hanging.push({ m: new THREE.Matrix4().compose(b.clone(), q, sc.set(1, 1, 1)), colour, fade: f, snow: 0 });
        } else {
          lay(b.x, b.z, yaw + Math.PI / 2 + this.rng.range(-0.15, 0.15), 0, colour, f, 0.15);
        }
      }
    };
    // Pole to pole: short sagging spans.
    for (let k = 0; k < 3; k++) {
      const a = poles[k], b = poles[(k + 1) % 3];
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 16; i++) {
        const u = i / 16;
        pts.push(new THREE.Vector3().lerpVectors(a, b, u).setY(a.y + (b.y - a.y) * u - Math.sin(u * Math.PI) * 0.22 - 0.05 * k));
      }
      strLines.push(pts);
      hangAlong(pts, k * 2, 0.1 + k * 0.15);
    }
    // Strings run from the pole tops down onto the snow, then lie along the crest beside the trail
    // (following the ridge, not straight lines that would hang off it over the faces).
    const strings: [number, number, number][] = [
      // pole, lateral offset from the trail (m), length down the ridge (m)
      [0, -0.75, 34], [1, 0.8, 26], [2, -0.45, 18], [0, 1.1, 12],
    ];
    const pt = new THREE.Vector3(), tg = new THREE.Vector3();
    strings.forEach(([pi, lat, len], si) => {
      const from = poles[pi];
      const pts: THREE.Vector3[] = [from.clone()];
      for (let d = 0.2; d <= len; d += 0.2) {
        this.route.pointAt(this.route.length - d, pt);
        this.route.tangentAt(this.route.length - d, tg);
        // Blend from the pole out onto the line beside the trail over the first couple of metres.
        const w = Math.min(1, d / 2.5);
        const x = from.x + (pt.x - tg.z * lat - from.x) * w, z = from.z + (pt.z + tg.x * lat - from.z) * w;
        const g = this.ground(x, z) + 0.04;
        const air = from.y - d * 0.9 - d * d * 0.12;
        pts.push(new THREE.Vector3(x, Math.max(g, air), z));
      }
      strLines.push(pts);
      hangAlong(pts, si, 0.2 + si * 0.12);
    });
    const stringMat = new THREE.LineBasicMaterial({ color: 0x7d7468 });
    for (const pts of strLines) this.group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), stringMat));
    const lie = flagMesh('lie', lying);
    lie.receiveShadow = true;
    this.group.add(lie);
    const hang = flagMesh('hang', hanging);
    hang.castShadow = true;
    hang.receiveShadow = true;
    this.group.add(hang);
  }
}
