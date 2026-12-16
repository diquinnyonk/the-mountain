import * as THREE from 'three';
import type { Terrain } from '../world/heightmap';
import type { Input } from './input';
import { clamp } from '../core/mathx';
import type { FallPose } from '../sim/slide';

/** Third-person orbit camera that follows the climber and stays above the snow. */
export class FollowCamera {
  yaw = 0;
  pitch = 0.32;
  distance = 7;
  private shake = 0;
  private target = new THREE.Vector3();
  private initialised = false;
  private fall: FallPose | null = null;
  private nrm = { x: 0, y: 1, z: 0 };
  /** 0..1, eased in while falling: how far the fall framing has taken over. */
  private fallMix = 0;
  private baseFov: number;

  constructor(readonly camera: THREE.PerspectiveCamera, private terrain: Terrain) {
    this.baseFov = camera.fov;
  }

  /** Frame a fall: pull back and widen with speed, chase it downhill, rumble. */
  setFall(f: FallPose | null) {
    this.fall = f;
  }

  addShake(amount: number) {
    this.shake = Math.min(1, this.shake + amount);
  }

  update(dt: number, focus: THREE.Vector3, input: Input, heading: number, moving: boolean) {
    this.yaw -= input.mouseDX * 0.004;
    this.pitch = clamp(this.pitch + input.mouseDY * 0.003, -0.25, 1.35);
    if (input.isDown('ArrowLeft')) this.yaw += dt * 1.8;
    if (input.isDown('ArrowRight')) this.yaw -= dt * 1.8;
    this.distance = clamp(this.distance * (1 + input.wheel * 0.12), 2.5, 60);
    // Drift gently behind the climber when moving and not dragging.
    const f = this.fall;
    this.fallMix += ((f ? 1 : 0) - this.fallMix) * Math.min(1, dt * (f ? 3 : 1.2));
    const speed = f ? f.speed : 0;
    if ((moving || (f && speed > 1)) && !input.dragging) {
      let d = heading - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      // A fall is chased hard from behind and above.
      this.yaw += d * Math.min(1, dt * (f ? 2.5 : 0.8));
    }
    const mix = this.fallMix;
    // Close enough to see the body, a little higher to see over the powder and down the slope.
    // Chasing from uphill on a steep face, the camera has to look down at a steeper angle
    // than the slope, or the snow behind pushes it far away.
    const n = this.terrain.normalAt(focus.x, focus.z, this.nrm);
    const slope = Math.acos(Math.min(1, n.y));
    const fallPitch = clamp(slope + 0.35, 0.5, 1.3);
    const dist = this.distance * (1 - 0.2 * mix) + mix * Math.min(2.5, speed * 0.12);
    const pitch = this.pitch + mix * (fallPitch - this.pitch);
    // Lying in the snow: aim lower than a standing head.
    const goal = this.target.set(focus.x, focus.y + 1.5 - mix * 0.9, focus.z);
    const cp = this.camera.position;
    const off = new THREE.Vector3(
      -Math.sin(this.yaw) * Math.cos(pitch),
      Math.sin(pitch),
      -Math.cos(this.yaw) * Math.cos(pitch),
    ).multiplyScalar(dist);
    const want = goal.clone().add(off);
    // Keep the camera out of the ground along the boom.
    for (let k = 1; k <= 4; k++) {
      const p = goal.clone().addScaledVector(off, k / 4);
      const g = this.terrain.heightAt(p.x, p.z) + 0.6;
      if (p.y < g) want.y += g - p.y;
    }
    if (!this.initialised) {
      cp.copy(want);
      this.initialised = true;
    } else {
      cp.lerp(want, Math.min(1, dt * (8 + mix * 6)));
    }
    const ground = this.terrain.heightAt(cp.x, cp.z) + 0.5;
    if (cp.y < ground) cp.y = ground;
    this.camera.lookAt(goal);
    // Speed widens the view; sliding fast rattles it.
    const fov = this.baseFov + mix * Math.min(14, speed * 0.7);
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov += (fov - this.camera.fov) * Math.min(1, dt * 4);
      this.camera.updateProjectionMatrix();
    }
    if (f && !f.airborne) this.shake = Math.max(this.shake, Math.min(0.45, speed / 35));
    if (this.shake > 0) {
      this.camera.rotation.z += (Math.random() - 0.5) * this.shake * 0.05;
      this.camera.rotation.x += (Math.random() - 0.5) * this.shake * 0.03;
      this.shake = Math.max(0, this.shake - dt * 1.5);
    }
  }

  snap() {
    this.initialised = false;
  }
}
