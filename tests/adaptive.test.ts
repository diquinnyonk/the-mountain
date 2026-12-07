import { describe, it, expect, beforeEach } from 'vitest';

// AdaptiveQuality only touches localStorage; give node a stand-in.
const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
};
(globalThis as { location?: unknown }).location = { search: '' };
const { AdaptiveQuality } = await import('../src/render/post');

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

  it('steps down one level at a time when frames stay slow, and remembers it', () => {
    const q = new AdaptiveQuality(true);
    run(q, 1 / 20, 14);
    expect(q.level).toBe(1);
    run(q, 1 / 20, 14);
    expect(q.level).toBe(2);
    expect(new AdaptiveQuality(true).level).toBe(2);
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
    expect(q.level).toBe(0);
  });
});
