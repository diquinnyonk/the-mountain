import * as THREE from 'three';

export type FabricKind = 'down' | 'ripstop' | 'cordura';

/**
 * Cloth for the climbers and tents. A physical material with sheen (the soft rim glow of
 * nylon), and a surface pattern bumped in the shader from the mesh's own (pre-skinning)
 * coordinates, so it rides with the body: down suits are quilted in horizontal baffles that
 * puff between stitched seams; tent flies are rip-stop with a square weave and panel seams;
 * packs are coarse cordura. Detail fades out with distance instead of shimmering.
 */
export function fabricMaterial(color: THREE.ColorRepresentation, kind: FabricKind, opts: THREE.MeshPhysicalMaterialParameters = {}, extra: { panels?: boolean } = {}) {
  const m = new THREE.MeshPhysicalMaterial({
    color,
    roughness: kind === 'down' ? 0.48 : kind === 'ripstop' ? 0.55 : 0.8,
    metalness: 0,
    sheen: kind === 'cordura' ? 0.3 : 0.8,
    sheenRoughness: kind === 'down' ? 0.35 : 0.5,
    sheenColor: new THREE.Color(color).lerp(new THREE.Color(1, 1, 1), 0.55),
    ...opts,
  });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFabric;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFabric = position;');
    if (extra.panels) {
      // The climber's suit: aSuit (tube, direction round it, side) lays out its panels.
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 aSuit;\nvarying vec4 vSuit;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSuit = aSuit;');
    }
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vFabric;
${extra.panels ? '#define SUIT_PANELS\nvarying vec4 vSuit;' : ''}
float fabricH;
float suitDark = 0.0;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 p = vFabric;
  float foot = max(length(dFdx(p)), length(dFdy(p)));
  fabricH = 0.0;
#if ${kind === 'down' ? 1 : 0}
  // Baffles about 7 cm apart, a little wavy, round between sharp stitched seams.
  float b = (p.y + sin(p.x * 9.0 + p.z * 7.0) * 0.006) / 0.07;
  float puff = sin(fract(b) * 3.14159);
  float fade = 1.0 - smoothstep(0.012, 0.03, foot);
  fabricH = sqrt(max(puff, 0.0)) * 0.006 * fade;
  diffuseColor.rgb *= mix(1.0, 0.72 + 0.28 * smoothstep(0.0, 0.35, puff), fade);
#elif ${kind === 'ripstop' ? 1 : 0}
  // Square rip-stop grid every 6 mm (fades early) and taped panel seams every ~45 cm.
  vec2 g = abs(fract(p.xz / 0.006 + p.y / 0.006) - 0.5);
  float grid = (1.0 - smoothstep(0.0015, 0.004, foot)) * step(0.42, max(g.x, g.y));
  float seam = (1.0 - smoothstep(0.02, 0.06, foot)) * (1.0 - smoothstep(0.0, 0.012, abs(fract(atan(p.z, p.x) / 0.7854) - 0.5) * 0.7854 * length(p.xz)));
  fabricH = grid * 0.0004 + seam * 0.003;
  diffuseColor.rgb *= 1.0 - 0.06 * grid - 0.12 * seam;
#else
  // Cordura: coarse basket weave.
  vec3 w = sin(p * 900.0);
  float fade = 1.0 - smoothstep(0.001, 0.003, foot);
  fabricH = (w.x * w.y + w.y * w.z) * 0.0003 * fade;
  diffuseColor.rgb *= 1.0 + (w.x * w.z) * 0.05 * fade;
#endif
#ifdef SUIT_PANELS
  {
    // Two-tone like a real 8,000 m suit: dark hard-wearing panels down the sides of the
    // body, under the arms, over the knees and shins and inside the ankles (where crampons
    // snag), and a zip up the front. Edges are crisp at any distance.
    vec2 d = vSuit.yz;
    float dl = length(d);
    d = dl > 1e-3 ? d / dl : vec2(0.0, 1.0);
    float part = vSuit.x, sd = vSuit.w, y = p.y;
    float aa = 0.5 * (fwidth(d.x) + fwidth(d.y)) + 1e-3;
    float dark = 0.0, zip = 0.0;
    if (part < 0.5) {
      dark = smoothstep(0.8 - aa, 0.8 + aa, abs(d.x)) * smoothstep(0.9, 0.915, y) * (1.0 - smoothstep(1.385, 1.4, y));
      float fx = fwidth(p.x) + 1e-4;
      zip = (1.0 - smoothstep(0.0045, 0.0045 + fx, abs(p.x - 0.03))) * step(0.2, d.y) * step(0.87, y) * step(y, 1.6);
    } else if (part < 1.5) {
      float shin = smoothstep(0.3 - aa, 0.3 + aa, d.y) * (1.0 - smoothstep(0.6, 0.615, y));
      float inner = smoothstep(0.5 - aa, 0.5 + aa, -d.x * sd) * (1.0 - smoothstep(0.33, 0.345, y));
      dark = max(shin, inner);
    } else {
      dark = smoothstep(0.55 - aa, 0.55 + aa, -d.x * sd) * smoothstep(1.1, 1.115, y);
    }
    // The shoulder yoke and cuffs are marked dark in the vertex colour; same charcoal cloth.
#ifdef USE_COLOR
    dark = max(dark, smoothstep(0.5, 0.2, vColor.r));
#endif
    suitDark = max(dark, zip);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.011, 0.012, 0.014) * (0.8 + 0.4 * puff), suitDark);
    fabricH += zip * 0.0025;
  }
#endif
}`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
#ifdef USE_SHEEN
  // Dark panels and trims are a different, duller cloth: no bright-coloured sheen on them.
  material.sheenColor *= (1.0 - 0.9 * suitDark) * clamp(dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15)) * 4.0, 0.08, 1.0);
#endif`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  vec3 sx = dFdx(-vViewPosition);
  vec3 sy = dFdy(-vViewPosition);
  vec3 r1 = cross(sy, normal);
  vec3 r2 = cross(normal, sx);
  float det = dot(sx, r1);
  vec3 grad = sign(det) * (dFdx(fabricH) * r1 + dFdy(fabricH) * r2);
  normal = normalize(abs(det) * normal - grad);
}`);
  };
  m.customProgramCacheKey = () => 'fabric-' + kind + (extra.panels ? '-panels' : '');
  return m;
}
