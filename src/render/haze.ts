import * as THREE from 'three';

/**
 * Aerial perspective that knows where the sun is. Plain exponential fog fades every distant
 * ridge to one flat colour; real haze scatters sunlight forward, so the air between you and
 * a low sun glows warm while ridges away from it recede cool and blue. This extends three's
 * fog chunk once, for every fogged material: the fog colour gains a forward-scattering lobe
 * (a broad glow plus a tight halo) around the sun, and a slight cool tint away from it.
 *
 * The two values are plain {x, y, z} objects on purpose: three clones Vector3 and Color
 * uniforms into each material, but passes plain objects through by reference, so writing
 * here reaches every material without touching them.
 */
export const haze = {
  /** World direction toward the sun (or moon). */
  dir: { x: 0, y: 1, z: 0 },
  /** Light added toward the sun at full fog, in linear RGB. Zero turns the effect off. */
  sun: { x: 0, y: 0, z: 0 },
  /** Diffuse light on an open snow surface (sun plus sky), linear RGB: for unlit effects. */
  night: { value: 0 },
  light: { x: 1, y: 1, z: 1 },
  /** Cool tint mixed into the fog colour away from the sun: rgb multiplier. */
  away: { x: 1, y: 1, z: 1 },
};

let installed = false;

/** Patch the fog chunks and the built-in materials' uniforms. Call before anything compiles. */
export function installHaze() {
  if (installed) return;
  installed = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  C.fog_pars_vertex = C.fog_pars_vertex.replace('varying float vFogDepth;', 'varying float vFogDepth;\n\tvarying vec3 vFogView;');
  C.fog_vertex = C.fog_vertex.replace('vFogDepth = - mvPosition.z;', 'vFogDepth = - mvPosition.z;\n\tvFogView = mvPosition.xyz;');
  C.fog_pars_fragment = C.fog_pars_fragment.replace('varying float vFogDepth;',
    'varying float vFogDepth;\n\tvarying vec3 vFogView;\n\tuniform vec3 uHazeDir;\n\tuniform vec3 uHazeSun;\n\tuniform vec3 uHazeAway;');
  C.fog_fragment = C.fog_fragment.replace('gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );', `
	vec3 hazeColor = fogColor;
	if ( dot( uHazeAway, uHazeAway ) > 0.0 ) {
		// The sun's direction in view space; viewMatrix is a built-in fragment uniform.
		float mu = dot( normalize( vFogView ), normalize( ( viewMatrix * vec4( uHazeDir, 0.0 ) ).xyz ) );
		float toward = max( mu, 0.0 );
		float broad = toward * toward * toward;
		broad *= broad;
		float halo = pow( toward, 40.0 );
		hazeColor = mix( fogColor * uHazeAway, fogColor, 0.5 + 0.5 * mu ) + uHazeSun * ( broad * 0.7 + halo * 1.6 );
	}
	gl_FragColor.rgb = mix( gl_FragColor.rgb, hazeColor, fogFactor );`);
  const extra = () => ({ uHazeDir: { value: haze.dir }, uHazeSun: { value: haze.sun }, uHazeAway: { value: haze.away } });
  Object.assign(THREE.UniformsLib.fog, extra());
  for (const lib of Object.values(THREE.ShaderLib)) {
    if (lib.uniforms && 'fogColor' in lib.uniforms) Object.assign(lib.uniforms, extra());
  }
}

/** Set the haze for this frame from the sun light and the scene's fog. */
export function setHaze(sunDir: THREE.Vector3, sunColor: THREE.Color, sunIntensity: number, lowSun: number, clear: number) {
  haze.dir.x = sunDir.x; haze.dir.y = sunDir.y; haze.dir.z = sunDir.z;
  // A low sun shines through far more air, so its glow in the haze is stronger and wider.
  const k = sunIntensity * 0.1 * (1 + 2.2 * lowSun) * clear * THREE.MathUtils.smoothstep(sunDir.y, -0.05, 0.02);
  haze.sun.x = sunColor.r * k; haze.sun.y = sunColor.g * k; haze.sun.z = sunColor.b * k;
  // Away from the sun the haze is lit only by blue sky: cooler, and a touch darker.
  const c = 0.12 * clear;
  haze.away.x = 1 - c * 1.2; haze.away.y = 1 - c * 0.5; haze.away.z = 1 + c * 0.25;
}
