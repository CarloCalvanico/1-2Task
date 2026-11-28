/**
 * Two-way sync core (spec §4). Pure: (local state, remote snapshot, previous snapshot) → actions.
 *
 * The engine applies the pull actions to the workspace, re-runs the scheduler, then executes the
 * push actions against the calendar. Rules:
 * - One block = one single event on the primary calendar, tagged with a marker on the last
 *   description line. An event is app-owned only if it is in `links` AND its marker matches.
 *   Nothing else is ever edited or deleted.
 * - Calendar → app: a moved/resized block is taken over and locked; a deleted block unschedules its
 *   task (autoSchedule off); a renamed block renames the task (✓ prefix ignored); `todo:`/`task:`
 *   events are imported once and never modified.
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
  colorId: string;
}

export interface ReconcileRemote {
  /** Events in the polling window, from the primary and the owner's other calendars. */
  events: CalEvent[];
  /**
   * Linked event ids that were looked up individually and not found. When given, a linked event
   * that is absent from `events` counts as deleted only if listed here.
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
]);
export const PUSH_TYPES = new Set<SyncAction['type']>(['create', 'update', 'delete']);

const TODO_RE = /^\s*(todo|task)\s*:\s*/i;

/** Marker ids can't contain ':' (habit blocks use `habit:<id>` task ids). */
export function encodeMarkerId(id: string): string {
  return id.replace(/:/g, '~');
}

export function isTodoTitle(title: string): boolean {
  return TODO_RE.test(title);
}

export function todoRest(title: string): string {
  return title.replace(TODO_RE, '').trim();
}

/** What the event for `block` should look like. */
export function desiredWrite(
  block: Block,
  task: Task | undefined,
  habit: Habit | undefined,
  colorId: string,
): EventWrite {
  const done = !!task?.completed;
  const title = habit ? habit.title : `${done ? DONE_PREFIX : ''}${task?.title ?? ''}`;
  const notes = habit ? '' : (task?.description ?? '');
  return {
    title,
    description: buildDescription(notes, makeMarker(encodeMarkerId(block.taskId), block.id)),
    start: block.start,
    end: block.end,
    busy: done ? false : (block.busy ?? true),
    colorId,
  };
}

export function writtenFromWrite(w: EventWrite, done: boolean): WrittenState {
  return { title: w.title, start: w.start, end: w.end, busy: w.busy, done };
}

function patchFor(desired: EventWrite, base: WrittenState): Partial<EventWrite> {
  const patch: Partial<EventWrite> = {};
  if (desired.title !== base.title) patch.title = desired.title;
  if (desired.start !== base.start) patch.start = desired.start;
  if (desired.end !== base.end) patch.end = desired.end;
  if (desired.busy !== base.busy) patch.busy = desired.busy;
  return patch;
}

function overlapsWindow(start: string, end: string, l: ReconcileLocal): boolean {
  return end > l.windowStart && start < l.windowEnd;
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

  // ---- Linked blocks ----------------------------------------------------------------------
  for (const link of Object.values(local.links).sort((a, b) =>
    a.blockId.localeCompare(b.blockId),
  )) {
    const block = local.blocks[link.blockId];
    const task = local.tasks[link.taskId];
    const habit = habitOf(block);
    const ev = byId.get(link.eventId);

    if (ev && !ev.cancelled) {
      const marker = parseMarker(ev.description);
      if (
        !marker ||
        marker.taskId !== encodeMarkerId(link.taskId) ||
        marker.blockId !== link.blockId
      ) {
        actions.push({ type: 'unlink', blockId: link.blockId });
        log('info', `Stopped tracking an event whose marker no longer matches (${link.blockId})`);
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
      const remoteMoved = ev.start !== link.written.start || ev.end !== link.written.end;
      const localMoved = block.start !== link.written.start || block.end !== link.written.end;
      if (remoteMoved) {
        let calendarWins = true;
        if (localMoved) {
          const localAt = local.localChangedAt?.[block.id];
          if (localAt && (!local.lastPollAt || localAt > local.lastPollAt)) {
            calendarWins = !!ev.updated && ev.updated > localAt;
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
          const localRenamed = task.title !== writtenTitle;
          const calendarWins = !localRenamed || (!!ev.updated && ev.updated > task.updatedAt);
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
    const confirmed =
      !!ev?.cancelled ||
      (remote.missingConfirmed ? remote.missingConfirmed.includes(link.eventId) : inWindow);
    if (!confirmed) {
      if (!inWindow && link.written.end <= local.windowStart)
        actions.push({ type: 'unlink', blockId: link.blockId });
      continue;
    }
    actions.push({ type: 'unlink', blockId: link.blockId });
    if (!block) continue;
    if (habit && block.habitId && block.habitDate) {
      actions.push({
        type: 'habitInstanceDeleted',
        habitId: block.habitId,
        date: block.habitDate,
        blockId: block.id,
      });
      log('pull', `"${habit.title}" was removed from the calendar; placing it again`);
    } else if (task && !task.completed) {
      actions.push({ type: 'unscheduleTask', taskId: task.id, blockId: block.id });
      log(
        'pull',
        `"${task.title}" was removed from the calendar; it stays in your list, unscheduled`,
      );
    } else {
      actions.push({ type: 'dropBlock', blockId: block.id });
    }
  }

  // ---- Orphans carrying our marker (adopt instead of duplicating) ------------------------------
  const adopted = new Set<ID>();
  for (const ev of remote.events) {
    if (ev.cancelled || linkedEvents.has(ev.id)) continue;
    const marker = parseMarker(ev.description);
    if (!marker) continue;
    const block = local.blocks[marker.blockId];
    if (!block || linkedBlocks.has(block.id) || adopted.has(block.id)) continue;
    if (encodeMarkerId(block.taskId) !== marker.taskId) continue;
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
      },
    });
  }

  // ---- New blocks → create -------------------------------------------------------------------
  const blocks = Object.values(local.blocks).sort(
    (a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id),
  );
  for (const block of blocks) {
    if (linkedBlocks.has(block.id) || adopted.has(block.id)) continue;
    if (block.source === 'external') continue;
    if (block.end <= local.now || block.start >= local.windowEnd) continue;
    const task = local.tasks[block.taskId];
    const habit = habitOf(block);
    if (habit) {
      actions.push({
        type: 'create',
        blockId: block.id,
        write: desiredWrite(block, undefined, habit, local.colorId),
      });
      continue;
    }
    if (!task || task.completed) continue;
    actions.push({
      type: 'create',
      blockId: block.id,
      write: desiredWrite(block, task, undefined, local.colorId),
    });
  }

  // ---- todo: / task: events ------------------------------------------------------------------
  for (const ev of remote.events) {
    if (ev.cancelled || !isTodoTitle(ev.title) || parseMarker(ev.description)) continue;
    if (local.imported[ev.id]) continue;
    if (!todoRest(ev.title)) continue;
    actions.push({ type: 'importTodo', event: ev });
    log('import', `Imported "${todoRest(ev.title)}" from your calendar`);
  }

  // Imported source events: follow moves, drop the external block if the event disappears.
  for (const [eventId, taskId] of Object.entries(local.imported).sort()) {
    const ext = Object.values(local.blocks).find(
      (b) => b.taskId === taskId && b.source === 'external',
    );
    if (!ext) continue;
    const ev = byId.get(eventId);
    if (ev && !ev.cancelled) {
      if (ev.start !== ext.start || ev.end !== ext.end)
        actions.push({ type: 'moveExternal', blockId: ext.id, start: ev.start, end: ev.end });
    } else if (ev?.cancelled || (previous[eventId] && !ev)) {
      actions.push({ type: 'dropBlock', blockId: ext.id });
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
        e.end > e.start,
    )
    .map((e) => ({ start: e.start, end: e.end, id: e.id }))
    .sort((a, b) => a.start.localeCompare(b.start));
}
