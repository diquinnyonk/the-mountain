import type { Npc } from './npc';
import type { World } from './world';
import type { Rng } from '../core/rng';
import { shoveOutcome, type ShoveResult } from '../race';

const SECOND = 1000;

/** How well someone keeps their feet: strong and fresh is hard to knock over. */
export function footing(n: Npc): number {
  return Math.max(0.4, Math.min(1.6, n.strength * (0.45 + n.physiology.energy / 160)));
}

/**
 * Shove an NPC away from (fromX, fromZ). On a fixed line the rope holds them; on
 * open, steep ground they can go over and slide. Returns what happened.
 */
export function shoveNpc(world: World, victim: Npc, fromX: number, fromZ: number, force: number, by: string, rng: Rng): ShoveResult {
  let dx = victim.pos.x - fromX, dz = victim.pos.z - fromZ;
  if (Math.hypot(dx, dz) < 0.05) {
    const t = world.route.tangentAt(victim.s);
    dx = -t.z;
    dz = t.x;
  }
  const l = Math.hypot(dx, dz);
  dx /= l;
  dz /= l;
  // NPCs on a fixed line are clipped in almost always; racers cut corners.
  const clipRate = victim.role === 'sherpa' ? 0.95 : victim.aggression > 0 ? 0.55 : 0.85;
  const clipped = victim.onFixedLine(world) && rng.next() < clipRate;
  const slopeDeg = world.route.terrain.slopeAt(victim.pos.x, victim.pos.z);
  const result = shoveOutcome({ slopeDeg, clipped, force, footing: footing(victim), roll: rng.next() });
  // Which way along the route's cross-axis the push points.
  const t = world.route.tangentAt(victim.s);
  const side = Math.sign(-t.z * dx + t.x * dz) || 1;
  const now = world.now;
  switch (result) {
    case 'held':
      victim.stunnedUntil = Math.max(victim.stunnedUntil, now + 20 * SECOND);
      victim.lateral += side * 0.4;
      break;
    case 'stagger':
      victim.stunnedUntil = Math.max(victim.stunnedUntil, now + 40 * SECOND);
      victim.lateral += side * 1.2;
      break;
    case 'stumble':
      victim.stunnedUntil = Math.max(victim.stunnedUntil, now + 90 * SECOND);
      victim.lateral += side * 1.8;
      victim.physiology.energy = Math.max(0, victim.physiology.energy - 3);
      victim.pose = 'sit';
      break;
    case 'fall': {
      // Most people get an axe in within a second or two; tired ones may not.
      const arrest = rng.next() < 0.5 * footing(victim);
      victim.startFall(dx, dz, 1.5 + force * 1.5, arrest ? 0.5 + rng.next() * 1.4 : Infinity, by);
      break;
    }
  }
  victim.targetLateral = victim.lateral;
  return result;
}

const OUCH = [
  'Hey! Watch it!',
  'What the hell was that?',
  'Are you out of your mind? Not up here!',
  'Touch me again and I am reporting you.',
  'Easy! Nobody wins a race they die in.',
];

export function shoveComplaint(rng: Rng): string {
  return OUCH[Math.floor(rng.next() * OUCH.length)];
}
