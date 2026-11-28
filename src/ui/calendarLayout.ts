/**
 * Pure layout maths for the calendar view: pixels <-> wall-clock minutes, snapping, visible range,
 * wall clock <-> UTC in the settings zone, and side-by-side lanes for overlapping items.
 *
 * Positions always use wall-clock minutes in the settings zone (09:00 is 540 on every day), never
 * minutes elapsed since local midnight, so DST days (23 or 25 hours) line up with the hour labels.
 */
import type { Block, ISODate, Task } from '../domain/models';
import {
  addDays,
  diffDays,
  formatHHMM,
  instantToZoned,
  splitDate,
  weekdayOf,
  zonedToInstant,
} from '../domain/time';
import { formatTime12 } from './format';

/** First visible wall-clock minute (06:00). */
export const DAY_START_MIN = 6 * 60;
/** Last visible wall-clock minute (23:00). */
export const DAY_END_MIN = 23 * 60;
export const HOUR_PX = 48;
export const SNAP_MIN = 15;
export const MIN_BLOCK_MIN = 15;
export const GRID_MINUTES = DAY_END_MIN - DAY_START_MIN;
export const GRID_HEIGHT_PX = (GRID_MINUTES / 60) * HOUR_PX;

export type CalendarMode = 'day' | 'week';

/** Minutes and wall-clock bounds on a calendar date; `end` may pass 1440 for a block past midnight. */
export interface WallRange {
  date: ISODate;
  start: number;
  end: number;
}

export interface MinuteRange {
  start: number;
  end: number;
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WD_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---- pixels <-> minutes ------------------------------------------------------------------------

export function minutesToPx(min: number): number {
  return (min / 60) * HOUR_PX;
}

export function pxToMinutes(px: number): number {
  return (px / HOUR_PX) * 60;
}

/** Offset from the top of the grid for a wall-clock minute. */
export function topPx(wallMin: number): number {
  return minutesToPx(wallMin - DAY_START_MIN);
}

/** Wall-clock minute at an offset from the top of the grid. */
export function wallMinuteAt(offsetPx: number): number {
  return DAY_START_MIN + pxToMinutes(offsetPx);
}

export function snapMinutes(min: number, step = SNAP_MIN): number {
  return Math.round(min / step) * step;
}

function clampStart(start: number, duration: number): number {
  const latest = Math.max(DAY_START_MIN, DAY_END_MIN - duration);
  return Math.min(Math.max(start, DAY_START_MIN), latest);
}

// ---- drag maths --------------------------------------------------------------------------------

/** Moves a block so the point that was grabbed follows the pointer; keeps the duration. */
export function moveRange(
  pointerMin: number,
  grabOffsetMin: number,
  durationMin: number,
): MinuteRange {
  const start = clampStart(snapMinutes(pointerMin - grabOffsetMin), durationMin);
  return { start, end: start + durationMin };
}

/** Drags the bottom edge: snapped, at least MIN_BLOCK_MIN long, not past the end of the grid. */
export function resizeRange(startMin: number, pointerMin: number): MinuteRange {
  const min = startMin + MIN_BLOCK_MIN;
  const max = Math.max(DAY_END_MIN, min);
  return { start: startMin, end: Math.min(Math.max(snapMinutes(pointerMin), min), max) };
}

/** A task dropped from the side panel starts in the 15-minute slot under the pointer. */
export function placeRange(pointerMin: number, durationMin: number): MinuteRange {
  const start = clampStart(Math.floor(pointerMin / SNAP_MIN) * SNAP_MIN, durationMin);
  return { start, end: start + durationMin };
}

/**
 * Keyboard move: Up/Down by 15 minutes, Left/Right by a day (week mode only).
 * Returns null when the key does nothing or the block would leave the visible grid.
 */
export function nudgeRange(range: WallRange, key: string, mode: CalendarMode): WallRange | null {
  switch (key) {
    case 'ArrowUp': {
      const delta = Math.max(-SNAP_MIN, DAY_START_MIN - range.start);
      return delta < 0 ? { ...range, start: range.start + delta, end: range.end + delta } : null;
    }
    case 'ArrowDown': {
      const delta = Math.min(SNAP_MIN, DAY_END_MIN - range.end);
      return delta > 0 ? { ...range, start: range.start + delta, end: range.end + delta } : null;
    }
    case 'ArrowLeft':
    case 'ArrowRight':
      if (mode !== 'week') return null;
      return { ...range, date: addDays(range.date, key === 'ArrowLeft' ? -1 : 1) };
    default:
      return null;
  }
}

/** Index of the column whose [left, right) contains `x`, or -1. */
export function columnIndexAt(x: number, cols: { left: number; right: number }[]): number {
  return cols.findIndex((c) => x >= c.left && x < c.right);
}

// ---- visible range -----------------------------------------------------------------------------

/** The Monday on or before `date`. */
export function weekStart(date: ISODate): ISODate {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

export function visibleDays(mode: CalendarMode, anchor: ISODate): ISODate[] {
  if (mode === 'day') return [anchor];
  const first = weekStart(anchor);
  return Array.from({ length: 7 }, (_, i) => addDays(first, i));
}

export function shiftAnchor(mode: CalendarMode, anchor: ISODate, dir: -1 | 1): ISODate {
  return addDays(anchor, dir * (mode === 'week' ? 7 : 1));
}

export function dayNames(date: ISODate): { short: string; long: string; day: number } {
  const { m, d } = splitDate(date);
  const wd = weekdayOf(date);
  return { short: WD[wd]!, long: `${WD_LONG[wd]}, ${MO[m - 1]} ${d}`, day: d };
}

/** "Nov 30 – Dec 6, 2026", "Dec 7 – 13, 2026", "Dec 28, 2026 – Jan 3, 2027" or "Mon, Nov 30, 2026". */
export function rangeLabel(days: ISODate[]): string {
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return '';
  const a = splitDate(first);
  if (first === last) return `${WD[weekdayOf(first)]}, ${MO[a.m - 1]} ${a.d}, ${a.y}`;
  const b = splitDate(last);
  if (a.y !== b.y) return `${MO[a.m - 1]} ${a.d}, ${a.y} – ${MO[b.m - 1]} ${b.d}, ${b.y}`;
  if (a.m !== b.m) return `${MO[a.m - 1]} ${a.d} – ${MO[b.m - 1]} ${b.d}, ${a.y}`;
  return `${MO[a.m - 1]} ${a.d} – ${b.d}, ${a.y}`;
}

export function timeText(min: number): string {
  return formatTime12(formatHHMM(min));
}

/** "Mon Nov 30, 9:15 AM–9:45 AM", for announcements and labels. */
export function describeRange(r: WallRange): string {
  const { m, d } = splitDate(r.date);
  return `${WD[weekdayOf(r.date)]} ${MO[m - 1]} ${d}, ${timeText(r.start)}–${timeText(r.end)}`;
}

// ---- instants <-> wall clock -------------------------------------------------------------------

/** Start date and wall-clock minutes of an interval; `end` counts on from the start date. */
export function wallRange(startIso: string, endIso: string, tz: string): WallRange {
  const s = instantToZoned(startIso, tz);
  const e = instantToZoned(endIso, tz);
  return { date: s.date, start: s.minutes, end: e.minutes + 1440 * diffDays(s.date, e.date) };
}

/** The part of [start, end) visible on `date` (06:00–23:00 wall clock), in wall-clock minutes. */
export function daySegment(
  startIso: string,
  endIso: string,
  date: ISODate,
  tz: string,
): MinuteRange | null {
  const gridStart = zonedToInstant(date, DAY_START_MIN, tz).getTime();
  const gridEnd = zonedToInstant(date, DAY_END_MIN, tz).getTime();
  const s = Math.max(Date.parse(startIso), gridStart);
  const e = Math.min(Date.parse(endIso), gridEnd);
  if (e <= s) return null;
  return { start: instantToZoned(s, tz).minutes, end: instantToZoned(e, tz).minutes };
}

export function rangeToIso(r: WallRange, tz: string): { start: string; end: string } {
  return {
    start: zonedToInstant(r.date, r.start, tz).toISOString(),
    end: zonedToInstant(r.date, r.end, tz).toISOString(),
  };
}

// ---- lanes -------------------------------------------------------------------------------------

export interface LaneItem {
  id: string;
  start: number;
  end: number;
}

export interface Lane {
  lane: number;
  lanes: number;
}

/**
 * Side-by-side lanes for one day. Items that overlap (transitively) form a cluster sharing the
 * column width; each item takes the first lane that is free when it starts. Touching items
 * (one ends when the next starts) don't overlap.
 */
export function layoutLanes(items: LaneItem[]): Map<string, Lane> {
  const sorted = items
    .map((it) => ({ ...it, end: Math.max(it.end, it.start + 1) }))
    .sort(
      (a, b) =>
        a.start - b.start || b.end - b.start - (a.end - a.start) || a.id.localeCompare(b.id),
    );
  const out = new Map<string, Lane>();
  let cluster: { id: string; lane: number }[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    for (const c of cluster) out.set(c.id, { lane: c.lane, lanes: laneEnds.length });
    cluster = [];
    laneEnds = [];
  };
  for (const it of sorted) {
    if (it.start >= clusterEnd) flush();
    let lane = laneEnds.findIndex((e) => e <= it.start);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(it.end);
    } else {
      laneEnds[lane] = it.end;
    }
    cluster.push({ id: it.id, lane });
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  flush();
  return out;
}

// ---- rules -------------------------------------------------------------------------------------

/** Why a block can't be dragged or nudged, or null when it can. */
export function blockMoveBlocker(block: Block, task: Task | undefined): string | null {
  if (block.habitId) return 'Habit blocks follow the habit’s settings and can’t be moved here.';
  if (block.source === 'external')
    return 'This block is a calendar event; move it in your calendar.';
  if (!task) return 'This block’s task no longer exists.';
  if (task.completed) return 'Blocks of completed tasks can’t be moved.';
  return null;
}
