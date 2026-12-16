/**
 * A body sliding, tumbling and flying down a snow slope: the physics of a fall, shared by
 * the player and the other climbers.
 *
 * On the ground the velocity stays in the slope's plane: gravity pulls along the fall line,
 * kinetic friction (a nylon down suit on firm snow) and air and snow drag hold it
 * back, and static friction keeps a body that has stopped from starting again on gentle
 * ground. Where the ground falls away faster than the body's path (a lip, an ice step, a
 * cliff) it leaves the ground and flies until it lands. Landing hard, or slamming into a
 * steepening, is an impact; impacts add up to injury, and enough of it kills.
 * An ice axe dug in (`brake`) adds a lot of friction, but only while it can hold.
 */

export interface SlideGround {
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number };
  inBounds(x: number, z: number, margin?: number): boolean;
}

export interface SlideEvents {
  /** Worst impact this step, as the speed (m/s) lost into the ground. */
  impact: number;
  tookOff: boolean;
  landed: boolean;
  stopped: boolean;
}

const G = 9.81;
/** Kinetic friction of a sliding body on snow: it runs on anything steeper than about 17 degrees. */
export const MU_SLIDE = 0.3;
/** Static friction: a body at rest stays put on slopes up to about 22 degrees. */
export const MU_STATIC = 0.4;
/** Extra friction from a well-placed ice axe. */
export const MU_ARREST = 0.85;
/** Faster than this, an ice axe cannot hold: it is torn out of the snow or the hands. */
export const ARREST_MAX_SPEED = 13;
/** Impact speed (m/s) below which a landing only bruises. */
const SAFE_IMPACT = 4.5;

export class Slide {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  airborne = false;
  /** Distance travelled (m), height lost (m), time (s). */
  distance = 0;
  drop = 0;
  time = 0;
  /** 0 = unhurt; 1 = fatal. */
  injury = 0;
  /** Tumble: angle (rad) and rate (rad/s) of the body turning end over end, and rolling. */
  spin = 0;
  spinRate = 0;
  roll = 0;
  rollRate = 0;
  /** Seconds since the body last moved; a body at rest has stopped. */
  stillFor = 0;
  /** Biggest single impact so far (m/s). */
  worstImpact = 0;
  private n = { x: 0, y: 1, z: 0 };

  constructor(x: number, y: number, z: number, vx = 0, vy = 0, vz = 0) {
    this.x = x; this.y = y; this.z = z;
    this.vx = vx; this.vy = vy; this.vz = vz;
  }

  get speed() {
    return Math.hypot(this.vx, this.vy, this.vz);
  }

  get stopped() {
    return !this.airborne && this.stillFor > 0.25;
  }

  /** Slope under the body in degrees. */
  slopeDeg(g: SlideGround) {
    const n = g.normalAt(this.x, this.z, this.n);
    return (Math.acos(Math.min(1, n.y)) * 180) / Math.PI;
  }

  /** Advance dt seconds. brake 0..1: how well an ice axe is dug in. */
  step(g: SlideGround, dt: number, brake = 0): SlideEvents {
    const ev: SlideEvents = { impact: 0, tookOff: false, landed: false, stopped: false };
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) this.sub(g, h, brake, ev);
    this.time += dt;
    // Tumbling: fast on steep ground, the body turns over; it settles as it slows.
    const sp = this.speed;
    const steep = this.airborne ? 1 : Math.max(0, Math.min(1, (this.slopeDeg(g) - 30) / 20));
    const want = sp > 7 && brake === 0 ? (sp - 7) * 0.55 * steep : 0;
    this.spinRate += (want - this.spinRate) * Math.min(1, dt * (this.airborne ? 0.4 : 2.5));
    this.spin += this.spinRate * dt;
    // When not tumbling, come to rest lying flat (a whole number of turns).
    if (Math.abs(this.spinRate) < 0.3 && !this.airborne) {
      const rest = Math.round(this.spin / (Math.PI * 2)) * Math.PI * 2;
      this.spin += (rest - this.spin) * Math.min(1, dt * 4);
    }
    this.rollRate *= Math.exp(-dt * (this.airborne ? 0.3 : 1.5));
    this.roll += this.rollRate * dt;
    // Settle onto the back again (a whole turn), not the front.
    if (!this.airborne && Math.abs(this.rollRate) < 0.2) this.roll += (Math.round(this.roll / (Math.PI * 2)) * Math.PI * 2 - this.roll) * Math.min(1, dt * 3);
    ev.stopped = this.stopped;
    return ev;
  }

  private sub(g: SlideGround, dt: number, brake: number, ev: SlideEvents) {
    const y0 = this.y;
    if (this.airborne) {
      this.vy -= G * dt;
      const sp = this.speed;
      const k = 1 - Math.min(0.5, 0.0025 * sp * dt);
      this.vx *= k; this.vy *= k; this.vz *= k;
      const nx = this.x + this.vx * dt, nz = this.z + this.vz * dt;
      if (g.inBounds(nx, nz, 30)) { this.x = nx; this.z = nz; } else { this.vx = this.vz = 0; }
      this.y += this.vy * dt;
      const ground = g.heightAt(this.x, this.z);
      if (this.y <= ground) {
        const n = g.normalAt(this.x, this.z, this.n);
        const into = -(this.vx * n.x + this.vy * n.y + this.vz * n.z);
        this.y = ground;
        this.airborne = false;
        ev.landed = true;
        if (into > 0) {
          this.vx += n.x * into; this.vy += n.y * into; this.vz += n.z * into;
          // A hard landing loses speed too (snow, limbs, gear).
          const keep = 1 - Math.min(0.6, into * 0.04);
          this.vx *= keep; this.vy *= keep; this.vz *= keep;
          this.hit(into, ev);
        }
      }
    } else {
      const n = g.normalAt(this.x, this.z, this.n);
      // Keep the velocity in the slope's plane.
      const vn = this.vx * n.x + this.vy * n.y + this.vz * n.z;
      this.vx -= n.x * vn; this.vy -= n.y * vn; this.vz -= n.z * vn;
      // Gravity along the slope; the normal force under it.
      const N = G * n.y;
      const gx = G * n.y * n.x, gy = -G + G * n.y * n.y, gz = G * n.y * n.z;
      const gt = Math.hypot(gx, gy, gz);
      let sp = Math.hypot(this.vx, this.vy, this.vz);
      const mu = MU_SLIDE + MU_ARREST * brake;
      if (sp < 0.05 && gt <= (MU_STATIC + MU_ARREST * brake) * N) {
        // At rest and the slope can't start it moving.
        this.vx = this.vy = this.vz = 0;
        this.stillFor += dt;
        return;
      }
      this.stillFor = 0;
      this.vx += gx * dt; this.vy += gy * dt; this.vz += gz * dt;
      sp = Math.hypot(this.vx, this.vy, this.vz);
      if (sp > 1e-6) {
        // Slow bodies plough into the snow and grip more; fast ones skate and meet air drag.
        const decel = (mu + 0.25 * Math.exp(-sp / 2.5)) * N + 0.0035 * sp * sp;
        const ns = Math.max(0, sp - decel * dt);
        const k = ns / sp;
        this.vx *= k; this.vy *= k; this.vz *= k;
      }
      const nx = this.x + this.vx * dt, nz = this.z + this.vz * dt;
      if (!g.inBounds(nx, nz, 30)) {
        this.vx = this.vy = this.vz = 0;
        return;
      }
      const ground = g.heightAt(nx, nz);
      const path = this.y + this.vy * dt;
      sp = Math.hypot(this.vx, this.vy, this.vz);
      this.x = nx; this.z = nz;
      if (path > ground + 0.05 + 0.02 * sp && sp > 3) {
        // The ground drops away under the body's path: it flies.
        this.y = path;
        this.airborne = true;
        ev.tookOff = true;
        this.rollRate += (Math.random() - 0.5) * 3;
      } else {
        this.y = ground;
        // Running into a steepening (or a bump) costs the speed driven into it.
        const n2 = g.normalAt(nx, nz, this.n);
        const into = -(this.vx * n2.x + this.vy * n2.y + this.vz * n2.z);
        if (into > 0) {
          this.vx += n2.x * into; this.vy += n2.y * into; this.vz += n2.z * into;
          this.hit(into, ev);
        }
      }
    }
    const dx = this.vx * dt, dz = this.vz * dt;
    this.distance += Math.hypot(dx, this.y - y0, dz);
    this.drop += Math.max(0, y0 - this.y);
  }

  private hit(speed: number, ev: SlideEvents) {
    ev.impact = Math.max(ev.impact, speed);
    this.worstImpact = Math.max(this.worstImpact, speed);
    if (speed > SAFE_IMPACT) {
      this.injury += (speed - SAFE_IMPACT) ** 2 * 0.012;
      // A hard hit throws the body about.
      this.spinRate += (Math.random() - 0.3) * speed * 0.3;
      this.rollRate += (Math.random() - 0.5) * speed * 0.4;
    }
  }

  /** Long fast slides batter a body on the way down even without one big hit. */
  wear(dt: number) {
    const sp = this.speed;
    if (!this.airborne && sp > 14) this.injury += (sp - 14) * 0.012 * dt;
  }
}

/** What a falling body looks like this frame, for the climber model and the camera. */
export interface FallPose {
  /** slide: on the back, feet first; arrest: face down on the axe; tumble: out of control. */
  kind: 'slide' | 'arrest' | 'tumble';
  speed: number;
  spin: number;
  roll: number;
  airborne: boolean;
}

export function fallPose(s: Slide, braking: boolean): FallPose {
  const sp = s.speed;
  const kind = braking ? 'arrest' : s.airborne || Math.abs(s.spinRate) > 1.2 ? 'tumble' : 'slide';
  return { kind, speed: sp, spin: s.spin, roll: s.roll, airborne: s.airborne };
}

/** How a fall ended, in words. */
export function fallStory(s: Slide, slopeAtStart: number): string {
  const drop = Math.round(s.drop), dist = Math.round(s.distance);
  const start = `You slipped on ${Math.round(slopeAtStart)}° ground`;
  if (s.worstImpact > 11) return `${start}, slid, and went over a drop. You fell ${drop} m in all and hit hard at ${Math.round(s.worstImpact * 3.6)} km/h.`;
  return `${start} and could not stop. You slid ${dist} m, dropping ${drop} m, faster than anyone can self-arrest.`;
}
