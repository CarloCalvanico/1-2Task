import { describe, expect, it } from 'vitest';
import { plan } from './plan';
import type { BusyInterval, PlanInput } from './types';
import { createProject, createTask, defaultSettings } from '../domain/factory';
import type { Block, Habit, Project, SchedulerSettings, Task } from '../domain/models';
import { zonedToInstant, parseHHMM, instantToZoned } from '../domain/time';

const TZ = 'America/New_York';
const L = (date: string, hhmm: string) => zonedToInstant(date, parseHHMM(hhmm), TZ).toISOString();
const local = (iso: string) => {
  const z = instantToZoned(iso, TZ);
  return `${z.date} ${String(Math.floor(z.minutes / 60)).padStart(2, '0')}:${String(z.minutes % 60).padStart(2, '0')}`;
};

const work = createProject({ id: 'work', name: 'Work', timeMapId: 'work', isInbox: true });
const personal = createProject({ id: 'personal', name: 'Personal', timeMapId: 'personal' });
const projects: Record<string, Project> = { work, personal };

let seq = 0;
function task(fields: Partial<Task> & { title: string }): Task {
  seq += 1;
  return createTask(
    {
      projectId: 'work',
      id: fields.id ?? `t${seq}`,
      createdAt: fields.createdAt ?? `2026-11-0${(seq % 9) + 1}T00:00:00.000Z`,
      ...fields,
    },
    '2026-11-01T00:00:00.000Z',
  );
}

function input(over: Partial<PlanInput> & { tasks: Task[] }): PlanInput {
  return {
    projects,
    labels: {},
    busy: [],
    existingBlocks: [],
    habits: [],
    settings: defaultSettings().scheduler,
    now: L('2026-11-30', '08:00'), // Monday 08:00
    ...over,
  };
}

const busy = (date: string, from: string, to: string): BusyInterval => ({
  start: L(date, from),
  end: L(date, to),
});
const blocksOf = (r: { blocks: Block[] }, taskId: string) =>
  r.blocks.filter((b) => b.taskId === taskId).sort((a, b) => a.start.localeCompare(b.start));
const MON = '2026-11-30';
const TUE = '2026-12-01';

describe('plan: basic placement', () => {
  it('places a task due today at the first free work slot', () => {
    const t = task({ title: 'a', due: { date: MON } });
    const r = plan(input({ tasks: [t] }));
    expect(blocksOf(r, t.id).map((b) => [local(b.start), local(b.end)])).toEqual([
      [`${MON} 09:00`, `${MON} 09:30`],
    ]);
    expect(r.unfit).toEqual([]);
  });

  it('keeps a 10-minute buffer around meetings and between blocks', () => {
    const a = task({ title: 'a', due: { date: MON } });
    const b = task({ title: 'b', due: { date: MON } });
    const r = plan(input({ tasks: [a, b], busy: [busy(MON, '09:00', '10:00')] }));
    expect(local(blocksOf(r, a.id)[0]!.start)).toBe(`${MON} 10:10`);
    expect(local(blocksOf(r, b.id)[0]!.start)).toBe(`${MON} 10:50`);
  });

  it('keeps lunch free', () => {
    const t = task({ title: 'a', due: { date: MON } });
    const r = plan(input({ tasks: [t], busy: [busy(MON, '09:00', '12:00')] }));
    expect(local(blocksOf(r, t.id)[0]!.start)).toBe(`${MON} 13:30`);
  });

  it('never places a block in the past and snaps to 5 minutes', () => {
    const t = task({ title: 'a', due: { date: MON } });
    const r = plan(input({ tasks: [t], now: L(MON, '10:07') }));
    expect(local(blocksOf(r, t.id)[0]!.start)).toBe(`${MON} 10:10`);
  });

  it('uses the task duration and the default when missing', () => {
    const t = task({ title: 'a', due: { date: MON }, durationMin: 45 });
    const r = plan(input({ tasks: [t] }));
    expect(local(blocksOf(r, t.id)[0]!.end)).toBe(`${MON} 09:45`);
  });

  it('places a task due later on its due date, not before', () => {
    const t = task({ title: 'a', due: { date: '2026-12-02' } });
    const r = plan(input({ tasks: [t] }));
    expect(local(blocksOf(r, t.id)[0]!.start)).toBe('2026-12-02 09:00');
  });

  it("uses the project's time map (Personal: weekday evenings, weekends)", () => {
    const a = task({ title: 'a', due: { date: MON }, projectId: 'personal' });
    const b = task({ title: 'b', due: { date: '2026-12-05' }, projectId: 'personal' });
    const r = plan(input({ tasks: [a, b] }));
    expect(local(blocksOf(r, a.id)[0]!.start)).toBe(`${MON} 18:00`);
    expect(local(blocksOf(r, b.id)[0]!.start)).toBe('2026-12-05 10:00');
  });

  it('only schedules open tasks that opted in and have a date, deadline or duration', () => {
    const off = task({ title: 'off', due: { date: MON }, autoSchedule: false });
    const someday = task({ title: 'someday' });
    const sized = task({ title: 'sized', durationMin: 30 });
    const done = task({ title: 'done', due: { date: MON }, completed: true });
    const r = plan(input({ tasks: [off, someday, sized, done] }));
    expect(blocksOf(r, off.id)).toEqual([]);
    expect(blocksOf(r, someday.id)).toEqual([]);
    expect(blocksOf(r, done.id)).toEqual([]);
    expect(blocksOf(r, sized.id)).toHaveLength(1);
  });

  it('skips parents that have open subtasks unless they have their own duration', () => {
    const parent = task({ title: 'parent', due: { date: MON } });
    const child = task({ title: 'child', due: { date: MON }, parentId: parent.id });
    const r = plan(input({ tasks: [parent, child] }));
    expect(blocksOf(r, parent.id)).toEqual([]);
    expect(blocksOf(r, child.id)).toHaveLength(1);
  });
});

describe('plan: chunking, cap and ordering', () => {
  it('splits long tasks into 30–120 minute chunks', () => {
    const t = task({ title: 'long', due: { date: MON }, durationMin: 300 });
    const r = plan(input({ tasks: [t] }));
    const chunks = blocksOf(r, t.id);
    const mins = chunks.map((b) => (Date.parse(b.end) - Date.parse(b.start)) / 60000);
    expect(mins.reduce((s, m) => s + m, 0)).toBe(300);
    for (const m of mins) {
      expect(m).toBeGreaterThanOrEqual(30);
      expect(m).toBeLessThanOrEqual(120);
    }
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('enforces the 5-hour daily cap and flags tasks pushed past their due date', () => {
    const tasks = Array.from({ length: 6 }, (_, i) =>
      task({
        title: `t${i}`,
        due: { date: MON },
        durationMin: 60,
        createdAt: `2026-11-0${i + 1}T00:00:00.000Z`,
      }),
    );
    const r = plan(input({ tasks }));
    const monday = r.blocks.filter(
      (b) => b.start.startsWith('2026-11-30') || local(b.start).startsWith(MON),
    );
    expect(monday).toHaveLength(5);
    const last = tasks[5]!;
    expect(local(blocksOf(r, last.id)[0]!.start)).toBe(`${TUE} 09:00`);
    expect(r.late).toEqual([{ taskId: last.id, dueDate: MON, placedDate: TUE }]);
  });

  it('orders by overdue, then nearest deadline, then priority, then oldest', () => {
    const oldest = task({
      title: 'oldest',
      due: { date: MON },
      durationMin: 60,
      createdAt: '2026-10-01T00:00:00.000Z',
    });
    const p1 = task({
      title: 'p1',
      due: { date: MON },
      durationMin: 60,
      priority: 1,
      createdAt: '2026-11-20T00:00:00.000Z',
    });
    const deadline = task({
      title: 'deadline',
      deadline: '2026-12-02',
      durationMin: 60,
      createdAt: '2026-11-21T00:00:00.000Z',
    });
    const overdue = task({
      title: 'overdue',
      due: { date: '2026-11-27' },
      durationMin: 60,
      createdAt: '2026-11-22T00:00:00.000Z',
    });
    const r = plan(input({ tasks: [oldest, p1, deadline, overdue] }));
    const order = [overdue, deadline, p1, oldest].map((t) => local(blocksOf(r, t.id)[0]!.start));
    expect(order).toEqual([`${MON} 09:00`, `${MON} 10:10`, `${MON} 11:20`, `${MON} 13:30`]);
  });

  it('marks tasks whose deadline cannot be met as at risk', () => {
    const t = task({ title: 'big', due: { date: MON }, deadline: MON, durationMin: 600 });
    const r = plan(input({ tasks: [t] }));
    expect(r.atRisk.map((a) => a.taskId)).toEqual([t.id]);
    expect(blocksOf(r, t.id).length).toBeGreaterThan(0);
  });

  it('reports tasks that cannot fit at all, with a reason', () => {
    const settings: SchedulerSettings = {
      ...defaultSettings().scheduler,
      customTimeMapsEnabled: true,
      timeMaps: [
        ...defaultSettings().scheduler.timeMaps,
        { id: 'deep', name: 'Deep', windows: [{ days: [1], start: '09:00', end: '10:00' }] },
        { id: 'none', name: 'None', windows: [] },
      ],
    };
    const deepProject = createProject({ id: 'deep', name: 'Deep', timeMapId: 'deep' });
    const noneProject = createProject({ id: 'none', name: 'None', timeMapId: 'none' });
    const tooLong = task({
      title: 'too long',
      due: { date: MON },
      durationMin: 90,
      projectId: 'deep',
    });
    const noWindow = task({ title: 'no window', due: { date: MON }, projectId: 'none' });
    const r = plan(
      input({
        tasks: [tooLong, noWindow],
        settings,
        projects: { ...projects, deep: deepProject, none: noneProject },
      }),
    );
    expect(r.unfit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskId: tooLong.id, reason: 'too-long' }),
        expect.objectContaining({ taskId: noWindow.id, reason: 'no-window' }),
      ]),
    );
  });
});

describe('plan: pinned, locked, past and completed blocks', () => {
  it('pins a task with a due time to that exact time even over a meeting', () => {
    const t = task({ title: 'call', due: { date: MON, time: '10:00' } });
    const r = plan(input({ tasks: [t], busy: [busy(MON, '09:30', '11:00')] }));
    const [b] = blocksOf(r, t.id);
    expect(local(b!.start)).toBe(`${MON} 10:00`);
    expect(b!.pinned).toBe(true);
  });

  it('keeps locked blocks where they are and schedules around them', () => {
    const x = task({ title: 'x', due: { date: MON }, durationMin: 60 });
    const y = task({ title: 'y', due: { date: MON }, durationMin: 480 });
    const locked: Block = {
      id: 'L1',
      taskId: x.id,
      start: L(MON, '09:00'),
      end: L(MON, '10:00'),
      pinned: false,
      locked: true,
      source: 'manual',
    };
    const r = plan(input({ tasks: [x, y], existingBlocks: [locked] }));
    expect(blocksOf(r, x.id)).toEqual([locked]);
    expect(local(blocksOf(r, y.id)[0]!.start)).toBe(`${MON} 10:10`);
  });

  it('keeps past blocks and re-places a missed task, counting the miss', () => {
    const t = task({ title: 'missed', due: { date: MON } });
    const past: Block = {
      id: 'P1',
      taskId: t.id,
      start: L(MON, '09:00'),
      end: L(MON, '09:30'),
      pinned: false,
      locked: false,
      source: 'auto',
    };
    const r = plan(input({ tasks: [t], existingBlocks: [past], now: L(MON, '11:00') }));
    const bs = blocksOf(r, t.id);
    expect(bs[0]).toEqual(past);
    expect(local(bs[1]!.start)).toBe(`${MON} 11:00`);
    expect(bs[1]!.missedCount).toBe(1);
  });

  it("keeps a completed task's blocks as FREE history that no longer occupies time", () => {
    const done = task({
      title: 'done',
      due: { date: MON },
      completed: true,
      completedAt: L(MON, '07:00'),
    });
    const other = task({ title: 'other', due: { date: MON } });
    const b: Block = {
      id: 'D1',
      taskId: done.id,
      start: L(MON, '09:00'),
      end: L(MON, '09:30'),
      pinned: false,
      locked: false,
      source: 'auto',
      busy: true,
    };
    const r = plan(input({ tasks: [done, other], existingBlocks: [b] }));
    expect(blocksOf(r, done.id)).toEqual([{ ...b, busy: false }]);
    expect(local(blocksOf(r, other.id)[0]!.start)).toBe(`${MON} 09:00`);
  });

  it('removes blocks of deleted tasks', () => {
    const orphan: Block = {
      id: 'O1',
      taskId: 'gone',
      start: L(MON, '09:00'),
      end: L(MON, '09:30'),
      pinned: false,
      locked: false,
      source: 'auto',
    };
    const r = plan(input({ tasks: [], existingBlocks: [orphan] }));
    expect(r.blocks).toEqual([]);
    expect(r.diff.delete).toEqual([orphan]);
  });

  it('keeps external blocks of imported todo: events untouched', () => {
    const t = task({ title: 'imported', sourceEventId: 'evt1', due: { date: MON, time: '15:00' } });
    const ext: Block = {
      id: 'E1',
      taskId: t.id,
      start: L(MON, '15:00'),
      end: L(MON, '16:00'),
      pinned: true,
      locked: false,
      source: 'external',
    };
    const r = plan(input({ tasks: [t], existingBlocks: [ext] }));
    expect(blocksOf(r, t.id)).toEqual([ext]);
  });
});

describe('plan: stability and push-out', () => {
  it('is stable: re-planning its own output changes nothing', () => {
    const tasks = [
      task({ title: 'a', due: { date: MON } }),
      task({ title: 'b', due: { date: MON }, durationMin: 200 }),
      task({ title: 'c', deadline: '2026-12-03' }),
    ];
    const first = plan(input({ tasks }));
    const second = plan(input({ tasks, existingBlocks: first.blocks }));
    expect(second.blocks).toEqual(first.blocks);
    expect(second.diff).toEqual({ create: [], move: [], delete: [] });
  });

  it('moves only the block a new meeting conflicts with, keeping its id', () => {
    const a = task({ title: 'a', due: { date: MON }, createdAt: '2026-11-01T00:00:00.000Z' });
    const b = task({ title: 'b', due: { date: MON }, createdAt: '2026-11-02T00:00:00.000Z' });
    const first = plan(input({ tasks: [a, b] }));
    const aBlock = blocksOf(first, a.id)[0]!;
    const bBlock = blocksOf(first, b.id)[0]!;
    expect(local(aBlock.start)).toBe(`${MON} 09:00`);
    expect(local(bBlock.start)).toBe(`${MON} 09:40`);
    const second = plan(
      input({ tasks: [a, b], existingBlocks: first.blocks, busy: [busy(MON, '08:30', '09:20')] }),
    );
    expect(blocksOf(second, b.id)[0]).toEqual(bBlock);
    const moved = blocksOf(second, a.id)[0]!;
    expect(moved.id).toBe(aBlock.id);
    expect(local(moved.start)).toBe(`${MON} 10:20`);
    expect(second.diff.move.map((m) => m.after.id)).toEqual([aBlock.id]);
    expect(second.diff.create).toEqual([]);
  });

  it('lets higher-priority work push lower-priority blocks out of its due day', () => {
    const low = Array.from({ length: 5 }, (_, i) =>
      task({
        title: `low${i}`,
        due: { date: MON },
        durationMin: 60,
        priority: 4,
        createdAt: `2026-11-0${i + 1}T00:00:00.000Z`,
      }),
    );
    const first = plan(input({ tasks: low }));
    const urgent = task({
      title: 'urgent',
      due: { date: MON },
      durationMin: 60,
      priority: 1,
      createdAt: '2026-11-25T00:00:00.000Z',
    });
    const second = plan(input({ tasks: [...low, urgent], existingBlocks: first.blocks }));
    expect(local(blocksOf(second, urgent.id)[0]!.start).startsWith(MON)).toBe(true);
    const bumped = low.filter((t) => local(blocksOf(second, t.id)[0]!.start).startsWith(TUE));
    expect(bumped).toHaveLength(1);
    expect(bumped[0]!.id).toBe(low[4]!.id); // the lowest-ranked (newest) P4 task
  });

  it('gives the same output for the same input', () => {
    const tasks = [
      task({ title: 'a', due: { date: MON }, durationMin: 150 }),
      task({ title: 'b', deadline: TUE, priority: 2 }),
    ];
    expect(plan(input({ tasks }))).toEqual(plan(input({ tasks })));
  });
});

describe('plan: time zones', () => {
  it('uses local wall-clock time across the DST change', () => {
    const t = task({ title: 'a', due: { date: '2026-03-09' } });
    const r = plan(input({ tasks: [t], now: L('2026-03-09', '08:00') }));
    expect(blocksOf(r, t.id)[0]!.start).toBe('2026-03-09T13:00:00.000Z');
  });
});

describe('plan: free→busy defence', () => {
  const settings = { ...defaultSettings().scheduler, freeBusyDefence: true };
  it('writes blocks far from the deadline as FREE', () => {
    const t = task({ title: 'a', deadline: '2026-12-04' });
    const r = plan(input({ tasks: [t], settings }));
    expect(blocksOf(r, t.id)[0]!.busy).toBe(false);
  });
  it('flips blocks within N work hours of the deadline to BUSY', () => {
    const t = task({ title: 'a', deadline: MON });
    const r = plan(input({ tasks: [t], settings }));
    expect(blocksOf(r, t.id)[0]!.busy).toBe(true);
  });
  it('marks every block BUSY when the defence is off', () => {
    const t = task({ title: 'a', deadline: '2026-12-04' });
    expect(blocksOf(plan(input({ tasks: [t] })), t.id)[0]!.busy).toBe(true);
  });
});

describe('plan: flexible habits', () => {
  const settings = { ...defaultSettings().scheduler, habitsEnabled: true };
  const habit: Habit = {
    id: 'run',
    title: 'Run',
    days: [1, 2, 3, 4, 5],
    idealTime: '08:00',
    windowStart: '07:00',
    windowEnd: '09:00',
    durationMin: 30,
    minDurationMin: 20,
    enabled: true,
    skipped: [],
    deleted: [],
    timeMapId: null,
  };
  const now = L(MON, '06:00');
  const habitBlocks = (r: { blocks: Block[] }, date: string) =>
    r.blocks.filter((b) => b.habitId === 'run' && b.habitDate === date);

  it('places a habit at its ideal time', () => {
    const r = plan(input({ tasks: [], habits: [habit], settings, now }));
    const [b] = habitBlocks(r, MON);
    expect([local(b!.start), local(b!.end)]).toEqual([`${MON} 08:00`, `${MON} 08:30`]);
    expect(b!.taskId).toBe('habit:run');
  });

  it('shrinks toward the minimum duration when the window is crowded', () => {
    const r = plan(
      input({ tasks: [], habits: [habit], settings, now, busy: [busy(MON, '07:30', '08:40')] }),
    );
    const [b] = habitBlocks(r, MON);
    expect([local(b!.start), local(b!.end)]).toEqual([`${MON} 07:00`, `${MON} 07:20`]);
  });

  it('does not place skipped instances, and re-places deleted ones elsewhere', () => {
    const r = plan(
      input({ tasks: [], habits: [{ ...habit, skipped: [MON], deleted: [TUE] }], settings, now }),
    );
    expect(habitBlocks(r, MON)).toEqual([]);
    const [tue] = habitBlocks(r, TUE);
    expect(tue).toBeDefined();
    expect(local(tue!.start)).not.toBe(`${TUE} 08:00`);
  });

  it('leaves an already-placed skipped instance where it is, as FREE', () => {
    const placed: Block = {
      id: 'h-run-2026-11-30',
      taskId: 'habit:run',
      habitId: 'run',
      habitDate: MON,
      start: L(MON, '08:00'),
      end: L(MON, '08:30'),
      pinned: false,
      locked: false,
      source: 'auto',
      busy: true,
    };
    const r = plan(
      input({
        tasks: [],
        habits: [{ ...habit, skipped: [MON] }],
        settings,
        now,
        existingBlocks: [placed],
        busy: [busy(MON, '07:00', '09:00')],
      }),
    );
    expect(habitBlocks(r, MON)).toEqual([{ ...placed, busy: false }]);
  });

  it('ignores habits when the setting is off', () => {
    const r = plan(input({ tasks: [], habits: [habit], now }));
    expect(r.blocks).toEqual([]);
  });
});

describe('plan: review regressions', () => {
  it('places chunk remainders that are not multiples of 5', () => {
    const t = task({ title: 'odd', due: { date: MON }, durationMin: 151 });
    const r = plan(input({ tasks: [t] }));
    const mins = blocksOf(r, t.id).map((b) => (Date.parse(b.end) - Date.parse(b.start)) / 60000);
    expect(mins.reduce((a, b) => a + b, 0)).toBe(151);
    expect(r.unfit).toEqual([]);
  });

  it('does not duplicate a pinned block the user moved (locked)', () => {
    const t = task({ title: 'call', due: { date: MON, time: '10:00' } });
    const first = plan(input({ tasks: [t] }));
    const moved = first.blocks.map((b) => ({
      ...b,
      start: L(MON, '15:00'),
      end: L(MON, '15:30'),
      locked: true,
    }));
    const r = plan(input({ tasks: [t], existingBlocks: moved }));
    expect(blocksOf(r, t.id)).toHaveLength(1);
    expect(local(blocksOf(r, t.id)[0]!.start)).toBe(`${MON} 15:00`);
  });

  it('never moves an in-progress habit block', () => {
    const settings = { ...defaultSettings().scheduler, habitsEnabled: true };
    const habit: Habit = {
      id: 'run',
      title: 'Run',
      days: [1],
      idealTime: '07:00',
      windowStart: '07:00',
      windowEnd: '09:00',
      durationMin: 30,
      minDurationMin: 20,
      enabled: true,
      skipped: [],
      deleted: [],
      timeMapId: null,
    };
    const running: Block = {
      id: 'h-run-2026-11-30',
      taskId: 'habit:run',
      habitId: 'run',
      habitDate: MON,
      start: L(MON, '07:00'),
      end: L(MON, '07:30'),
      pinned: false,
      locked: false,
      source: 'auto',
      busy: true,
    };
    const r = plan(
      input({
        tasks: [],
        habits: [habit],
        settings,
        existingBlocks: [running],
        now: L(MON, '07:12'),
      }),
    );
    expect(r.blocks.find((b) => b.id === running.id)).toEqual(running);
  });

  it('lets overdue tasks push lower-ranked work out of today', () => {
    const low = Array.from({ length: 10 }, (_, i) =>
      task({
        title: `low${i}`,
        due: { date: MON },
        priority: 4,
        createdAt: `2026-11-1${i}T00:00:00.000Z`,
      }),
    );
    const first = plan(input({ tasks: low }));
    const overdue = task({
      title: 'overdue',
      due: { date: '2026-11-27' },
      priority: 1,
      createdAt: '2026-11-25T00:00:00.000Z',
    });
    const r = plan(input({ tasks: [...low, overdue], existingBlocks: first.blocks }));
    expect(local(blocksOf(r, overdue.id)[0]!.start).startsWith(MON)).toBe(true);
  });

  it('keeps partial push-out when it gets more work done by the target day', () => {
    const low = Array.from({ length: 10 }, (_, i) =>
      task({
        title: `low${i}`,
        durationMin: 30,
        priority: 4,
        createdAt: `2026-11-1${i}T00:00:00.000Z`,
      }),
    );
    const first = plan(input({ tasks: low }));
    const big = task({
      title: 'big',
      due: { date: MON },
      deadline: MON,
      durationMin: 360,
      priority: 1,
      createdAt: '2026-11-25T00:00:00.000Z',
    });
    const r = plan(input({ tasks: [...low, big], existingBlocks: first.blocks }));
    const mondayMin = blocksOf(r, big.id)
      .filter((b) => local(b.start).startsWith(MON))
      .reduce((s, b) => s + (Date.parse(b.end) - Date.parse(b.start)) / 60000, 0);
    expect(mondayMin).toBe(300);
  });

  it("counts today's elapsed task blocks toward the daily cap", () => {
    const tasks = Array.from({ length: 10 }, (_, i) =>
      task({ title: `t${i}`, due: { date: MON }, createdAt: `2026-11-1${i}T00:00:00.000Z` }),
    );
    const first = plan(input({ tasks }));
    const later = plan(input({ tasks, existingBlocks: first.blocks, now: L(MON, '11:00') }));
    const monday = later.blocks.filter((b) => local(b.start).startsWith(MON));
    const total = monday.reduce((s, b) => s + (Date.parse(b.end) - Date.parse(b.start)) / 60000, 0);
    expect(total).toBeLessThanOrEqual(300);
  });

  it('re-places all of a chunked task whose blocks were all missed', () => {
    const t = task({ title: 'chunked', due: { date: MON }, durationMin: 150 });
    const first = plan(input({ tasks: [t] }));
    const r = plan(input({ tasks: [t], existingBlocks: first.blocks, now: L(MON, '17:00') }));
    const future = blocksOf(r, t.id).filter(
      (b) => Date.parse(b.start) >= Date.parse(L(MON, '17:00')),
    );
    expect(future.reduce((s, b) => s + (Date.parse(b.end) - Date.parse(b.start)) / 60000, 0)).toBe(
      150,
    );
  });

  it('moves a late block back to its due day once that day has room', () => {
    const fill = Array.from({ length: 5 }, (_, i) =>
      task({
        title: `f${i}`,
        due: { date: MON },
        durationMin: 60,
        priority: 1,
        createdAt: `2026-11-1${i}T00:00:00.000Z`,
      }),
    );
    const lateTask = task({
      title: 'late',
      due: { date: MON },
      durationMin: 60,
      priority: 4,
      createdAt: '2026-11-20T00:00:00.000Z',
    });
    const first = plan(input({ tasks: [...fill, lateTask] }));
    expect(local(blocksOf(first, lateTask.id)[0]!.start).startsWith(TUE)).toBe(true);
    const fewer = [fill[0]!, lateTask];
    const r = plan(
      input({
        tasks: fewer,
        existingBlocks: first.blocks.filter((b) => fewer.some((t) => t.id === b.taskId)),
      }),
    );
    expect(local(blocksOf(r, lateTask.id)[0]!.start).startsWith(MON)).toBe(true);
  });

  it('keeps a skipped habit block occupied so no task lands on it', () => {
    const settings = { ...defaultSettings().scheduler, habitsEnabled: true };
    const habit: Habit = {
      id: 'h',
      title: 'Read',
      days: [1],
      idealTime: '09:00',
      windowStart: '09:00',
      windowEnd: '10:00',
      durationMin: 30,
      minDurationMin: 30,
      enabled: true,
      skipped: [MON],
      deleted: [],
      timeMapId: null,
    };
    const kept: Block = {
      id: 'h-h-2026-11-30',
      taskId: 'habit:h',
      habitId: 'h',
      habitDate: MON,
      start: L(MON, '09:00'),
      end: L(MON, '09:30'),
      pinned: false,
      locked: false,
      source: 'auto',
      busy: true,
    };
    const t = task({ title: 'a', due: { date: MON } });
    const r = plan(input({ tasks: [t], habits: [habit], settings, existingBlocks: [kept] }));
    expect(local(blocksOf(r, t.id)[0]!.start)).toBe(`${MON} 09:40`);
  });

  it('never changes external blocks or unlocked manual blocks', () => {
    const done = task({
      title: 'imported done',
      completed: true,
      sourceEventId: 'e1',
      due: { date: MON, time: '15:00' },
    });
    const ext: Block = {
      id: 'E1',
      taskId: done.id,
      start: L(MON, '15:00'),
      end: L(MON, '16:00'),
      pinned: true,
      locked: false,
      source: 'external',
      busy: true,
    };
    const plain = task({ title: 'plain' });
    const manual: Block = {
      id: 'M1',
      taskId: plain.id,
      start: L(MON, '11:00'),
      end: L(MON, '11:30'),
      pinned: false,
      locked: false,
      source: 'manual',
    };
    const r = plan(input({ tasks: [done, plain], existingBlocks: [ext, manual] }));
    expect(r.diff).toEqual({ create: [], move: [], delete: [] });
  });

  it('explains a task longer than the daily cap', () => {
    const settings = { ...defaultSettings().scheduler, maxTaskMinutesPerDay: 60 };
    const t = task({ title: 'long', due: { date: MON }, durationMin: 90 });
    const r = plan(input({ tasks: [t], settings }));
    expect(r.unfit[0]).toMatchObject({ taskId: t.id, reason: 'too-long' });
  });
});

describe('plan: recurring history blocks', () => {
  it('keeps blocks of a completed occurrence as history and places the next occurrence', () => {
    const t = task({ title: 'daily', due: { date: TUE }, autoSchedule: true });
    const doneBlock: Block = {
      id: 'D',
      taskId: t.id,
      start: L(MON, '09:00'),
      end: L(MON, '09:30'),
      pinned: false,
      locked: false,
      source: 'auto',
      busy: false,
      doneAt: L(MON, '08:00'),
    };
    const r = plan(input({ tasks: [t], existingBlocks: [doneBlock] }));
    expect(r.blocks.find((b) => b.id === 'D')).toEqual(doneBlock);
    const next = blocksOf(r, t.id).filter((b) => !b.doneAt);
    expect(local(next[0]!.start)).toBe(`${TUE} 09:00`);
  });
});
