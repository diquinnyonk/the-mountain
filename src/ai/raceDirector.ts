import { Npc } from './npc';
import type { World } from './world';
import type { Director } from './director';
import { racerTree, type RaceView } from './npcs/racer';
import { crossed, ordinal, raceClock, standings, type Entrant, type RaceCourse, type RaceSettings, type Standing } from '../race';
import { Rng } from '../core/rng';

/** The rivals: names, temperaments and race colours. */
const FIELD: { name: string; aggression: number; pace: number; strength: number; suit: number; taunt: string }[] = [
  { name: 'Kaito Mori', aggression: 0.35, pace: 1.18, strength: 1.05, suit: 0x00e5ff, taunt: 'See you at the top. Or not.' },
  { name: 'Ingrid Solberg', aggression: 0.15, pace: 1.22, strength: 1.0, suit: 0xc6ff00, taunt: 'Good luck. Breathe slowly.' },
  { name: 'Diego Ferraz', aggression: 0.85, pace: 1.12, strength: 1.1, suit: 0xff1744, taunt: 'Stay out of my way.' },
  { name: 'Amara Okafor', aggression: 0.45, pace: 1.20, strength: 1.02, suit: 0xd500f9, taunt: 'I trained for this all winter.' },
  { name: 'Lukas Brandt', aggression: 0.65, pace: 1.10, strength: 1.08, suit: 0xff9100, taunt: 'Nobody passes me on the fixed line.' },
  { name: 'Nima Lhamu Sherpa', aggression: 0.1, pace: 1.20, strength: 1.15, suit: 0xffea00, taunt: 'Slowly, slowly. Then fast.' },
  { name: 'Sasha Petrova', aggression: 0.55, pace: 1.15, strength: 1.0, suit: 0x76ff03, taunt: 'Last one down buys the beer.' },
  { name: 'Owen Hart', aggression: 0.25, pace: 1.08, strength: 0.98, suit: 0x2979ff, taunt: 'Just happy to be here, honestly.' },
];

export interface RaceRecord {
  finishedAt: number | null;
  out: string | null;
}

/** Runs one race: lines the rivals up, fires the gun, times the finish and keeps the standings. */
export class RaceDirector implements RaceView {
  readonly racers: Npc[] = [];
  readonly records = new Map<string, RaceRecord>();
  readonly player: RaceRecord = { finishedAt: null, out: null };
  /** Real seconds left on the countdown. */
  countdown = 4;
  startAt = 0;
  shovesByPlayer = 0;
  knockedDownByPlayer = 0;
  private lastCall = 4;
  private gunFired = false;

  constructor(private world: World, director: Director, readonly course: RaceCourse, readonly settings: RaceSettings, seed: string, acclimAlt: number) {
    const rng = new Rng('race:' + seed);
    const order = [...FIELD].sort(() => rng.next() - 0.5).slice(0, Math.max(1, Math.min(FIELD.length, settings.rivals)));
    const dir = Math.sign(course.finishS - course.startS) || 1;
    const len = world.route.length;
    order.forEach((f, i) => {
      const n = new Npc(`race-${i}`, f.name, f.name.endsWith('Sherpa') ? 'sherpa' : 'climber', 'Race',
        { suit: f.suit, pack: 0x222222, helmet: f.suit }, rng, acclimAlt + (f.name.endsWith('Sherpa') ? 600 : 0));
      // Two staggered rows either side of you, just behind the line.
      const row = Math.floor(i / 4), col = i % 4;
      n.s = Math.max(0.5, Math.min(len - 0.5, course.startS - dir * (0.6 + row * 1.6)));
      n.lateral = n.targetLateral = (col < 2 ? -1 : 1) * (1.6 + (col % 2) * 1.7) + (row ? 0.8 : 0);
      n.strength = f.strength;
      n.aggression = f.aggression;
      n.physiology.energy = rng.range(85, 98);
      n.o2Bottles = world.route.altitudeAt(Math.max(course.startS, course.finishS)) > 7000 ? 3 : 0;
      n.bt = racerTree(n, world, this);
      n.bt.blackboard.memory.pace = f.pace * rng.range(0.97, 1.03);
      n.bt.blackboard.memory.taunt = f.taunt;
      n.updatePosition(world);
      director.add(n);
      this.racers.push(n);
      this.records.set(n.id, { finishedAt: null, out: null });
    });
  }

  started() {
    return this.gunFired;
  }
  isFinished(n: Npc) {
    return this.records.get(n.id)?.finishedAt != null;
  }
  isOut(n: Npc) {
    return this.records.get(n.id)?.out != null;
  }

  /** Taunts before the start, from a couple of the rivals. */
  introduce() {
    const w = this.world;
    for (const n of this.racers.slice(0, 2)) w.radio(n.name, String(n.bt.blackboard.memory.taunt), 'info');
  }

  /** Real-time countdown; returns the call to show ('3', '2', '1', 'GO!') when it changes. */
  tickCountdown(dtReal: number): string | null {
    if (this.gunFired) return null;
    this.countdown -= dtReal;
    const call = Math.ceil(this.countdown);
    if (call !== this.lastCall) {
      this.lastCall = call;
      if (call <= 0) {
        this.gunFired = true;
        this.startAt = this.world.now;
        return 'GO!';
      }
      if (call <= 3) return String(call);
    }
    return null;
  }

  /** Check the line and casualties. Returns lines for the radio. */
  update(): { from: string; text: string }[] {
    const w = this.world, out: { from: string; text: string }[] = [];
    if (!this.gunFired) return out;
    for (const n of this.racers) {
      const r = this.records.get(n.id)!;
      if (r.finishedAt !== null || r.out !== null) continue;
      if (n.dead) {
        r.out = n.physiology.dead === 'fall' ? 'killed in a fall' : `died (${n.physiology.dead})`;
        continue;
      }
      if (n.incapacitated) {
        r.out = 'collapsed';
        out.push({ from: 'Race control', text: `${n.name} is down and out of the race.` });
        continue;
      }
      if (!n.fall && crossed(this.course, n.s)) {
        r.finishedAt = w.now;
        const place = this.finishers();
        out.push({ from: 'Race control', text: `${n.name} crosses the line ${ordinal(place)} in ${raceClock(w.now - this.startAt)}.` });
      }
    }
    return out;
  }

  private finishers() {
    let k = this.player.finishedAt !== null ? 1 : 0;
    for (const r of this.records.values()) if (r.finishedAt !== null) k++;
    return k;
  }

  /** The player crossed the line. Returns their place. */
  finishPlayer(now: number): number {
    if (this.player.finishedAt === null) this.player.finishedAt = now;
    return this.table(0).find((e) => e.isPlayer)!.place;
  }

  elapsed(now: number) {
    return this.gunFired ? now - this.startAt : 0;
  }

  table(playerS: number, playerDead = false): Standing[] {
    const field: Entrant[] = [
      { id: 'you', name: 'You', s: playerS, finishedAt: this.player.finishedAt, out: playerDead ? 'died' : this.player.out, isPlayer: true },
      ...this.racers.map((n) => ({ id: n.id, name: n.name, s: n.s, ...this.records.get(n.id)! })),
    ];
    return standings(this.course, field);
  }
}
