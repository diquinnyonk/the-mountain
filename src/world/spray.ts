import * as THREE from 'three';

const MAX = 900;

/**
 * Snow thrown up by a body sliding and tumbling: a plume of powder behind a slide, and a
 * burst where it lands. Each grain flies, slows in the air, settles under light gravity and
 * fades; a pool of points reused round-robin, one draw call.
 */
export class SnowSpray {
  readonly points: THREE.Points;
  private pos = new Float32Array(MAX * 3);
  private vel = new Float32Array(MAX * 3);
  private life = new Float32Array(MAX);
  private span = new Float32Array(MAX);
  private size = new Float32Array(MAX);
  private alpha = new Float32Array(MAX);
  private next = 0;
  private live = 0;
  private material: THREE.ShaderMaterial;

  constructor() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(1, 1, 1) }, uScale: { value: 700 } },
      vertexShader: /* glsl */ `
attribute float aSize;
attribute float aAlpha;
uniform float uScale;
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float d = -mv.z;
  gl_PointSize = clamp(aSize * uScale / max(d, 0.1), 1.0, 90.0);
  vAlpha = aAlpha * smoothstep(0.3, 1.0, d);
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float a = 1.0 - smoothstep(0.1, 0.5, length(c));
  if (a * vAlpha < 0.004) discard;
  gl_FragColor = vec4(uColor, a * vAlpha);
  #include <colorspace_fragment>
}`,
      transparent: true, depthWrite: false,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
  }

  /** Light on the snow (linear colour): it should match the snow it came from. */
  setLight(c: THREE.Color) {
    this.material.uniforms.uColor.value.copy(c);
  }

  /** Throw `n` grains from (x, y, z) with base velocity v, scattered by `spread` m/s. */
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, n: number, spread: number, size = 0.25) {
    for (let k = 0; k < n; k++) {
      const i = this.next;
      this.next = (this.next + 1) % MAX;
      this.pos[i * 3] = x + (Math.random() - 0.5) * 0.4;
      this.pos[i * 3 + 1] = y + Math.random() * 0.2;
      this.pos[i * 3 + 2] = z + (Math.random() - 0.5) * 0.4;
      this.vel[i * 3] = vx + (Math.random() - 0.5) * 2 * spread;
      this.vel[i * 3 + 1] = vy + Math.random() * spread;
      this.vel[i * 3 + 2] = vz + (Math.random() - 0.5) * 2 * spread;
      this.span[i] = this.life[i] = 0.6 + Math.random() * 1.2;
      this.size[i] = size * (0.5 + Math.random());
    }
    this.live = MAX;
  }

  update(dt: number, windX = 0, windZ = 0) {
    if (!this.live) return;
    let any = 0;
    const drag = Math.exp(-dt * 2.2);
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      any++;
      this.life[i] -= dt;
      const j = i * 3;
      this.vel[j] = this.vel[j] * drag + windX * (1 - drag);
      this.vel[j + 1] = this.vel[j + 1] * drag - 2.5 * dt;
      this.vel[j + 2] = this.vel[j + 2] * drag + windZ * (1 - drag);
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      const u = Math.max(0, this.life[i] / this.span[i]);
      // A puff grows as it spreads and thins.
      this.size[i] *= 1 + dt * 0.9;
      this.alpha[i] = u * u * 0.4;
    }
    if (!any) this.live = 0;
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.aSize.needsUpdate = true;
    g.attributes.aAlpha.needsUpdate = true;
  }
}
