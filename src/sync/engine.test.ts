import { describe, expect, it } from 'vitest';
import {
  backoffMs,
  emptySyncState,
  mergeSyncThreeWay,
  retryAllowed,
  runSync,
  type SyncDeps,
  type SyncState,
} from './engine';
import { MockCalendar } from '../platform/calendar/mock';
import { replanWorkspace } from '../scheduler/replan';
import * as A from '../domain/actions';
import { defaultWorkspace } from '../domain/factory';
import type { Workspace } from '../domain/models';
import type { BusyApi, CalEvent } from './types';
import { parseMarker } from './marker';

const TZ = 'America/New_York';
let clock = '2026-11-30T13:00:00.000Z'; // Monday 08:00 local
const setNow = (iso: string) => {
  clock = iso;
};

function setup(over: { busy?: BusyApi | null } = {}) {
  setNow('2026-11-30T13:00:00.000Z');
  const cal = new MockCalendar(TZ, () => clock);
  let n = 0;
  const ctx = { now: clock, idGen: () => `t${++n}` };
  let ws: Workspace = defaultWorkspace(clock);
  const r = A.addTask(
    ws,
    { title: 'Write report', due: { date: '2026-11-30' }, description: 'Draft **v1**' },
    ctx,
  );
  ws = r.ws;
  const deps: SyncDeps = {
    calendar: cal,
    busy: over.busy ?? null,
    now: () => new Date(clock),
    plan: (w, busy, now) => replanWorkspace(w, busy, now),
  };
  return { cal, ws, deps, taskId: r.task.id, ctx };
}

async function sync(ws: Workspace, state: SyncState, deps: SyncDeps) {
  return runSync(ws, state, deps);
}

const appEvents = (cal: MockCalendar) =>
  [...cal.events.values()].filter((e) => parseMarker(e.description));

describe('runSync: app → calendar', () => {
  it('creates one marked event per block and is idempotent on the next pass', async () => {
    const { cal, ws, deps, taskId } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    expect(first.status).toBe('ok');
    const evs = appEvents(cal);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({
      summary: 'Write report',
      availability: 'AVAILABILITY_BUSY',
      colorId: '9',
    });
    expect(evs[0]!.description).toBe(
      `Draft v1\n\n1-2task:${taskId}:${Object.keys(first.ws.blocks)[0]}`,
    );
    cal.calls = [];
    const second = await sync(first.ws, first.state, deps);
    expect(second.pushed).toBe(0);
    expect(
      cal.calls.filter((c) => ['createEvent', 'updateEvent', 'deleteEvent'].includes(c.op)),
    ).toEqual([]);
    expect(appEvents(cal)).toHaveLength(1);
  });

  it('marks the event ✓ and FREE when the task is completed, keeping it', async () => {
    const { cal, ws, deps, taskId, ctx } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    const done = A.completeTask(first.ws, taskId, ctx);
    await sync(done, first.state, deps);
    expect(appEvents(cal)[0]).toMatchObject({
      summary: '✓ Write report',
      availability: 'AVAILABILITY_FREE',
    });
  });

  it('deletes the event when the task is deleted', async () => {
    const { cal, ws, deps, taskId } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    const second = await sync(A.deleteTask(first.ws, taskId), first.state, deps);
    expect(appEvents(cal)).toHaveLength(0);
    expect(second.state.links).toEqual({});
  });

  it('never duplicates an event when a create response was lost', async () => {
    const { cal, ws, deps } = setup();
    cal.loseNextCreateResponse = true;
    const first = await sync(ws, emptySyncState(), deps);
    expect(first.status).toBe('partial');
    expect(appEvents(cal)).toHaveLength(1);
    const second = await sync(first.ws, first.state, deps);
    expect(appEvents(cal)).toHaveLength(1);
    expect(Object.keys(second.state.links)).toHaveLength(1);
    expect(second.state.pendingCreates).toEqual({});
  });

  it('removes its own event when a create response was lost and the task was deleted meanwhile', async () => {
    const { cal, ws, deps, taskId } = setup();
    cal.loseNextCreateResponse = true;
    const first = await sync(ws, emptySyncState(), deps);
    expect(appEvents(cal)).toHaveLength(1);
    const gone = A.deleteTask(first.ws, taskId);
    setNow('2026-11-30T13:20:00.000Z'); // past the grace period
    const second = await sync(gone, first.state, deps);
    expect(appEvents(cal)).toHaveLength(0);
    expect(second.state.pendingCreates).toEqual({});
  });

  it('looks up only open imported todo: events that overlap the window, and forgets far-past ones', async () => {
    const { cal, ws, deps } = setup();
    cal.add('primary', {
      id: 'todo1',
      summary: 'todo: Pay rent',
      start: { dateTime: '2026-11-30T20:00:00Z' },
      end: { dateTime: '2026-11-30T20:30:00Z' },
    });
    const first = await sync(ws, emptySyncState(), deps);
    expect(Object.keys(first.state.imported)).toEqual(['todo1']);
    // Weeks later the event is long past and out of the listing window.
    setNow('2026-12-28T13:00:00.000Z');
    cal.calls = [];
    const later = await sync(first.ws, first.state, deps);
    expect(cal.calls.filter((c) => c.op === 'getEvent')).toHaveLength(0);
    expect(later.state.snapshot.todo1).toBeUndefined();
    expect(later.state.imported.todo1).toBeDefined(); // never re-imported as a new task
  });

  it('remembers busy time, so an offline pass still plans around meetings', async () => {
    const { cal, ws, deps } = setup();
    cal.add('primary', {
      id: 'meet',
      summary: 'Standup',
      start: { dateTime: '2026-11-30T14:00:00Z' },
      end: { dateTime: '2026-11-30T16:00:00Z' },
    });
    const first = await sync(ws, emptySyncState(), deps);
    expect(first.state.busy).toContainEqual({
      start: '2026-11-30T14:00:00.000Z',
      end: '2026-11-30T16:00:00.000Z',
    });
    // Offline: the listing fails; a fresh plan of the same task must still avoid 09:00–11:00.
    cal.listEvents = async () => Promise.reject(new Error('offline'));
    const fresh = { ...first.ws, blocks: {} };
    const off = await sync(fresh, { ...first.state, links: {} }, deps);
    expect(off.status).toBe('offline');
    for (const b of Object.values(off.plan!.blocks))
      expect(
        Date.parse(b.start) >= Date.parse('2026-11-30T16:00:00Z') ||
          Date.parse(b.end) <= Date.parse('2026-11-30T14:00:00Z'),
      ).toBe(true);
  });

  it('keeps the sync document small: 100 blocks with long notes stay well under 256 KiB', async () => {
    const { ws: base, deps, cal } = setup();
    let ws = base;
    let n = 100;
    for (let i = 0; i < 100; i++)
      ws = A.addTask(
        ws,
        {
          title: `Task ${i}`,
          description: 'x'.repeat(600),
          durationMin: 30,
          due: { date: '2026-12-01' },
        },
        { now: clock, idGen: () => `k${++n}` },
      ).ws;
    const first = await sync(ws, emptySyncState(), deps);
    const second = await sync(first.ws, first.state, deps); // snapshot now holds the events
    expect(Object.keys(second.state.links).length).toBeGreaterThan(80);
    expect(Object.keys(second.state.snapshot).length).toBeGreaterThan(80);
    const bytes = new TextEncoder().encode(JSON.stringify(second.state)).length;
    expect(bytes).toBeLessThan(64 * 1024);
    // Idempotent with the compact form: no updates on the next pass.
    cal.calls = [];
    await sync(second.ws, second.state, deps);
    expect(cal.calls.filter((c) => c.op === 'updateEvent')).toHaveLength(0);
  });

  it('forgets links of blocks that ended before the window (the events stay as history)', async () => {
    const { cal, ws, deps } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    expect(Object.keys(first.state.links)).toHaveLength(1);
    setNow('2026-12-10T13:00:00.000Z');
    const later = await sync(first.ws, first.state, deps);
    const evs = appEvents(cal);
    expect(evs.length).toBeGreaterThanOrEqual(1); // nothing deleted
    for (const l of Object.values(later.state.links))
      expect(Date.parse(l.written.end)).toBeGreaterThan(Date.parse('2026-12-09T13:00:00.000Z'));
  });

  it('records a create attempt durably before calling the calendar, and stops writing when told', async () => {
    const { cal, ws, deps } = setup();
    const order: string[] = [];
    const origCreate = cal.createEvent.bind(cal);
    cal.createEvent = async (w) => {
      order.push('create');
      return origCreate(w);
    };
    const out = await sync(ws, emptySyncState(), {
      ...deps,
      beforeCreate: async (blockId, at) => {
        order.push(`pending:${blockId}@${at}`);
      },
    });
    expect(order[0]).toMatch(/^pending:/);
    expect(order[1]).toBe('create');
    expect(out.status).toBe('ok');
    // A device that lost the lease mid-pass stops pushing.
    const { cal: cal2, ws: ws2, deps: deps2 } = setup();
    const stopped = await sync(ws2, emptySyncState(), { ...deps2, canWrite: () => false });
    expect(cal2.calls.filter((c) => c.op === 'createEvent')).toHaveLength(0);
    expect(stopped.status).toBe('partial');
  });

  it('never touches events the app did not create', async () => {
    const { cal, ws, deps } = setup();
    cal.add('primary', {
      id: 'foreign1',
      summary: 'Dentist',
      description: '1-2task:someone:else',
      start: { dateTime: '2026-11-30T20:00:00Z' },
      end: { dateTime: '2026-11-30T21:00:00Z' },
    });
    await sync(ws, emptySyncState(), deps);
    expect(cal.events.get('foreign1')?.summary).toBe('Dentist');
    expect(
      cal.calls.some(
        (c) =>
          (c.op === 'updateEvent' || c.op === 'deleteEvent') &&
          JSON.stringify(c.arg).includes('foreign1'),
      ),
    ).toBe(false);
  });
});

describe('runSync: calendar → app', () => {
  it('moving a block in Google Calendar updates and locks it, without pushing it back', async () => {
    const { cal, ws, deps } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    const ev = appEvents(cal)[0]!;
    setNow('2026-11-30T13:05:00.000Z');
    cal.userEdit(ev.id, { start: '2026-11-30T19:00:00.000Z', end: '2026-11-30T19:30:00.000Z' });
    cal.calls = [];
    const second = await sync(first.ws, first.state, deps);
    const block = Object.values(second.ws.blocks)[0]!;
    expect(block).toMatchObject({
      start: '2026-11-30T19:00:00.000Z',
      end: '2026-11-30T19:30:00.000Z',
      locked: true,
    });
    expect(cal.calls.filter((c) => c.op === 'updateEvent')).toEqual([]);
  });

  it('deleting a block in Google Calendar unschedules the task and does not recreate it', async () => {
    const { cal, ws, deps, taskId } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    await cal.deleteEvent(appEvents(cal)[0]!.id);
    const second = await sync(first.ws, first.state, deps);
    expect(second.ws.tasks[taskId]).toMatchObject({ autoSchedule: false, completed: false });
    expect(Object.values(second.ws.blocks)).toEqual([]);
    expect(appEvents(cal)).toHaveLength(0);
    const third = await sync(second.ws, second.state, deps);
    expect(appEvents(cal)).toHaveLength(0);
    expect(Object.values(third.ws.blocks)).toEqual([]);
  });

  it('renaming the event renames the task', async () => {
    const { cal, ws, deps, taskId } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    cal.userEdit(appEvents(cal)[0]!.id, { title: 'Write final report' });
    const second = await sync(first.ws, first.state, deps);
    expect(second.ws.tasks[taskId]?.title).toBe('Write final report');
    cal.calls = [];
    await sync(second.ws, second.state, deps);
    expect(cal.calls.filter((c) => c.op === 'updateEvent')).toEqual([]);
  });

  it('imports todo: events from an owned calendar once, as pinned external tasks, without modifying them', async () => {
    const { cal, ws, deps } = setup();
    cal.calendars.push({ id: 'family@group', name: 'Family', timeZone: TZ, accessRole: 'owner' });
    cal.add('family@group', {
      id: 'todo1',
      summary: 'TODO: Buy milk p1 @errands',
      start: { dateTime: '2026-12-01T22:00:00Z' },
      end: { dateTime: '2026-12-01T22:30:00Z' },
    });
    const first = await sync(ws, emptySyncState(), deps);
    const imported = Object.values(first.ws.tasks).find((t) => t.sourceEventId === 'todo1');
    expect(imported).toMatchObject({
      title: 'Buy milk',
      priority: 1,
      labels: ['errands'],
      due: { date: '2026-12-01', time: '17:00' },
      durationMin: 30,
    });
    expect(first.ws.blocks['ext-todo1']).toMatchObject({ source: 'external', pinned: true });
    expect(cal.events.get('todo1')?.summary).toBe('TODO: Buy milk p1 @errands');
    const second = await sync(first.ws, first.state, deps);
    expect(Object.values(second.ws.tasks).filter((t) => t.sourceEventId === 'todo1')).toHaveLength(
      1,
    );
    expect(
      cal.calls.some((c) => JSON.stringify(c.arg ?? '').includes('todo1') && c.op !== 'getEvent'),
    ).toBe(false);
  });

  it('schedules around busy events on owned calendars and Outlook, ignoring reader calendars and declined events', async () => {
    const outlookBusy: CalEvent = {
      id: 'o1',
      calendarId: 'outlook',
      title: 'Outlook meeting',
      description: '',
      start: '2026-11-30T15:00:00.000Z',
      end: '2026-11-30T16:00:00.000Z',
      allDay: false,
      busy: true,
      declined: false,
      cancelled: false,
      updated: null,
      recurringEventId: null,
      provider: 'outlook',
      eventType: null,
    };
    const { cal, ws, deps } = setup({
      busy: { kind: 'mock', listBusy: async () => [outlookBusy] },
    });
    cal.calendars.push({ id: 'holidays', name: 'Holidays', timeZone: TZ, accessRole: 'reader' });
    cal.add('holidays', {
      id: 'h1',
      summary: 'Busy-looking',
      start: { dateTime: '2026-11-30T16:00:00Z' },
      end: { dateTime: '2026-11-30T23:00:00Z' },
    });
    cal.add('primary', {
      id: 'm1',
      summary: 'Standup',
      start: { dateTime: '2026-11-30T14:00:00Z' },
      end: { dateTime: '2026-11-30T15:00:00Z' },
    });
    cal.add('primary', {
      id: 'd1',
      summary: 'Declined',
      start: { dateTime: '2026-11-30T16:00:00Z' },
      end: { dateTime: '2026-11-30T17:00:00Z' },
      attendees: [{ email: 'me@example.com', self: true, responseStatus: 'declined' }],
    });
    const r = await sync(ws, emptySyncState(), deps);
    // 09:00–10:00 standup, 10:00–11:00 Outlook → first free slot 11:10 local = 16:10Z (declined + reader ignored)
    expect(Object.values(r.ws.blocks)[0]?.start).toBe('2026-11-30T16:10:00.000Z');
    expect(r.state.outlook).toBe('ok');
    expect(r.state.ownCalendars).toEqual(['primary']);
  });
});

describe('runSync: robustness', () => {
  it('reports offline and still plans locally when the calendar is unreachable', async () => {
    const { cal, ws, deps } = setup();
    cal.failNext = { count: 99, error: new TypeError('Failed to fetch') };
    const r = await sync(ws, emptySyncState(), deps);
    expect(r.status).toBe('offline');
    expect(Object.values(r.ws.blocks)).toHaveLength(1);
    expect(r.state.failures).toBe(1);
    expect(r.state.log.at(-1)?.kind).toBe('error');
  });

  it('marks Outlook unavailable without failing the sync', async () => {
    const { ws, deps } = setup({
      busy: {
        kind: 'mock',
        listBusy: async () => Promise.reject({ code: 'server_not_connected' }),
      },
    });
    const r = await sync(ws, emptySyncState(), deps);
    expect(r.state.outlook).toBe('unavailable');
    expect(r.status).toBe('ok');
  });

  it('plans locally with status off when there is no calendar', async () => {
    const { ws, deps } = setup();
    const r = await sync(ws, emptySyncState(), { ...deps, calendar: null });
    expect(r.status).toBe('off');
    expect(Object.values(r.ws.blocks)).toHaveLength(1);
  });

  it('backs off exponentially with jitter, capped at 30 minutes', () => {
    expect(backoffMs(0)).toBe(0);
    expect(backoffMs(1, () => 0.5)).toBe(30_000);
    expect(backoffMs(3, () => 0.5)).toBe(120_000);
    expect(backoffMs(20, () => 0.5)).toBe(30 * 60_000);
  });
});

describe('runSync: review regressions', () => {
  it('never adopts a user-made copy of an app event (marker match is not enough)', async () => {
    const { cal, ws, deps } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    const original = appEvents(cal)[0]!;
    // The user duplicates the event to another day; it carries our marker.
    cal.add('primary', {
      ...original,
      id: 'usercopy',
      start: { dateTime: '2026-12-04T15:00:00Z' },
      end: { dateTime: '2026-12-04T15:30:00Z' },
    });
    cal.calls = [];
    await sync(first.ws, first.state, deps);
    await sync(first.ws, { ...first.state, links: {} }, deps); // even after losing the link
    expect(
      cal.calls.some(
        (c) => JSON.stringify(c.arg ?? '').includes('usercopy') && c.op !== 'getEvent',
      ),
    ).toBe(false);
    expect(cal.events.get('usercopy')?.start.dateTime).toBe('2026-12-04T15:00:00Z');
  });

  it('remembers a create in flight and recovers the event instead of creating it twice', async () => {
    const { cal, ws, deps } = setup();
    cal.loseNextCreateResponse = true;
    const first = await sync(ws, emptySyncState(), deps);
    expect(Object.keys(first.state.pendingCreates)).toHaveLength(1);
    cal.calls = [];
    const second = await sync(first.ws, first.state, deps);
    expect(cal.calls.filter((c) => c.op === 'createEvent')).toHaveLength(0);
    expect(appEvents(cal)).toHaveLength(1);
    expect(Object.keys(second.state.links)).toHaveLength(1);
    expect(second.state.pendingCreates).toEqual({});
  });

  it('searches for the marker before retrying when the lost event is not in the listing', async () => {
    const { cal, ws, deps } = setup();
    cal.loseNextCreateResponse = true;
    const first = await sync(ws, emptySyncState(), deps);
    const orig = cal.listEvents.bind(cal);
    cal.listEvents = async (calendarId, from, to, opts) => {
      const r = await orig(calendarId, from, to, opts);
      return opts?.fullText
        ? r
        : { ...r, events: r.events.filter((e) => !parseMarker(e.description)) };
    };
    cal.calls = [];
    const second = await sync(first.ws, first.state, deps);
    expect(
      cal.calls.some(
        (c) =>
          c.op === 'listEvents' &&
          (c.arg as { fullText?: string }).fullText?.startsWith('1-2task:'),
      ),
    ).toBe(true);
    expect(cal.calls.filter((c) => c.op === 'createEvent')).toHaveLength(0);
    expect(appEvents(cal)).toHaveLength(1);
    expect(second.state.pendingCreates).toEqual({});
  });

  it('does not recreate an event whose marker the user edited; the task goes off the calendar', async () => {
    const { cal, ws, deps, taskId } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    const ev = appEvents(cal)[0]!;
    cal.userEdit(ev.id, { description: `${ev.description}\nmy own note` });
    const second = await sync(first.ws, first.state, deps);
    await sync(second.ws, second.state, deps);
    expect([...cal.events.values()]).toHaveLength(1);
    expect(second.ws.tasks[taskId]?.autoSchedule).toBe(false);
  });

  it('handles task ids with colons or spaces without duplicating events', async () => {
    const { cal, deps, ctx } = setup();
    let w = defaultWorkspace(clock);
    w = A.addTask(w, { id: 'odd id:1', title: 'Odd', due: { date: '2026-11-30' } }, ctx).ws;
    let state = emptySyncState();
    for (let i = 0; i < 3; i++) {
      const r = await sync(w, state, deps);
      w = r.ws;
      state = r.state;
    }
    expect(appEvents(cal)).toHaveLength(1);
  });

  it('keeps an imported block when its calendar fails to list once, or the source moves out of the window', async () => {
    const { cal, ws, deps } = setup();
    cal.calendars.push({ id: 'family@group', name: 'Family', timeZone: TZ, accessRole: 'owner' });
    cal.add('family@group', {
      id: 'todo1',
      summary: 'todo: Buy milk',
      start: { dateTime: '2026-12-01T22:00:00Z' },
      end: { dateTime: '2026-12-01T22:30:00Z' },
    });
    const first = await sync(ws, emptySyncState(), deps);
    expect(first.ws.blocks['ext-todo1']).toBeDefined();
    const orig = cal.listEvents.bind(cal);
    cal.listEvents = async (calendarId, ...rest) => {
      if (calendarId === 'family@group') throw { code: 'server_unavailable', retryable: true };
      return orig(calendarId, ...rest);
    };
    const second = await sync(first.ws, first.state, deps);
    expect(second.ws.blocks['ext-todo1']).toBeDefined();
    cal.listEvents = orig;
    cal.userEdit('todo1', { start: '2026-12-29T22:00:00.000Z', end: '2026-12-29T22:30:00.000Z' });
    const third = await sync(second.ws, second.state, deps);
    expect(third.ws.blocks['ext-todo1']).toMatchObject({ start: '2026-12-29T22:00:00.000Z' });
  });

  it('keeps calendars whose daily probe failed', async () => {
    const { cal, ws, deps } = setup();
    cal.calendars.push({ id: 'family@group', name: 'Family', timeZone: TZ, accessRole: 'owner' });
    const first = await sync(ws, emptySyncState(), deps);
    expect(first.state.ownCalendars).toContain('family@group');
    const orig = cal.listEvents.bind(cal);
    cal.listEvents = async (calendarId, from, to, opts) => {
      if (calendarId === 'family@group' && Date.parse(to) - Date.parse(from) <= 60_000)
        throw { code: 'server_unavailable', retryable: true };
      return orig(calendarId, from, to, opts);
    };
    setNow('2026-12-01T14:00:00.000Z');
    const second = await sync(
      first.ws,
      { ...first.state, ownCalendarsCheckedAt: '2026-11-29T00:00:00.000Z' },
      deps,
    );
    expect(second.state.ownCalendars).toContain('family@group');
  });

  it('reports partial (not ok) when writes keep failing, and backs off per block', async () => {
    const { cal, ws, deps } = setup();
    const orig = cal.createEvent.bind(cal);
    cal.createEvent = async () => Promise.reject({ code: 'tool_error', message: 'Forbidden' });
    let r = await sync(ws, emptySyncState(), deps);
    expect(r.status).toBe('partial');
    expect(r.state.lastSyncedAt).toBeNull();
    for (let i = 0; i < 3; i++) r = await sync(r.ws, r.state, deps);
    cal.calls = [];
    let attempts = 0;
    cal.createEvent = async (w) => {
      attempts += 1;
      return orig(w);
    };
    const backedOff = await sync(r.ws, r.state, deps);
    expect(attempts).toBe(0); // backing off after repeated failures
    expect(backedOff.status).toBe('partial');
  });

  it('only treats "not found" tool errors as a missing event', async () => {
    const { cal, ws, deps, taskId } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    const ev = appEvents(cal)[0]!;
    // The event drops out of listings, and get_event fails with a quota error.
    const origList = cal.listEvents.bind(cal);
    cal.listEvents = async (...a) => {
      const r = await origList(...a);
      return { ...r, events: r.events.filter((e) => e.id !== ev.id) };
    };
    cal.getEvent = async () =>
      Promise.reject({ code: 'tool_error', message: 'Rate Limit Exceeded' });
    const second = await sync(first.ws, first.state, deps);
    expect(second.ws.tasks[taskId]?.autoSchedule).toBe(true);
    expect(Object.keys(second.state.links)).toHaveLength(1);
  });

  it('does not lock a block when an update response was lost', async () => {
    const { cal, ws, deps } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    const blockId = Object.keys(first.ws.blocks)[0]!;
    const moved = A.upsertBlock(first.ws, {
      ...first.ws.blocks[blockId]!,
      start: '2026-11-30T19:00:00.000Z',
      end: '2026-11-30T19:30:00.000Z',
    });
    const orig = cal.updateEvent.bind(cal);
    cal.updateEvent = async (id, patch) => {
      await orig(id, patch);
      throw { code: 'server_unavailable', retryable: true };
    };
    const second = await sync(
      moved,
      { ...first.state, localChangedAt: { [blockId]: clock } },
      deps,
    );
    cal.updateEvent = orig;
    const third = await sync(second.ws, second.state, deps);
    expect(third.ws.blocks[blockId]?.locked).toBe(false);
    expect(third.state.log.some((l) => l.kind === 'conflict')).toBe(false);
  });

  it('refuses a created event without an id', async () => {
    const { cal, ws, deps } = setup();
    cal.createEvent = async () => ({ id: '' }) as never;
    const r = await sync(ws, emptySyncState(), deps);
    expect(r.state.links).toEqual({});
    expect(r.status).toBe('partial');
  });

  it('keeps a ✓ history event when a recurring task is completed and books the next occurrence', async () => {
    const { cal, deps, ctx } = setup();
    let w = defaultWorkspace(clock);
    const t = A.addTask(
      w,
      {
        title: 'Daily review',
        due: {
          date: '2026-11-30',
          recurrence: { freq: 'day', interval: 1, fromCompletion: false },
        },
      },
      ctx,
    );
    w = t.ws;
    const first = await sync(w, emptySyncState(), deps);
    const done = A.completeTask(first.ws, t.task.id, ctx);
    await sync(done, first.state, deps);
    const titles = appEvents(cal)
      .map((e) => e.summary)
      .sort();
    expect(titles).toEqual(['Daily review', '✓ Daily review']);
  });

  it('pushes notes and colour changes', async () => {
    const { cal, ws, deps, taskId, ctx } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    const edited = A.updateSettings(
      A.updateTask(first.ws, taskId, { description: 'New notes' }, ctx),
      { sync: { colorId: '11' } },
    );
    await sync(edited, first.state, deps);
    const ev = appEvents(cal)[0]!;
    expect(ev.description?.startsWith('New notes')).toBe(true);
    expect(ev.colorId).toBe('11');
  });
});

describe('runSync: deletes only when the calendar confirms', () => {
  it('keeps the link when deleting fails for a reason other than "not found"', async () => {
    const { cal, ws, deps, taskId } = setup();
    const first = await sync(ws, emptySyncState(), deps);
    cal.deleteEvent = async () => Promise.reject({ code: 'tool_error', message: 'Forbidden' });
    const r = await sync(A.deleteTask(first.ws, taskId), first.state, deps);
    expect(Object.keys(r.state.links)).toHaveLength(1);
    expect(r.status).toBe('partial');
  });
});

describe('retryAllowed (focus/visibility syncs respect the backoff)', () => {
  it('allows a sync when healthy, and only after the shortest backoff when failing', () => {
    const t0 = Date.parse('2026-11-30T13:00:00.000Z');
    const healthy = { ...emptySyncState(), failures: 0, lastPollAt: '2026-11-30T13:00:00.000Z' };
    expect(retryAllowed(healthy, t0)).toBe(true);
    const failing = { ...healthy, failures: 3 }; // base 2 min, shortest 90 s
    expect(retryAllowed(failing, t0 + 60_000)).toBe(false);
    expect(retryAllowed(failing, t0 + 91_000)).toBe(true);
    expect(retryAllowed({ ...failing, lastPollAt: null }, t0)).toBe(true);
  });
});

describe('mergeSyncThreeWay (fold in what other devices stored since the last load/save)', () => {
  const link = (blockId: string, eventId: string) => ({
    blockId,
    eventId,
    taskId: 't',
    written: { title: 'x', start: 'a', end: 'b', busy: true, done: false },
    writtenAt: 'w',
  });
  const base = { ...emptySyncState(), links: { b1: link('b1', 'e1'), b4: link('b4', 'e4') } };
  it('keeps records this device changed, takes the others from storage (adds and removals)', () => {
    const mine = {
      ...base,
      links: { ...base.links, b2: link('b2', 'mine'), b4: link('b4', 'e4b') },
    };
    const stored = {
      ...base,
      links: { b3: link('b3', 'other'), b4: link('b4', 'e4c') }, // b1 removed elsewhere
      imported: { todo1: 't1' },
      pendingCreates: { b5: 'p' },
      failures: 4,
      lastPollAt: 'stored-poll',
    };
    const m = mergeSyncThreeWay(base, mine, stored, { adoptScalars: false });
    expect(Object.keys(m.links).sort()).toEqual(['b2', 'b3', 'b4']);
    expect(m.links.b4!.eventId).toBe('e4b'); // changed here: mine wins
    expect(m.imported.todo1).toBe('t1');
    expect(m.pendingCreates.b5).toBe('p');
    expect(m.lastPollAt).toBe(mine.lastPollAt);
    const f = mergeSyncThreeWay(base, mine, stored, { adoptScalars: true });
    expect(f.lastPollAt).toBe('stored-poll');
    expect(f.failures).toBe(mine.failures); // its own backoff, not the other device's
  });
});
