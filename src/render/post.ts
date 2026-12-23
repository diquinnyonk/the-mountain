import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

export type GfxQuality = 'low' | 'high';

/** `?gfx=low|high` overrides; otherwise phones and tablets get low. */
/** Whether the URL forces a quality (then adaptive quality stays out of the way). */
export function qualityForced(): boolean {
  const q = new URLSearchParams(location.search).get('gfx');
  return q === 'low' || q === 'high';
}

export function pickQuality(touch: boolean): GfxQuality {
  const q = new URLSearchParams(location.search).get('gfx');
  if (q === 'low' || q === 'high') return q;
  return touch ? 'low' : 'high';
}

/** Vignette and fine film grain, after tone mapping. */
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uVignette: { value: 0.22 }, uGrain: { value: 0.025 } },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
uniform sampler2D tDiffuse; uniform float uTime, uVignette, uGrain; varying vec2 vUv;
float hash(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
void main() {
  vec4 c = texture2D(tDiffuse, vUv);
  vec2 d = vUv - 0.5;
  c.rgb *= 1.0 - uVignette * smoothstep(0.25, 0.85, dot(d, d) * 2.0);
  float g = hash(vUv * 1024.0 + fract(uTime) * 97.0) - 0.5;
  // Grain is strongest in the mid-tones, as on film.
  float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
  c.rgb += g * uGrain * (1.0 - abs(l * 2.0 - 1.0));
  gl_FragColor = c;
}`,
};

/**
 * Clamp the HDR frame to finite, non-negative values. A single NaN or Inf (a half-float
 * overflow in the sky near the sun, a degenerate normal) is harmless on its own but the
 * bloom blur smears it into black blocks across the screen.
 */
const SanitizeShader = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
uniform sampler2D tDiffuse; varying vec2 vUv;
void main() {
  vec4 c = texture2D(tDiffuse, vUv);
  // NaN fails every comparison, so this maps it to 0.
  c.rgb = vec3(c.r >= 0.0 ? min(c.r, 4096.0) : 0.0, c.g >= 0.0 ? min(c.g, 4096.0) : 0.0, c.b >= 0.0 ? min(c.b, 4096.0) : 0.0);
  gl_FragColor = c;
}`,
};

/**
 * The high-quality frame: an HDR, multisampled scene render, ground-truth ambient occlusion
 * (contact shading under boots, tents, boulders and in crevasses), bloom on what is truly
 * bright (the sun, glinting ice, the headlamp), tone mapping, then a light grade.
 */
export class PostFX {
  private composer: EffectComposer;
  private gtao: GTAOPass;
  private bloom: UnrealBloomPass;
  private grade: ShaderPass;
  private time = 0;
  /** Distance (m) at which ambient occlusion has faded out. */
  private aoFar = { value: 180 };

  constructor(private renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    this.gtao = new GTAOPass(scene, camera, size.x, size.y);
    this.gtao.updateGtaoMaterial({
      radius: 1.6, distanceExponent: 1.6, thickness: 2, scale: 1.1, samples: 12, distanceFallOff: 1, screenSpaceRadius: false,
    });
    this.gtao.blendIntensity = 0.85;
    // Occlusion is contact shading near the camera. Left alone it also darkens mountains
    // kilometres off, straight through the fog, and dots every distant skyline.
    this.gtao.gtaoMaterial.uniforms.uAoFar = this.aoFar;
    this.gtao.gtaoMaterial.fragmentShader = this.gtao.gtaoMaterial.fragmentShader
      .replace('void main() {', 'uniform float uAoFar;\n\t\tvoid main() {')
      .replace('gl_FragColor = FRAGMENT_OUTPUT;', 'ao = mix(ao, 1.0, smoothstep(0.35 * uAoFar, uAoFar, -viewPos.z));\n\t\t\tgl_FragColor = FRAGMENT_OUTPUT;');
    // Nor may the sky take part: its domes are solid geometry, and would shade one another.
    const pass = this.gtao as unknown as { overrideVisibility(): void };
    const hide = pass.overrideVisibility.bind(this.gtao);
    pass.overrideVisibility = () => {
      hide(); // remembers every object's visibility first, and puts it back after
      scene.traverse((o) => { if (o.userData.noOcclusion) o.visible = false; });
      const fog = scene.fog as THREE.FogExp2 | null;
      this.aoFar.value = Math.min(180, fog ? 0.7 / Math.max(1e-6, fog.density) : 180);
    };
    this.composer.addPass(this.gtao);
    // After occlusion, which can itself turn a bad normal into a NaN, and right before bloom.
    this.composer.addPass(new ShaderPass(SanitizeShader));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.22, 0.55, 2.4);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
  }

  /**
   * Contact shadows only matter with geometry near the camera: on the title fly-around
   * everything is kilometres away, so skip the cost.
   */
  set ambientOcclusion(on: boolean) {
    this.gtao.enabled = on;
  }

  setSize(w: number, h: number) {
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
  }

  render(dt: number) {
    this.time += dt;
    this.grade.uniforms.uTime.value = this.time;
    this.composer.render(dt);
  }
}

/**
 * Watches the frame time and steps the high-quality frame down when the machine can't keep
 * up: first ambient occlusion goes, then the whole post chain (render straight to screen).
 * The level reached is remembered for next time. An explicit ?gfx= turns this off.
 */
/**
 * The ladder slow machines climb down: render resolution goes first, in small steps that are
 * hard to see, and whole effects only go once the picture is already a little soft.
 * `level` is the effects level: 0 = everything, 1 = no ambient occlusion, 2 = no post-processing.
 */
export const QUALITY_LADDER: readonly { scale: number; level: number }[] = [
  { scale: 1, level: 0 },
  { scale: 0.9, level: 0 },
  { scale: 0.8, level: 0 },
  { scale: 0.71, level: 0 },
  { scale: 0.71, level: 1 },
  { scale: 0.63, level: 1 },
  { scale: 0.55, level: 1 },
  { scale: 0.63, level: 2 },
  { scale: 0.5, level: 2 },
];

/**
 * Watches the frame time and moves along QUALITY_LADDER: down after a couple of seconds of
 * slow frames, back up only after a long run of fast ones, and more reluctantly each time it
 * has had to come back down (so it settles instead of see-sawing). The step is remembered.
 */
export class AdaptiveQuality {
  step = 0;
  private avg = 1 / 60;
  private slowFor = 0;
  private fastFor = 0;
  private warmup = 6;
  /** Seconds of fast frames needed before stepping up; grows when a step up does not hold. */
  private upAfter = 8;
  private lastUp = -1;
  private static readonly KEY = 'the-mountain:gfx-step';

  constructor(readonly enabled: boolean) {
    if (!enabled) return;
    try {
      const v = Number(localStorage.getItem(AdaptiveQuality.KEY)) || 0;
      this.step = Math.min(QUALITY_LADDER.length - 1, Math.max(0, Math.floor(v)));
    } catch { /* storage unavailable */ }
  }

  /** Effects level of the current step. */
  get level() { return QUALITY_LADDER[this.step].level; }
  /** Fraction of the full render resolution. */
  get scale() { return QUALITY_LADDER[this.step].scale; }

  /** Feed the real (unclamped) frame time in seconds; returns true when the step changed. */
  sample(realDt: number): boolean {
    if (!this.enabled) return false;
    // Ignore stalls (tab switches, loading) and the first seconds while shaders compile.
    if (realDt > 0.25) return false;
    if (this.warmup > 0) { this.warmup -= realDt; return false; }
    this.avg += (realDt - this.avg) * 0.05;
    this.slowFor = this.avg > 1 / 32 ? this.slowFor + realDt : Math.max(0, this.slowFor - realDt);
    this.fastFor = this.avg < 1 / 50 ? this.fastFor + realDt : 0;
    if (this.slowFor >= 2.5 && this.step < QUALITY_LADDER.length - 1) {
      // Fell straight back after stepping up: wait longer before trying that again.
      if (this.lastUp === this.step) this.upAfter = Math.min(120, this.upAfter * 2);
      return this.move(1, 'slow');
    }
    if (this.fastFor >= this.upAfter && this.step > 0) {
      this.lastUp = this.step - 1;
      return this.move(-1, 'fast');
    }
    return false;
  }

  private move(d: number, why: string) {
    this.step += d;
    this.slowFor = 0;
    this.fastFor = 0;
    this.warmup = 2;
    this.avg = d > 0 ? 1 / 40 : 1 / 45;
    try { localStorage.setItem(AdaptiveQuality.KEY, String(this.step)); } catch { /* storage unavailable */ }
    const fx = ['all effects', 'no ambient occlusion', 'no post-processing'][this.level];
    console.info(`Graphics: frames ${why}, now ${Math.round(this.scale * 100)}% resolution, ${fx}`);
    return true;
  }
}
