import { bt, BehaviourTree, RUNNING, SUCCESS } from '../bt';
import type { Npc } from '../npc';
import type { World } from '../world';
import { BB, collapsed, isDead } from './common';
import { raceProgress, type RaceCourse } from '../../race';
import { shoveComplaint, shoveNpc } from '../shove';

/** What a racer needs to know about the race they're in. */
export interface RaceView {
  course: RaceCourse;
  started(): boolean;
  isFinished(n: Npc): boolean;
  isOut(n: Npc): boolean;
}

const SHOVE_REACH = 2.2;

/**
 * A rival in race mode: waits on the line, then goes flat out for the finish,
 * on oxygen when high, and barges anyone who blocks the way. Some are far
 * pushier than others.
 */
export function racerTree(npc: Npc, world: World, race: RaceView): BehaviourTree<BB> {
  const c = race.course;
  const dir = Math.sign(c.finishS - c.startS) || 1;
  const ahead = (from: number, to: number) => (to - from) * dir > 0.2 && (to - from) * dir < SHOVE_REACH;

  /** Whoever is in the way: the player or anyone else close ahead on the route. */
  const blocker = (bb: BB): Npc | 'player' | null => {
    const { npc, world } = bb;
    const pl = world.player;
    if (!pl.dead && pl.standing && ahead(npc.s, pl.s) && pl.pos.distanceTo(npc.pos) < SHOVE_REACH + 0.6) return 'player';
    return world.npcs.find((o) => o !== npc && !o.dead && !o.inTent && !o.fall && o.visible &&
      ahead(npc.s, o.s) && o.pos.distanceTo(npc.pos) < SHOVE_REACH + 0.6) ?? null;
  };

  const root = bt.sel<BB>('Racer',
    isDead(),
    bt.rseq('Out of the race',
      bt.cond('Out', (bb) => race.isOut(bb.npc) && !bb.npc.incapacitated),
      bt.act('Sit it out', (bb) => {
        bb.npc.speed = 0;
        bb.npc.pose = 'sit';
        bb.npc.activity = 'out of the race';
        return RUNNING;
      }),
    ),
    collapsed(),
    bt.rseq('Finished',
      bt.cond('Across the line', (bb) => race.isFinished(bb.npc)),
      bt.act('Catch breath at the finish', (bb) => {
        bb.npc.speed = 0;
        bb.npc.pose = 'sit';
        bb.npc.activity = 'finished, gasping';
        bb.npc.manageOxygen(bb.world, false);
        return RUNNING;
      }),
    ),
    bt.rseq('On the start line',
      bt.cond('Waiting for the gun', () => !race.started()),
      bt.act('Stand ready', (bb) => {
        bb.npc.speed = 0;
        bb.npc.pose = 'walk';
        bb.npc.activity = 'on the start line';
        bb.npc.manageOxygen(bb.world, false);
        return RUNNING;
      }),
    ),
    bt.seq('Shove past',
      bt.cond('Blocked and pushy', (bb, ctx) => {
        const { npc, world } = bb;
        if (npc.aggression <= 0 || ctx.now - npc.lastShove < 45_000 || world.now < npc.stunnedUntil) return false;
        const who = blocker(bb);
        if (!who) return false;
        // Patience runs out at a rate set by temperament: per game second of being stuck.
        const p = Math.min(1, npc.aggression * 0.06 * Math.max(ctx.dt, 0.016));
        if (world.rng.next() >= p) return false;
        bb.memory.target = who === 'player' ? 'player' : who.id;
        return true;
      }),
      bt.act('Barge', (bb, ctx) => {
        const { npc, world } = bb;
        npc.lastShove = ctx.now;
        const force = 0.6 + npc.aggression * 0.7;
        if (bb.memory.target === 'player') {
          world.shovePlayer?.(npc, force);
        } else {
          const v = world.npcs.find((o) => o.id === bb.memory.target);
          if (v) {
            const r = shoveNpc(world, v, npc.pos.x, npc.pos.z, force, npc.name, world.rng);
            if (v.pos.distanceTo(world.player.pos) < 200) {
              if (r === 'fall') world.log(`${npc.name} shoved ${v.name} off their feet at ${Math.round(v.altitude).toLocaleString()} m.`);
              else if (world.rng.chance(0.5)) world.radio(v.name, shoveComplaint(world.rng), 'warn');
            }
          }
        }
        return SUCCESS;
      }),
    ),
    bt.act('Race for the line', (bb, ctx) => {
      const { npc, world } = bb;
      npc.inTent = false;
      // Run through the line: moveToward calls it arrived a metre short.
      const target = Math.max(0, Math.min(world.route.length, c.finishS + dir * 4));
      npc.goalS = target;
      npc.manageOxygen(world, false);
      const pace = (bb.memory.pace as number) ?? 1;
      // A kick for the last stretch when they still have something left.
      const kick = raceProgress(c, npc.s) > 0.85 && npc.physiology.energy > 25 ? 1.12 : 1;
      npc.moveToward(world, target, ctx.dt, pace * kick);
      if (npc.speed > 0) npc.activity = 'racing';
      return RUNNING;
    }),
  );
  return new BehaviourTree(root, { npc, world, memory: {} });
}
