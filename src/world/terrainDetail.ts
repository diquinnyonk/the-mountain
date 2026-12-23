import type * as THREE from 'three';
import { applyTerrainSun } from '../render/terrainSun';
import { rockReliefTexture, snowReliefTexture } from '../render/groundTextures';

/** Average height (R) and cavity (A) of a relief texture: what it blurs to in the distance. */
function mean(tex: THREE.DataTexture): [number, number] {
  const d = tex.image.data as unknown as Uint8Array;
  let r = 0, a = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; a += d[i + 3]; }
  const n = (d.length / 4) * 255;
  return [r / n, a / n];
}

/**
 * Adds close-range surface detail to the terrain material in the shader, so it
 * costs no geometry: wind-carved sastrugi ridges and glints in the snow, and
 * strata and fractures in the rock (the Yellow Band and Lhotse's limestone read
 * as layered). The detail fades out with distance, and is lighter on mobile.
 */
export function addTerrainDetail(material: THREE.MeshStandardMaterial, low: boolean) {
  material.onBeforeCompile = (shader) => {
    applyTerrainSun(shader, low ? 14 : 28, 'vDetailPos');
    shader.uniforms.uRockRelief = { value: rockReliefTexture() };
    shader.uniforms.uSnowRelief = { value: snowReliefTexture() };
    shader.uniforms.uReliefMean = { value: [...mean(rockReliefTexture()), ...mean(snowReliefTexture())] };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vDetailPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvDetailPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vDetailPos;
${low ? '#define DETAIL_LOW' : ''}
// Value noise whose lattice repeats every 256 m, so large world coordinates stay precise.
highp float dHash(highp vec3 i) {
  i = mod(i, 256.0);
  highp vec3 p = fract(i * 0.3183099 + 0.1) * 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
highp float dNoise(highp vec3 x) {
  highp vec3 i = floor(x);
  highp vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(dHash(i), dHash(i + vec3(1, 0, 0)), f.x), mix(dHash(i + vec3(0, 1, 0)), dHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(dHash(i + vec3(0, 0, 1)), dHash(i + vec3(1, 0, 1)), f.x), mix(dHash(i + vec3(0, 1, 1)), dHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
uniform sampler2D uRockRelief, uSnowRelief;
uniform vec4 uReliefMean; // average height and cavity: rock, then snow
// World-space slope of the relief, and how far this pixel is snow (0 rock .. 1 snow).
vec3 reliefGrad = vec3(0.0);
float reliefSnow = 0.0;
// One triplanar read of a relief texture at 1/period: xyz = world gradient, w = height; cav
// multiplies in its cracks. Sides that barely face the pixel are skipped, and so is the whole
// read once a pixel covers a full tile (it would only return the texture's average).
// The mip level is explicit because the reads sit inside branches, where a GPU's own choice
// is undefined (and because gradients with anisotropic filtering cost several times as much).
vec4 reliefAt(sampler2D tex, vec2 mean, highp vec3 wp, float period, float off, vec3 w, float foot, inout float cav) {
  if (foot > period) { cav *= mean.y; return vec4(0.0, 0.0, 0.0, mean.x); }
  highp vec3 p = wp / period + off;
  float lod = log2(foot * 512.0 / period);
  vec3 g = vec3(0.0);
  float h = 0.0, k = 0.0;
  if (w.x > 0.0) { vec4 t = textureLod(tex, p.zy, lod) * w.x; g.zy += t.gb * 2.0 - w.x; h += t.r; k += t.a; }
  if (w.y > 0.0) { vec4 t = textureLod(tex, p.xz, lod) * w.y; g.xz += t.gb * 2.0 - w.y; h += t.r; k += t.a; }
  if (w.z > 0.0) { vec4 t = textureLod(tex, p.xy, lod) * w.z; g.xy += t.gb * 2.0 - w.z; h += t.r; k += t.a; }
  cav *= k;
  return vec4(g, h);
}
#define ROCK(period, off) reliefAt(uRockRelief, uReliefMean.xy, wp, period, off, tw, blur, cav)
#define SNOW(q, period, off) reliefAt(uSnowRelief, uReliefMean.zw, q, period, off, tw, blur, sc)
float detailFade;
float detailSnow;
float detailRock;
float detailGrain;
float detailFoot;
#define BAND(wavelength) (1.0 - smoothstep(0.18 * (wavelength), 0.45 * (wavelength), detailFoot))`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  // Snow and rock per pixel. The vertex colours decide them every 4-8 m (coarser far away),
  // which smears into blobs; here the vertex colour only says roughly how snowy the ground is,
  // and the edge between snow and rock is drawn per pixel from slope and multi-scale noise,
  // with the rock palette (moraine, grey schist, the Yellow Band) from altitude.
  highp vec3 wp = vDetailPos;
  float dist = length(vViewPosition);
  float near = 1.0 - smoothstep(35000.0, 60000.0, dist);
  highp vec3 dpx = dFdx(wp), dpy = dFdy(wp);
  if (near > 0.0) {
    float lx = length(dpx), ly = length(dpy), foot = max(lx, ly);
    // On ground seen edge-on a pixel is long and thin: blur by between its length and its width.
    float blur = mix(foot, sqrt(lx * ly), 0.6);
    vec3 rockC = vec3(0.3, 0.28, 0.27);
    float yb = smoothstep(7380.0, 7450.0, wp.y) * (1.0 - smoothstep(7650.0, 7720.0, wp.y));
    rockC += yb * vec3(0.22, 0.15, 0.02);
    rockC += (1.0 - smoothstep(5330.0, 5480.0, wp.y)) * vec3(0.1, 0.09, 0.08);
    vec3 snowC = vec3(0.83, 0.86, 0.91);
    vec3 vc = vColor;
    float lr = dot(rockC, vec3(0.3333)), ls = dot(snowC, vec3(0.3333));
    float sv = clamp((dot(vc, vec3(0.3333)) - lr) / (ls - lr), 0.0, 1.0);
    // Blue glacier ice keeps its vertex colour as the "snow" side.
    float ice = smoothstep(0.1, 0.24, vc.b - vc.r);
    snowC = mix(snowC, vc / max(0.35, sv), ice);
    vec3 wn = normalize((vec4(vNormal, 0.0) * viewMatrix).xyz);
    float steep = smoothstep(0.82, 0.55, wn.y);
    #define FB(w) (1.0 - smoothstep(0.25 * (w), 0.6 * (w), foot))
    float n = (dNoise(wp * vec3(0.022, 0.05, 0.022)) - 0.5) * 0.55
            + (dNoise(wp * vec3(0.09, 0.2, 0.09)) - 0.5) * 0.35 * FB(11.0)
            + (dNoise(wp * 0.45) - 0.5) * 0.25 * FB(2.2);
    // Rock relief, from crags the size of a house down to the grain under your hand. The scales
    // share no common multiple, so the tiling never lines up.
    vec3 tw = pow(abs(wn), vec3(4.0));
    tw = max(tw / (tw.x + tw.y + tw.z) - 0.06, 0.0);
    tw /= tw.x + tw.y + tw.z;
    // Kilometres away only whole buttresses and gullies are left to see.
    float cav = 1.0;
    float farK = smoothstep(2500.0, 9000.0, dist);
    vec4 rf = vec4(0.0, 0.0, 0.0, 0.5);
    if (farK > 0.0) rf = ROCK(1930.0, 0.19);
    n += (0.5 - rf.w) * 0.5 * farK;
    // Gullies hold snow, ribs and steep steps shed it.
    float sp = sv + n - steep * 0.15 * (1.0 - sv);
    // The ranges beyond the massif: dry brown valleys below a ragged snow line, and peaks whose
    // steep sides (smoothed flat by the coarse data out there) are bare rock.
    float rangeK = smoothstep(9000.0, 17000.0, dist);
    float dry = (1.0 - smoothstep(5450.0, 6050.0, wp.y + (rf.w - 0.5) * 900.0)) * rangeK;
    sp -= dry * 1.1 + smoothstep(0.94, 0.74, wn.y + rf.y * 0.2) * 0.75 * rangeK;
    // Glacier ice (the Icefall, the Lhotse Face) is the "snow" side however steep: never rock.
    sp += ice * 0.8;
    // Above Base Camp's moraine the gentle ground is glacier: snow over ice, not bare rock.
    sp += smoothstep(0.72, 0.88, wn.y) * smoothstep(5420.0, 5500.0, wp.y) * 0.5;
    // Snow lies on the ledges the relief turns upward and in its hollows, not in smooth blobs.
    // Where the snow is too deep for any rock to show, none of the rock is worked out.
    vec4 r0 = vec4(0.0, 0.0, 0.0, 0.5), r1 = r0, r2 = r0;
    cav = 1.0;
    if (sp < 1.3) {
      r0 = ROCK(137.0, 0.0);
      r1 = ROCK(23.0, 0.37);
#ifndef DETAIL_LOW
      r2 = ROCK(3.7, 0.71);
#endif
    }
    vec3 rockGrad = r0.xyz * 0.9 + r1.xyz * 0.8 + r2.xyz * 0.6 + rf.xyz * 1.1 * farK;
    float rockHgt = r0.w * 0.45 + r1.w * 0.35 + r2.w * 0.2;
    sp += (0.5 - rockHgt) * 0.9 - rockGrad.y * 0.22;
    // Capped: at grazing angles one pixel spans many metres, and an unbounded edge
    // blended rock into every snow crest as a dotted dark line.
    float edge = clamp(foot * 0.02, 0.04, 0.2);
    // Biased toward snow: ground the vertex colours call half-snowy (40-degree faces) is mostly
    // white in the Himalaya; only ground that is clearly rock stays rock.
    float snowPix = smoothstep(0.36 - 0.08 - edge, 0.36 + 0.08 + edge, sp);
    // Rock: dark and light beds that follow the strata, and a cool tint where it's wet with melt.
    float bed = dNoise(vec3(wp.x * 0.01, wp.y * 0.35 + dNoise(wp * 0.015) * 4.0, wp.z * 0.01));
    vec3 rock = rockC * mix(0.78, 1.18, bed * FB(3.0) + 0.5 * (1.0 - FB(3.0)));
    rock = mix(rock, vec3(0.34, 0.27, 0.2), dry * 0.7);
    rock *= (0.55 + 0.9 * rockHgt) * (0.6 + 0.4 * cav);
    rock *= mix(vec3(0.93, 0.98, 1.06), vec3(1.08, 1.0, 0.92), r0.w);
    vec3 pix = mix(rock, snowC, snowPix);
    reliefSnow = snowPix;
    // Wind crust on the snow near by; blue ice is polished smooth.
    float sc = 1.0;
    vec4 s1 = vec4(0.0, 0.0, 0.0, 0.5), s2 = s1;
    if (snowPix > 0.0) {
      s1 = SNOW(wp, 5.3, 0.0);
      s2 = SNOW(wp.zyx, 19.0, 0.23);
    }
    vec3 snowGrad = (s1.xyz * 0.26 + s2.xyz * 0.27) * (1.0 - 0.6 * ice) + rf.xyz * 0.5 * farK;
    pix *= mix(1.0, 0.94 + 0.12 * (s1.w * 0.5 + s2.w * 0.5), snowPix);
    reliefGrad = mix(rockGrad, snowGrad, snowPix) * near;
    // Keep the vertex relief shading (crest light, hollow dark) by carrying its brightness ratio.
    float relief = clamp(dot(vc, vec3(0.3333)) / max(0.05, dot(mix(rockC, snowC, sv), vec3(0.3333))), 0.75, 1.15);
    diffuseColor.rgb = mix(diffuseColor.rgb, pix * relief, near);
  }
}
{
  highp vec3 p = vDetailPos;
  detailFade = 1.0 - smoothstep(40.0, 220.0, length(vViewPosition));
  // Metres covered by one pixel here: any layer finer than ~2 pixels fades out instead of aliasing.
  detailFoot = max(length(dFdx(p)), length(dFdy(p)));
  detailSnow = 0.0;
  // Beyond the fade distance there's nothing to add: skip the noise entirely.
  if (detailFade > 0.001) {
  // Snow shows as bright vertex colour, rock as dark.
  detailSnow = max(reliefSnow, smoothstep(0.45, 0.75, dot(diffuseColor.rgb, vec3(0.3333))));
  // Snow: sastrugi ridges stretched along the prevailing westerly wind.
  float ridge = mix(0.5, 1.0 - abs(dNoise(vec3(p.x * 0.25, p.y * 0.4, p.z * 0.95)) * 2.0 - 1.0), BAND(1.05));
  detailGrain = mix(0.5, dNoise(p * 2.3), BAND(0.45));
  // Rock: warped horizontal strata plus fractures.
  float warp = dNoise(p * 0.12) * 6.0;
  float strata = mix(0.5, sin(p.y * 2.4 + warp) * 0.5 + 0.5, BAND(2.6));
  float frac = mix(0.3, dNoise(p * 1.1), BAND(0.9)) * 0.6;
#ifndef DETAIL_LOW
  frac += mix(0.5, dNoise(p * 3.7), BAND(0.27)) * 0.25;
#endif
  detailRock = mix(0.84, 1.1, clamp(strata * 0.45 + frac * 0.8, 0.0, 1.0));
  // Albedo: rock bands light and dark; snow faintly blue in the hollows between ridges.
  vec3 snowTint = mix(vec3(0.9, 0.94, 1.02), vec3(1.0), ridge);
  vec3 tint = mix(vec3(detailRock), snowTint * (0.97 + 0.06 * detailGrain), detailSnow);
  diffuseColor.rgb *= mix(vec3(1.0), tint, detailFade);
  }
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  // Tilt by the relief textures' own gradient, in world space.
  vec3 rn = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
  rn = normalize(rn - (reliefGrad - rn * dot(reliefGrad, rn)));
  normal = normalize((viewMatrix * vec4(rn, 0.0)).xyz);
}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
#ifndef DETAIL_LOW
{
  // Ice crystals: each 5 cm cell may hold one tiny facet with its own orientation. It flashes
  // only when it mirrors the sun into the eye, so the sparkle moves as you (or the sun) move.
  highp vec3 cp = vDetailPos * 20.0;
  highp vec3 cell = floor(cp);
  float has = step(0.9, dHash(cell));
  if (has > 0.0 && uTsSunDir.y > 0.0) {
    vec3 facet = normalize(vec3(dHash(cell + 7.1) - 0.5, 1.2, dHash(cell + 3.3) - 0.5));
    vec3 v = normalize(cameraPosition - vDetailPos);
    float mirror = dot(reflect(-v, facet), normalize(uTsSunDir));
    vec3 centre = vec3(dHash(cell + 1.7), dHash(cell + 5.9), dHash(cell + 9.2)) * 0.6 + 0.2;
    float dot2 = 1.0 - smoothstep(0.0, 0.16, length(fract(cp) - centre));
    float glint = smoothstep(0.996, 0.9995, mirror) * dot2 * BAND(0.05);
    // Only crystals in sunlight flash (the shadow march runs just for the few candidates).
    if (glint > 0.0) glint *= terrainSunShadow(vDetailPos);
    totalEmissiveRadiance += vec3(glint * detailSnow * detailFade * 6.0);
  }
}
#endif`);
  };
  material.customProgramCacheKey = () => (low ? 'terrain-detail-low' : 'terrain-detail');
}
