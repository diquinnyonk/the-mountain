import * as THREE from 'three';
import { terrainSunUniforms } from './terrainSun';
import { Rng } from '../core/rng';
import { haze } from './haze';

/**
 * The sea of cloud seen from high on Everest, ray-marched as a volume: a slab of
 * cumulus between a base and a top altitude, shaped by tiling 3D noise, lit by the sun
 * through its own depth (Beer-Lambert with a powder term and a forward-scattering phase),
 * filled from the sky above and darker below, and stopped by the real terrain so peaks
 * stand out of it. Drawn as a camera-centred box with depth testing, so anything nearer
 * than the cloud top (the climber, the ridge) hides it correctly.
 *
 * The march runs at half resolution, with the ray start and the pixel position jittered
 * every frame, and a temporal pass blends each frame into a reprojected history: a quarter
 * of the cost of a full-resolution march, and smooth where a single frame is grainy.
 */

const N = 64;

/** Tileable 3D noise: R = Perlin-Worley (billowy base shape), G = Worley fBm (edge detail). */
function makeNoise(): THREE.Data3DTexture {
  const rng = new Rng('clouds');
  const data = new Uint8Array(N * N * N * 2);
  // Periodic value noise.
  const lattice = (p: number) => {
    const v = new Float32Array(p * p * p);
    for (let i = 0; i < v.length; i++) v[i] = rng.next();
    return (x: number, y: number, z: number) => {
      const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
      const fx = x - xi, fy = y - yi, fz = z - zi;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
      const at = (a: number, b: number, c: number) => v[(((c % p) + p) % p) * p * p + (((b % p) + p) % p) * p + (((a % p) + p) % p)];
      const l = (a: number, b: number, t: number) => a + (b - a) * t;
      return l(
        l(l(at(xi, yi, zi), at(xi + 1, yi, zi), sx), l(at(xi, yi + 1, zi), at(xi + 1, yi + 1, zi), sx), sy),
        l(l(at(xi, yi, zi + 1), at(xi + 1, yi, zi + 1), sx), l(at(xi, yi + 1, zi + 1), at(xi + 1, yi + 1, zi + 1), sx), sy), sz);
    };
  };
  // Periodic Worley: distance to the nearest feature point in a grid of cells.
  const worley = (cells: number) => {
    const pts = new Float32Array(cells * cells * cells * 3);
    for (let i = 0; i < pts.length; i++) pts[i] = rng.next();
    return (x: number, y: number, z: number) => {
      const px = x * cells, py = y * cells, pz = z * cells;
      const cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
      let best = 9;
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const ix = cx + dx, iy = cy + dy, iz = cz + dz;
        const k = ((((iz % cells) + cells) % cells) * cells * cells + (((iy % cells) + cells) % cells) * cells + (((ix % cells) + cells) % cells)) * 3;
        const fx = ix + pts[k] - px, fy = iy + pts[k + 1] - py, fz = iz + pts[k + 2] - pz;
        const d = fx * fx + fy * fy + fz * fz;
        if (d < best) best = d;
      }
      return Math.min(1, Math.sqrt(best));
    };
  };
  const v4 = lattice(4), v8 = lattice(8), v16 = lattice(16);
  const w4 = worley(4), w8 = worley(8), w16 = worley(16), w32 = worley(32);
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N, w = z / N;
    const perlin = v4(u * 4, v * 4, w * 4) * 0.55 + v8(u * 8, v * 8, w * 8) * 0.3 + v16(u * 16, v * 16, w * 16) * 0.15;
    const wf = (1 - w4(u, v, w)) * 0.625 + (1 - w8(u, v, w)) * 0.25 + (1 - w16(u, v, w)) * 0.125;
    // Perlin-Worley: remap the smooth noise by the cellular field for puffy, connected billows.
    const base = Math.min(1, Math.max(0, (perlin - (1 - wf) * 0.6) / (1 - (1 - wf) * 0.6 + 1e-3)));
    const detail = (1 - w16(u, v, w)) * 0.6 + (1 - w32(u, v, w)) * 0.4;
    const i = ((z * N + y) * N + x) * 2;
    data[i] = Math.round(base * 255);
    data[i + 1] = Math.round(detail * 255);
  }
  const tex = new THREE.Data3DTexture(data, N, N, N);
  tex.format = THREE.RGFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

/** Full-screen triangle; each pixel's ray comes from the inverse view-projection, jittered. */
const MARCH_VS = /* glsl */ `
uniform mat4 uInvViewProj;
uniform vec2 uJitter;
varying vec3 vWorld;
void main() {
  vec4 w = uInvViewProj * vec4(position.xy + uJitter, 1.0, 1.0);
  vWorld = w.xyz / w.w;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const QUAD_VS = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/**
 * Blend this frame's noisy half-resolution march into the history. The history is
 * reprojected through the cloud's visible surface (the top from above, the base from
 * below) and clamped to the colours around the pixel now, so it cannot smear or ghost.
 */
const RESOLVE_FS = /* glsl */ `
uniform sampler2D uCur, uHist;
uniform mat4 uInvViewProj, uPrevViewProj;
uniform vec3 uCam;
uniform vec2 uTexel;
uniform float uPlaneY, uBlend;
varying vec2 vUv;
void main() {
  vec4 cur = texture2D(uCur, vUv);
  vec4 mn = cur, mx = cur;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    if (x == 0 && y == 0) continue;
    vec4 c = texture2D(uCur, vUv + vec2(float(x), float(y)) * uTexel);
    mn = min(mn, c); mx = max(mx, c);
  }
  vec4 w = uInvViewProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rd = normalize(w.xyz / w.w - uCam);
  vec2 prev = vUv;
  float t = abs(rd.y) > 1e-4 ? (uPlaneY - uCam.y) / rd.y : -1.0;
  if (t > 0.0) {
    vec4 pc = uPrevViewProj * vec4(uCam + rd * t, 1.0);
    prev = pc.xy / pc.w * 0.5 + 0.5;
  }
  float b = uBlend;
  if (any(lessThan(prev, vec2(0.0))) || any(greaterThan(prev, vec2(1.0)))) b = 1.0;
  vec4 hist = clamp(texture2D(uHist, prev), mn, mx);
  gl_FragColor = mix(hist, cur, b);
}`;

/** Draws the resolved clouds into the scene, through the box, so nearer things hide them. */
const COMPOSITE_VS = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
}`;

const COMPOSITE_FS = /* glsl */ `
uniform sampler2D uClouds;
uniform vec2 uInvRes;
void main() {
  vec4 c = texture2D(uClouds, gl_FragCoord.xy * uInvRes);
  if (c.a < 0.004) discard;
  // Tone map the straight colour (a no-op when drawing into the HDR post target), then
  // premultiply again for the blend.
  gl_FragColor = vec4(c.rgb / c.a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * c.a, c.a);
}`;

const FS = /* glsl */ `
precision highp float;
precision highp sampler3D;
uniform sampler3D uNoise;
uniform float uBase, uTop, uCover, uSteps, uRadius;
uniform vec3 uWind;
uniform vec3 uSunDir, uSunColor, uSkyAmb, uGroundAmb, uFogColor;
uniform float uFogDensity;
uniform sampler2D uTsHeight;
uniform vec2 uTsOrigin, uTsSize;
uniform float uTsOffset, uTsEnabled;
uniform float uFrame;
uniform vec3 uCamPos;
uniform vec3 uHazeSun;
varying vec3 vWorld;

float terrainAt(vec2 xz) {
  if (uTsEnabled < 0.5) return -1e5;
  vec2 uv = (xz - uTsOrigin) / uTsSize;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return -1e5;
  return texture2D(uTsHeight, uv).r + uTsOffset;
}
float remap(float v, float a, float b, float c, float d) { return c + (v - a) / max(1e-4, b - a) * (d - c); }

/** Local cover: big patches drifting with the wind, so the sea has gaps and towers. */
float coverAt(vec2 xz) {
  vec2 wp = (xz + uWind.xz) / 14000.0;
  float weather = texture(uNoise, vec3(wp, 0.37)).r * 0.65 + texture(uNoise, vec3(wp * 2.7, 0.71)).r * 0.35;
  return clamp(uCover * 1.15 - 0.1 + (weather - 0.5) * 0.9, 0.0, 1.0);
}
/** Cloud density (0..1) at a world point, given the local cover. */
float density(vec3 p, float cover, bool cheap) {
  float h = clamp((p.y - uBase) / (uTop - uBase), 0.0, 1.0);
  // Flat-ish bases, rounded tops that rise higher where the cover is thick.
  float profile = smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.35 + 0.6 * cover, 1.0, h));
  vec3 q = (p + uWind) / 3200.0;
  float shape = texture(uNoise, q).r;
  float d = remap(shape * profile, 1.0 - cover, 1.0, 0.0, 1.0);
  if (d <= 0.0 || cheap) return clamp(d, 0.0, 1.0);
  // Erode the edges into cauliflower wisps (only where the cloud is thin).
  float detail = texture(uNoise, (p + uWind * 1.6) / 700.0).g;
  d = remap(d, (1.0 - detail) * 0.35 * mix(1.0, 0.4, h), 1.0, 0.0, 1.0);
  return clamp(d, 0.0, 1.0);
}

float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / (4.0 * 3.14159 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
float hash(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  vec3 ro = uCamPos;
  vec3 rd = normalize(vWorld - ro);
  if (abs(rd.y) < 1e-4) discard;
  float tb = (uBase - ro.y) / rd.y, tt = (uTop - ro.y) / rd.y;
  float t0 = max(0.0, min(tb, tt)), t1 = max(tb, tt);
  // Stay within the drawn disc of cloud; it fades out toward its rim.
  float tr = uRadius / max(1e-4, length(rd.xz));
  t1 = min(t1, tr);
  if (t1 <= t0) discard;
  float steps = uSteps;
  float span = t1 - t0;
  float dt = max(span / steps, 25.0);
  // A different start offset every frame: the temporal blend averages the banding away.
  float t = t0 + dt * fract(hash(gl_FragCoord.xy) + uFrame * 0.618034);
  float cosSun = dot(rd, uSunDir);
  float phase = mix(hg(cosSun, 0.65), hg(cosSun, -0.25), 0.3) * 12.566;
  vec3 col = vec3(0.0);
  float T = 1.0;
  float firstHit = -1.0;
  for (int i = 0; i < 64; i++) {
    if (float(i) >= steps || t > t1 || T < 0.02) break;
    vec3 p = ro + rd * t;
    if (p.y < terrainAt(p.xz)) break;
    float cover = coverAt(p.xz);
    float d = cover > 0.0 ? density(p, cover, false) : 0.0;
    if (d > 0.003) {
      if (firstHit < 0.0) firstHit = t;
      float sigma = d * 0.018;
      // Light: march toward the sun through the cloud above this point.
      float od = 0.0;
      float ls = 60.0;
      vec3 lp = p;
      for (int k = 0; k < 4; k++) {
        lp += uSunDir * ls;
        if (lp.y > uTop) break;
        od += density(lp, cover, true) * ls;
        ls *= 2.0;
      }
      float sunT = exp(-od * 0.018) * 0.7 + exp(-od * 0.018 * 0.25) * 0.3;
      float powder = 1.0 - exp(-d * 6.0);
      float h = clamp((p.y - uBase) / (uTop - uBase), 0.0, 1.0);
      vec3 amb = mix(uGroundAmb, uSkyAmb, h * h * (3.0 - 2.0 * h));
      vec3 S = uSunColor * sunT * phase * mix(0.6, 1.0, powder) + amb;
      float a = 1.0 - exp(-sigma * dt);
      col += T * a * S;
      T *= 1.0 - a;
    }
    t += dt;
  }
  float alpha = 1.0 - T;
  if (alpha < 0.004) { gl_FragColor = vec4(0.0); return; }
  // Aerial perspective, matching the scene's exponential-squared fog.
  float dist = firstHit < 0.0 ? t0 : firstHit;
  float f = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  // The same sun-warmed haze as the rest of the scene (see haze.ts).
  float toward = max(cosSun, 0.0);
  float broad = toward * toward * toward; broad *= broad;
  vec3 hazeCol = uFogColor + uHazeSun * (broad * 0.7 + pow(toward, 40.0) * 1.6);
  col = mix(col, hazeCol * alpha, clamp(f, 0.0, 1.0));
  // Fade at the edge of the disc so it never ends in a hard line.
  float rim = 1.0 - smoothstep(0.75, 1.0, length((ro + rd * dist).xz - ro.xz) / uRadius);
  gl_FragColor = vec4(col * rim, alpha * rim);
}`;

export class CloudLayer {
  /** The composite, in the scene; the march itself happens in prerender(). */
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private composite: THREE.ShaderMaterial;
  private resolve: THREE.ShaderMaterial;
  private wind = new THREE.Vector3();
  private radius = 38000;
  private quad: THREE.Mesh;
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.Camera();
  private march: THREE.WebGLRenderTarget | null = null;
  private hist: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private frame = 0;
  private fresh = true;
  private prevViewProj = new THREE.Matrix4();
  private viewProj = new THREE.Matrix4();
  private invViewProj = new THREE.Matrix4();
  private size = new THREE.Vector2();
  private clearColor = new THREE.Color();

  constructor(steps = 40) {
    this.invViewProj.identity();
    this.mat = new THREE.ShaderMaterial({
      vertexShader: MARCH_VS, fragmentShader: FS,
      uniforms: {
        uNoise: { value: makeNoise() },
        uBase: { value: 4000 }, uTop: { value: 6000 }, uCover: { value: 0 }, uSteps: { value: steps }, uRadius: { value: this.radius },
        uWind: { value: this.wind },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color() },
        uSkyAmb: { value: new THREE.Color() }, uGroundAmb: { value: new THREE.Color() },
        uFogColor: { value: new THREE.Color() }, uFogDensity: { value: 0 },
        uTsHeight: terrainSunUniforms.uTsHeight, uTsOrigin: terrainSunUniforms.uTsOrigin, uTsSize: terrainSunUniforms.uTsSize,
        uTsOffset: terrainSunUniforms.uTsOffset, uTsEnabled: terrainSunUniforms.uTsEnabled,
        uFrame: { value: 0 }, uHazeSun: { value: haze.sun },
        uInvViewProj: { value: this.invViewProj }, uJitter: { value: new THREE.Vector2() }, uCamPos: { value: new THREE.Vector3() },
      },
      depthTest: false, depthWrite: false, fog: false,
    });
    this.resolve = new THREE.ShaderMaterial({
      vertexShader: QUAD_VS, fragmentShader: RESOLVE_FS,
      uniforms: {
        uCur: { value: null }, uHist: { value: null },
        uInvViewProj: { value: this.invViewProj }, uPrevViewProj: { value: this.prevViewProj },
        uCam: { value: new THREE.Vector3() }, uTexel: { value: new THREE.Vector2() },
        uPlaneY: { value: 0 }, uBlend: { value: 1 },
      },
      depthTest: false, depthWrite: false,
    });
    this.composite = new THREE.ShaderMaterial({
      vertexShader: COMPOSITE_VS, fragmentShader: COMPOSITE_FS,
      uniforms: { uClouds: { value: null }, uInvRes: { value: new THREE.Vector2(1, 1) } },
      transparent: true, premultipliedAlpha: true, depthWrite: false, fog: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.composite);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    // One triangle that covers the screen.
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(tri, this.mat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  setSteps(steps: number) {
    this.mat.uniforms.uSteps.value = steps;
  }

  private targets(w: number, h: number) {
    if (this.march && this.march.width === w && this.march.height === h) return;
    this.march?.dispose();
    this.hist?.forEach((t) => t.dispose());
    const mk = () => new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
    this.march = mk();
    this.hist = [mk(), mk()];
    this.fresh = true;
  }

  /**
   * March and resolve the clouds for this frame, before the scene is drawn. Does nothing
   * when the layer is hidden.
   */
  prerender(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) {
    if (!this.mesh.visible) { this.fresh = true; return; }
    renderer.getDrawingBufferSize(this.size);
    const fw = Math.max(1, this.size.x), fh = Math.max(1, this.size.y);
    const w = Math.ceil(fw / 2), h = Math.ceil(fh / 2);
    this.targets(w, h);
    camera.updateMatrixWorld();
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.invViewProj.copy(this.viewProj).invert();
    if (this.fresh) this.prevViewProj.copy(this.viewProj);

    const prevTarget = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColor);
    const clearAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);

    // March: an 8-frame Halton sequence of sub-pixel offsets (in half-res pixels).
    const k = (this.frame % 8) + 1;
    const halton = (i: number, b: number) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
    const mu = this.mat.uniforms;
    mu.uJitter.value.set(((halton(k, 2) - 0.5) * 2) / w, ((halton(k, 3) - 0.5) * 2) / h);
    mu.uFrame.value = this.frame % 64;
    mu.uCamPos.value.setFromMatrixPosition(camera.matrixWorld);
    this.quad.material = this.mat;
    renderer.setRenderTarget(this.march);
    renderer.render(this.quadScene, this.quadCam);

    // Resolve into the history.
    const [read, write] = this.hist!;
    const ru = this.resolve.uniforms;
    ru.uCur.value = this.march!.texture;
    ru.uHist.value = read.texture;
    ru.uTexel.value.set(1 / w, 1 / h);
    ru.uCam.value.copy(mu.uCamPos.value);
    ru.uPlaneY.value = mu.uCamPos.value.y > mu.uTop.value ? mu.uTop.value : mu.uBase.value;
    ru.uBlend.value = this.fresh ? 1 : 0.12;
    this.quad.material = this.resolve;
    renderer.setRenderTarget(write);
    renderer.render(this.quadScene, this.quadCam);

    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(this.clearColor, clearAlpha);
    this.hist = [write, read];
    this.composite.uniforms.uClouds.value = write.texture;
    this.composite.uniforms.uInvRes.value.set(1 / fw, 1 / fh);
    this.prevViewProj.copy(this.viewProj);
    this.frame++;
    this.fresh = false;
  }

  /**
   * top/base: the cloud layer's altitudes; cover 0..1. Only drawn from outside the layer:
   * inside it the scene's fog is the cloud.
   */
  update(o: {
    camera: THREE.Vector3; base: number; top: number; cover: number; windKmh: number; windDirDeg: number; dtGame: number;
    sunDir: THREE.Vector3; sunColor: THREE.Color; sunIntensity: number; sky: THREE.Color; fog: THREE.FogExp2;
  }) {
    const u = this.mat.uniforms;
    const show = o.cover > 0.02 && o.top - o.base > 50 && (o.camera.y > o.top + 30 || o.camera.y < o.base - 30);
    this.mesh.visible = show;
    if (!show) return;
    this.mesh.position.set(o.camera.x, (o.top + o.base) / 2, o.camera.z);
    this.mesh.scale.set(this.radius * 2, o.top - o.base, this.radius * 2);
    this.mesh.updateMatrixWorld();
    u.uBase.value = o.base;
    u.uTop.value = o.top;
    u.uCover.value = o.cover;
    // Wind blows from windDirDeg: the clouds drift downwind, slower than at summit height.
    const a = (o.windDirDeg * Math.PI) / 180, v = (o.windKmh / 3.6) * 0.5 * o.dtGame;
    this.wind.x -= Math.sin(a) * v;
    this.wind.z += Math.cos(a) * v;
    this.wind.y += v * 0.05;
    u.uSunDir.value.copy(o.sunDir).normalize();
    u.uSunColor.value.copy(o.sunColor).multiplyScalar(o.sunIntensity * 0.5);
    u.uSkyAmb.value.copy(o.sky).multiplyScalar(0.4);
    u.uGroundAmb.value.copy(o.sky).multiplyScalar(0.12);
    u.uFogColor.value.copy(o.fog.color);
    u.uFogDensity.value = o.fog.density;
  }
}
