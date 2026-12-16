import * as THREE from 'three';
import { Physiology, type Meds } from '../sim/physiology';
import { computeEffects, realisticSpeed, visualSpeed, type Effects } from '../sim/effects';
import { Gear } from './gear';
import type { Input } from './input';
import type { Route, RouteHit } from '../world/route';
import type { RouteLayout, Ladder } from '../world/sections';
import { inSpan } from '../world/sections';
import type { WeatherSample } from '../weather/model';
import type { Rng } from '../core/rng';
import { clamp, smoothstep } from '../core/mathx';
import { shoveOutcome, type ShoveResult } from '../race';
import { Slide, fallPose, fallStory, ARREST_MAX_SPEED, type FallPose } from '../sim/slide';

export type PlayerMode = 'walk' | 'ladder' | 'slip' | 'rest' | 'tent' | 'down' | 'dead';

export interface FrameContext {
  input: Input;
  cameraYaw: number;
  weather: WeatherSample;
  now: number;
  daylight: number;
  ropeFixedTo: number;
  speedSetting: number;
  /** A Sherpa is short-roping you: safer and a little faster. */
  assisted: boolean;
}

export interface FrameResult {
  /** Game seconds to advance this frame. */
  gameSeconds: number;
  exertion: number;
  moving: boolean;
  realSpeed: number;
  visualSpeed: number;
}

const IDLE_TIME_RATE = 4;
const REST_TIME_RATE = 60;
const ANCHOR_SPACING = 40;
const ROPE_OFFSET = 0.7;

/** The player climber: movement over the real terrain, fixed ropes, ladders, slips and falls. */
export class Player {
  readonly pos = new THREE.Vector3();
  heading = 0;
  mode: PlayerMode = 'walk';
  clipped = false;
  ladderClipped = false;
  readonly physiology: Physiology;
  readonly gear = new Gear();
  meds: Meds = { dexUntil: 0, nifedipineUntil: 0 };
  effects: Effects;
  hit: RouteHit = { s: 0, index: 0, lateral: 0, distance: 0 };
  prompt = '';
  alert = '';
  alertUntil = 0;
  deathDetail = '';
  /** Highest point reached along the route. */
  maxS = 0;
  summited = false;
  speedReal = 0;
  speedVisual = 0;
  /** The ladder currently being crossed. */
  ladder: Ladder | null = null;
  balance = 0;
  private balanceVel = 0;
  /** The fall in progress, while mode is 'slip'. */
  private slide: Slide | null = null;
  private slipSlope = 0;
  private braking = false;
  private axeLost = false;
  /** Set once a fall has done fatal harm: the body slides on to rest, then the player dies. */
  private doomed = '';
  private doomedFor = 0;
  private stopTimer = 0;
  private stopReason = '';
  private reclipTimer = 0;
  private lastAnchor = -1;
  private inputHistory: { t: number; f: number; r: number }[] = [];
  private realTime = 0;
  private invertTimer = 0;
  private gaspTimer = 0;
  /** Events for the game to log/sound: 'stumble', 'cough', 'slip', 'arrest', 'ladderFall', ... */
  events: string[] = [];

  constructor(private route: Route, private layout: RouteLayout, private rng: Rng) {
    this.physiology = new Physiology(rng);
    this.effects = computeEffects(this.physiology);
  }

  get altitude() {
    return this.pos.y;
  }
  get s() {
    return this.hit.s;
  }
  get dead() {
    return this.mode === 'dead';
  }

  placeAt(s: number, lateral = 0) {
    this.route.offsetPoint(s, lateral, this.pos);
    this.heading = Math.atan2(this.route.tangentAt(s).x, this.route.tangentAt(s).z);
    this.hit = this.route.closest(this.pos.x, this.pos.z);
    this.mode = 'walk';
    this.clipped = false;
    this.ladder = null;
    this.slide = null;
  }

  /** Velocity of the falling body (zero when not falling). */
  get slideVelocity() {
    const sl = this.slide;
    return sl && this.mode === 'slip' ? { x: sl.vx, y: sl.vy, z: sl.vz } : { x: 0, y: 0, z: 0 };
  }

  /** The falling body's pose this frame, or null when not falling. */
  get fall(): FallPose | null {
    return this.slide && this.mode === 'slip' ? fallPose(this.slide, this.braking) : null;
  }

  kill(cause: Parameters<Physiology['die']>[0], detail: string) {
    if (this.dead) return;
    this.physiology.die(cause);
    this.mode = 'dead';
    this.deathDetail = detail;
  }

  showAlert(text: string, seconds = 3) {
    this.alert = text;
    this.alertUntil = this.realTime + seconds;
  }

  /** Halt for a few real seconds (coughing fit, catching breath, stumble). */
  forceStop(seconds: number, reason: string) {
    this.stopTimer = Math.max(this.stopTimer, seconds);
    this.stopReason = reason;
  }

  /** Able to be knocked about: on your feet, not on a ladder, sliding or in the tent. */
  get standing() {
    return this.mode === 'walk' || this.mode === 'rest';
  }

  /** Someone barges into you, pushing along (dx, dz). On open steep ground you may go over. */
  shove(dx: number, dz: number, force: number, by: string): ShoveResult {
    if (!this.standing) return 'held';
    const l = Math.hypot(dx, dz) || 1;
    dx /= l;
    dz /= l;
    const footing = clamp(0.5 + this.physiology.energy / 160, 0.4, 1.3);
    const slopeDeg = this.route.terrain.slopeAt(this.pos.x, this.pos.z);
    const r = shoveOutcome({ slopeDeg, clipped: this.clipped, force, footing, roll: this.rng.next() });
    this.mode = 'walk';
    if (r === 'fall') {
      this.startSlip(dx * (1.5 + force * 1.5), dz * (1.5 + force * 1.5));
      this.showAlert(`${by} shoves you off your feet!`, 2.5);
      return r;
    }
    if (r !== 'held') {
      const push = r === 'stumble' ? 1.6 : 0.9;
      const nx = this.pos.x + dx * push, nz = this.pos.z + dz * push;
      if (this.route.terrain.inBounds(nx, nz, 30)) {
        this.pos.x = nx;
        this.pos.z = nz;
        this.pos.y = this.route.terrain.heightAt(nx, nz);
        this.hit = this.route.closest(nx, nz, this.hit.index);
      }
      this.events.push('stumble');
    }
    this.forceStop(r === 'stumble' ? 1.6 : r === 'stagger' ? 1 : 0.5, r === 'stumble' ? 'Knocked into the snow' : 'Shoved');
    this.showAlert(r === 'held' ? `${by} barges past. The fixed line holds you.` : r === 'stumble' ? `${by} knocks you down!` : `${by} shoves past you.`, 2);
    return r;
  }

  /** Clip straight into the fixed line if there is one here (race start). */
  clipIn(ropeFixedTo: number): boolean {
    if (this.clipped || !this.canClip(ropeFixedTo)) return this.clipped;
    this.clipped = true;
    this.lastAnchor = Math.floor(this.hit.s / ANCHOR_SPACING);
    return true;
  }

  canClip(ropeFixedTo: number): boolean {
    const s = this.hit.s;
    return s <= ropeFixedTo && this.layout.ropes.some((r) => inSpan(r, s)) && Math.abs(this.hit.lateral - ROPE_OFFSET) < 2.5;
  }

  update(dtReal: number, ctx: FrameContext): FrameResult {
    this.realTime += dtReal;
    this.events = [];
    this.prompt = '';
    if (this.alert && this.realTime > this.alertUntil) this.alert = '';
    this.effects = computeEffects(this.physiology);
    if (this.physiology.dead && this.mode !== 'dead') {
      this.mode = 'dead';
      this.deathDetail ||= deathText(this.physiology.dead);
    }
    if (this.mode === 'dead') return this.result(dtReal * IDLE_TIME_RATE, 0, false);
    if (this.mode === 'tent') return this.result(dtReal * IDLE_TIME_RATE, 0.1, false);

    const input = ctx.input;
    let f = (input.isDown('KeyW') || input.isDown('ArrowUp') ? 1 : 0) - (input.isDown('KeyS') || input.isDown('ArrowDown') ? 1 : 0);
    let r = (input.isDown('KeyD') ? 1 : 0) - (input.isDown('KeyA') ? 1 : 0);
    // Touch joystick (analog) when no keys are held.
    if (f === 0 && r === 0 && input.enabled) {
      f = -input.moveY;
      r = input.moveX;
    }
    // Confusion: delayed and occasionally swapped controls.
    this.inputHistory.push({ t: this.realTime, f, r });
    while (this.inputHistory.length > 2 && this.inputHistory[1].t < this.realTime - this.effects.inputLag) this.inputHistory.shift();
    if (this.effects.inputLag > 0.05) ({ f, r } = this.inputHistory[0]);
    if (this.invertTimer > 0) {
      this.invertTimer -= dtReal;
      r = -r;
    } else if (this.rng.next() < this.effects.invertPerSec * dtReal) {
      this.invertTimer = 2 + this.rng.next() * 3;
      this.showAlert('Your thoughts are slipping…', 2);
    }
    const wantsMove = f !== 0 || r !== 0;
    const push = input.isDown('ShiftLeft') || input.isDown('ShiftRight');

    // Resting where you stand.
    if (input.wasPressed('KeyR') && this.mode !== 'slip' && this.mode !== 'ladder') {
      this.mode = this.mode === 'rest' ? 'walk' : 'rest';
    }
    if (this.mode === 'rest') {
      if (wantsMove) this.mode = 'walk';
      else {
        this.prompt = 'Resting… (R or move to continue)';
        return this.result(dtReal * REST_TIME_RATE, 0.12, false);
      }
    }
    if (this.mode === 'down') {
      this.prompt = 'You have collapsed. You need help, or oxygen.';
      if (this.physiology.energy > 8 || this.gear.o2Flowing > 0) this.mode = 'walk';
      return this.result(dtReal * REST_TIME_RATE * 0.5, 0.1, false);
    }

    if (this.mode === 'slip') return this.updateSlip(dtReal, ctx);

    // Random afflictions that stop you in your tracks.
    if (this.rng.next() < this.effects.coughPerSec * dtReal) {
      this.forceStop(1.5 + this.physiology.cough * 2, 'Coughing fit');
      this.events.push('cough');
    }
    if (wantsMove && this.rng.next() < this.effects.stumblePerSec * dtReal * (ctx.daylight < 0.3 && !this.gear.headlamp ? 3 : 1)) {
      this.events.push('stumble');
      this.forceStop(1.2, 'You stumble');
      if (!this.clipped && !ctx.assisted && this.route.terrain.slopeAt(this.pos.x, this.pos.z) > 30 && this.rng.chance(0.4)) {
        return this.startSlip();
      }
    }
    if (this.physiology.energy < 1 && this.physiology.effAltitude > 7000) {
      this.mode = 'down';
      this.events.push('collapse');
      return this.result(0, 0.1, false);
    }
    if (wantsMove && this.physiology.energy < 10) {
      this.gaspTimer += dtReal;
      if (this.gaspTimer > 6 + this.physiology.energy) {
        this.gaspTimer = 0;
        this.forceStop(2.5, 'Gasping for breath');
      }
    }
    // Wind: a gust can knock you off balance.
    const w = ctx.weather;
    if (w.gustKmh > 85 && wantsMove && this.rng.next() < ((w.gustKmh - 85) / 400) * dtReal) {
      this.forceStop(1.5, 'A gust knocks you sideways');
      this.events.push('gust');
      if (!this.clipped && this.route.terrain.slopeAt(this.pos.x, this.pos.z) > 28 && this.rng.chance(0.3)) return this.startSlip();
    }

    if (this.stopTimer > 0) {
      this.stopTimer -= dtReal;
      this.prompt = this.stopReason;
      return this.result(dtReal * IDLE_TIME_RATE, 0.4, false);
    }
    if (this.reclipTimer > 0) {
      this.reclipTimer -= dtReal;
      this.prompt = 'Switching carabiners past an anchor…';
      return this.result(dtReal * IDLE_TIME_RATE, 0.4, false);
    }

    // Rope clipping.
    if (input.wasPressed('KeyE') && this.mode === 'walk') {
      if (this.clipped) {
        this.clipped = false;
        this.events.push('unclip');
      } else if (this.canClip(ctx.ropeFixedTo)) {
        this.clipped = true;
        this.lastAnchor = Math.floor(this.hit.s / ANCHOR_SPACING);
        this.reclipTimer = 0.8 * this.effects.handling;
        this.events.push('clip');
      }
    }
    if (this.clipped && (!this.canClip(ctx.ropeFixedTo))) {
      this.clipped = false;
      this.showAlert('End of the fixed line.');
    }

    if (this.mode === 'ladder') return this.updateLadder(dtReal, ctx, f, r);

    const yaw = ctx.cameraYaw;
    const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const dir = new THREE.Vector3().addScaledVector(fwd, f).addScaledVector(right, r);
    let moving = false, exertion = 0.25, vReal = 0, vVis = 0;
    if (dir.lengthSq() > 0) {
      dir.normalize();
      const jitter = this.effects.steerJitter * Math.sin(this.realTime * 1.7) * Math.sin(this.realTime * 0.6);
      dir.applyAxisAngle(UP, jitter);
      const t = this.route.terrain;
      const look = 1.5;
      const grade = (t.heightAt(this.pos.x + dir.x * look, this.pos.z + dir.z * look) - this.pos.y) / look;
      const climbAngle = Math.atan(grade) * 57.3;
      if (climbAngle > 42 && !this.clipped) {
        this.prompt = this.canClip(ctx.ropeFixedTo) ? 'Too steep. Clip into the fixed line [E]' : 'Too steep to climb here';
        return this.result(dtReal * IDLE_TIME_RATE, 0.35, false);
      }
      if (climbAngle > 62) {
        this.prompt = 'Sheer ice. No way up here.';
        return this.result(dtReal * IDLE_TIME_RATE, 0.35, false);
      }
      let tf = 1;
      const d = this.hit.distance;
      if (d > 3) tf *= d > 40 ? 0.6 : 0.75;
      if (inSpan(this.layout.seracZone, this.hit.s) || (this.hit.s < this.layout.landmarks.c1.s && this.hit.s > 200)) tf *= 0.62;
      if (ctx.daylight < 0.25 && !this.gear.headlamp) tf *= 0.5;
      if (this.clipped && climbAngle > 25) tf *= 0.85;
      const windF = 1 - clamp((w.windKmh - 50) / 120, 0, 0.6);
      vReal = realisticSpeed(grade, tf, this.physiology.spo2, this.pos.y, this.effects, this.gear.packKg) * windF;
      if (push) vReal *= 1.25;
      if (ctx.assisted) vReal *= 1.25;
      vVis = visualSpeed(vReal, ctx.speedSetting);
      exertion = clamp((grade > 0 ? 0.5 + grade * 0.9 : 0.42) + (push ? 0.35 : 0) + (w.windKmh > 60 ? 0.1 : 0), 0.3, 1.5);
      const step = vVis * dtReal;
      const nx = this.pos.x + dir.x * step, nz = this.pos.z + dir.z * step;
      if (t.inBounds(nx, nz, 30)) {
        this.pos.x = nx;
        this.pos.z = nz;
      }
      this.heading = Math.atan2(dir.x, dir.z);
      moving = true;
    }
    this.pos.y = this.route.terrain.heightAt(this.pos.x, this.pos.z);
    this.hit = this.route.closest(this.pos.x, this.pos.z, this.hit.index);

    if (this.clipped) this.constrainToRope();
    this.checkLadders();
    if ((this.mode as PlayerMode) === 'dead') return this.result(0, 0, false);
    if (this.clipped) {
      const anchor = Math.floor(this.hit.s / ANCHOR_SPACING);
      if (anchor !== this.lastAnchor) {
        this.lastAnchor = anchor;
        this.reclipTimer = 0.6 * this.effects.handling;
      }
    }

    // Unroped on steep ground: you can lose your footing.
    if (moving && !this.clipped && !ctx.assisted) {
      const slope = this.route.terrain.slopeAt(this.pos.x, this.pos.z);
      if (slope > 32) {
        const onTrail = this.hit.distance < 2.5 ? 0.25 : 1;
        const risk = 0.006 * (slope - 32) * onTrail * (1 + this.effects.stumblePerSec * 30) * (push ? 1.5 : 1) *
          (ctx.daylight < 0.25 && !this.gear.headlamp ? 2 : 1);
        if (this.rng.next() < risk * dtReal) return this.startSlip();
      }
    }

    if (this.hit.s > this.maxS) this.maxS = this.hit.s;
    if (!this.summited && this.hit.s > this.route.length - 12 && this.hit.distance < 15) {
      this.summited = true;
      this.events.push('summit');
    }

    if (!moving) return this.result(dtReal * IDLE_TIME_RATE, exertion, false);
    this.speedReal = vReal;
    this.speedVisual = vVis;
    const rate = clamp(vVis / Math.max(0.02, vReal), 2, 40);
    return this.result(dtReal * rate, exertion, true, vReal, vVis);
  }

  private constrainToRope() {
    const lat = this.hit.lateral;
    const lo = ROPE_OFFSET - 1.6, hi = ROPE_OFFSET + 1.6;
    if (lat < lo || lat > hi) {
      this.route.offsetPoint(this.hit.s, clamp(lat, lo, hi), this.pos);
      this.hit = this.route.closest(this.pos.x, this.pos.z, this.hit.index);
    }
  }

  private checkLadders() {
    const s = this.hit.s, lat = this.hit.lateral;
    for (const lad of this.layout.ladders) {
      const ds = s - lad.s;
      if (Math.abs(ds) > lad.span / 2 + 1.2) continue;
      if (Math.abs(lat) < 1.2) {
        this.mode = 'ladder';
        this.ladder = lad;
        this.balance = 0;
        this.balanceVel = 0;
        this.ladderClipped = false;
        this.events.push('ladder');
        return;
      }
      const halfLen = (34 + lad.span * 4) / 2;
      if (Math.abs(ds) < lad.span / 2 && Math.abs(lat) < halfLen) {
        this.kill('crevasse', 'You stepped off the trail beside the ladder and fell into the crevasse.');
        return;
      }
    }
  }

  private updateLadder(dtReal: number, ctx: FrameContext, f: number, r: number): FrameResult {
    const lad = this.ladder!;
    const input = ctx.input;
    if (input.wasPressed('KeyE')) {
      this.ladderClipped = !this.ladderClipped;
      this.events.push(this.ladderClipped ? 'clip' : 'unclip');
    }
    // Direction along the route: whichever way the camera faces.
    const t = this.route.tangentAt(lad.s);
    const facing = Math.sign(Math.sin(ctx.cameraYaw) * t.x + Math.cos(ctx.cameraYaw) * t.z) || 1;
    const along = f * facing;
    // Balance: wind, crampon points on rungs, and the state of your body.
    const wobble = 0.6 + ctx.weather.gustKmh / 50 + this.effects.stumblePerSec * 60 + (this.physiology.hace * 3);
    this.balanceVel += (this.rng.gaussian() * wobble * 2.2 + this.balance * 1.6) * dtReal;
    this.balanceVel -= r * 4.5 * dtReal;
    this.balanceVel *= 1 - Math.min(1, 2.5 * dtReal);
    this.balance += this.balanceVel * dtReal;
    this.prompt = `Ladder: W/S to cross, A/D to keep balance${this.ladderClipped ? '' : ', [E] clip into the handlines'}`;
    if (Math.abs(this.balance) > 1) {
      if (this.ladderClipped) {
        this.events.push('ladderFall');
        this.showAlert('You slip off the rungs. The handline holds.', 3);
        this.physiology.energy = Math.max(0, this.physiology.energy - 8);
        this.balance = 0;
        this.balanceVel = 0;
        this.forceStop(4, 'Hauling yourself back onto the ladder');
      } else {
        this.kill('crevasse', 'You lost your balance on a ladder and fell into the crevasse. You were not clipped in.');
        return this.result(0, 0, false);
      }
    }
    let vReal = 0, vVis = 0;
    if (along !== 0 && this.stopTimer <= 0) {
      vReal = 0.25 * this.effects.speed;
      vVis = 0.7 * ctx.speedSetting * (0.5 + this.effects.speed * 0.5);
      const s = clamp(this.hit.s + along * vVis * dtReal, 0, this.route.length);
      this.route.pointAt(s, this.pos);
      this.hit = this.route.closest(this.pos.x, this.pos.z, this.hit.index);
      this.heading = Math.atan2(t.x * along, t.z * along);
    } else if (this.stopTimer > 0) {
      this.stopTimer -= dtReal;
    }
    const deck = Math.max(this.route.altitudeAt(lad.s - lad.span / 2 - 0.8), this.route.altitudeAt(lad.s + lad.span / 2 + 0.8)) + 0.15;
    this.pos.y = Math.max(this.route.terrain.heightAt(this.pos.x, this.pos.z), deck);
    if (Math.abs(this.hit.s - lad.s) > lad.span / 2 + 1.25) {
      this.mode = 'walk';
      this.ladder = null;
      this.events.push('ladderDone');
    }
    const moving = vVis > 0;
    return this.result(moving ? dtReal * clamp(vVis / Math.max(0.02, vReal), 2, 30) : dtReal * IDLE_TIME_RATE, 0.5, moving, vReal, vVis);
  }

  private startSlip(vx = 0, vz = 0): FrameResult {
    this.mode = 'slip';
    this.clipped = false;
    this.slide = new Slide(this.pos.x, this.pos.y, this.pos.z, vx, 0, vz);
    this.slipSlope = this.route.terrain.slopeAt(this.pos.x, this.pos.z);
    this.braking = false;
    this.axeLost = false;
    this.doomed = '';
    this.doomedFor = 0;
    this.events.push('slip');
    return this.result(0, 1.2, false);
  }

  /**
   * Sliding down the fall line. Holding SPACE rolls you onto the ice axe and digs it in; that
   * stops you if you are quick, but faster than an axe can hold it is torn away, and from
   * then on only easier ground stops you. Reaction time suffers with hypoxia and HACE.
   */
  private updateSlip(dtReal: number, ctx: FrameContext): FrameResult {
    const sl = this.slide!;
    const t = this.route.terrain;
    // It takes a moment to get the axe under you; longer when hypoxia slows you down.
    const ready = sl.time > 0.25 + this.effects.inputLag * 0.6;
    const want = !this.doomed && !this.axeLost && ready && ctx.input.isDown('Space');
    if (want && sl.speed > ARREST_MAX_SPEED && !sl.airborne) {
      this.axeLost = true;
      this.events.push('axeLost');
      this.showAlert('Too fast! The axe is torn from your hands.', 3);
    }
    this.braking = want && !this.axeLost && !sl.airborne;
    // A sick, exhausted climber cannot put the same weight on the axe.
    const brake = this.braking ? clamp(0.55 + this.physiology.energy / 200 - this.physiology.hace * 0.3, 0.3, 1) : 0;
    const ev = sl.step(t, dtReal, brake);
    sl.wear(dtReal);
    if (ev.tookOff) this.events.push('airborne');
    if (ev.impact > 3) this.events.push(`impact:${ev.impact.toFixed(1)}`);
    this.pos.set(sl.x, sl.y, sl.z);
    const hv = Math.hypot(sl.vx, sl.vz);
    if (hv > 0.4) this.heading = Math.atan2(sl.vx, sl.vz);
    this.speedReal = sl.speed;
    this.hit = this.route.closest(this.pos.x, this.pos.z, this.hit.index);

    if (!this.doomed && sl.injury >= 1) this.doomed = fallStory(sl, this.slipSlope);
    if (this.doomed) {
      // The body comes to rest before the end.
      this.doomedFor += dtReal;
      this.prompt = '';
      if (sl.stopped || this.doomedFor > 7) this.kill('fall', this.doomed);
      return this.result(dtReal * IDLE_TIME_RATE, 1.2, false);
    }
    this.prompt = this.axeLost || sl.airborne ? 'Falling…'
      : this.braking ? `Digging in… hold SPACE (${Math.round(sl.speed * 3.6)} km/h)`
      : sl.speed > ARREST_MAX_SPEED ? 'Too fast to self-arrest! Wait for it to ease…'
      : sl.speed > ARREST_MAX_SPEED * 0.75 ? 'SELF-ARREST NOW! Hold SPACE!' : 'SELF-ARREST! Hold SPACE!';
    if (sl.stopped) {
      const hurt = sl.injury;
      this.mode = 'walk';
      this.slide = null;
      if (this.braking) {
        this.events.push('arrest');
        this.showAlert(hurt > 0.3 ? 'Axe in. You stop, hurt.' : 'Axe in. You stop.', 2.5);
        this.physiology.energy = Math.max(0, this.physiology.energy - 6 - hurt * 30);
        this.forceStop(2.5 + hurt * 4, 'Catching your breath');
      } else {
        this.events.push('slideStop');
        this.showAlert(hurt > 0.3 ? 'You come to a stop, badly battered.' : 'You come to a stop on easier ground, battered.', 3);
        this.physiology.energy = Math.max(0, this.physiology.energy - 12 - hurt * 40);
        this.forceStop(4 + hurt * 4, 'Winded');
      }
      this.braking = false;
      this.prompt = '';
    }
    return this.result(dtReal * IDLE_TIME_RATE, 1.2, false);
  }

  private result(gameSeconds: number, exertion: number, moving: boolean, realSpeed = 0, visual = 0): FrameResult {
    if (!moving) {
      this.speedReal = 0;
      this.speedVisual = 0;
    }
    return { gameSeconds, exertion, moving, realSpeed, visualSpeed: visual };
  }

  /** Glare factor of the surroundings for UV (snow fields reflect most of it). */
  snowGlare(): number {
    return smoothstep(5300, 5700, this.pos.y) * 0.8 + 0.2;
  }
}

const UP = new THREE.Vector3(0, 1, 0);

export function deathText(cause: string): string {
  return {
    hape: 'High-altitude pulmonary oedema. Your lungs filled with fluid until you drowned where you lay.',
    hace: 'High-altitude cerebral oedema. Your brain swelled; confusion became coma.',
    hypothermia: 'Hypothermia. The cold reached your core and you stopped shivering.',
    exhaustion: 'Exhaustion. You sat down to rest in the death zone and never got up.',
    hypoxia: 'Hypoxia. Starved of oxygen, your body shut down.',
    fall: 'A fall.',
    serac: 'A serac collapsed in the Icefall. Tonnes of ice came down on the route.',
    avalanche: 'An avalanche swept the slope.',
    crevasse: 'You fell into a crevasse.',
  }[cause] ?? 'You died on the mountain.';
}
