import { describe, expect, it } from 'vitest';
import {
  expand,
  intersect,
  merge,
  overlaps,
  subtract,
  totalLength,
  type Interval,
} from './intervals';

const iv = (start: number, end: number): Interval => ({ start, end });

describe('interval maths (minutes)', () => {
  it('merges overlapping and touching intervals', () => {
    expect(merge([iv(5, 10), iv(0, 3), iv(3, 4), iv(8, 12)])).toEqual([iv(0, 4), iv(5, 12)]);
    expect(merge([])).toEqual([]);
  });

  it('subtracts a set of intervals', () => {
    expect(subtract([iv(0, 100)], [iv(10, 20), iv(50, 60)])).toEqual([
      iv(0, 10),
      iv(20, 50),
      iv(60, 100),
    ]);
    expect(subtract([iv(0, 10)], [iv(-5, 20)])).toEqual([]);
    expect(subtract([iv(0, 10)], [])).toEqual([iv(0, 10)]);
    expect(subtract([iv(0, 10), iv(20, 30)], [iv(5, 25)])).toEqual([iv(0, 5), iv(25, 30)]);
  });

  it('intersects two sets', () => {
    expect(intersect([iv(0, 10), iv(20, 30)], [iv(5, 25)])).toEqual([iv(5, 10), iv(20, 25)]);
  });

  it('expands by a buffer and detects overlaps', () => {
    expect(expand(iv(10, 20), 5)).toEqual(iv(5, 25));
    expect(overlaps(iv(0, 10), iv(10, 20))).toBe(false);
    expect(overlaps(iv(0, 11), iv(10, 20))).toBe(true);
  });

  it('sums lengths', () => {
    expect(totalLength([iv(0, 10), iv(20, 25)])).toBe(15);
  });
});
