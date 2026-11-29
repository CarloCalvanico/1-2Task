/**
 * One sync pass: fetch → pull (calendar → app) → re-plan → push (app → calendar).
 *
 * Async and side-effecting only through the injected CalendarApi/BusyApi; workspace and sync state
 * go in and come out as values, so the store decides what to commit. Poll cadence, visibility and
 * backoff timers live in the app store (src/ui/store/appStore.ts: start/syncNow).
 */
import type { Block, ID, Workspace } from '../domain/models';
import type { BusyInterval } from '../scheduler/types';
import type { PlanResult } from '../scheduler/types';
import type { BusyApi, CalEvent, CalendarApi } from './types';
import { isNotFoundError } from './types';
import {
  busyFromEvents,
  compactDescription,
  desiredWrite,
  encodeMarkerId,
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
import * as A from '../domain/actions';
import { parseQuickAdd } from '../domain/quickadd';
import { addMinutes, formatHHMM, instantToZoned } from '../domain/time';

export interface WriteFailure {
  count: number;
  at: string;
}

export interface SyncState {
  links: Record<ID, BlockLink>;
  /** Previous poll's events of interest (linked, imported, todo, marked), keyed by id. */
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
  /** Blocks whose writes keep failing: retried with per-block backoff. */
  writeFailures: Record<ID, WriteFailure>;
  /** Rotates which missing linked events get looked up when there are many. */
  verifyCursor: number;
  log: SyncLogEntry[];
  outlook: 'unknown' | 'ok' | 'unavailable' | 'off';
  failures: number;
  /** Busy time from the last good pass (upcoming only), so offline plans still avoid meetings. */
  busy: { start: string; end: string }[];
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
    writeFailures: {},
    verifyCursor: 0,
    log: [],
    outlook: 'unknown',
    failures: 0,
    busy: [],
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
  /**
   * Called (and awaited) before each new create, after the attempt is recorded: storing it
   * durably lets another device that takes over mid-pass adopt the event instead of creating it
   * again. A rejection skips this create for now.
   */
  beforeCreate?: (blockId: ID, at: string) => Promise<void>;
  /** Checked before every calendar write: false (e.g. the lease lapsed) stops pushing. */
  canWrite?: () => boolean;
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
const PENDING_TTL_MS = 3 * 24 * 3600_000;

export function isRetryable(e: unknown): boolean {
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

/** Per-block retry delay after `count` consecutive failures: none for 2, then 30 min doubling, max 6 h. */
export function writeBackoffMs(count: number): number {
  if (count < 3) return 0;
  return Math.min(6 * 3600_000, 30 * 60_000 * 2 ** (count - 3));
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
  const nowMs = now.getTime();
  const settings = ws0.settings;
  const tz = settings.scheduler.timeZone;
  const windowStart = addMinutes(now, -settings.sync.windowPastDays * 1440).toISOString();
  const windowEnd = addMinutes(now, settings.sync.windowFutureDays * 1440).toISOString();
  let ws = ws0;
  let state: SyncState = {
    ...emptySyncState(),
    ...state0,
    links: { ...state0.links },
    imported: { ...state0.imported },
    localChangedAt: { ...state0.localChangedAt },
    pendingCreates: { ...(state0.pendingCreates ?? {}) },
    writeFailures: { ...(state0.writeFailures ?? {}) },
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

  // ---- Own calendars (refreshed daily; a calendar whose probe fails keeps its previous status) ----
  const stale =
    !state.ownCalendarsCheckedAt ||
    nowMs - Date.parse(state.ownCalendarsCheckedAt) > OWN_CAL_TTL_MS;
  if (!state.ownCalendars || stale) {
    try {
      const cals = await cal.listCalendars();
      const previous = new Set(state.ownCalendars ?? []);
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
          if (previous.has(c.id)) own.push(c.id);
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
  const failedCalendars = new Set<string>();
  try {
    for (const e of (await cal.listEvents('primary', windowStart, windowEnd)).events)
      seen.set(e.id, e);
  } catch (e) {
    state.failures += 1;
    log('error', `Calendar unreachable: ${errMessage(e)}`);
    const busy = [
      ...busyFromEvents(
        [...Object.values(state.snapshot), ...outlookEvents],
        state.links,
        state.imported,
      ),
      ...(state.busy ?? []),
    ];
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
      failedCalendars.add(calId);
      errors.push(`Couldn't read calendar ${calId}: ${errMessage(e)}`);
    }
  }
  const events = [...seen.values()];

  // ---- Look up events that dropped out of the listing before concluding they were deleted ----
  const missingConfirmed: string[] = [];
  const lookup = async (eventId: string, calendarId?: string) => {
    try {
      const e = await cal.getEvent(eventId, calendarId);
      if (e && !e.cancelled) {
        events.push(e);
        seen.set(e.id, e);
      } else missingConfirmed.push(eventId);
    } catch {
      /* unknown (quota, network…): don't conclude deletion */
    }
  };
  const missingLinks = Object.values(state.links)
    .filter(
      (l) =>
        !seen.has(l.eventId) &&
        Date.parse(l.written.end) > Date.parse(windowStart) &&
        Date.parse(l.written.start) < Date.parse(windowEnd),
    )
    .sort((a, b) => a.blockId.localeCompare(b.blockId));
  const start = missingLinks.length ? state.verifyCursor % missingLinks.length : 0;
  const toVerify = [...missingLinks.slice(start), ...missingLinks.slice(0, start)].slice(
    0,
    MAX_VERIFY,
  );
  for (const l of toVerify) await lookup(l.eventId);
  state.verifyCursor = missingLinks.length > MAX_VERIFY ? state.verifyCursor + MAX_VERIFY : 0;
  // Imported todo: events that dropped out of the listing: look up only those still in the window
  // whose task is open (a bounded number per pass), so the cost doesn't grow with history.
  const inWindow = (e: CalEvent) =>
    Date.parse(e.end) > Date.parse(windowStart) && Date.parse(e.start) < Date.parse(windowEnd);
  const importedToCheck = Object.entries(state.imported)
    .filter(([eventId, taskId]) => {
      const snap = state.snapshot[eventId];
      const task = ws.tasks[taskId];
      // An event whose calendar failed to list is unknown this time: don't spend a lookup on it.
      if (!snap || (snap.calendarId && failedCalendars.has(snap.calendarId))) return false;
      return !seen.has(eventId) && inWindow(snap) && !!task && !task.completed;
    })
    .slice(0, MAX_VERIFY);
  for (const [eventId] of importedToCheck)
    await lookup(eventId, state.snapshot[eventId]?.calendarId);
  const remote = { events, missingConfirmed };

  // Forget stale create attempts. A record whose block is gone is kept (until the TTL) so an event
  // from a create whose response was lost can still be found and removed.
  for (const [id, at] of Object.entries(state.pendingCreates)) {
    if (nowMs - Date.parse(at) > PENDING_TTL_MS) delete state.pendingCreates[id];
  }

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
    pendingCreates: state.pendingCreates,
    colorId: settings.sync.colorId,
  });

  // ---- Pull ----
  const pulls = reconcile(localOf(), remote, state.snapshot).filter(
    (a) => PULL_TYPES.has(a.type) || a.type === 'log',
  );
  let pulled = 0;
  for (const a of pulls) {
    if (a.type === 'log') {
      logs.push(a.entry);
      continue;
    }
    pulled += 1;
    ({ ws, state } = applyPull(ws, state, a, seen, ctx, tz));
  }

  // ---- Re-plan with fresh busy time ----
  const busy = busyFromEvents([...events, ...outlookEvents], state.links, state.imported);
  const result = replan(busy);
  const lastBusy = busy
    .filter((b) => Date.parse(b.end) > nowMs)
    .map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() }));

  // ---- Push ----
  const pushes = reconcile(localOf(), remote, state.snapshot).filter(
    (a) => PUSH_TYPES.has(a.type) || a.type === 'log',
  );
  let pushed = 0;
  let status: SyncStatus = 'ok';
  for (const action of pushes) {
    if (action.type === 'log') {
      logs.push(action.entry);
      continue;
    }
    const a = action as Extract<SyncAction, { type: 'create' | 'update' | 'delete' }>;
    if (deps.canWrite && !deps.canWrite()) {
      status = 'partial';
      break; // another tab or device may be syncing now
    }
    const fail = state.writeFailures[a.blockId];
    if (fail && nowMs - Date.parse(fail.at) < writeBackoffMs(fail.count)) {
      status = 'partial';
      continue; // backing off this block
    }
    const retry = a.type === 'create' && !!state.pendingCreates[a.blockId];
    if (a.type === 'create' && !retry) {
      // Remember the attempt BEFORE calling, so a lost response leads to a marker search next time.
      state = { ...state, pendingCreates: { ...state.pendingCreates, [a.blockId]: nowIso } };
      if (deps.beforeCreate) {
        try {
          await deps.beforeCreate(a.blockId, nowIso);
        } catch (e) {
          status = 'partial';
          errors.push(errMessage(e));
          continue; // not stored durably: don't create yet
        }
      }
    }
    try {
      state = await applyPush(cal, ws, state, a, nowIso, windowStart, windowEnd, retry);
      pushed += 1;
      if (state.writeFailures[a.blockId]) {
        const wf = { ...state.writeFailures };
        delete wf[a.blockId];
        state = { ...state, writeFailures: wf };
      }
    } catch (e) {
      status = 'partial';
      errors.push(errMessage(e));
      const count = (fail?.count ?? 0) + 1;
      state = {
        ...state,
        writeFailures: { ...state.writeFailures, [a.blockId]: { count, at: nowIso } },
      };
      if (count === 1 || count === 3)
        log('error', `Couldn't update the calendar: ${errMessage(e)}`);
      // A plain network failure (no code or status) means we're offline: stop this pass.
      if (!(e && typeof e === 'object' && ('code' in e || 'status' in e))) break;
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
  // Keep imported events we couldn't see this time (failed calendar) so they can be checked later,
  // but only while they overlap the window: far-past ones are forgotten (their `imported` entry
  // stays, so they're never imported twice).
  for (const id of Object.keys(state.imported)) {
    const prev = state.snapshot[id];
    if (!snapshot[id] && prev && inWindow(prev) && !missingConfirmed.includes(id))
      snapshot[id] = prev;
  }
  state = {
    ...state,
    snapshot,
    busy: lastBusy,
    lastPollAt: nowIso,
    lastSyncedAt: status === 'ok' ? nowIso : state.lastSyncedAt,
    failures: status === 'ok' ? 0 : state.failures + 1,
  };
  state = compactState(state, ws, windowStart);
  // Forget stamps and failure records for blocks that no longer exist.
  for (const id of Object.keys(state.localChangedAt))
    if (!ws.blocks[id]) delete state.localChangedAt[id];
  for (const id of Object.keys(state.writeFailures))
    if (!ws.blocks[id] && !state.links[id]) delete state.writeFailures[id];
  return { ws, state: pushLog(state, logs), status, pulled, pushed, errors, plan: result };
}

/**
 * Keeps the stored sync document small and bounded (one db document holds it, max 256 KiB):
 * - written descriptions become a short hash (only change detection needs them);
 * - snapshot events keep only their marker line instead of the full description;
 * - links of blocks that ended before the window are forgotten (the events stay in the calendar as
 *   history; nothing is deleted). A link whose block is gone is kept so its delete still happens.
 */
function compactState(state: SyncState, ws: Workspace, windowStart: string): SyncState {
  const startMs = Date.parse(windowStart);
  const links: SyncState['links'] = {};
  for (const [id, l] of Object.entries(state.links)) {
    const block = ws.blocks[id];
    const past = !!block && Date.parse(block.end) < startMs && Date.parse(l.written.end) < startMs;
    if (past) continue;
    const d = l.written.description;
    links[id] =
      d !== undefined && !/^h:[0-9a-f]{8}$/.test(d)
        ? { ...l, written: { ...l.written, description: compactDescription(d) } }
        : l;
  }
  const snapshot: SyncState['snapshot'] = {};
  for (const [id, e] of Object.entries(state.snapshot)) {
    const m = parseMarker(e.description);
    snapshot[id] = { ...e, description: m ? makeMarker(m.taskId, m.blockId) : '' };
  }
  return { ...state, links, snapshot };
}

function externalBlock(taskId: ID, e: CalEvent): Block {
  return {
    id: `ext-${e.id}`,
    taskId,
    start: e.start,
    end: e.end,
    pinned: true,
    locked: false,
    source: 'external',
    busy: true,
  };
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
    case 'link': {
      const pending = { ...state.pendingCreates };
      delete pending[a.blockId];
      return {
        ws,
        state: {
          ...state,
          pendingCreates: pending,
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
    }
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
      const links = { ...state.links };
      for (const l of Object.values(links)) {
        const ev = events.get(l.eventId);
        if (l.taskId === a.taskId && ev)
          links[l.blockId] = { ...l, written: { ...l.written, title: ev.title } };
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
      if (!e.allDay) next = A.upsertBlock(next, externalBlock(r.task.id, e));
      return { ws: next, state: { ...state, imported: { ...state.imported, [e.id]: r.task.id } } };
    }
    case 'restoreExternal': {
      const z = instantToZoned(a.event.start, tz);
      let next = A.upsertBlock(ws, externalBlock(a.taskId, a.event));
      next = A.updateTask(
        next,
        a.taskId,
        { due: { date: z.date, time: formatHHMM(z.minutes) } },
        ctx,
      );
      return { ws: next, state };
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
  retry = false,
): Promise<SyncState> {
  const clearPending = (s: SyncState, blockId: ID): SyncState => {
    const pending = { ...s.pendingCreates };
    delete pending[blockId];
    return { ...s, pendingCreates: pending };
  };
  if (a.type === 'create') {
    const block = ws.blocks[a.blockId]!;
    const task = ws.tasks[block.taskId];
    const done = !!task?.completed || !!block.doneAt;
    if (retry) {
      // A previous attempt may have created it: search for the marker first (idempotent retry).
      const marker = makeMarker(encodeMarkerId(block.taskId), encodeMarkerId(block.id));
      const found = (
        await cal.listEvents('primary', windowStart, windowEnd, { fullText: marker })
      ).events.find((e) => {
        const m = parseMarker(e.description);
        return (
          m && m.blockId === encodeMarkerId(block.id) && m.taskId === encodeMarkerId(block.taskId)
        );
      });
      if (found) {
        return clearPending(
          {
            ...state,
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
                  description: found.description,
                },
                writtenAt: nowIso,
              },
            },
          },
          a.blockId,
        );
      }
    }
    const created = await cal.createEvent(a.write);
    if (!created?.id)
      throw { code: 'upstream_error', message: 'The calendar created an event but returned no id' };
    return clearPending(
      {
        ...state,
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
      },
      a.blockId,
    );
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
          written: writtenFromWrite(a.write, !!task?.completed || !!block?.doneAt),
          writtenAt: nowIso,
        },
      },
    };
  }
  if (a.type === 'delete') {
    try {
      await cal.deleteEvent(a.eventId);
    } catch (e) {
      if (!isNotFoundError(e)) throw e; // only "already gone" counts as done
    }
    const links = { ...state.links };
    delete links[a.blockId];
    return clearPending({ ...state, links }, a.blockId);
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

/**
 * Whether an extra sync (on focus or when the page becomes visible) may run now: always when the
 * last pass was healthy; after failures only once the shortest backoff has passed, so a
 * rate-limited connector isn't hit on every tab switch.
 */
export function retryAllowed(
  state: Pick<SyncState, 'failures' | 'lastPollAt'>,
  nowMs: number,
): boolean {
  if (state.failures <= 0 || !state.lastPollAt) return true;
  return nowMs - Date.parse(state.lastPollAt) >= backoffMs(state.failures, () => 0);
}

/**
 * Three-way merge of sync state, so a device folds in what others stored since it last loaded or
 * saved (`base`) without losing its own records:
 * - links, pending creates and imports: per entry, this device's change wins, otherwise storage's
 *   (including removals);
 * - change stamps: the newest per block;
 * - the rest (snapshot, log, poll times, busy): this device's own, or storage's when
 *   `adoptScalars` (a follower mirroring the leader, or a device that just took over) — except the
 *   failure count, which paces this device's own polling.
 */
export function mergeSyncThreeWay(
  base: SyncState,
  mine: SyncState,
  stored: SyncState,
  opts: { adoptScalars: boolean },
): SyncState {
  const map = <T>(b: Record<string, T>, m: Record<string, T>, t: Record<string, T>) => {
    const out: Record<string, T> = {};
    for (const k of new Set([...Object.keys(b), ...Object.keys(m), ...Object.keys(t)])) {
      const changedHere = JSON.stringify(m[k]) !== JSON.stringify(b[k]);
      const v = changedHere ? m[k] : t[k];
      if (v !== undefined) out[k] = v;
    }
    return out;
  };
  const localChangedAt = { ...stored.localChangedAt };
  for (const [k, v] of Object.entries(mine.localChangedAt))
    if (!localChangedAt[k] || v > localChangedAt[k]!) localChangedAt[k] = v;
  const scalars = opts.adoptScalars ? { ...stored, failures: mine.failures } : mine;
  return {
    ...emptySyncState(),
    ...scalars,
    links: map(base.links ?? {}, mine.links ?? {}, stored.links ?? {}),
    pendingCreates: map(
      base.pendingCreates ?? {},
      mine.pendingCreates ?? {},
      stored.pendingCreates ?? {},
    ),
    imported: map(base.imported ?? {}, mine.imported ?? {}, stored.imported ?? {}),
    localChangedAt,
  };
}
