import * as THREE from 'three';
import type { WeatherSample } from '../weather/model';
import { clamp } from '../core/mathx';

const COUNT = 6000;
const BOX = 50;

/** Falling snow and wind-blown spindrift in a box that travels with the camera. */
export class SnowParticles {
  readonly points: THREE.Points;
  private pos: Float32Array;
  private seed: Float32Array;
  private material: THREE.ShaderMaterial;

  private vel = new THREE.Vector3();
  /** Drawn into the HDR post-processing frame rather than straight to the screen. */
  hdr = false;

  constructor() {
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(COUNT * 3);
    this.seed = new Float32Array(COUNT);
    for (let i = 0; i < COUNT; i++) {
      this.pos[i * 3] = (Math.random() - 0.5) * BOX;
      this.pos[i * 3 + 1] = (Math.random() - 0.5) * BOX;
      this.pos[i * 3 + 2] = (Math.random() - 0.5) * BOX;
      this.seed[i] = Math.random();
    }
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('seed', new THREE.BufferAttribute(this.seed, 1));
    // Soft round flakes of varied size. Close to the lens they would fill the screen as blobs,
    // so they fade out inside half a metre and their on-screen size is capped.
    this.material = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(1, 1, 1) }, uOpacity: { value: 0.9 }, uScale: { value: 800 }, uVel: { value: this.vel } },
      vertexShader: `
attribute float seed;
uniform float uScale;
uniform vec3 uVel;
varying float vAlpha;
varying vec3 vStreak; // screen direction, and how much longer than wide
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float d = -mv.z;
  float size = mix(0.025, 0.06, seed * seed);
  float px = clamp(size * uScale / max(d, 0.01), 1.5, 9.0);
  // Motion blur: a flake smears along its path across the lens while the shutter is open.
  vec3 v = (modelViewMatrix * vec4(uVel, 0.0)).xyz;
  vec2 sv = (v.xy + mv.xy / max(d, 0.5) * v.z) * uScale / max(d, 0.5) * 0.016;
  float len = min(length(sv), 60.0);
  gl_PointSize = px + len;
  vStreak = vec3(len > 0.01 ? normalize(sv) : vec2(1.0, 0.0), (px + len) / px);
  // Near the lens: fade. Far: thin out (sub-pixel flakes just add noise).
  vAlpha = smoothstep(0.35, 1.2, d) * (1.0 - smoothstep(18.0, 25.0, d)) * mix(0.55, 1.0, seed);
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: `
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlpha;
varying vec3 vStreak;
void main() {
  vec2 c = vec2(gl_PointCoord.x - 0.5, 0.5 - gl_PointCoord.y);
  c = vec2(dot(c, vStreak.xy), dot(c, vec2(-vStreak.y, vStreak.x)) * vStreak.z);
  float a = 1.0 - smoothstep(0.15, 0.5, length(c));
  gl_FragColor = vec4(uColor, a * vAlpha * uOpacity / sqrt(sqrt(vStreak.z)));
  #include <colorspace_fragment>
}`,
      transparent: true, depthWrite: false,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
  }

  /** Pixels per metre at 1 m distance (drawing-buffer height over the view's vertical extent). */
  setViewport(heightPx: number, fovDeg: number) {
    this.material.uniforms.uScale.value = heightPx / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
  }

  update(dt: number, camera: THREE.Vector3, w: WeatherSample, daylight: number) {
    const fall = clamp(w.snowfallCmH / 1.5, 0, 1);
    const drift = clamp((w.windKmh - 30) / 60, 0, 1);
    const density = Math.max(fall, drift * 0.7);
    const active = Math.floor(COUNT * density);
    this.points.geometry.setDrawRange(0, active);
    this.points.visible = active > 0;
    this.material.uniforms.uOpacity.value = 0.35 + 0.55 * daylight;
    // Brighter than the grey air behind it (the frame is tone mapped after this).
    this.material.uniforms.uColor.value.setScalar(0.25 + (this.hdr ? 2.2 : 0.75) * daylight);
    // Wind blows toward (dir + 180°); x east, z south.
    const to = THREE.MathUtils.degToRad(w.windDirDeg + 180);
    const wind = (w.windKmh / 3.6) * 0.6;
    const vx = Math.sin(to) * wind, vz = -Math.cos(to) * wind;
    this.vel.set(vx, -1.2, vz);
    const p = this.pos, half = BOX / 2;
    const o = this.points.position;
    for (let i = 0; i < active; i++) {
      const k = i * 3, s = this.seed[i];
      p[k] += (vx * (0.7 + s * 0.6) + Math.sin(s * 40 + p[k + 1]) * 0.5) * dt;
      p[k + 1] -= (0.8 + s * 0.8 - drift * Math.sin(s * 13 + p[k]) * 1.5) * dt;
      p[k + 2] += (vz * (0.7 + s * 0.6)) * dt;
      // Wrap around the camera.
      for (let a = 0; a < 3; a++) {
        const c = a === 0 ? camera.x - o.x : a === 1 ? camera.y - o.y : camera.z - o.z;
        const d = p[k + a] - c;
        if (d > half || d < -half) p[k + a] = c + ((((d + half) % BOX) + BOX) % BOX) - half;
      }
    }
    this.points.geometry.attributes.position.needsUpdate = true;
  }
}
