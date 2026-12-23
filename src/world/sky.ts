import * as THREE from 'three';
import { setHaze, haze } from '../render/haze';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { sunPosition, EVEREST } from './sun';
import { clamp, lerp, smoothstep } from '../core/mathx';
import type { WeatherSample } from '../weather/model';
import { terrainSunUniforms } from '../render/terrainSun';
import { SkyEnvironment } from '../render/skyEnv';
import { Starfield } from './starfield';
import { CloudLayer } from '../render/cloudLayer';

/** Sky dome, sun/moon lighting, stars, cloud cover and fog, all driven by time and weather. */
export class SkySystem {
  readonly group = new THREE.Group();
  readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  readonly hemi = new THREE.HemisphereLight(0xbfd6ff, 0x9a948c, 0.6);
  readonly fog = new THREE.FogExp2(0xc8d4e2, 0.00005);
  private sky = new Sky();
  readonly stars = new Starfield();
  /** Thin air (0 at Base Camp, 1 on the summit) and night, for the sky shader. */
  private skyUniforms = { uThin: { value: 0 }, uNight: { value: 0 } };
  private overcast: THREE.Mesh;
  private cloudSea: THREE.Mesh;
  private sunDir = new THREE.Vector3();
  sunElevation = 0;
  /** 0..1 strength of dawn/dusk alpenglow. */
  alpenglow = 0;
  /** 0 = night, 1 = full day. */
  daylight = 1;
  private env: SkyEnvironment | null = null;
  /** Ray-marched sea of cloud (high quality); the flat textured sea is the fallback. */
  clouds: CloudLayer | null = null;
  private lastUtc = 0;
  private snapA = new THREE.Vector3();
  private snapB = new THREE.Vector3();
  private snapC = new THREE.Vector3();
  private envScene: THREE.Scene | null = null;
  private groundRad = new THREE.Color();
  /** How much of the hemisphere light's sky fill the environment map takes over (tuned by eye). */
  static readonly ENV_TAKEOVER = 0.75;

  constructor() {
    this.group.userData.noOcclusion = true;
    this.sky.scale.setScalar(80000);
    const u = this.sky.material.uniforms;
    u.turbidity.value = 1.2;
    u.rayleigh.value = 0.5;
    u.mieCoefficient.value = 0.003;
    u.mieDirectionalG.value = 0.85;
    this.group.add(this.sky);

    // Above most of the atmosphere the sky overhead is a deep, dark blue, not the pale
    // blue of sea level; and a moonless night is a faint navy airglow, not grey.
    Object.assign(u, this.skyUniforms);
    this.sky.material.fragmentShader = this.sky.material.fragmentShader
      .replace('uniform vec3 up;', 'uniform vec3 up;\nuniform float uThin;\nuniform float uNight;')
      .replace('gl_FragColor = vec4( retColor, 1.0 );', `
        float zen = smoothstep( -0.05, 0.7, direction.y );
        float lum = dot( retColor, vec3( 0.2126, 0.7152, 0.0722 ) );
        vec3 deep = mix( vec3( lum ), retColor, 1.0 + 0.35 * uThin ) * vec3( 0.86, 0.94, 1.08 );
        retColor = mix( retColor, deep * ( 1.0 - 0.32 * zen ), uThin * zen );
        vec3 airglow = mix( vec3( 0.010, 0.016, 0.034 ), vec3( 0.022, 0.030, 0.050 ), 1.0 - zen );
        retColor = mix( retColor, airglow, uNight );
        gl_FragColor = vec4( retColor, 1.0 );`);
    this.group.add(this.stars.group);

    this.overcast = new THREE.Mesh(
      new THREE.SphereGeometry(70000, 24, 12),
      new THREE.MeshBasicMaterial({ color: 0xa8adb5, side: THREE.BackSide, transparent: true, opacity: 0, fog: false, depthWrite: false }),
    );
    this.group.add(this.overcast);

    this.cloudSea = new THREE.Mesh(
      new THREE.PlaneGeometry(90000, 90000).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ map: cloudTexture(), transparent: true, opacity: 0, depthWrite: false }),
    );
    (this.cloudSea.material as THREE.MeshLambertMaterial).map!.repeat.set(30, 30);
    this.group.add(this.cloudSea);

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -70; sc.right = 70; sc.top = 70; sc.bottom = -70; sc.near = 350; sc.far = 850;
    // The bias is a fraction of the 500 m depth range: about 4 cm, so shadows meet the boots.
    this.sun.shadow.bias = -0.00008;
    this.sun.shadow.normalBias = 0.05;
    this.group.add(this.sun, this.sun.target, this.hemi);
  }

  /** Volumetric cloud sea in place of the flat one. High quality only. */
  attachVolumetricClouds(steps = 40) {
    this.clouds = new CloudLayer(steps);
    this.group.add(this.clouds.mesh);
  }

  /** Light the scene from the sky itself (image-based lighting). High quality only. */
  attachEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    this.env = new SkyEnvironment(renderer, this.sky.material, this.overcast.material as THREE.Material);
    this.envScene = scene;
    // The sky dome's radiance comes out hot next to the lights tuned for the hemisphere fill.
    scene.environmentIntensity = 0.7;
  }

  update(utcMs: number, focus: THREE.Vector3, camera: THREE.Camera, w: WeatherSample, dt: number) {
    const { elevation, azimuth } = sunPosition(utcMs, EVEREST.lat, EVEREST.lon);
    this.sunElevation = elevation;
    const phi = THREE.MathUtils.degToRad(90 - elevation);
    const theta = THREE.MathUtils.degToRad(azimuth);
    // Azimuth from north, clockwise: north is -z, east is +x.
    this.sunDir.set(Math.sin(phi) * Math.sin(theta), Math.cos(phi), -Math.sin(phi) * Math.cos(theta));
    this.sky.material.uniforms.sunPosition.value.copy(this.sunDir);
    this.sky.position.copy(camera.position);
    this.overcast.position.copy(camera.position);

    const day = smoothstep(-6, 8, elevation);
    this.daylight = day;
    const cloud = clamp(w.cloudAtAltitude, 0, 1);
    const storm = clamp(w.stormLevel, 0, 1);
    const dim = 1 - 0.75 * Math.max(smoothstep(0.3, 1, cloud) * 0.8, storm, smoothstep(0.05, 1.2, w.snowfallCmH) * 0.7);

    // Moonlight keeps nights navigable but dark; a headlamp does the rest.
    // Alpenglow: in the first and last minutes of sun the light is deep pink-orange, and the
    // blue sky light that would wash it out is weak. Strongest with the sun a few degrees up.
    const glow = smoothstep(-2.5, 1.5, elevation) * (1 - smoothstep(3, 20, elevation)) * dim;
    this.alpenglow = glow;
    this.sun.intensity = lerp(0.34, 3.2, day) * dim * (1 + 0.9 * glow);
    this.sun.color.setHSL(lerp(0.6, 0.11, day), lerp(0.6, 0.1, day), lerp(0.72, 0.97, day));
    this.sun.color.lerp(ALPENGLOW, glow);
    const dir = elevation > -4 ? this.sunDir : moonDir;
    // Move the shadow box in whole shadow texels, so edges don't crawl as the climber walks.
    const texel = 140 / this.sun.shadow.mapSize.x;
    const right = this.snapA.set(0, 1, 0).cross(dir).normalize(), up = this.snapB.copy(dir).cross(right);
    const at = this.snapC.copy(focus);
    at.addScaledVector(right, Math.round(focus.dot(right) / texel) * texel - focus.dot(right));
    at.addScaledVector(up, Math.round(focus.dot(up) / texel) * texel - focus.dot(up));
    this.sun.position.copy(at).addScaledVector(dir, 600);
    terrainSunUniforms.uTsSunDir.value.copy(dir);
    this.sun.target.position.copy(at);
    // Overcast light is diffuse, not dark: what the sun loses comes back as sky light, so snow stays white.
    this.hemi.intensity = lerp(0.22, 0.7, day) * (0.6 + 0.4 * dim) + (1 - dim) * 1.1 * day + storm * 0.25 * day;
    this.hemi.color.setHSL(0.6, 0.4 * (1 - storm), lerp(0.25, 0.8, day));
    this.hemi.color.lerp(DAWN_SKY, glow * 0.8);
    this.hemi.intensity *= 1 - 0.45 * glow;
    if (this.env && this.envScene) {
      // Sunlit snow all around glows back up: Lambertian radiance albedo / pi * irradiance.
      const sunUp = Math.max(0, dir.y) * (elevation > -4 ? 1 : 0.02);
      this.groundRad.copy(this.sun.color).multiplyScalar(this.sun.intensity * sunUp)
        .add(new THREE.Color().copy(this.hemi.color).multiplyScalar(this.hemi.intensity))
        .multiplyScalar(0.8 / Math.PI);
      this.env.update(this.sunDir, (this.overcast.material as THREE.MeshBasicMaterial).opacity, this.groundRad, this.envScene);
      this.hemi.intensity *= 1 - SkySystem.ENV_TAKEOVER;
    }

    // Stars come out through nautical twilight and the Milky Way by astronomical night.
    const night = 1 - smoothstep(-16, -4, elevation);
    haze.night.value = 1 - smoothstep(-6, 1, elevation);
    this.skyUniforms.uNight.value = 1 - smoothstep(-14, -3, elevation);
    this.stars.update(utcMs, camera.position, night * (1 - cloud) * (1 - storm), performance.now() / 1000);
    const oc = this.overcast.material as THREE.MeshBasicMaterial;
    // Scattered cloud leaves the sky clear between clouds; only a real overcast greys it all.
    // Falling snow means cloud overhead: grey the sky with it, so a snowy horizon isn't blue sky over a white void.
    const snowing = smoothstep(0.05, 1.2, w.snowfallCmH);
    oc.opacity = clamp(Math.max(smoothstep(0.4, 1, cloud) * 0.9, storm, snowing * 0.92), 0, 0.97);
    oc.color.setHSL(0.6, 0.05, lerp(0.04, 0.72, day) * (1 - storm * 0.3));

    // A sea of cloud below when the lower levels are overcast and we are above them.
    const cs = this.cloudSea.material as THREE.MeshLambertMaterial;
    const seaTop = w.cloudBaseBelow;
    cs.opacity = !this.clouds && seaTop && focus.y > seaTop + 100 ? clamp(w.cloudBelowCover, 0, 0.95) : 0;
    this.cloudSea.position.set(focus.x, seaTop ?? 0, focus.z);
    cs.map!.offset.x += dt * 0.00002 * w.windKmh;

    // Fog density from visibility (Koschmieder: ~3.9 / visibility).
    // Exponential-squared fog reaches 2% contrast at density * distance = sqrt(3.9), so this fades
    // things out at the reported visibility rather than at half of it.
    const vis = Math.max(20, w.visibilityM);
    const target = 1.98 / vis;
    this.fog.density = lerp(this.fog.density, target, clamp(dt * 0.8, 0, 1));
    // Aerial perspective: distant ridges recede into blue-grey, not into the white of the snow.
    // In a storm the air itself is white.
    const fogDay = lerp(0.03, lerp(0.6, 0.8, storm), day);
    this.fog.color.setHSL(0.59, lerp(0.34, 0.06, storm), fogDay);
    // Warm haze toward the horizon at sunrise and sunset.
    this.fog.color.lerp(DAWN_HAZE.clone().multiplyScalar(fogDay * 1.15), this.alpenglow * 0.55);
    // In a whiteout there is no skyline: the overcast closes in to the colour of the fog itself.
    const white = smoothstep(5000, 400, vis);
    oc.color.lerp(this.fog.color, white);
    oc.opacity = Math.max(oc.opacity, white);
    // Thin air high on the mountain: a darker, deeper blue sky with less haze.
    const high = smoothstep(5000, 8800, focus.y);
    // Sunlight scattered forward in the haze: far ridges toward a low sun glow warm.
    setHaze(dir, this.sun.color, this.sun.intensity, 1 - smoothstep(4, 28, elevation), dim * (1 - storm) * day);
    {
      // Light on open snow, for effects that light themselves (crevasse interiors, spray).
      const sunUp = Math.max(0, dir.y) * (elevation > -4 ? 1 : 0.02);
      const k = this.sun.intensity * sunUp, h = this.hemi.intensity * (this.env ? 1 / (1 - SkySystem.ENV_TAKEOVER) : 1);
      haze.light.x = this.sun.color.r * k + this.hemi.color.r * h;
      haze.light.y = this.sun.color.g * k + this.hemi.color.g * h;
      haze.light.z = this.sun.color.b * k + this.hemi.color.b * h;
    }
    const u = this.sky.material.uniforms;
    if (this.clouds) {
      const dtGame = this.lastUtc ? clamp((utcMs - this.lastUtc) / 1000, 0, 600) : 0;
      this.lastUtc = utcMs;
      const top = seaTop ?? 0;
      this.clouds.update({
        camera: camera.position, base: top - 1700, top, cover: seaTop ? clamp(w.cloudBelowCover, 0, 1) : 0,
        windKmh: w.windKmh, windDirDeg: w.windDirDeg, dtGame,
        sunDir: elevation > -4 ? this.sunDir : moonDir, sunColor: this.sun.color, sunIntensity: this.sun.intensity,
        sky: this.hemi.color.clone().multiplyScalar(lerp(0.05, 1.6, day) * dim), fog: this.fog,
      });
    }
    u.turbidity.value = lerp(1.6, 0.6, high);
    u.rayleigh.value = lerp(0.65, 0.5, high);
    this.skyUniforms.uThin.value = smoothstep(3000, 8849, focus.y);
    u.mieCoefficient.value = lerp(0.004, 0.0012, high);
  }

  get sunDirection() {
    return this.sunDir;
  }
}

const ALPENGLOW = new THREE.Color(1, 0.48, 0.42);
const DAWN_HAZE = new THREE.Color(0.95, 0.72, 0.68);
const DAWN_SKY = new THREE.Color(0.55, 0.45, 0.7);
const moonDir = new THREE.Vector3(0.3, 0.8, 0.4).normalize();

function cloudTexture(): THREE.Texture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const img = g.createImageData(size, size);
  // Tileable value noise with a few octaves.
  const grid = (n: number) => Array.from({ length: n * n }, () => Math.random());
  const octs = [4, 8, 16, 32].map((n) => ({ n, v: grid(n) }));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0, amp = 0.5;
      for (const o of octs) {
        const fx = (x / size) * o.n, fy = (y / size) * o.n;
        const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
        const at = (a: number, b: number) => o.v[((b % o.n) * o.n) + (a % o.n)];
        const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
        const top = at(i, j) * (1 - sx) + at(i + 1, j) * sx;
        const bot = at(i, j + 1) * (1 - sx) + at(i + 1, j + 1) * sx;
        v += (top * (1 - sy) + bot * sy) * amp;
        amp *= 0.5;
      }
      const a = clamp((v - 0.35) * 2.4, 0, 1);
      const k = (y * size + x) * 4;
      img.data[k] = img.data[k + 1] = img.data[k + 2] = 255;
      img.data[k + 3] = a * 255;
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}
