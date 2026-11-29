import { describe, expect, it } from 'vitest';
import {
  busyFromEvents,
  compactDescription,
  desiredWrite,
  reconcile,
  type BlockLink,
  type ReconcileLocal,
  type SyncAction,
} from './reconcile';
import type { CalEvent } from './types';
import { createTask } from '../domain/factory';
import type { Block, Habit, Task } from '../domain/models';
import { makeMarker, buildDescription } from './marker';

const NOW = '2026-11-30T14:00:00.000Z';
const T0 = '2026-11-30T16:00:00.000Z';
const T1 = '2026-11-30T16:30:00.000Z';

const task = (id: string, over: Partial<Task> = {}): Task =>
  createTask({ id, title: `Task ${id}`, projectId: 'inbox', ...over }, '2026-11-01T00:00:00.000Z');

const block = (id: string, taskId: string, over: Partial<Block> = {}): Block => ({
  id,
  taskId,
  start: T0,
  end: T1,
  pinned: false,
  locked: false,
  source: 'auto',
  busy: true,
  ...over,
});

const ev = (id: string, over: Partial<CalEvent> = {}): CalEvent => ({
  id,
  calendarId: 'primary',
  title: 'Event',
  description: '',
  start: T0,
  end: T1,
  allDay: false,
  busy: true,
  declined: false,
  cancelled: false,
  updated: '2026-11-30T13:00:00.000Z',
  recurringEventId: null,
  provider: 'google',
  eventType: 'DEFAULT',
  ...over,
});

/** An event the app wrote for (task, block). */
const ownEv = (eventId: string, t: Task, b: Block, over: Partial<CalEvent> = {}) =>
  ev(eventId, {
    title: t.title,
    description: buildDescription('', makeMarker(t.id, b.id)),
    start: b.start,
    end: b.end,
    ...over,
  });

const link = (
  b: Block,
  eventId: string,
  t: Task,
  over: Partial<BlockLink['written']> = {},
): BlockLink => ({
  blockId: b.id,
  eventId,
  taskId: t.id,
  written: { title: t.title, start: b.start, end: b.end, busy: true, done: false, ...over },
  writtenAt: '2026-11-30T12:00:00.000Z',
});

function local(over: Partial<ReconcileLocal>): ReconcileLocal {
  return {
    tasks: {},
    blocks: {},
    habits: {},
    links: {},
    imported: {},
    now: NOW,
    windowStart: '2026-11-29T14:00:00.000Z',
    windowEnd: '2026-12-14T14:00:00.000Z',
    lastPollAt: '2026-11-30T13:57:00.000Z',
    localChangedAt: {},
    colorId: '9',
    ...over,
  };
}

const types = (actions: SyncAction[]) => actions.map((a) => a.type).filter((t) => t !== 'log');

describe('app → calendar', () => {
  it('creates one event per new future block, with marker, colour, availability and no notifications', () => {
    const t = task('t1', { description: 'Some **notes**' });
    const b = block('b1', 't1');
    const actions = reconcile(local({ tasks: { t1: t }, blocks: { b1: b } }), { events: [] }, {});
    expect(actions).toContainEqual({
      type: 'create',
      blockId: 'b1',
      write: {
        title: 'Task t1',
        description: 'Some notes\n\n1-2task:t1:b1',
        start: T0,
        end: T1,
        busy: true,
        colorId: '9',
      },
    });
  });

  it('does not create events for past blocks, external blocks or blocks outside the window', () => {
    const t = task('t1');
    const past = block('p', 't1', {
      start: '2026-11-30T10:00:00.000Z',
      end: '2026-11-30T10:30:00.000Z',
    });
    const ext = block('e', 't1', { source: 'external' });
    const far = block('f', 't1', {
      start: '2026-12-20T16:00:00.000Z',
      end: '2026-12-20T16:30:00.000Z',
    });
    expect(
      types(
        reconcile(
          local({ tasks: { t1: t }, blocks: { p: past, e: ext, f: far } }),
          { events: [] },
          {},
        ),
      ),
    ).toEqual([]);
  });

  it('writes FREE availability when the block is not busy (free→busy defence)', () => {
    const t = task('t1');
    const actions = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: block('b1', 't1', { busy: false }) } }),
      { events: [] },
      {},
    );
    expect(actions.find((a) => a.type === 'create')).toMatchObject({ write: { busy: false } });
  });

  it('updates the event when the block moves locally', () => {
    const t = task('t1');
    const b = block('b1', 't1', {
      start: '2026-11-30T17:00:00.000Z',
      end: '2026-11-30T17:30:00.000Z',
    });
    const l = link(block('b1', 't1'), 'e1', t);
    const remote = ownEv('e1', t, block('b1', 't1'));
    const actions = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: b }, links: { b1: l } }),
      { events: [remote] },
      { e1: remote },
    );
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: 'update',
        blockId: 'b1',
        eventId: 'e1',
        patch: { start: b.start, end: b.end },
      }),
    );
  });

  it('sends both times when only the start moves (the connector keeps the duration on a start-only update)', () => {
    const t = task('t1');
    const orig = block('b1', 't1');
    const b = { ...orig, start: new Date(Date.parse(orig.start) + 30 * 60000).toISOString() };
    const l = link(orig, 'e1', t);
    const remote = ownEv('e1', t, orig);
    const actions = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: b }, links: { b1: l } }),
      { events: [remote] },
      { e1: remote },
    );
    expect(actions).toContainEqual(
      expect.objectContaining({ type: 'update', patch: { start: b.start, end: orig.end } }),
    );
  });

  it('marks completed tasks with ✓ and FREE, keeping the event', () => {
    const t = task('t1', { completed: true, completedAt: NOW });
    const b = block('b1', 't1');
    const l = link(b, 'e1', t);
    const remote = ownEv('e1', t, b);
    const actions = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: b }, links: { b1: l } }),
      { events: [remote] },
      { e1: remote },
    );
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: 'update',
        eventId: 'e1',
        patch: { title: '✓ Task t1', busy: false },
      }),
    );
    expect(types(actions)).not.toContain('delete');
  });

  it('deletes the event when the task is deleted or unscheduled', () => {
    const t = task('t1');
    const b = block('b1', 't1');
    const remote = ownEv('e1', t, b);
    const actions = reconcile(
      local({ links: { b1: link(b, 'e1', t) } }),
      { events: [remote] },
      { e1: remote },
    );
    expect(actions).toContainEqual({ type: 'delete', blockId: 'b1', eventId: 'e1' });
  });

  it('never touches an event whose marker does not match, even if linked', () => {
    const t = task('t1');
    const b = block('b1', 't1');
    const foreign = ev('e1', {
      description: 'someone else wrote this',
      start: '2026-11-30T18:00:00.000Z',
    });
    const actions = reconcile(
      local({ links: { b1: link(b, 'e1', t) } }),
      { events: [foreign] },
      { e1: foreign },
    );
    expect(types(actions)).toEqual(['unlink']);
  });

  it('adopts an orphan event carrying our marker instead of creating a duplicate', () => {
    const t = task('t1');
    const b = block('b1', 't1');
    const orphan = ownEv('e9', t, b);
    const actions = reconcile(
      local({
        tasks: { t1: t },
        blocks: { b1: b },
        pendingCreates: { b1: '2026-11-30T12:00:00.000Z' },
      }),
      { events: [orphan] },
      {},
    );
    // Without a pending create of ours, an event carrying our marker is someone else's copy.
    const notOurs = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: b } }),
      { events: [orphan] },
      {},
    );
    expect(notOurs.map((a) => a.type).filter((x) => x !== 'log')).toEqual(['create']);
    expect(types(actions)).toEqual(['link']);
  });

  it('creates habit events with an encoded marker', () => {
    const h: Habit = {
      id: 'run',
      title: 'Run',
      days: [1],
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
    const b = block('h1', 'habit:run', { habitId: 'run', habitDate: '2026-11-30' });
    const actions = reconcile(local({ blocks: { h1: b }, habits: { run: h } }), { events: [] }, {});
    expect(actions.find((a) => a.type === 'create')).toMatchObject({
      write: { title: 'Run', description: '1-2task:habit~3Arun:h1' },
    });
  });
});

describe('calendar → app', () => {
  it('moving or resizing a block in the calendar updates and locks it', () => {
    const t = task('t1');
    const b = block('b1', 't1');
    const moved = ownEv('e1', t, b, {
      start: '2026-11-30T19:00:00.000Z',
      end: '2026-11-30T20:00:00.000Z',
    });
    const actions = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: b }, links: { b1: link(b, 'e1', t) } }),
      { events: [moved] },
      {
        e1: ownEv('e1', t, b),
      },
    );
    expect(actions).toContainEqual({
      type: 'moveBlock',
      blockId: 'b1',
      start: '2026-11-30T19:00:00.000Z',
      end: '2026-11-30T20:00:00.000Z',
    });
    expect(types(actions)).not.toContain('update');
  });

  it('deleting a block in the calendar unschedules the task (keeping it)', () => {
    const t = task('t1');
    const b = block('b1', 't1');
    const actions = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: b }, links: { b1: link(b, 'e1', t) } }),
      { events: [] },
      {
        e1: ownEv('e1', t, b),
      },
    );
    expect(actions).toContainEqual({ type: 'unscheduleTask', taskId: 't1', blockId: 'b1' });
  });

  it('treats a cancelled event as deleted', () => {
    const t = task('t1');
    const b = block('b1', 't1');
    const cancelled = ownEv('e1', t, b, { cancelled: true });
    const actions = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: b }, links: { b1: link(b, 'e1', t) } }),
      { events: [cancelled] },
      {},
    );
    expect(types(actions)).toContain('unscheduleTask');
  });

  it('only concludes deletion for events whose last known time is inside the window, or confirmed missing', () => {
    const t = task('t1');
    const old = block('b1', 't1', {
      start: '2026-11-01T16:00:00.000Z',
      end: '2026-11-01T16:30:00.000Z',
    });
    const actions = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: old }, links: { b1: link(old, 'e1', t) } }),
      { events: [] },
      {},
    );
    expect(types(actions)).toEqual(['unlink']);
    const b = block('b2', 't1');
    const notConfirmed = reconcile(
      local({ tasks: { t1: t }, blocks: { b2: b }, links: { b2: link(b, 'e2', t) } }),
      { events: [], missingConfirmed: [] },
      { e2: ownEv('e2', t, b) },
    );
    expect(types(notConfirmed)).toEqual([]);
  });

  it('renaming the event renames the task, ignoring the ✓ prefix', () => {
    const t = task('t1');
    const b = block('b1', 't1');
    const renamed = ownEv('e1', t, b, { title: '✓ Call the bank' });
    const actions = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: b }, links: { b1: link(b, 'e1', t) } }),
      { events: [renamed] },
      {},
    );
    expect(actions).toContainEqual({ type: 'renameTask', taskId: 't1', title: 'Call the bank' });
  });

  it('imports todo: and task: events once, from any calendar, without modifying them', () => {
    const todo = ev('x1', { title: 'TODO: Buy milk p1', calendarId: 'family' });
    const task2 = ev('x2', { title: 'task:Read paper' });
    const plain = ev('x3', { title: 'Lunch with Ana' });
    const actions = reconcile(local({}), { events: [todo, task2, plain] }, {});
    expect(
      actions
        .filter((a) => a.type === 'importTodo')
        .map((a) => (a as { event: CalEvent }).event.id),
    ).toEqual(['x1', 'x2']);
    expect(types(actions).filter((t) => ['update', 'delete', 'create'].includes(t))).toEqual([]);
    const again = reconcile(
      local({ imported: { x1: 'tA', x2: 'tB' } }),
      { events: [todo, task2] },
      {},
    );
    expect(types(again)).not.toContain('importTodo');
  });

  it('follows imported events when they move, without writing to them', () => {
    const t = task('tA', { sourceEventId: 'x1' });
    const ext = block('ext1', 'tA', { source: 'external', pinned: true });
    const moved = ev('x1', {
      title: 'todo: Buy milk',
      start: '2026-12-01T16:00:00.000Z',
      end: '2026-12-01T17:00:00.000Z',
    });
    const actions = reconcile(
      local({ tasks: { tA: t }, blocks: { ext1: ext }, imported: { x1: 'tA' } }),
      { events: [moved] },
      {},
    );
    expect(actions).toContainEqual({
      type: 'moveExternal',
      blockId: 'ext1',
      start: moved.start,
      end: moved.end,
    });
  });
});

describe('conflicts', () => {
  const t = task('t1');
  const base = block('b1', 't1');
  const localMoved = block('b1', 't1', {
    start: '2026-11-30T17:00:00.000Z',
    end: '2026-11-30T17:30:00.000Z',
  });
  const remoteMoved = ownEv('e1', t, base, {
    start: '2026-11-30T19:00:00.000Z',
    end: '2026-11-30T19:30:00.000Z',
    updated: '2026-11-30T13:59:00.000Z',
  });

  it('the calendar wins over an app move queued before the last poll', () => {
    const actions = reconcile(
      local({
        tasks: { t1: t },
        blocks: { b1: localMoved },
        links: { b1: link(base, 'e1', t) },
        localChangedAt: { b1: '2026-11-30T13:50:00.000Z' },
      }),
      { events: [remoteMoved] },
      {},
    );
    expect(types(actions)).toEqual(['moveBlock']);
    expect(actions.some((a) => a.type === 'log' && a.entry.kind === 'conflict')).toBe(true);
  });

  it('otherwise the most recent change wins', () => {
    const actions = reconcile(
      local({
        tasks: { t1: t },
        blocks: { b1: localMoved },
        links: { b1: link(base, 'e1', t) },
        localChangedAt: { b1: '2026-11-30T13:59:30.000Z' },
      }),
      { events: [remoteMoved] },
      {},
    );
    expect(types(actions)).toEqual(['update']);
  });
});

describe('helpers', () => {
  it('builds the desired write for a block', () => {
    expect(desiredWrite(block('b', 't'), task('t'), undefined, '5')).toEqual({
      title: 'Task t',
      description: '1-2task:t:b',
      start: T0,
      end: T1,
      busy: true,
      colorId: '5',
    });
  });

  it('derives busy intervals: busy, not declined, not cancelled, not ours, not imported sources', () => {
    const t = task('t1');
    const b = block('b1', 't1');
    const events = [
      ev('m1', { start: '2026-12-01T15:00:00.000Z', end: '2026-12-01T16:00:00.000Z' }),
      ev('free', { busy: false }),
      ev('dec', { declined: true }),
      ev('can', { cancelled: true }),
      ownEv('own', t, b),
      ev('orphanOurs', { description: '1-2task:zz:yy' }),
      ev('src', { title: 'todo: x' }),
    ];
    const busy = busyFromEvents(events, { b1: link(b, 'own', t) }, { src: 'tX' });
    expect(busy.map((x) => x.id)).toEqual(['m1']);
  });
});

describe('compact written descriptions', () => {
  it('compares a hashed description, patching only when the notes really changed', () => {
    const t = task('t1', { description: 'Draft v1' });
    const b = block('b1', 't1');
    const write = desiredWrite(b, t, undefined, '9');
    const same = link(b, 'e1', t, { description: compactDescription(write.description) });
    const remote = ownEv('e1', t, b);
    const none = reconcile(
      local({ tasks: { t1: t }, blocks: { b1: b }, links: { b1: same } }),
      { events: [remote] },
      { e1: remote },
    );
    expect(none.filter((a) => a.type === 'update')).toEqual([]);
    const edited = { ...t, description: 'Draft v2' };
    const actions = reconcile(
      local({ tasks: { t1: edited }, blocks: { b1: b }, links: { b1: same } }),
      { events: [remote] },
      { e1: remote },
    );
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: 'update',
        patch: { description: expect.stringContaining('Draft v2') },
      }),
    );
    expect(compactDescription(write.description)).toMatch(/^h:[0-9a-f]{8}$/);
  });
});
