import { describe, it, expect } from 'vitest';
import { Slide, ARREST_MAX_SPEED, type SlideGround } from '../src/sim/slide';

/** A plane sloping down toward +x at `deg`, optionally with a vertical cliff of `cliff` m at x = cliffAt. */
const slope = (deg: number, cliff = 0, cliffAt = 1e9): SlideGround => {
  const t = Math.tan((deg * Math.PI) / 180);
  const h = (x: number) => -x * t - (x > cliffAt ? cliff : 0);
  return {
    heightAt: (x) => h(x),
    normalAt: (x, _z, out) => {
      const e = 0.5;
      const dx = (h(x + e) - h(x - e)) / (2 * e);
      const l = Math.hypot(dx, 1);
      out.x = -dx / l; out.y = 1 / l; out.z = 0;
      return out;
    },
    inBounds: () => true,
  };
};

const run = (s: Slide, g: SlideGround, seconds: number, brake = 0) => {
  const ev = { impacts: 0, tookOff: false, landed: false };
  for (let t = 0; t < seconds; t += 1 / 60) {
    const e = s.step(g, 1 / 60, brake);
    if (e.impact > 0) ev.impacts = Math.max(ev.impacts, e.impact);
    ev.tookOff ||= e.tookOff; ev.landed ||= e.landed;
  }
  return ev;
};

describe('sliding fall', () => {
  it('stays put on gentle snow and stops a push there', () => {
    const g = slope(15);
    const s = new Slide(0, 0, 0, 3, 0, 0);
    run(s, g, 6);
    expect(s.stopped).toBe(true);
    expect(s.distance).toBeLessThan(10);
    expect(s.injury).toBe(0);
  });

  it('runs away on a 40 degree face, going faster than an axe can hold', () => {
    const g = slope(40);
    const s = new Slide(0, 0, 0);
    s.vx = 0.5;
    run(s, g, 1);
    expect(s.speed).toBeGreaterThan(2);
    expect(s.speed).toBeLessThan(ARREST_MAX_SPEED);
    run(s, g, 5);
    expect(s.speed).toBeGreaterThan(ARREST_MAX_SPEED);
    expect(s.y).toBeLessThan(s.x * -0.8 + 0.1);
  });

  it('an axe dug in early stops a slide on a steep face', () => {
    const g = slope(38);
    const s = new Slide(0, 0, 0, 1, 0, 0);
    run(s, g, 0.5);
    run(s, g, 4, 1);
    expect(s.stopped).toBe(true);
    expect(s.injury).toBe(0);
  });

  it('flies off a cliff and lands hard enough to hurt', () => {
    const g = slope(30, 25, 20);
    const s = new Slide(0, 0, 0, 6, 0, 0);
    const ev = run(s, g, 8);
    expect(ev.tookOff).toBe(true);
    expect(ev.landed).toBe(true);
    expect(s.worstImpact).toBeGreaterThan(8);
    expect(s.injury).toBeGreaterThan(0.3);
    expect(s.drop).toBeGreaterThan(25);
  });

  it('tumbles when fast on steep ground', () => {
    const g = slope(45);
    const s = new Slide(0, 0, 0, 2, 0, 0);
    run(s, g, 4);
    expect(Math.abs(s.spin)).toBeGreaterThan(Math.PI);
  });
});
