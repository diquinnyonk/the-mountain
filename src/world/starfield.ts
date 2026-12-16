import * as THREE from 'three';
import { Rng } from '../core/rng';

/**
 * The night sky over Everest: a procedural star catalogue with a realistic spread of
 * magnitudes and colours, crowded toward the galactic plane, and the Milky Way with its
 * dark dust lanes and the bright bulge toward Sagittarius. Both live in the equatorial
 * frame and turn about the celestial pole with real sidereal time, so the sky rises in
 * the east and Polaris sits 28° above the northern horizon.
 */

const LAT = 27.988 * (Math.PI / 180);
const LON = 86.925;

/** Unit vector in the equatorial frame (x toward RA 0h, z toward the north celestial pole). */
function eq(raDeg: number, decDeg: number) {
  const ra = (raDeg * Math.PI) / 180, dec = (decDeg * Math.PI) / 180;
  return new THREE.Vector3(Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec));
}
const GAL_POLE = eq(192.859, 27.128);
const GAL_CENTRE = eq(266.405, -28.936);

/** Local sidereal time at Everest in radians. */
export function siderealAngle(utcMs: number): number {
  const jd = utcMs / 86_400_000 + 2440587.5;
  const gmst = 280.46061837 + 360.98564736629 * (jd - 2451545);
  return ((((gmst + LON) % 360) + 360) % 360) * (Math.PI / 180);
}

/**
 * Equatorial to world (x east, y up, z south). With hour angle H = LST - RA a star sits at
 * sin(dec) P + cos(dec) (cos H Q + sin H W): P the pole, Q the equator on the meridian, W west.
 */
export function equatorialToWorld(utcMs: number, out = new THREE.Matrix4()): THREE.Matrix4 {
  const lst = siderealAngle(utcMs);
  const P = new THREE.Vector3(0, Math.sin(LAT), -Math.cos(LAT));
  const Q = new THREE.Vector3(0, Math.cos(LAT), Math.sin(LAT));
  const W = new THREE.Vector3(-1, 0, 0);
  const c = Math.cos(lst), s = Math.sin(lst);
  const A = Q.clone().multiplyScalar(c).addScaledVector(W, s);
  const B = Q.clone().multiplyScalar(s).addScaledVector(W, -c);
  return out.makeBasis(A, B, P);
}

const STAR_VS = /* glsl */ `
attribute float mag;
attribute vec3 tint;
attribute float phase;
uniform float uPixel, uTime, uLimit;
varying vec3 vColor;
varying float vBright;
void main() {
  vec3 dir = normalize(mat3(modelMatrix) * position);
  // Extinction toward the horizon: about 0.2 mag per airmass up here, far worse below 5°.
  float airmass = 1.0 / max(0.05, dir.y + 0.025);
  float m = mag + 0.2 * min(airmass, 12.0);
  // Thin air scintillates less, but low stars still flicker.
  float twinkle = 1.0 + (0.08 + 0.22 * smoothstep(0.5, 0.05, dir.y)) * sin(uTime * (7.0 + 9.0 * fract(phase * 13.7)) + phase * 6.283);
  float flux = pow(10.0, -0.4 * (m - uLimit)) * twinkle;
  vBright = clamp(flux, 0.0, 1.0) * smoothstep(-0.03, 0.04, dir.y);
  // Bright stars bloom into bigger discs; the rest stay one pixel.
  gl_PointSize = uPixel * (2.2 + 2.8 * sqrt(max(0.0, flux - 1.0) * 0.08));
  vBright *= 1.0 + max(0.0, flux - 1.0) * 0.18;
  vColor = tint;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_Position.z = gl_Position.w * 0.99999;
}`;
const STAR_FS = /* glsl */ `
uniform float uOpacity;
varying vec3 vColor;
varying float vBright;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  float core = exp(-r2 * 3.5);
  if (core < 0.01) discard;
  gl_FragColor = vec4(vColor * vBright * core * uOpacity * 4.0, 1.0);
}`;

const BAND_VS = /* glsl */ `
varying vec3 vEq;
varying vec3 vWorldDir;
void main() {
  vEq = position;
  vWorldDir = normalize(mat3(modelMatrix) * position);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_Position.z = gl_Position.w * 0.99999;
}`;
const BAND_FS = /* glsl */ `
uniform vec3 uPole, uCentre;
uniform float uOpacity;
varying vec3 vEq;
varying vec3 vWorldDir;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * noise(p); p *= 2.03; a *= 0.5; } return s; }
void main() {
  vec3 d = normalize(vEq);
  float b = asin(clamp(dot(d, uPole), -1.0, 1.0));
  float toCentre = dot(d, uCentre);
  // A soft band of unresolved stars, wider and brighter toward the bulge in Sagittarius.
  float width = 0.11 + 0.09 * smoothstep(0.2, 1.0, toCentre);
  float band = exp(-b * b / (width * width));
  float bulge = exp(-(1.0 - toCentre) * 9.0) * exp(-b * b / 0.05);
  float clumps = fbm(d * 7.0);
  // The Great Rift: dark dust lanes along the plane, densest toward the centre.
  float dust = smoothstep(0.42, 0.72, fbm(d * 11.0 + 3.1)) * exp(-b * b / 0.004) * (0.45 + 0.55 * smoothstep(-0.2, 0.9, toCentre));
  float glow = (band * (0.55 + 0.9 * clumps) + bulge * 1.6) * (1.0 - 0.8 * dust);
  vec3 col = mix(vec3(0.62, 0.68, 0.85), vec3(0.95, 0.84, 0.66), clamp(bulge * 1.5 + 0.3 * toCentre, 0.0, 1.0));
  float horizon = smoothstep(0.0, 0.25, vWorldDir.y);
  gl_FragColor = vec4(col * glow * horizon * uOpacity * 0.11, 1.0);
}`;

/** Colour of a star from its B-V index (a fit to the blackbody locus). */
function starColour(bv: number): THREE.Color {
  const t = 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
  const c = new THREE.Color();
  // Planckian locus approximation in linear sRGB, normalised to the brightest channel.
  const x = t / 100;
  const r = x <= 66 ? 1 : Math.min(1, 1.292936 * Math.pow(x - 60, -0.1332047592));
  const g = x <= 66 ? Math.min(1, 0.3900815788 * Math.log(x) - 0.6318414438) : Math.min(1, 1.1298908609 * Math.pow(x - 60, -0.0755148492));
  const b = x >= 66 ? 1 : x <= 19 ? 0 : Math.min(1, 0.5432067891 * Math.log(x - 10) - 1.1962540891);
  c.setRGB(r, Math.max(0, g), Math.max(0, b), THREE.SRGBColorSpace);
  return c;
}

export class Starfield {
  readonly group = new THREE.Group();
  private stars: THREE.Points;
  private band: THREE.Mesh;
  private starMat: THREE.ShaderMaterial;
  private bandMat: THREE.ShaderMaterial;
  private m = new THREE.Matrix4();

  constructor(count = 9000) {
    const rng = new Rng('stars');
    const pos = new Float32Array(count * 3), mag = new Float32Array(count), tint = new Float32Array(count * 3), phase = new Float32Array(count);
    const pole = GAL_POLE, v = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      // Star counts grow about 10^0.5 per magnitude: invert that for a naked-eye catalogue to ~7.
      const m = Math.max(-1.4, 7 + 2 * Math.log10(Math.max(1e-6, rng.next())));
      // Faint stars crowd toward the galactic plane.
      for (let k = 0; k < 8; k++) {
        v.randomDirection();
        const b = Math.abs(v.dot(pole));
        const keep = m < 3 ? 1 : 0.35 + 0.65 * Math.exp(-b * b / 0.06);
        if (rng.next() < keep) break;
      }
      v.multiplyScalar(1000);
      pos.set([v.x, v.y, v.z], i * 3);
      mag[i] = m;
      // Most naked-eye stars are white to yellow, a few blue giants and orange-red K/M stars.
      const r = rng.next();
      const bv = r < 0.12 ? rng.range(-0.3, 0.0) : r < 0.7 ? rng.range(0.0, 0.8) : r < 0.93 ? rng.range(0.8, 1.4) : rng.range(1.4, 1.9);
      const c = starColour(bv);
      tint.set([c.r, c.g, c.b], i * 3);
      phase[i] = rng.next();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('mag', new THREE.BufferAttribute(mag, 1));
    geo.setAttribute('tint', new THREE.BufferAttribute(tint, 3));
    geo.setAttribute('phase', new THREE.BufferAttribute(phase, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
    this.starMat = new THREE.ShaderMaterial({
      vertexShader: STAR_VS, fragmentShader: STAR_FS,
      uniforms: { uPixel: { value: 1 }, uTime: { value: 0 }, uLimit: { value: 4.2 }, uOpacity: { value: 0 } },
      blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false,
    });
    this.stars = new THREE.Points(geo, this.starMat);
    this.bandMat = new THREE.ShaderMaterial({
      vertexShader: BAND_VS, fragmentShader: BAND_FS,
      uniforms: { uPole: { value: GAL_POLE }, uCentre: { value: GAL_CENTRE }, uOpacity: { value: 0 } },
      blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false, side: THREE.BackSide,
    });
    this.band = new THREE.Mesh(new THREE.SphereGeometry(900, 64, 32), this.bandMat);
    for (const o of [this.stars, this.band]) {
      o.matrixAutoUpdate = false;
      o.frustumCulled = false;
      o.renderOrder = -10;
      this.group.add(o);
    }
  }

  setPixelRatio(pr: number) {
    this.starMat.uniforms.uPixel.value = pr;
  }

  /** visible: 0 by day or under cloud, 1 on a clear, moonless night. */
  update(utcMs: number, camera: THREE.Vector3, visible: number, realTime: number) {
    equatorialToWorld(utcMs, this.m);
    this.m.setPosition(camera);
    // Draw on the far side of the scene but within the camera's far plane.
    this.stars.matrix.copy(this.m);
    this.band.matrix.copy(this.m);
    this.starMat.uniforms.uOpacity.value = visible;
    this.starMat.uniforms.uTime.value = realTime;
    this.bandMat.uniforms.uOpacity.value = visible;
    this.group.visible = visible > 0.002;
  }
}
