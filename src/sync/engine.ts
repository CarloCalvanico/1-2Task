/**
 * One sync pass: fetch → pull (calendar → app) → re-plan → push (app → calendar).
 *
 * Async and side-effecting only through the injected CalendarApi/BusyApi; workspace and sync state
 * go in and come out as values, so the store decides what to commit. Polling cadence, backoff timers
 * and visibility handling live in the caller (see sync/scheduleSync.ts).
 */
import type { Block, ID, Workspace } from '../domain/models';
import type { BusyInterval } from '../scheduler/types';
import type { PlanResult } from '../scheduler/types';
import type { BusyApi, CalEvent, CalendarApi } from './types';
import {
  busyFromEvents,
  desiredWrite,
  isTodoTitle,
  PULL_TYPES,
  PUSH_TYPES,
  reconcile,
  todoRest,
  writtenFromWrite,
  type BlockLink,
  type ReconcileLocal,
  type SyncAction,
  type SyncLogEntry,
} from './reconcile';
import { makeMarker, parseMarker } from './marker';
import { encodeMarkerId } from './reconcile';
import * as A from '../domain/actions';
import { parseQuickAdd } from '../domain/quickadd';
import { addMinutes, formatHHMM, instantToZoned } from '../domain/time';

export interface SyncState {
  links: Record<ID, BlockLink>;
  /** Previous poll's events, keyed by id. */
  snapshot: Record<string, CalEvent>;
  imported: Record<string, ID>;
  /** Calendars (besides primary) whose events count: the owner's own calendars. */
  ownCalendars: string[] | null;
  ownCalendarsCheckedAt: string | null;
  lastPollAt: string | null;
  lastSyncedAt: string | null;
  localChangedAt: Record<ID, string>;
  /** Blocks with a create in flight or failed mid-way: search for the marker before retrying. */
  pendingCreates: Record<ID, string>;
  log: SyncLogEntry[];
  outlook: 'unknown' | 'ok' | 'unavailable' | 'off';
  failures: number;
}

export function emptySyncState(): SyncState {
  return {
    links: {},
    snapshot: {},
    imported: {},
    ownCalendars: null,
    ownCalendarsCheckedAt: null,
    lastPollAt: null,
    lastSyncedAt: null,
    localChangedAt: {},
    pendingCreates: {},
    log: [],
    outlook: 'unknown',
    failures: 0,
  };
}

export type PlanFn = (
  ws: Workspace,
  busy: BusyInterval[],
  now: Date,
) => { ws: Workspace; result: PlanResult };

export interface SyncDeps {
  calendar: CalendarApi | null;
  busy: BusyApi | null;
  now: () => Date;
  plan: PlanFn;
}

export type SyncStatus = 'ok' | 'partial' | 'offline' | 'off';

export interface SyncOutcome {
  ws: Workspace;
  state: SyncState;
  status: SyncStatus;
  pulled: number;
  pushed: number;
  errors: string[];
  plan: PlanResult | null;
}

const LOG_MAX = 200;
const OWN_CAL_TTL_MS = 24 * 3600_000;
const MAX_VERIFY = 15;

function isRetryable(e: unknown): boolean {
  if (!e || typeof e !== 'object') return true; // network errors (TypeError) etc.
  const x = e as { retryable?: boolean; code?: string; status?: number };
  if (x.retryable === true) return true;
  if (typeof x.status === 'number') return x.status === 429 || x.status >= 500;
  return (
    x.code === undefined ||
    x.code === 'server_unavailable' ||
    x.code === 'upstream_error' ||
    x.code === 'rate_limited'
  );
}

function errMessage(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e)
    return String((e as { message: unknown }).message);
  return String(e);
}

function pushLog(state: SyncState, entries: SyncLogEntry[]): SyncState {
  if (!entries.length) return state;
  return { ...state, log: [...state.log, ...entries].slice(-LOG_MAX) };
}

function blocksChanged(before: Record<ID, Block>, after: Record<ID, Block>): ID[] {
  const out: ID[] = [];
  for (const [id, b] of Object.entries(after)) {
    const p = before[id];
    if (!p || p.start !== b.start || p.end !== b.end || (p.busy ?? true) !== (b.busy ?? true))
      out.push(id);
  }
  return out;
}

export async function runSync(
  ws0: Workspace,
  state0: SyncState,
  deps: SyncDeps,
): Promise<SyncOutcome> {
  const now = deps.now();
  const nowIso = now.toISOString();
  const settings = ws0.settings;
  const tz = settings.scheduler.timeZone;
  const windowStart = addMinutes(now, -settings.sync.windowPastDays * 1440).toISOString();
  const windowEnd = addMinutes(now, settings.sync.windowFutureDays * 1440).toISOString();
  let ws = ws0;
  let state: SyncState = {
    ...state0,
    links: { ...state0.links },
    imported: { ...state0.imported },
    localChangedAt: { ...state0.localChangedAt },
    pendingCreates: { ...state0.pendingCreates },
  };
  const errors: string[] = [];
  const logs: SyncLogEntry[] = [];
  const log = (kind: SyncLogEntry['kind'], message: string) =>
    logs.push({ at: nowIso, kind, message });
  const ctx = { now: nowIso };

  const replan = (busy: BusyInterval[]) => {
    const before = ws.blocks;
    const r = deps.plan(ws, busy, now);
    ws = r.ws;
    for (const id of blocksChanged(before, ws.blocks)) state.localChangedAt[id] = nowIso;
    return r.result;
  };

  // ---- Outlook busy time (read-only, optional) ----
  let outlookEvents: CalEvent[] = [];
  if (deps.busy && settings.sync.outlookEnabled) {
    try {
      outlookEvents = await deps.busy.listBusy(windowStart, windowEnd);
      state.outlook = 'ok';
    } catch {
      state.outlook = 'unavailable';
    }
  } else {
    state.outlook = deps.busy ? 'off' : 'unavailable';
  }

  const cal = deps.calendar;
  if (!cal || !settings.sync.enabled) {
    const result = replan(busyFromEvents(outlookEvents, {}, {}));
    return {
      ws,
      state: pushLog(state, logs),
      status: 'off',
      pulled: 0,
      pushed: 0,
      errors,
      plan: result,
    };
  }

  // ---- Own calendars (refreshed daily) ----
  const stale =
    !state.ownCalendarsCheckedAt ||
    now.getTime() - Date.parse(state.ownCalendarsCheckedAt) > OWN_CAL_TTL_MS;
  if (!state.ownCalendars || stale) {
    try {
      const cals = await cal.listCalendars();
      const own: string[] = [];
      for (const c of cals.slice(0, 30)) {
        try {
          const probe = await cal.listEvents(
            c.id,
            windowStart,
            addMinutes(windowStart, 1).toISOString(),
          );
          if (probe.accessRole === 'owner') own.push(c.id);
        } catch {
          /* skip calendars we can't read */
        }
      }
      state.ownCalendars = own;
      state.ownCalendarsCheckedAt = nowIso;
    } catch (e) {
      state.ownCalendars ??= [];
      errors.push(`Couldn't list calendars: ${errMessage(e)}`);
    }
  }

  // ---- Fetch the window ----
  const seen = new Map<string, CalEvent>();
  try {
    for (const e of (await cal.listEvents('primary', windowStart, windowEnd)).events)
      seen.set(e.id, e);
  } catch (e) {
    state.failures += 1;
    log('error', `Calendar unreachable: ${errMessage(e)}`);
    const busy = busyFromEvents(
      [...Object.values(state.snapshot), ...outlookEvents],
      state.links,
      state.imported,
    );
    const result = replan(busy);
    return {
      ws,
      state: pushLog(state, logs),
      status: 'offline',
      pulled: 0,
      pushed: 0,
      errors: [errMessage(e)],
      plan: result,
    };
  }
  for (const calId of state.ownCalendars ?? []) {
    try {
      for (const e of (await cal.listEvents(calId, windowStart, windowEnd)).events)
        if (!seen.has(e.id)) seen.set(e.id, e);
    } catch (e) {
      errors.push(`Couldn't read calendar ${calId}: ${errMessage(e)}`);
    }
  }
  const events = [...seen.values()];

  // Linked events missing from the listing: look them up before concluding they were deleted.
  const missingConfirmed: string[] = [];
  let verified = 0;
  for (const link of Object.values(state.links)) {
    if (seen.has(link.eventId)) continue;
    if (!(link.written.end > windowStart && link.written.start < windowEnd)) continue;
    if (verified++ >= MAX_VERIFY) break;
    try {
      const e = await cal.getEvent(link.eventId);
      if (e && !e.cancelled) events.push(e);
      else missingConfirmed.push(link.eventId);
    } catch {
      /* unknown: don't conclude deletion */
    }
  }
  const remote = { events, missingConfirmed };

  const localOf = (): ReconcileLocal => ({
    tasks: ws.tasks,
    blocks: ws.blocks,
    habits: ws.habits,
    links: state.links,
    imported: state.imported,
    now: nowIso,
    windowStart,
    windowEnd,
    lastPollAt: state.lastPollAt,
    localChangedAt: state.localChangedAt,
    colorId: settings.sync.colorId,
  });

  // ---- Pull ----
  const pulls = reconcile(localOf(), remote, state.snapshot).filter(
    (a) => PULL_TYPES.has(a.type) || a.type === 'log',
  );
  const eventById = new Map(events.map((e) => [e.id, e]));
  let pulled = 0;
  for (const a of pulls) {
    if (a.type === 'log') {
      logs.push(a.entry);
      continue;
    }
    pulled += 1;
    ({ ws, state } = applyPull(ws, state, a, eventById, ctx, tz));
  }

  // ---- Re-plan with fresh busy time ----
  const busy = busyFromEvents([...events, ...outlookEvents], state.links, state.imported);
  const result = replan(busy);

  // ---- Push ----
  const pushes = reconcile(localOf(), remote, state.snapshot).filter((a) => PUSH_TYPES.has(a.type));
  let pushed = 0;
  let status: SyncStatus = 'ok';
  for (const a of pushes) {
    try {
      state = await applyPush(cal, ws, state, a, nowIso, windowStart, windowEnd);
      pushed += 1;
    } catch (e) {
      errors.push(errMessage(e));
      log('error', `Couldn't update the calendar: ${errMessage(e)}`);
      if (isRetryable(e)) {
        status = 'partial';
        break; // keep the rest for the next pass (state-based, so nothing is lost)
      }
    }
  }

  // ---- Snapshot ----
  const snapshot: Record<string, CalEvent> = {};
  const linked = new Set(Object.values(state.links).map((l) => l.eventId));
  for (const e of events) {
    if (
      linked.has(e.id) ||
      state.imported[e.id] ||
      isTodoTitle(e.title) ||
      parseMarker(e.description)
    )
      snapshot[e.id] = e;
  }
  state = {
    ...state,
    snapshot,
    lastPollAt: nowIso,
    lastSyncedAt: status === 'ok' ? nowIso : state.lastSyncedAt,
    failures: status === 'ok' ? 0 : state.failures + 1,
  };
  // Forget change stamps for blocks that no longer exist.
  for (const id of Object.keys(state.localChangedAt))
    if (!ws.blocks[id]) delete state.localChangedAt[id];
  return { ws, state: pushLog(state, logs), status, pulled, pushed, errors, plan: result };
}

function applyPull(
  ws: Workspace,
  state: SyncState,
  a: SyncAction,
  events: Map<string, CalEvent>,
  ctx: { now: string },
  tz: string,
): { ws: Workspace; state: SyncState } {
  switch (a.type) {
    case 'link':
      return {
        ws,
        state: {
          ...state,
          links: {
            ...state.links,
            [a.blockId]: {
              blockId: a.blockId,
              eventId: a.eventId,
              taskId: a.taskId,
              written: a.written,
              writtenAt: ctx.now,
            },
          },
        },
      };
    case 'unlink': {
      const links = { ...state.links };
      delete links[a.blockId];
      return { ws, state: { ...state, links } };
    }
    case 'moveBlock': {
      const link = state.links[a.blockId];
      const links = link
        ? {
            ...state.links,
            [a.blockId]: { ...link, written: { ...link.written, start: a.start, end: a.end } },
          }
        : state.links;
      const localChangedAt = { ...state.localChangedAt };
      delete localChangedAt[a.blockId];
      return {
        ws: A.moveBlock(ws, a.blockId, a.start, a.end),
        state: { ...state, links, localChangedAt },
      };
    }
    case 'unscheduleTask':
      return { ws: A.setAutoSchedule(A.removeBlock(ws, a.blockId), a.taskId, false, ctx), state };
    case 'dropBlock':
      return { ws: A.removeBlock(ws, a.blockId), state };
    case 'habitInstanceDeleted':
      return { ws: A.deleteHabitInstance(A.removeBlock(ws, a.blockId), a.habitId, a.date), state };
    case 'renameTask': {
      const linkEntry = Object.values(state.links).find((l) => l.taskId === a.taskId);
      const ev = linkEntry ? events.get(linkEntry.eventId) : undefined;
      const links = { ...state.links };
      for (const l of Object.values(links)) {
        if (l.taskId === a.taskId && ev)
          links[l.blockId] = {
            ...l,
            written: { ...l.written, title: l.eventId === ev.id ? ev.title : l.written.title },
          };
      }
      return {
        ws: A.updateTask(ws, a.taskId, { title: a.title }, ctx),
        state: { ...state, links },
      };
    }
    case 'importTodo': {
      const e = a.event;
      const start = instantToZoned(e.start, tz);
      const qa = parseQuickAdd(todoRest(e.title), {
        today: start.date,
        projects: Object.values(ws.projects),
        sections: Object.values(ws.sections),
        labels: Object.values(ws.labels),
      });
      const minutes = Math.max(5, Math.round((Date.parse(e.end) - Date.parse(e.start)) / 60000));
      const due = e.allDay
        ? { date: start.date }
        : { date: start.date, time: formatHHMM(start.minutes) };
      const r = A.addTaskFromQuickAdd(ws, { ...qa, due }, {}, ctx);
      let next = A.updateTask(
        r.ws,
        r.task.id,
        {
          sourceEventId: e.allDay ? null : e.id,
          durationMin: e.allDay ? r.task.durationMin : minutes,
        },
        ctx,
      );
      if (!e.allDay) {
        next = A.upsertBlock(next, {
          id: `ext-${e.id}`,
          taskId: r.task.id,
          start: e.start,
          end: e.end,
          pinned: true,
          locked: false,
          source: 'external',
          busy: true,
        });
      }
      return { ws: next, state: { ...state, imported: { ...state.imported, [e.id]: r.task.id } } };
    }
    case 'moveExternal': {
      const b = ws.blocks[a.blockId];
      if (!b) return { ws, state };
      const z = instantToZoned(a.start, tz);
      let next = A.upsertBlock(ws, { ...b, start: a.start, end: a.end });
      next = A.updateTask(
        next,
        b.taskId,
        { due: { date: z.date, time: formatHHMM(z.minutes) } },
        ctx,
      );
      return { ws: next, state };
    }
    default:
      return { ws, state };
  }
}

async function applyPush(
  cal: CalendarApi,
  ws: Workspace,
  state: SyncState,
  a: SyncAction,
  nowIso: string,
  windowStart: string,
  windowEnd: string,
): Promise<SyncState> {
  if (a.type === 'create') {
    const block = ws.blocks[a.blockId]!;
    const task = ws.tasks[block.taskId];
    const done = !!task?.completed;
    if (state.pendingCreates[a.blockId]) {
      // A previous attempt may have created it: search for the marker first (idempotent retry).
      const marker = makeMarker(encodeMarkerId(block.taskId), block.id);
      const found = (
        await cal.listEvents('primary', windowStart, windowEnd, { fullText: marker })
      ).events.find((e) => {
        const m = parseMarker(e.description);
        return m && m.blockId === block.id && m.taskId === encodeMarkerId(block.taskId);
      });
      if (found) {
        const pending = { ...state.pendingCreates };
        delete pending[a.blockId];
        return {
          ...state,
          pendingCreates: pending,
          links: {
            ...state.links,
            [a.blockId]: {
              blockId: a.blockId,
              eventId: found.id,
              taskId: block.taskId,
              written: {
                title: found.title,
                start: found.start,
                end: found.end,
                busy: found.busy,
                done,
              },
              writtenAt: nowIso,
            },
          },
        };
      }
    }
    const pendingBefore = { ...state.pendingCreates, [a.blockId]: nowIso };
    state = { ...state, pendingCreates: pendingBefore };
    const created = await cal.createEvent(a.write);
    const pending = { ...state.pendingCreates };
    delete pending[a.blockId];
    return {
      ...state,
      pendingCreates: pending,
      links: {
        ...state.links,
        [a.blockId]: {
          blockId: a.blockId,
          eventId: created.id,
          taskId: block.taskId,
          written: writtenFromWrite(a.write, done),
          writtenAt: nowIso,
        },
      },
    };
  }
  if (a.type === 'update') {
    const block = ws.blocks[a.blockId];
    const task = block ? ws.tasks[block.taskId] : undefined;
    await cal.updateEvent(a.eventId, a.patch);
    const link = state.links[a.blockId]!;
    return {
      ...state,
      links: {
        ...state.links,
        [a.blockId]: {
          ...link,
          written: writtenFromWrite(a.write, !!task?.completed),
          writtenAt: nowIso,
        },
      },
    };
  }
  if (a.type === 'delete') {
    try {
      await cal.deleteEvent(a.eventId);
    } catch (e) {
      if ((e as { code?: string })?.code !== 'tool_error') throw e; // already gone
    }
    const links = { ...state.links };
    delete links[a.blockId];
    return { ...state, links };
  }
  return state;
}

/** Desired write for a block (re-exported for UI previews). */
export { desiredWrite };

/** Exponential backoff with jitter for the poller: 30 s, 1 min, 2 min … capped at 30 min. */
export function backoffMs(failures: number, random: () => number = Math.random): number {
  if (failures <= 0) return 0;
  const base = Math.min(30 * 60_000, 30_000 * 2 ** (failures - 1));
  return Math.round(base * (0.75 + random() * 0.5));
}
