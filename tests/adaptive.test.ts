import { describe, it, expect, beforeEach } from 'vitest';

// AdaptiveQuality only touches localStorage; give node a stand-in.
const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
};
(globalThis as { location?: unknown }).location = { search: '' };
const { AdaptiveQuality, QUALITY_LADDER } = await import('../src/render/post');

const run = (q: InstanceType<typeof AdaptiveQuality>, dt: number, seconds: number) => {
  let changed = 0;
  for (let t = 0; t < seconds; t += dt) if (q.sample(dt)) changed++;
  return changed;
};

describe('adaptive quality', () => {
  beforeEach(() => store.clear());

  it('keeps full quality at 60 fps', () => {
    const q = new AdaptiveQuality(true);
    run(q, 1 / 60, 30);
    expect(q.level).toBe(0);
  });

  it('lowers resolution before it drops any effect, and remembers where it got to', () => {
    const q = new AdaptiveQuality(true);
    const seen: { scale: number; level: number }[] = [];
    for (let t = 0; t < 120; t += 1 / 20) if (q.sample(1 / 20)) seen.push({ scale: q.scale, level: q.level });
    expect(seen[0]).toEqual({ scale: 0.9, level: 0 });
    const firstAoDrop = seen.findIndex((s) => s.level === 1);
    expect(firstAoDrop).toBeGreaterThan(2);
    expect(q.step).toBe(QUALITY_LADDER.length - 1);
    expect(q.level).toBe(2);
    expect(new AdaptiveQuality(true).step).toBe(q.step);
  });

  it('steps back up after a long run of fast frames, more slowly if it keeps failing', () => {
    const q = new AdaptiveQuality(true);
    run(q, 1 / 20, 20);
    const low = q.step;
    expect(low).toBeGreaterThan(1);
    run(q, 1 / 60, 7);
    expect(q.step).toBe(low);
    run(q, 1 / 60, 5);
    expect(q.step).toBe(low - 1);
    // The step up did not hold: it comes back down and then waits twice as long.
    run(q, 1 / 20, 6);
    expect(q.step).toBe(low);
    run(q, 1 / 60, 14);
    expect(q.step).toBe(low);
    run(q, 1 / 60, 6);
    expect(q.step).toBe(low - 1);
  });

  it('ignores stalls and brief hitches', () => {
    const q = new AdaptiveQuality(true);
    run(q, 1 / 60, 8);
    for (let i = 0; i < 20; i++) q.sample(0.5);
    run(q, 1 / 60, 2); run(q, 1 / 20, 1.5); run(q, 1 / 60, 10);
    expect(q.level).toBe(0);
  });

  it('does nothing when the quality is forced', () => {
    const q = new AdaptiveQuality(false);
    run(q, 1 / 10, 60);
    expect(q.step).toBe(0);
    expect(q.scale).toBe(1);
  });
});
