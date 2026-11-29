import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  bands,
  columnPath,
  countScale,
  goalProgress,
  labelledTicks,
  niceStep,
  yOf,
} from './chartScale';

describe('niceStep', () => {
  it('rounds up to 1, 2 or 5 times a power of ten', () => {
    expect(niceStep(1)).toBe(1);
    expect(niceStep(1.25)).toBe(2);
    expect(niceStep(2)).toBe(2);
    expect(niceStep(2.1)).toBe(5);
    expect(niceStep(6)).toBe(10);
    expect(niceStep(7.5)).toBe(10);
    expect(niceStep(12)).toBe(20);
    expect(niceStep(30)).toBe(50);
    expect(niceStep(51)).toBe(100);
  });

  it('never goes below one, because counts are whole numbers', () => {
    expect(niceStep(0.3)).toBe(1);
    expect(niceStep(0)).toBe(1);
  });
});

describe('countScale', () => {
  it('reaches the goal when every value is below it', () => {
    expect(countScale([0, 3, 5, 2], 5)).toEqual({ max: 6, step: 2, ticks: [0, 2, 4, 6] });
    expect(countScale([3], 25)).toEqual({ max: 30, step: 10, ticks: [0, 10, 20, 30] });
  });

  it('reaches the largest value when it is above the goal', () => {
    expect(countScale([10, 30, 22, 4], 25)).toEqual({ max: 30, step: 10, ticks: [0, 10, 20, 30] });
    expect(countScale([7], 0).max).toBe(8);
  });

  it('ignores a goal that is turned off and still draws a 0..1 axis without data', () => {
    expect(countScale([0, 0, 0], 0)).toEqual({ max: 1, step: 1, ticks: [0, 1] });
    expect(countScale([], -3)).toEqual({ max: 1, step: 1, ticks: [0, 1] });
  });

  it('always covers the data and the goal with at most targetTicks + 1 ticks ending at max', () => {
    fc.assert(
      fc.property(
        fc.array(fc.nat(5000), { maxLength: 10 }),
        fc.nat(5000),
        fc.integer({ min: 2, max: 6 }),
        (values, goal, target) => {
          const s = countScale(values, goal, target);
          expect(s.max).toBeGreaterThanOrEqual(Math.max(1, goal, ...values));
          expect(s.ticks[0]).toBe(0);
          expect(s.ticks.at(-1)).toBe(s.max);
          expect(s.ticks.length).toBeLessThanOrEqual(target + 1);
          s.ticks.forEach((t, i) => expect(t).toBe(i * s.step));
        },
      ),
    );
  });
});

describe('yOf', () => {
  it('maps 0 to the baseline and max to the top', () => {
    expect(yOf(0, 6, 120)).toBe(120);
    expect(yOf(6, 6, 120)).toBe(0);
    expect(yOf(3, 6, 120)).toBe(60);
  });

  it('clamps values outside 0..max to the plot', () => {
    expect(yOf(9, 6, 120)).toBe(0);
    expect(yOf(-2, 6, 120)).toBe(120);
  });
});

describe('labelledTicks', () => {
  const small = { max: 6, step: 2, ticks: [0, 2, 4, 6] };
  const big = { max: 30, step: 10, ticks: [0, 10, 20, 30] };

  it('keeps every tick that is clear of the goal label', () => {
    expect(labelledTicks(small, 120, 5)).toEqual([0, 2, 4, 6]);
  });

  it('drops ticks that would collide with the goal label', () => {
    expect(labelledTicks(big, 120, 21)).toEqual([0, 10, 30]);
    expect(labelledTicks(small, 120, 4)).toEqual([0, 2, 6]);
  });

  it('keeps every tick when the goal is off', () => {
    expect(labelledTicks(big, 120, 0)).toEqual([0, 10, 20, 30]);
  });
});

describe('bands', () => {
  it('centres capped columns in equal bands', () => {
    const seven = bands(7, 280);
    expect(seven).toHaveLength(7);
    expect(seven[0]).toEqual({ x: 8, width: 24, center: 20 });
    expect(seven[6]).toEqual({ x: 248, width: 24, center: 260 });
    expect(bands(4, 280)[1]).toEqual({ x: 93, width: 24, center: 105 });
  });

  it('narrows columns to 60% of a small band', () => {
    expect(bands(7, 140)[0]).toEqual({ x: 4, width: 12, center: 10 });
  });

  it('keeps every column inside the width', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 31 }), fc.integer({ min: 40, max: 2000 }), (n, w) => {
        for (const b of bands(n, w)) {
          expect(b.width).toBeLessThanOrEqual(24);
          expect(b.x).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width).toBeLessThanOrEqual(w + 1e-9);
        }
      }),
    );
  });

  it('returns nothing for no columns', () => {
    expect(bands(0, 300)).toEqual([]);
  });
});

describe('columnPath', () => {
  it('rounds the top corners and keeps the base square', () => {
    expect(columnPath(10, 20, 50, 100)).toBe('M10 100V54a4 4 0 0 1 4-4H26a4 4 0 0 1 4 4V100Z');
  });

  it('shrinks the radius for short columns', () => {
    expect(columnPath(10, 20, 98, 100)).toBe('M10 100V100a2 2 0 0 1 2-2H28a2 2 0 0 1 2 2V100Z');
  });

  it('draws nothing for a zero-height column', () => {
    expect(columnPath(10, 20, 100, 100)).toBe('');
  });
});

describe('goalProgress', () => {
  it('is the share of the goal, clamped to 0..1', () => {
    expect(goalProgress(3, 5)).toBe(0.6);
    expect(goalProgress(7, 5)).toBe(1);
    expect(goalProgress(0, 5)).toBe(0);
    expect(goalProgress(-1, 5)).toBe(0);
  });

  it('is zero when the goal is off', () => {
    expect(goalProgress(3, 0)).toBe(0);
  });
});
