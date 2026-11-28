import { describe, expect, it, vi } from 'vitest';
import { NoneAi, SampleAi } from './ai';
import type { SampleLike } from '../claudeRuntime';

function fakeSample(json: (input: unknown) => unknown) {
  const fn = vi.fn() as unknown as SampleLike;
  (fn as unknown as { json: unknown }).json = vi.fn(async (input: unknown) => json(input));
  return fn;
}

describe('NoneAi', () => {
  it('is never available', () => {
    expect(new NoneAi().available).toBe(false);
  });
});

describe('SampleAi', () => {
  it('estimates a duration, clamped and rounded to 5 minutes', async () => {
    const ai = new SampleAi(fakeSample(() => ({ minutes: 47 })));
    expect(await ai.estimateDuration({ title: 'Write report', description: '' })).toBe(45);
    const big = new SampleAi(fakeSample(() => ({ minutes: 99999 })));
    expect(await big.estimateDuration({ title: 'x', description: '' })).toBe(480);
  });

  it('breaks a task into subtasks (strings only, at most 8)', async () => {
    const ai = new SampleAi(
      fakeSample(() => ({ subtasks: ['a', 'b', 3, '', ...Array(10).fill('z')] })),
    );
    const subs = await ai.breakIntoSubtasks({ title: 'Plan trip', description: '' });
    expect(subs.slice(0, 2)).toEqual(['a', 'b']);
    expect(subs.length).toBeLessThanOrEqual(8);
    expect(subs.every((s) => typeof s === 'string' && s.length > 0)).toBe(true);
  });

  it('parses a Quick Add fallback into a typed proposal', async () => {
    const ai = new SampleAi(
      fakeSample(() => ({
        title: 'Meet Ana',
        date: '2026-11-29',
        time: '17:00',
        priority: 2,
        labels: ['people'],
        durationMin: 30,
      })),
    );
    expect(await ai.quickAdd('meet ana tmrw at 5ish', '2026-11-28')).toEqual({
      title: 'Meet Ana',
      due: { date: '2026-11-29', time: '17:00' },
      priority: 2,
      labels: ['people'],
      durationMin: 30,
    });
  });

  it('drops invalid fields from model output', async () => {
    const ai = new SampleAi(
      fakeSample(() => ({ title: 42, date: 'tomorrow', time: '25:99', priority: 9 })),
    );
    expect(await ai.quickAdd('x', '2026-11-28')).toEqual({ title: 'x' });
  });

  it('proposes a day plan only with known task ids and valid times', async () => {
    const ai = new SampleAi(
      fakeSample(() => ({
        blocks: [
          { taskId: 't1', start: '09:00', end: '10:00' },
          { taskId: 'nope', start: '10:00', end: '11:00' },
          { taskId: 't2', start: '11:00', end: '10:00' },
        ],
        note: 'Focus first.',
      })),
    );
    const plan = await ai.planMyDay({
      date: '2026-11-30',
      tasks: [
        { id: 't1', title: 'A', durationMin: 60, priority: 1 },
        { id: 't2', title: 'B', durationMin: 30, priority: 4 },
      ],
      busy: [],
    });
    expect(plan).toEqual({
      blocks: [{ taskId: 't1', start: '09:00', end: '10:00' }],
      note: 'Focus first.',
    });
  });

  it('turns itself off when not granted and backs off when rate limited', async () => {
    const denied = new SampleAi(
      fakeSample(() => Promise.reject({ code: 'not_granted', message: 'no' })),
    );
    await expect(denied.estimateDuration({ title: 'x', description: '' })).rejects.toMatchObject({
      code: 'not_granted',
    });
    expect(denied.available).toBe(false);
    let now = 1000;
    const limited = new SampleAi(
      fakeSample(() => Promise.reject({ code: 'rate_limited', message: 'slow down' })),
      () => now,
    );
    await expect(limited.estimateDuration({ title: 'x', description: '' })).rejects.toMatchObject({
      code: 'rate_limited',
    });
    expect(limited.coolingDown).toBe(true);
    await expect(limited.estimateDuration({ title: 'x', description: '' })).rejects.toMatchObject({
      code: 'rate_limited',
    });
    now += 61_000;
    expect(limited.coolingDown).toBe(false);
  });
});
