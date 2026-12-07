import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

export type GfxQuality = 'low' | 'high';

/** `?gfx=low|high` overrides; otherwise phones and tablets get low. */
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

  constructor(private renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    this.composer.addPass(new ShaderPass(SanitizeShader));
    this.gtao = new GTAOPass(scene, camera, size.x, size.y);
    this.gtao.updateGtaoMaterial({
      radius: 1.6, distanceExponent: 1.6, thickness: 2, scale: 1.1, samples: 12, distanceFallOff: 1, screenSpaceRadius: false,
    });
    this.gtao.blendIntensity = 0.85;
    this.composer.addPass(this.gtao);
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
