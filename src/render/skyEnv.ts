import * as THREE from 'three';

/**
 * Image-based lighting from the sky actually overhead: the Preetham sky dome (with any
 * overcast) above and the snowfield's own glow below are rendered into a prefiltered
 * environment map, so shaded snow is lit blue by the sky, glossy ice and goggles reflect
 * it, and everything takes the colour of dawn or dusk. Re-baked when the sun or the cloud
 * moves enough to see.
 */
export class SkyEnvironment {
  private scene = new THREE.Scene();
  private pmrem: THREE.PMREMGenerator;
  private target: THREE.WebGLRenderTarget | null = null;
  private ground: THREE.MeshBasicMaterial;
  private last = { x: 0, y: -2, z: 0, cloud: -1, ground: -1 };

  constructor(renderer: THREE.WebGLRenderer, skyMaterial: THREE.Material, overcastMaterial: THREE.Material) {
    this.pmrem = new THREE.PMREMGenerator(renderer);
    const sky = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), skyMaterial);
    sky.scale.setScalar(60);
    const overcast = new THREE.Mesh(new THREE.SphereGeometry(50, 24, 12), overcastMaterial);
    this.ground = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide, fog: false });
    // Lower hemisphere, slightly below the horizon so the sky meets it at the horizon line.
    const ground = new THREE.Mesh(new THREE.SphereGeometry(40, 32, 8, 0, Math.PI * 2, Math.PI * 0.5 + 0.02, Math.PI * 0.5 - 0.02), this.ground);
    this.scene.add(sky, overcast, ground);
  }

  /**
   * groundRadiance: what the snow around reflects back up (linear RGB). Returns the
   * environment texture, rebuilt only when something visible changed.
   */
  update(sunDir: THREE.Vector3, cloud: number, groundRadiance: THREE.Color, scene: THREE.Scene) {
    this.ground.color.copy(groundRadiance);
    const g = groundRadiance.r + groundRadiance.g + groundRadiance.b;
    const L = this.last;
    const moved = Math.abs(sunDir.x - L.x) + Math.abs(sunDir.y - L.y) + Math.abs(sunDir.z - L.z) > 0.006;
    if (this.target && !moved && Math.abs(cloud - L.cloud) < 0.04 && Math.abs(g - L.ground) < 0.03 * Math.max(0.05, L.ground)) return;
    Object.assign(L, { x: sunDir.x, y: sunDir.y, z: sunDir.z, cloud, ground: g });
    const next = this.pmrem.fromScene(this.scene, 0.02, 0.1, 200);
    this.target?.dispose();
    this.target = next;
    scene.environment = next.texture;
  }
}
