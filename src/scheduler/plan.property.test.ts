/**
 * Property tests for the scheduler (spec §3). Fixed seed so runs are reproducible.
 * SEED = 20261128, numRuns = 120.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { plan, dayWindows, toMin, resolveTimeMap } from './plan';
import type { BusyInterval, PlanInput } from './types';
import { createProject, createTask, defaultSettings } from '../domain/factory';
import type { Block, Task } from '../domain/models';
import { addDays, instantToZoned, parseHHMM, zonedToInstant } from '../domain/time';
import { subtract } from './intervals';

const SEED = 20261128;
const RUNS = 120;
fc.configureGlobal({ seed: SEED, numRuns: RUNS });

const TZ = 'America/New_York';
const settings = defaultSettings().scheduler;
const projects = {
  work: createProject({ id: 'work', name: 'Work', timeMapId: 'work', isInbox: true }),
  personal: createProject({ id: 'personal', name: 'Personal', timeMapId: 'personal' }),
};
// Mondays on both sides of the 2026-11-01 DST change and a normal week.
const BASE_DATES = ['2026-10-26', '2026-11-02', '2026-11-30'];

const taskArb = (i: number, base: string) =>
  fc
    .record({
      duration: fc.constantFrom(15, 30, 45, 60, 90, 120, 151, 154, 240, 300),
      dueOffset: fc.option(fc.integer({ min: -3, max: 8 }), { nil: null }),
      deadlineOffset: fc.option(fc.integer({ min: 0, max: 10 }), { nil: null }),
      priority: fc.constantFrom(1, 2, 3, 4) as fc.Arbitrary<1 | 2 | 3 | 4>,
      personal: fc.boolean(),
      pinnedHour: fc.option(fc.integer({ min: 7, max: 20 }), { nil: null, freq: 6 }),
      created: fc.integer({ min: 1, max: 28 }),
    })
    .map((r): Task => {
      const due =
        r.dueOffset === null
          ? null
          : {
              date: addDays(base, r.dueOffset),
              ...(r.pinnedHour !== null
                ? { time: `${String(r.pinnedHour).padStart(2, '0')}:00` }
                : {}),
            };
      return createTask(
        {
          id: `t${i}`,
          title: `task ${i}`,
          projectId: r.personal ? 'personal' : 'work',
          durationMin: r.duration,
          due,
          deadline: r.deadlineOffset === null ? null : addDays(base, r.deadlineOffset),
          priority: r.priority,
          createdAt: `2026-10-${String(r.created).padStart(2, '0')}T12:00:00.000Z`,
        },
        '2026-10-01T00:00:00.000Z',
      );
    });

const busyArb = (base: string) =>
  fc
    .record({
      day: fc.integer({ min: 0, max: 9 }),
      startMin: fc.integer({ min: 6 * 12, max: 21 * 12 }).map((x) => x * 5),
      len: fc.constantFrom(15, 30, 45, 60, 90, 120, 180),
    })
    .map((r): BusyInterval => {
      const start = zonedToInstant(addDays(base, r.day), r.startMin, TZ);
      return {
        start: start.toISOString(),
        end: new Date(start.getTime() + r.len * 60000).toISOString(),
      };
    });

const inputArb = fc
  .record({
    base: fc.constantFrom(...BASE_DATES),
    nowMin: fc.integer({ min: 6 * 12, max: 20 * 12 }).map((x) => x * 5 + 2),
    n: fc.integer({ min: 0, max: 12 }),
  })
  .chain(({ base, nowMin, n }) =>
    fc
      .record({
        tasks: fc.tuple(...Array.from({ length: n }, (_, i) => taskArb(i, base))),
        busy: fc.array(busyArb(base), { maxLength: 10 }),
      })
      .map(({ tasks, busy }): PlanInput => ({
        tasks,
        busy,
        projects,
        labels: {},
        existingBlocks: [],
        habits: [],
        settings,
        now: zonedToInstant(base, nowMin, TZ).toISOString(),
      })),
  );

const isAuto = (b: Block) => !b.pinned && !b.locked && b.source === 'auto' && !b.habitId;
const iv = (b: Block) => ({ start: toMin(b.start), end: toMin(b.end) });

describe('scheduler properties (seed 20261128)', () => {
  it('generates non-trivial inputs (sanity check on the generator)', () => {
    const samples = fc.sample(inputArb, { numRuns: RUNS, seed: SEED });
    const placed = samples.map((i) => plan(i).blocks.filter(isAuto).length);
    const withBlocks = placed.filter((n) => n > 0).length;
    expect(withBlocks).toBeGreaterThan(RUNS / 2);
    expect(Math.max(...placed)).toBeGreaterThanOrEqual(8);
  });

  it('never overlaps busy time or other blocks, buffers included', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const { blocks } = plan(input);
        const buf = settings.bufferMin;
        const autos = blocks.filter(isAuto);
        for (const a of autos) {
          const A = iv(a);
          for (const b of input.busy) {
            const B = { start: toMin(b.start) - buf, end: toMin(b.end) + buf };
            expect(A.start < B.end && B.start < A.end).toBe(false);
          }
          for (const o of blocks) {
            if (o.id === a.id) continue;
            const O = iv(o);
            expect(A.start < O.end + buf && O.start - buf < A.end).toBe(false);
          }
        }
      }),
    );
  });

  it('places every flexible block inside its allowed window, outside lunch, never in the past', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const { blocks } = plan(input);
        const nowMin = toMin(input.now);
        for (const b of blocks.filter(isAuto)) {
          const task = input.tasks.find((t) => t.id === b.taskId)!;
          const map = resolveTimeMap(task, input);
          const date = instantToZoned(b.start, TZ).date;
          const lunch = settings.lunch!;
          const allowed = subtract(dayWindows(date, map, TZ), [
            {
              start: toMin(zonedToInstant(date, parseHHMM(lunch.start), TZ)),
              end: toMin(zonedToInstant(date, parseHHMM(lunch.end), TZ)),
            },
          ]);
          const B = iv(b);
          expect(allowed.some((w) => w.start <= B.start && B.end <= w.end)).toBe(true);
          expect(B.start).toBeGreaterThanOrEqual(nowMin);
        }
      }),
    );
  });

  it('holds the daily cap for automatically placed work', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const { blocks } = plan(input);
        const perDay = new Map<string, { total: number; auto: number }>();
        for (const b of blocks) {
          if (b.habitId) continue;
          const d = instantToZoned(b.start, TZ).date;
          const e = perDay.get(d) ?? { total: 0, auto: 0 };
          const len = toMin(b.end) - toMin(b.start);
          e.total += len;
          if (isAuto(b)) e.auto += len;
          perDay.set(d, e);
        }
        for (const e of perDay.values()) {
          if (e.auto > 0) expect(e.total).toBeLessThanOrEqual(settings.maxTaskMinutesPerDay);
        }
      }),
    );
  });

  it('keeps pinned blocks at their due time and leaves locked blocks unchanged', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const first = plan(input);
        // Lock the first flexible block, then re-plan with a new meeting on top of everything.
        const lockTarget = first.blocks.find(isAuto);
        const existing = first.blocks.map((b) =>
          b.id === lockTarget?.id ? { ...b, locked: true } : b,
        );
        const second = plan({ ...input, existingBlocks: existing });
        for (const b of second.blocks.filter((x) => x.pinned)) {
          const t = input.tasks.find((x) => x.id === b.taskId)!;
          expect(b.start).toBe(
            zonedToInstant(t.due!.date, parseHHMM(t.due!.time!), TZ).toISOString(),
          );
        }
        if (lockTarget) {
          const after = second.blocks.find((b) => b.id === lockTarget.id);
          expect(after).toEqual({ ...lockTarget, locked: true });
        }
      }),
    );
  });

  it('is deterministic', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        expect(plan(input)).toEqual(plan(input));
      }),
    );
  });

  it('is stable: with no conflicting change, existing blocks do not move', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const first = plan(input);
        const second = plan({ ...input, existingBlocks: first.blocks });
        expect(second.blocks).toEqual(first.blocks);
        expect(second.diff).toEqual({ create: [], move: [], delete: [] });
      }),
    );
  });

  it('keeps the invariants when re-planning after time passes (habits and defence on)', () => {
    const habitArb = fc.record({
      id: fc.constantFrom('h1', 'h2'),
      ideal: fc.integer({ min: 7 * 12, max: 19 * 12 }).map((x) => x * 5),
      dur: fc.constantFrom(20, 30, 45),
    });
    const advancedArb = fc.tuple(
      inputArb,
      fc.array(habitArb, { maxLength: 2 }),
      fc.integer({ min: 0, max: 720 }),
    );
    fc.assert(
      fc.property(advancedArb, ([base, hs, advance]) => {
        const s2 = { ...settings, habitsEnabled: true, freeBusyDefence: true };
        const habits = [...new Map(hs.map((h) => [h.id, h])).values()].map((h) => ({
          id: h.id,
          title: h.id,
          days: [0, 1, 2, 3, 4, 5, 6] as (0 | 1 | 2 | 3 | 4 | 5 | 6)[],
          idealTime: `${String(Math.floor(h.ideal / 60)).padStart(2, '0')}:${String(h.ideal % 60).padStart(2, '0')}`,
          windowStart: '06:00',
          windowEnd: '22:00',
          durationMin: h.dur,
          minDurationMin: 15,
          enabled: true,
          skipped: [],
          deleted: [],
          timeMapId: null,
        }));
        const input: PlanInput = { ...base, settings: s2, habits };
        const first = plan(input);
        const now2 = new Date(Date.parse(String(input.now)) + advance * 60000).toISOString();
        const second = plan({ ...input, existingBlocks: first.blocks, now: now2 });
        const nowMin = toMin(now2);
        const buf = s2.bufferMin;
        const live = second.blocks.filter((b) => toMin(b.end) > nowMin);
        for (const a of live.filter((b) => isAuto(b) || b.habitId)) {
          const A = iv(a);
          if (A.start >= nowMin) {
            for (const b of input.busy) {
              const B = {
                start: toMin(b.start) - buf,
                end: Math.ceil(Date.parse(b.end) / 60000) + buf,
              };
              expect(A.start < B.end && B.start < A.end).toBe(false);
            }
          }
          for (const o of live) {
            if (o.id === a.id || (A.start < nowMin && toMin(o.start) < nowMin)) continue;
            const O = iv(o);
            expect(A.start < O.end + buf && O.start - buf < A.end).toBe(false);
          }
        }
        // Daily cap, counting elapsed task blocks too.
        const perDay = new Map<string, { total: number; auto: number }>();
        for (const b of second.blocks) {
          if (b.habitId) continue;
          const d = instantToZoned(b.start, TZ).date;
          const e = perDay.get(d) ?? { total: 0, auto: 0 };
          const len = toMin(b.end) - toMin(b.start);
          e.total += len;
          if (isAuto(b) && toMin(b.start) >= nowMin) e.auto += len;
          perDay.set(d, e);
        }
        for (const e of perDay.values())
          if (e.auto > 0) expect(e.total).toBeLessThanOrEqual(s2.maxTaskMinutesPerDay);
        // Nothing new in the past.
        const before = new Map(first.blocks.map((b) => [b.id, b]));
        for (const b of second.blocks) {
          const p = before.get(b.id);
          if (!p || p.start !== b.start) expect(toMin(b.start)).toBeGreaterThanOrEqual(nowMin);
        }
      }),
    );
  });
});
