import type { Expedition } from '../expedition';
import { ordinal, raceClock } from '../race';
import { esc } from './screens';

/** The race panel: course, clock, your place, and the runners either side of you. */
export function raceBoard(exp: Expedition): string {
  const race = exp.race!;
  const now = exp.clock.time;
  const c = race.course;
  const to = c.to === 'summit' ? 'Summit' : exp.ctx.layout.landmarks[c.to].name;
  if (!race.started()) {
    return `<div class="race-head"><b>RACE ${c.dir.toUpperCase()}</b><span>to ${esc(to)}</span></div>
      <div class="race-big">${Math.max(1, Math.ceil(race.countdown))}</div><div class="race-sub">${race.racers.length + 1} on the line</div>`;
  }
  const table = race.table(exp.player.s, exp.player.dead);
  const me = table.find((e) => e.isPlayer)!;
  const left = Math.abs(c.finishS - exp.player.s);
  // You, plus the two nearest places either side.
  const lo = Math.max(0, Math.min(me.place - 3, table.length - 5)), shown = table.slice(lo, lo + 5);
  const rows = shown.map((e) => {
    const gap = e.isPlayer ? '' : e.out ? esc(e.out) : e.finishedAt !== null ? 'finished'
      : `${e.progress > me.progress ? '+' : '−'}${Math.round(Math.abs(e.progress - me.progress) * Math.abs(c.finishS - c.startS))} m`;
    return `<div class="race-row${e.isPlayer ? ' me' : ''}${e.out ? ' out' : ''}"><span>${e.place}</span><span>${esc(e.name)}</span><span>${gap}</span></div>`;
  }).join('');
  return `<div class="race-head"><b>RACE ${c.dir.toUpperCase()}</b><span>to ${esc(to)}</span></div>
    <div class="race-big">${ordinal(me.place)}<small> / ${table.length}</small><span class="race-clock">${raceClock(race.elapsed(now))}</span></div>
    <div class="race-sub">${left > 1000 ? (left / 1000).toFixed(1) + ' km' : Math.round(left) + ' m'} to the line</div>${rows}`;
}
