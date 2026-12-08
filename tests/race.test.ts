import { describe, it, expect } from 'vitest';
import { crossed, ordinal, raceClock, raceCourse, raceFinish, raceProgress, raceStart, shoveOutcome, standings, type Entrant } from '../src/race';
import type { RouteLayout } from '../src/world/sections';

const layout = { landmarks: { bc: { s: 0 }, c1: { s: 1000 }, c2: { s: 2000 }, c3: { s: 3000 }, c4: { s: 4000 }, summit: { s: 5000 } } } as unknown as RouteLayout;

describe('race courses', () => {
  it('runs to the next camp, or all the way', () => {
    expect(raceFinish('c2', 'up', 'stage')).toBe('c3');
    expect(raceFinish('c4', 'up', 'stage')).toBe('summit');
    expect(raceFinish('c2', 'down', 'stage')).toBe('c1');
    expect(raceFinish('c2', 'up', 'full')).toBe('summit');
    expect(raceFinish('c2', 'down', 'full')).toBe('bc');
  });

  it('moves impossible starts one camp in', () => {
    expect(raceStart('summit', 'up')).toBe('c4');
    expect(raceStart('bc', 'down')).toBe('c1');
    expect(raceStart('c3', 'up')).toBe('c3');
    const c = raceCourse(layout, 5000, 'bc', { dir: 'down', length: 'stage', rivals: 3 });
    expect(c.from).toBe('c1');
    expect(c.to).toBe('bc');
    expect(c.startS).toBe(1000);
    expect(c.finishS).toBe(14);
  });

  it('measures progress and the finish line in both directions', () => {
    const up = raceCourse(layout, 5000, 'c4', { dir: 'up', length: 'stage', rivals: 3 });
    expect(up.finishS).toBe(4997);
    expect(raceProgress(up, 4000)).toBe(0);
    expect(raceProgress(up, 4498.5)).toBeCloseTo(0.5, 2);
    expect(crossed(up, 4996)).toBe(false);
    expect(crossed(up, 4997)).toBe(true);
    const down = raceCourse(layout, 5000, 'summit', { dir: 'down', length: 'stage', rivals: 3 });
    expect(down.startS).toBe(4997);
    expect(down.finishS).toBe(4000);
    expect(raceProgress(down, 4500)).toBeCloseTo(0.5, 2);
    expect(crossed(down, 4001)).toBe(false);
    expect(crossed(down, 3999)).toBe(true);
  });
});

describe('standings', () => {
  const c = raceCourse(layout, 5000, 'c1', { dir: 'up', length: 'stage', rivals: 3 });
  it('ranks finishers by time, then the field by distance, then those out', () => {
    const field: Entrant[] = [
      { id: 'a', name: 'A', s: 1500, finishedAt: null, out: null },
      { id: 'b', name: 'B', s: 2000, finishedAt: 900, out: null },
      { id: 'c', name: 'C', s: 1900, finishedAt: null, out: 'killed in a fall' },
      { id: 'd', name: 'D', s: 2000, finishedAt: 500, out: null },
      { id: 'you', name: 'You', s: 1700, finishedAt: null, out: null, isPlayer: true },
    ];
    expect(standings(c, field).map((e) => `${e.place}${e.id}`)).toEqual(['1d', '2b', '3you', '4a', '5c']);
  });

  it('formats places and clocks', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st']);
    expect(raceClock(65_000)).toBe('1:05');
    expect(raceClock(3_725_000)).toBe('1:02:05');
  });
});

describe('shoving', () => {
  const rolls = Array.from({ length: 200 }, (_, i) => (i + 0.5) / 200);
  const rate = (o: { slopeDeg: number; clipped: boolean; force?: number; footing?: number }, r: string) =>
    rolls.filter((roll) => shoveOutcome({ force: 1, footing: 1, ...o, roll }) === r).length / rolls.length;

  it('never knocks anyone over on the flat or off a fixed line', () => {
    expect(rate({ slopeDeg: 5, clipped: false }, 'fall')).toBe(0);
    expect(rate({ slopeDeg: 40, clipped: true }, 'fall')).toBe(0);
  });

  it('gets more dangerous the steeper the ground', () => {
    const f20 = rate({ slopeDeg: 20, clipped: false }, 'fall');
    const f30 = rate({ slopeDeg: 30, clipped: false }, 'fall');
    const f40 = rate({ slopeDeg: 40, clipped: false }, 'fall');
    expect(f20).toBeGreaterThan(0);
    expect(f20).toBeLessThan(f30);
    expect(f30).toBeLessThan(f40);
    expect(f40).toBeGreaterThan(0.9);
  });

  it('is harder against someone with good footing', () => {
    expect(rate({ slopeDeg: 28, clipped: false, footing: 1.5 }, 'fall')).toBeLessThan(rate({ slopeDeg: 28, clipped: false, footing: 0.5 }, 'fall'));
  });
});
