/**
 * Two-way sync core (spec §4). Pure: (local state, remote snapshot, previous snapshot) → actions.
 *
 * The engine applies the pull actions to the workspace, re-runs the scheduler, then executes the
 * push actions against the calendar. Rules:
 * - One block = one single event on the primary calendar, tagged with a marker on the last
 *   description line. An event is app-owned only if it is in `links` AND its marker matches.
 *   Nothing else is ever edited or deleted. The only exception to "in links" is a create the app
 *   started itself (`pendingCreates`): an event carrying that block's marker, created after the
 *   attempt, is adopted instead of being created twice.
 * - Calendar → app: a moved/resized block is taken over and locked; a deleted block (or one whose
 *   marker the user edited) unschedules its task (autoSchedule off); a renamed block renames the
 *   task (✓ prefix ignored); `todo:`/`task:` events are imported once and never modified.
 * - Conflicts (both sides moved): the calendar wins over an app change queued before the last poll;
 *   otherwise the most recent change wins. Every conflict is logged.
 */
import type { Block, Habit, ID, ISOInstant, Task } from '../domain/models';
import type { BusyInterval } from '../scheduler/types';
import type { CalEvent, EventWrite } from './types';
import { buildDescription, DONE_PREFIX, makeMarker, parseMarker, stripDone } from './marker';

export interface WrittenState {
  /** The event title as last written/accepted (includes the ✓ prefix when done). */
  title: string;
  start: ISOInstant;
  end: ISOInstant;
  busy: boolean;
  done: boolean;
  /** Last written description and colour (absent on links made before these were tracked). */
  description?: string;
  colorId?: string;
}

export interface BlockLink {
  blockId: ID;
  eventId: string;
  taskId: ID;
  written: WrittenState;
  writtenAt: ISOInstant;
}

export interface SyncLogEntry {
  at: ISOInstant;
  kind: 'conflict' | 'pull' | 'push' | 'import' | 'info' | 'error';
  message: string;
}

export interface ReconcileLocal {
  tasks: Record<ID, Task>;
  blocks: Record<ID, Block>;
  habits?: Record<ID, Habit>;
  links: Record<ID, BlockLink>;
  /** todo:/task: events already imported: eventId → taskId. */
  imported: Record<string, ID>;
  now: ISOInstant;
  windowStart: ISOInstant;
  windowEnd: ISOInstant;
  lastPollAt: ISOInstant | null;
  /** When each block last changed locally (for conflict resolution). */
  localChangedAt?: Record<ID, ISOInstant>;
  /** Creates the app started and may not have heard back about: blockId → first attempt time. */
  pendingCreates?: Record<ID, ISOInstant>;
  colorId: string;
}

export interface ReconcileRemote {
  /** Events in the polling window, from the primary and the owner's other calendars. */
  events: CalEvent[];
  /**
   * Event ids that were looked up individually and not found. When given, a linked or imported
   * event that is absent from `events` counts as deleted only if listed here.
   */
  missingConfirmed?: string[];
}

export type SyncAction =
  | { type: 'create'; blockId: ID; write: EventWrite }
  | { type: 'update'; blockId: ID; eventId: string; patch: Partial<EventWrite>; write: EventWrite }
  | { type: 'delete'; blockId: ID; eventId: string }
  | { type: 'link'; blockId: ID; eventId: string; taskId: ID; written: WrittenState }
  | { type: 'unlink'; blockId: ID }
  | { type: 'moveBlock'; blockId: ID; start: ISOInstant; end: ISOInstant }
  | { type: 'unscheduleTask'; taskId: ID; blockId: ID }
  | { type: 'dropBlock'; blockId: ID }
  | { type: 'habitInstanceDeleted'; habitId: ID; date: string; blockId: ID }
  | { type: 'renameTask'; taskId: ID; title: string }
  | { type: 'importTodo'; event: CalEvent }
  | { type: 'moveExternal'; blockId: ID; start: ISOInstant; end: ISOInstant }
  | { type: 'restoreExternal'; taskId: ID; event: CalEvent }
  | { type: 'log'; entry: SyncLogEntry };

export const PULL_TYPES = new Set<SyncAction['type']>([
  'link',
  'unlink',
  'moveBlock',
  'unscheduleTask',
  'dropBlock',
  'habitInstanceDeleted',
  'renameTask',
  'importTodo',
  'moveExternal',
  'restoreExternal',
]);
export const PUSH_TYPES = new Set<SyncAction['type']>(['create', 'update', 'delete']);

const TODO_RE = /^\s*(todo|task)\s*:\s*/i;
/** Allowed clock skew when matching an adopted event's creation time to our create attempt. */
/** How long a create whose block is unknown here waits before its event is removed. */
const ORPHAN_GRACE_MS = 15 * 60_000;
const ADOPT_SKEW_MS = 5 * 60_000;

/**
 * Marker ids can't contain ':' or whitespace (the marker is `1-2task:<task>:<block>`): reversible
 * percent-style encoding with `~` (so `habit:run` → `habit~3Arun`). Ids made of letters, digits,
 * `-`, `_` and `.` are unchanged.
 */
export function encodeMarkerId(id: string): string {
  return encodeURIComponent(id)
    .replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%/g, '~');
}

export function isTodoTitle(title: string): boolean {
  return TODO_RE.test(title);
}

export function todoRest(title: string): string {
  return title.replace(TODO_RE, '').trim();
}

function markerOf(block: Block): string {
  return makeMarker(encodeMarkerId(block.taskId), encodeMarkerId(block.id));
}

function markerMatches(ev: CalEvent, taskId: ID, blockId: ID): boolean {
  const m = parseMarker(ev.description);
  return !!m && m.taskId === encodeMarkerId(taskId) && m.blockId === encodeMarkerId(blockId);
}

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);

/** What the event for `block` should look like. */
export function desiredWrite(
  block: Block,
  task: Task | undefined,
  habit: Habit | undefined,
  colorId: string,
): EventWrite {
  const done = !!task?.completed || !!block.doneAt;
  const title = habit ? habit.title : `${done ? DONE_PREFIX : ''}${task?.title ?? ''}`;
  const notes = habit ? '' : (task?.description ?? '');
  return {
    title,
    description: buildDescription(notes, markerOf(block)),
    start: block.start,
    end: block.end,
    busy: done ? false : (block.busy ?? true),
    colorId,
  };
}

export function writtenFromWrite(w: EventWrite, done: boolean): WrittenState {
  return {
    title: w.title,
    start: w.start,
    end: w.end,
    busy: w.busy,
    done,
    description: w.description,
    ...(w.colorId !== undefined ? { colorId: w.colorId } : {}),
  };
}

const normText = (s: string) => s.replace(/\r\n/g, '\n').trim();

/** FNV-1a (32-bit) of a string, as 8 hex digits. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
const HASHED = /^h:[0-9a-f]{8}$/;

/**
 * The stored form of a written description: a short hash of the normalized text. Only change
 * detection needs it, and it keeps the sync document small (a real description always ends with
 * the marker line, so it can never look like a hash).
 */
export function compactDescription(description: string): string {
  return `h:${fnv1a(normText(description))}`;
}

function patchFor(desired: EventWrite, base: WrittenState): Partial<EventWrite> {
  const patch: Partial<EventWrite> = {};
  if (desired.title !== base.title) patch.title = desired.title;
  // Always send both times together: the connector keeps the old duration on a start-only
  // update, which would stretch the event and read back as a user move.
  if (ms(desired.start) !== ms(base.start) || ms(desired.end) !== ms(base.end)) {
    patch.start = desired.start;
    patch.end = desired.end;
  }
  if (desired.busy !== base.busy) patch.busy = desired.busy;
  if (base.description !== undefined) {
    const changed = HASHED.test(base.description)
      ? compactDescription(desired.description) !== base.description
      : normText(desired.description) !== normText(base.description);
    if (changed) patch.description = desired.description;
  }
  if (
    base.colorId !== undefined &&
    desired.colorId !== undefined &&
    desired.colorId !== base.colorId
  )
    patch.colorId = desired.colorId;
  return patch;
}

function overlapsWindow(start: string, end: string, l: ReconcileLocal): boolean {
  return ms(end) > ms(l.windowStart) && ms(start) < ms(l.windowEnd);
}

export function reconcile(
  local: ReconcileLocal,
  remote: ReconcileRemote,
  previous: Record<string, CalEvent>,
): SyncAction[] {
  const actions: SyncAction[] = [];
  const log = (kind: SyncLogEntry['kind'], message: string) =>
    actions.push({ type: 'log', entry: { at: local.now, kind, message } });
  const byId = new Map(remote.events.map((e) => [e.id, e]));
  const linkedEvents = new Set(Object.values(local.links).map((l) => l.eventId));
  const linkedBlocks = new Set(Object.keys(local.links));
  const habitOf = (b: Block | undefined) => (b?.habitId ? local.habits?.[b.habitId] : undefined);
  const confirmedMissing = (eventId: string, inWindow: boolean, cancelled: boolean) =>
    cancelled || (remote.missingConfirmed ? remote.missingConfirmed.includes(eventId) : inWindow);

  const offCalendar = (
    block: Block | undefined,
    task: Task | undefined,
    habit: Habit | undefined,
    why: string,
  ) => {
    if (!block) return;
    if (habit && block.habitId && block.habitDate) {
      actions.push({
        type: 'habitInstanceDeleted',
        habitId: block.habitId,
        date: block.habitDate,
        blockId: block.id,
      });
      log('pull', `"${habit.title}" ${why}; placing it again`);
    } else if (task && !task.completed && !block.doneAt) {
      actions.push({ type: 'unscheduleTask', taskId: task.id, blockId: block.id });
      log('pull', `"${task.title}" ${why}; it stays in your list, off the calendar`);
    } else {
      actions.push({ type: 'dropBlock', blockId: block.id });
    }
  };

  // ---- Linked blocks ----------------------------------------------------------------------
  for (const link of Object.values(local.links).sort((a, b) =>
    a.blockId.localeCompare(b.blockId),
  )) {
    const block = local.blocks[link.blockId];
    const task = local.tasks[link.taskId];
    const habit = habitOf(block);
    const ev = byId.get(link.eventId);

    if (ev && !ev.cancelled) {
      if (!markerMatches(ev, link.taskId, link.blockId)) {
        // The user edited our marker: the event is theirs now. Stop managing it, and don't recreate it.
        actions.push({ type: 'unlink', blockId: link.blockId });
        offCalendar(block, task, habit, 'was edited in your calendar (its 1-2Task tag changed)');
        continue;
      }
      if (!block || (!task && !habit)) {
        actions.push({ type: 'delete', blockId: link.blockId, eventId: link.eventId });
        continue;
      }

      const base: WrittenState = { ...link.written };
      let effective: Block = block;
      let effectiveTask: Task | undefined = task;

      // Time: moved/resized in the calendar?
      const remoteMoved =
        ms(ev.start) !== ms(link.written.start) || ms(ev.end) !== ms(link.written.end);
      const localMoved =
        ms(block.start) !== ms(link.written.start) || ms(block.end) !== ms(link.written.end);
      const sameAsLocal = ms(ev.start) === ms(block.start) && ms(ev.end) === ms(block.end);
      if (remoteMoved && sameAsLocal) {
        // The calendar already has our new time (e.g. an update whose response was lost): accept it.
        base.start = ev.start;
        base.end = ev.end;
        actions.push({
          type: 'link',
          blockId: block.id,
          eventId: link.eventId,
          taskId: link.taskId,
          written: { ...base },
        });
      } else if (remoteMoved) {
        let calendarWins = true;
        if (localMoved) {
          const localAt = local.localChangedAt?.[block.id];
          if (localAt && (!local.lastPollAt || ms(localAt) > ms(local.lastPollAt))) {
            calendarWins = !!ev.updated && ms(ev.updated) > ms(localAt);
          }
          log(
            'conflict',
            `"${task?.title ?? habit?.title ?? ''}" was moved in both the app and the calendar; ${calendarWins ? 'kept the calendar time' : 'kept the app time'}`,
          );
        }
        if (calendarWins) {
          actions.push({ type: 'moveBlock', blockId: block.id, start: ev.start, end: ev.end });
          effective = { ...block, start: ev.start, end: ev.end, locked: true };
          base.start = ev.start;
          base.end = ev.end;
          if (!localMoved)
            log('pull', `Moved "${task?.title ?? habit?.title ?? ''}" to match the calendar`);
        }
      }

      // Title: renamed in the calendar?
      if (task) {
        const remoteTitle = stripDone(ev.title).trim();
        const writtenTitle = stripDone(link.written.title).trim();
        if (remoteTitle && remoteTitle !== writtenTitle) {
          if (remoteTitle === task.title) {
            base.title = ev.title; // already matches the app (lost response): accept quietly
          } else {
            const localRenamed = task.title !== writtenTitle;
            const calendarWins =
              !localRenamed || (!!ev.updated && ms(ev.updated) > ms(task.updatedAt));
            if (localRenamed)
              log(
                'conflict',
                `"${task.title}" was renamed in both places; kept ${calendarWins ? 'the calendar' : 'the app'} name`,
              );
            if (calendarWins) {
              actions.push({ type: 'renameTask', taskId: task.id, title: remoteTitle });
              effectiveTask = { ...task, title: remoteTitle };
              base.title = ev.title;
              log('pull', `Renamed a task to "${remoteTitle}" to match the calendar`);
            }
          }
        }
      }

      const desired = desiredWrite(effective, effectiveTask, habit, local.colorId);
      const patch = patchFor(desired, base);
      if (Object.keys(patch).length > 0) {
        actions.push({
          type: 'update',
          blockId: block.id,
          eventId: link.eventId,
          patch,
          write: desired,
        });
      }
      continue;
    }

    // Event missing (or cancelled).
    const inWindow = overlapsWindow(link.written.start, link.written.end, local);
    if (!confirmedMissing(link.eventId, inWindow, !!ev?.cancelled)) {
      if (!inWindow && ms(link.written.end) <= ms(local.windowStart))
        actions.push({ type: 'unlink', blockId: link.blockId });
      continue;
    }
    actions.push({ type: 'unlink', blockId: link.blockId });
    offCalendar(block, task, habit, 'was removed from the calendar');
  }

  // ---- Our own creates whose response we never got (adopt instead of duplicating) ------------
  const adopted = new Set<ID>();
  const pending = local.pendingCreates ?? {};
  const orphans = remote.events
    .filter((e) => !e.cancelled && !linkedEvents.has(e.id) && parseMarker(e.description))
    .sort((a, b) => (ms(a.created) || 0) - (ms(b.created) || 0) || a.id.localeCompare(b.id));
  for (const ev of orphans) {
    const m = parseMarker(ev.description)!;
    const block = Object.values(local.blocks).find((b) => encodeMarkerId(b.id) === m.blockId);
    if (!block) {
      // A create we started whose block is gone (task deleted or re-planned before we got the
      // response): the event is ours, so remove it instead of leaving it unlinked forever.
      const pendingId = Object.keys(pending).find((id) => encodeMarkerId(id) === m.blockId);
      const created = ms(ev.created ?? ev.updated);
      // Wait a while first: with several devices, the block may simply not have reached this
      // device yet.
      if (
        pendingId &&
        !local.blocks[pendingId] &&
        ms(local.now) - ms(pending[pendingId]!) > ORPHAN_GRACE_MS &&
        !(Number.isFinite(created) && created < ms(pending[pendingId]!) - ADOPT_SKEW_MS)
      )
        actions.push({ type: 'delete', blockId: pendingId, eventId: ev.id });
      continue;
    }
    if (linkedBlocks.has(block.id) || adopted.has(block.id)) continue;
    if (encodeMarkerId(block.taskId) !== m.taskId) continue;
    const since = pending[block.id];
    if (!since) continue; // not a create we started: never take over someone's event
    const created = ms(ev.created ?? ev.updated);
    if (Number.isFinite(created) && created < ms(since) - ADOPT_SKEW_MS) continue;
    const task = local.tasks[block.taskId];
    adopted.add(block.id);
    actions.push({
      type: 'link',
      blockId: block.id,
      eventId: ev.id,
      taskId: block.taskId,
      written: {
        title: ev.title,
        start: ev.start,
        end: ev.end,
        busy: ev.busy,
        done: !!task?.completed,
        description: ev.description,
      },
    });
  }

  // ---- New blocks → create -------------------------------------------------------------------
  const blocks = Object.values(local.blocks).sort(
    (a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id),
  );
  for (const block of blocks) {
    if (linkedBlocks.has(block.id) || adopted.has(block.id)) continue;
    if (block.source === 'external' || block.doneAt) continue;
    if (ms(block.end) <= ms(local.now) || ms(block.start) >= ms(local.windowEnd)) continue;
    const task = local.tasks[block.taskId];
    const habit = habitOf(block);
    if (!habit && (!task || task.completed)) continue;
    const write = desiredWrite(block, task, habit, local.colorId);
    const m = parseMarker(write.description);
    if (!m || m.blockId !== encodeMarkerId(block.id)) {
      log('error', `Skipped a block whose tag can't be read back (${block.id})`);
      continue;
    }
    actions.push({ type: 'create', blockId: block.id, write });
  }

  // ---- todo: / task: events ------------------------------------------------------------------
  for (const ev of remote.events) {
    if (ev.cancelled || !isTodoTitle(ev.title) || parseMarker(ev.description)) continue;
    if (local.imported[ev.id]) continue;
    if (!todoRest(ev.title)) continue;
    actions.push({ type: 'importTodo', event: ev });
    log('import', `Imported "${todoRest(ev.title)}" from your calendar`);
  }

  // Imported source events: follow moves, rebuild a lost block, drop it only if the event is gone.
  for (const [eventId, taskId] of Object.entries(local.imported).sort()) {
    const task = local.tasks[taskId];
    if (!task || task.completed) continue;
    const ext = Object.values(local.blocks).find(
      (b) => b.taskId === taskId && b.source === 'external',
    );
    const ev = byId.get(eventId);
    if (ev && !ev.cancelled) {
      if (ev.allDay) continue;
      if (!ext) actions.push({ type: 'restoreExternal', taskId, event: ev });
      else if (ms(ev.start) !== ms(ext.start) || ms(ev.end) !== ms(ext.end))
        actions.push({ type: 'moveExternal', blockId: ext.id, start: ev.start, end: ev.end });
      continue;
    }
    if (!ext) continue;
    const wasInWindow = !!previous[eventId] && overlapsWindow(ext.start, ext.end, local);
    if (confirmedMissing(eventId, wasInWindow, !!ev?.cancelled)) {
      actions.push({ type: 'dropBlock', blockId: ext.id });
      log('pull', `The calendar event for "${task.title}" is gone; the task stays`);
    }
  }

  return actions;
}

/** Busy intervals for the scheduler: busy, not declined/cancelled, not app-owned, not imported sources. */
export function busyFromEvents(
  events: CalEvent[],
  links: Record<ID, BlockLink>,
  imported: Record<string, ID>,
): BusyInterval[] {
  const ours = new Set(Object.values(links).map((l) => l.eventId));
  return events
    .filter(
      (e) =>
        e.busy &&
        !e.declined &&
        !e.cancelled &&
        !ours.has(e.id) &&
        !parseMarker(e.description) &&
        !imported[e.id] &&
        ms(e.end) > ms(e.start),
    )
    .map((e) => ({ start: e.start, end: e.end, id: e.id }))
    .sort((a, b) => a.start.localeCompare(b.start));
}
