import type * as THREE from 'three';
import { applyTerrainSun } from '../render/terrainSun';

/**
 * Adds close-range surface detail to the terrain material in the shader, so it
 * costs no geometry: wind-carved sastrugi ridges and glints in the snow, and
 * strata and fractures in the rock (the Yellow Band and Lhotse's limestone read
 * as layered). The detail fades out with distance, and is lighter on mobile.
 */
export function addTerrainDetail(material: THREE.MeshStandardMaterial, low: boolean) {
  material.onBeforeCompile = (shader) => {
    applyTerrainSun(shader, low ? 14 : 28, 'vDetailPos');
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
float detailH;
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
  float near = 1.0 - smoothstep(6000.0, 12000.0, dist);
  if (near > 0.0) {
    float foot = max(length(dFdx(wp)), length(dFdy(wp)));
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
    // Gullies hold snow, ribs and steep steps shed it.
    float sp = sv + n - steep * 0.15 * (1.0 - sv);
    // Glacier ice (the Icefall, the Lhotse Face) is the "snow" side however steep: never rock.
    sp += ice * 0.8;
    float edge = max(0.04, foot * 0.02);
    // Biased toward snow: ground the vertex colours call half-snowy (40-degree faces) is mostly
    // white in the Himalaya; only ground that is clearly rock stays rock.
    float snowPix = smoothstep(0.36 - 0.08 - edge, 0.36 + 0.08 + edge, sp);
    // Rock: dark and light beds that follow the strata, and a cool tint where it's wet with melt.
    float bed = dNoise(vec3(wp.x * 0.01, wp.y * 0.35 + dNoise(wp * 0.015) * 4.0, wp.z * 0.01));
    vec3 rock = rockC * mix(0.78, 1.18, bed * FB(3.0) + 0.5 * (1.0 - FB(3.0)));
    vec3 pix = mix(rock, snowC, snowPix);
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
  detailH = 0.0;
  detailSnow = 0.0;
  // Beyond the fade distance there's nothing to add: skip the noise entirely.
  if (detailFade > 0.001) {
  // Snow shows as bright vertex colour, rock as dark.
  detailSnow = smoothstep(0.45, 0.75, dot(diffuseColor.rgb, vec3(0.3333)));
  // Snow: sastrugi ridges stretched along the prevailing westerly wind.
  float ridge = mix(0.5, 1.0 - abs(dNoise(vec3(p.x * 0.25, p.y * 0.4, p.z * 0.95)) * 2.0 - 1.0), BAND(1.05));
  detailGrain = mix(0.5, dNoise(p * 2.3), BAND(0.45));
  float hs = ridge * ridge * 0.07 + detailGrain * 0.02;
  // Rock: warped horizontal strata plus fractures.
  float warp = dNoise(p * 0.12) * 6.0;
  float strata = mix(0.5, sin(p.y * 2.4 + warp) * 0.5 + 0.5, BAND(2.6));
  float frac = mix(0.3, dNoise(p * 1.1), BAND(0.9)) * 0.6;
#ifndef DETAIL_LOW
  frac += mix(0.5, dNoise(p * 3.7), BAND(0.27)) * 0.25;
#endif
  float hr = strata * 0.2 + frac * 0.3;
  detailRock = mix(0.84, 1.1, clamp(strata * 0.45 + frac * 0.8, 0.0, 1.0));
  detailH = mix(hr, hs, detailSnow) * detailFade;
  // Albedo: rock bands light and dark; snow faintly blue in the hollows between ridges.
  vec3 snowTint = mix(vec3(0.9, 0.94, 1.02), vec3(1.0), ridge);
  vec3 tint = mix(vec3(detailRock), snowTint * (0.97 + 0.06 * detailGrain), detailSnow);
  diffuseColor.rgb *= mix(vec3(1.0), tint, detailFade);
  }
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  // Bump from the detail height using screen-space derivatives (Mikkelsen's surface gradient).
  vec3 sx = dFdx(-vViewPosition);
  vec3 sy = dFdy(-vViewPosition);
  vec3 r1 = cross(sy, normal);
  vec3 r2 = cross(normal, sx);
  float det = dot(sx, r1);
  float hx = dFdx(detailH);
  float hy = dFdy(detailH);
  vec3 grad = sign(det) * (hx * r1 + hy * r2);
  normal = normalize(abs(det) * normal - grad);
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
