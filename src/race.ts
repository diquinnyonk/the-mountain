import type { LandmarkId, RouteLayout } from './world/sections';

/** Race mode: the player against a field of rival climbers, up or down the mountain. */
export type RaceDir = 'up' | 'down';
export type RaceLength = 'stage' | 'full';

export interface RaceSettings {
  dir: RaceDir;
  /** To the next camp, or all the way (summit or Base Camp). */
  length: RaceLength;
  /** How many rivals line up beside you. */
  rivals: number;
}

export const RACE_ORDER: LandmarkId[] = ['bc', 'c1', 'c2', 'c3', 'c4', 'summit'];

export interface RaceCourse {
  dir: RaceDir;
  from: LandmarkId;
  to: LandmarkId;
  startS: number;
  finishS: number;
}

/** A race up can't start on the summit, nor a race down at Base Camp: step one camp in. */
export function raceStart(start: LandmarkId, dir: RaceDir): LandmarkId {
  if (dir === 'up' && start === 'summit') return 'c4';
  if (dir === 'down' && start === 'bc') return 'c1';
  return start;
}

export function raceFinish(start: LandmarkId, dir: RaceDir, length: RaceLength): LandmarkId {
  const i = RACE_ORDER.indexOf(raceStart(start, dir));
  if (length === 'full') return dir === 'up' ? 'summit' : 'bc';
  return RACE_ORDER[dir === 'up' ? Math.min(RACE_ORDER.length - 1, i + 1) : Math.max(0, i - 1)];
}

/** Route distance of a race line at a landmark (the summit line sits just below the top). */
export function lineS(layout: RouteLayout, routeLength: number, id: LandmarkId): number {
  if (id === 'summit') return routeLength - 3;
  if (id === 'bc') return layout.landmarks.bc.s + 14;
  return layout.landmarks[id].s;
}

export function raceCourse(layout: RouteLayout, routeLength: number, start: LandmarkId, r: RaceSettings): RaceCourse {
  const from = raceStart(start, r.dir);
  const to = raceFinish(from, r.dir, r.length);
  let startS = lineS(layout, routeLength, from);
  // Starting on the summit itself: line up a few metres below the top.
  if (from === 'summit') startS = routeLength - 3;
  return { dir: r.dir, from, to, startS, finishS: lineS(layout, routeLength, to) };
}

/** Fraction of the course covered at route distance s (0 at the start line, 1 at the finish). */
export function raceProgress(c: RaceCourse, s: number): number {
  const span = c.finishS - c.startS;
  if (Math.abs(span) < 1e-6) return 1;
  return Math.max(0, Math.min(1, (s - c.startS) / span));
}

export function crossed(c: RaceCourse, s: number): boolean {
  return c.dir === 'up' ? s >= c.finishS : s <= c.finishS;
}

export interface Entrant {
  id: string;
  name: string;
  /** Route distance now. */
  s: number;
  /** Game ms at which they crossed the line, or null. */
  finishedAt: number | null;
  /** Why they're out of the race (killed in a fall, collapsed...), or null. */
  out: string | null;
  isPlayer?: boolean;
}

export interface Standing extends Entrant {
  place: number;
  progress: number;
}

/** Finishers by time, then those still racing by distance covered, then those out. */
export function standings(c: RaceCourse, field: Entrant[]): Standing[] {
  const rank = (e: Entrant) => (e.finishedAt !== null ? 0 : e.out === null ? 1 : 2);
  const rows = field.map((e) => ({ ...e, progress: e.finishedAt !== null ? 1 : raceProgress(c, e.s), place: 0 }));
  rows.sort((a, b) => rank(a) - rank(b) ||
    (rank(a) === 0 ? a.finishedAt! - b.finishedAt! : b.progress - a.progress));
  rows.forEach((r, i) => (r.place = i + 1));
  return rows;
}

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** mm:ss, or h:mm:ss for long races (game time). */
export function raceClock(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  const pad = (x: number) => String(x).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

// ----- Shoving -----

export type ShoveResult = 'held' | 'stagger' | 'stumble' | 'fall';

/**
 * What a shove does to a climber. On a fixed line the rope holds them; on easy ground
 * they stagger; on a steep slope, unroped, they may go over and start to slide.
 * roll is a uniform random number in [0, 1).
 */
export function shoveOutcome(o: { slopeDeg: number; clipped: boolean; force: number; footing: number; roll: number }): ShoveResult {
  if (o.clipped) return o.roll < 0.25 * o.force ? 'stagger' : 'held';
  // Chance of going over: nothing on the flat, near certain on 35° ice.
  const steep = Math.max(0, Math.min(1, (o.slopeDeg - 14) / 22));
  const pFall = Math.min(0.95, steep * steep * 1.15 * o.force / Math.max(0.4, o.footing));
  if (o.roll < pFall) return 'fall';
  return o.slopeDeg < 10 && o.roll > 0.6 ? 'stagger' : 'stumble';
}
