import { describe, expect, it } from 'vitest';
import { validatePlan } from './planValidate';

const iso = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 30, h, m)).toISOString();

describe('validatePlan', () => {
  const tasks = { a: 60, b: 30, c: 30 };
  it('drops blocks in the past, overlapping busy time or each other, and trims to the task length', () => {
    const out = validatePlan(
      [
        { taskId: 'a', start: iso(11), end: iso(13) }, // 2h for a 60-min task → trimmed to 12:00
        { taskId: 'b', start: iso(9), end: iso(9, 30) }, // before now (10:00)
        { taskId: 'c', start: iso(14), end: iso(14, 30) }, // overlaps busy 14:00–15:00
        { taskId: 'b', start: iso(11, 30), end: iso(12) }, // overlaps the trimmed a (11:00–12:00)
        { taskId: 'x', start: iso(16), end: iso(16, 30) }, // unknown task
        { taskId: 'b', start: iso(16), end: iso(16, 30) },
      ],
      { now: iso(10), busy: [{ start: iso(14), end: iso(15) }], durations: tasks },
    );
    expect(out).toEqual([
      { taskId: 'a', start: iso(11), end: iso(12) },
      { taskId: 'b', start: iso(16), end: iso(16, 30) },
    ]);
  });
});

describe('validatePlan edge cases', () => {
  it('keeps the first block of a task proposed twice and rejects zero-length blocks', () => {
    const at = (h: number) => new Date(Date.UTC(2026, 10, 30, h)).toISOString();
    const out = validatePlan(
      [
        { taskId: 'a', start: at(12), end: at(12) },
        { taskId: 'a', start: at(13), end: at(14) },
        { taskId: 'a', start: at(15), end: at(16) },
      ],
      { now: at(10), busy: [], durations: { a: 30 } },
    );
    expect(out).toEqual([
      { taskId: 'a', start: at(13), end: new Date(Date.UTC(2026, 10, 30, 13, 30)).toISOString() },
    ]);
  });
});
