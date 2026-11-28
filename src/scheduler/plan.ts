/**
 * The scheduling engine: a pure, deterministic function from tasks + busy time + existing blocks
 * to a new set of blocks. See docs/SPEC.md §3.
 *
 * Time is handled as epoch minutes; all wall-clock maths (time maps, lunch, day boundaries) goes
 * through the settings time zone, so DST days are 23 or 25 hours long as they should be.
 *
 * Pipeline:
 *   1. Classify existing blocks: completed-task history, external, past, locked, pinned, in-progress,
 *      and flexible future blocks (candidates to keep).
 *   2. Pinned blocks from due times.
 *   3. Flexible habits (optional).
 *   4. Tasks in rank order (overdue → nearest deadline → priority → due date → oldest):
 *      keep valid existing blocks (stability), then place what is still needed, letting
 *      higher-ranked work push lower-ranked blocks off its target day.
 *   5. Free→busy defence (optional), then the diff against the existing blocks.
 */
import type { Block, Habit, ID, ISODate, SchedulerSettings, Task, TimeMap } from '../domain/models';
import {
  addDays,
  instantToZoned,
  parseHHMM,
  todayIn,
  weekdayOf,
  zonedToInstant,
} from '../domain/time';
import { intersect, merge, overlaps, subtract, type Interval } from './intervals';
import type { AtRisk, Late, PlanDiff, PlanInput, PlanResult, Unfit } from './types';

const SNAP = 5;

export function toMin(iso: string | Date): number {
  return Math.floor(new Date(iso).getTime() / 60000);
}

export function fromMin(min: number): string {
  return new Date(min * 60000).toISOString();
}

const snapUp = (m: number) => Math.ceil(m / SNAP) * SNAP;
const snapDown = (m: number) => Math.floor(m / SNAP) * SNAP;

function localMin(date: ISODate, hhmm: string, tz: string): number {
  return toMin(zonedToInstant(date, parseHHMM(hhmm), tz));
}

/** The task's allowed weekly windows on `date`, as epoch-minute intervals. */
export function dayWindows(date: ISODate, map: TimeMap, tz: string): Interval[] {
  const wd = weekdayOf(date);
  const out: Interval[] = [];
  for (const w of map.windows) {
    if (!w.days.includes(wd)) continue;
    const start = localMin(date, w.start, tz);
    const end = localMin(date, w.end, tz);
    if (end > start) out.push({ start, end });
  }
  return merge(out);
}

function lunchInterval(date: ISODate, s: SchedulerSettings): Interval[] {
  if (!s.lunch) return [];
  const start = localMin(date, s.lunch.start, s.timeZone);
  const end = localMin(date, s.lunch.end, s.timeZone);
  return end > start ? [{ start, end }] : [];
}

function endOfDay(date: ISODate, tz: string): number {
  return toMin(zonedToInstant(addDays(date, 1), 0, tz));
}

function localDate(min: number, tz: string): ISODate {
  return instantToZoned(fromMin(min), tz).date;
}

function durationOf(b: Block): number {
  return toMin(b.end) - toMin(b.start);
}

const EMPTY_MAP: TimeMap = { id: '__none__', name: 'None', windows: [] };

export function resolveTimeMap(task: Task, input: PlanInput): TimeMap {
  const s = input.settings;
  const byId = (id: string | null | undefined) =>
    id ? s.timeMaps.find((m) => m.id === id) : undefined;
  const project = input.projects[task.projectId];
  if (s.customTimeMapsEnabled) {
    const labels = Object.values(input.labels ?? {});
    for (const name of task.labels) {
      const l = labels.find((x) => x.name.toLowerCase() === name.toLowerCase());
      const m = byId(l?.timeMapId);
      if (m) return m;
    }
    const m = byId(project?.timeMapId);
    if (m) return m;
  } else if (project && (project.timeMapId === 'work' || project.timeMapId === 'personal')) {
    const m = byId(project.timeMapId);
    if (m) return m;
  }
  return byId('work') ?? EMPTY_MAP;
}

/** Rank key: overdue first, then nearest deadline, priority, due date, oldest, id. */
function compareRank(a: Task, b: Task, today: ISODate): number {
  const ao = a.due && a.due.date < today ? 0 : 1;
  const bo = b.due && b.due.date < today ? 0 : 1;
  if (ao !== bo) return ao - bo;
  const ad = a.deadline ?? '9999-12-31';
  const bd = b.deadline ?? '9999-12-31';
  if (ad !== bd) return ad < bd ? -1 : 1;
  if (a.priority !== b.priority) return a.priority - b.priority;
  const aDue = a.due?.date ?? '9999-12-31';
  const bDue = b.due?.date ?? '9999-12-31';
  if (aDue !== bDue) return aDue < bDue ? -1 : 1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

interface Placed {
  block: Block;
  iv: Interval;
  /** Counts toward the daily task cap. */
  capped: boolean;
  /** Can be evicted by higher-ranked work. */
  flexible: boolean;
  rank?: number;
}

/** Tracks occupied time (with buffers) and the per-day task-minute cap. */
class Occupancy {
  private busy: Interval[];
  private placed = new Map<ID, Placed>();
  private cap = new Map<ISODate, number>();

  constructor(
    busy: Interval[],
    private readonly buffer: number,
    private readonly tz: string,
  ) {
    this.busy = merge(busy);
  }

  add(p: Placed): void {
    this.placed.set(p.block.id, p);
    if (p.capped) {
      const d = localDate(p.iv.start, this.tz);
      this.cap.set(d, (this.cap.get(d) ?? 0) + (p.iv.end - p.iv.start));
    }
  }

  remove(id: ID): Placed | undefined {
    const p = this.placed.get(id);
    if (!p) return undefined;
    this.placed.delete(id);
    if (p.capped) {
      const d = localDate(p.iv.start, this.tz);
      this.cap.set(d, (this.cap.get(d) ?? 0) - (p.iv.end - p.iv.start));
    }
    return p;
  }

  /** Counts minutes toward a day's cap without blocking time (elapsed blocks). */
  addCapOnly(date: ISODate, minutes: number): void {
    this.cap.set(date, (this.cap.get(date) ?? 0) + minutes);
  }

  capUsed(date: ISODate): number {
    return this.cap.get(date) ?? 0;
  }

  all(): Placed[] {
    return [...this.placed.values()];
  }

  /** Intervals blocked for a new block (busy and placed blocks, each widened by the buffer). */
  blocked(excludeId?: ID): Interval[] {
    const out: Interval[] = this.busy.map((b) => ({
      start: b.start - this.buffer,
      end: b.end + this.buffer,
    }));
    for (const p of this.placed.values()) {
      if (p.block.id === excludeId) continue;
      out.push({ start: p.iv.start - this.buffer, end: p.iv.end + this.buffer });
    }
    return out;
  }

  fits(iv: Interval, excludeId?: ID): boolean {
    return !this.blocked(excludeId).some((b) => overlaps(b, iv));
  }

  free(windows: Interval[], excludeId?: ID): Interval[] {
    return subtract(windows, this.blocked(excludeId));
  }
}

interface TaskState {
  task: Task;
  rank: number;
  map: TimeMap;
  total: number;
  chunked: boolean;
  need: number;
  reuse: ID[];
  missedCount?: number;
  /** Flexible blocks currently kept or placed for this task. */
  blocks: Block[];
}

export function plan(input: PlanInput): PlanResult {
  const s = input.settings;
  const tz = s.timeZone;
  const nowMin = toMin(input.now);
  const earliest = snapUp(nowMin);
  const today = todayIn(tz, input.now);
  const horizonEnd = addDays(today, s.horizonDays); // exclusive
  const taskById = new Map(input.tasks.map((t) => [t.id, t]));
  const habitsOn = s.habitsEnabled;
  const habitById = new Map((input.habits ?? []).map((h) => [h.id, h]));

  const openParents = new Set(
    input.tasks.filter((t) => !t.completed && t.parentId).map((t) => t.parentId as ID),
  );

  const occ = new Occupancy(
    // Round busy ends up so the buffer after a meeting is never shortened by seconds.
    input.busy.map((b) => ({
      start: toMin(b.start),
      end: Math.ceil(new Date(b.end).getTime() / 60000),
    })),
    s.bufferMin,
    tz,
  );
  const out = new Map<ID, Block>();
  const usedIds = new Set<ID>();
  const keep = (b: Block) => {
    out.set(b.id, b);
    usedIds.add(b.id);
  };

  // Per-task bookkeeping from existing blocks.
  const pastByTask = new Map<ID, Block[]>();
  const futureFixedMin = new Map<ID, number>();
  const candidates = new Map<ID, Block[]>();
  const existingPinned = new Map<ID, Block>();
  const habitExisting = new Map<string, Block>();
  const habitFixed = new Set<string>();

  const sortedExisting = [...input.existingBlocks].sort(
    (a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id),
  );

  // ---- 1. Classify existing blocks ------------------------------------------------------------
  for (const b of sortedExisting) {
    const start = toMin(b.start);
    const end = toMin(b.end);
    const iv = { start, end };

    if (b.habitId) {
      const h = habitById.get(b.habitId);
      if (!h || !habitsOn || !h.enabled) {
        if (end <= nowMin && h) keep(b); // past habit history stays
        continue;
      }
      if (end <= nowMin) {
        keep(b);
        continue;
      }
      if (start < nowMin) {
        // In progress: never move it.
        keep(b);
        occ.add({ block: b, iv, capped: false, flexible: false });
        habitFixed.add(`${b.habitId}|${b.habitDate ?? ''}`);
        continue;
      }
      habitExisting.set(`${b.habitId}|${b.habitDate ?? ''}`, b);
      continue;
    }

    const task = taskById.get(b.taskId);
    if (!task) continue; // task deleted → block deleted

    if (task.completed || b.doneAt) {
      // History: kept as is (external blocks untouched), FREE, and no longer occupying time.
      keep(b.source === 'external' || b.busy === false ? b : { ...b, busy: false });
      if (end <= nowMin) occ.addCapOnly(localDate(start, tz), end - start);
      continue;
    }
    if (b.source === 'external') {
      keep(b);
      if (end > nowMin) occ.add({ block: b, iv, capped: true, flexible: false });
      else occ.addCapOnly(localDate(start, tz), end - start);
      continue;
    }
    if (end <= nowMin) {
      keep(b);
      const list = pastByTask.get(task.id) ?? [];
      list.push(b);
      pastByTask.set(task.id, list);
      // Elapsed task time still counts toward that day's cap.
      occ.addCapOnly(localDate(start, tz), end - start);
      continue;
    }
    if (b.locked || b.source === 'manual' || (start < nowMin && !b.pinned)) {
      keep(b);
      occ.add({ block: b, iv, capped: true, flexible: false });
      futureFixedMin.set(task.id, (futureFixedMin.get(task.id) ?? 0) + (end - start));
      if (b.pinned) existingPinned.set(task.id, b);
      continue;
    }
    if (b.pinned) {
      if (!existingPinned.has(task.id)) existingPinned.set(task.id, b);
      continue;
    }
    const list = candidates.get(task.id) ?? [];
    list.push(b);
    candidates.set(task.id, list);
  }

  // ---- 2. Pinned blocks from due times --------------------------------------------------------
  for (const task of input.tasks) {
    if (task.completed || !task.due?.time || !task.autoSchedule || task.sourceEventId) continue;
    const prev = existingPinned.get(task.id);
    if (prev?.locked) continue; // the user moved it: already kept where they put it
    if (task.due.date >= horizonEnd) {
      if (prev) keep(prev);
      continue;
    }
    const start = localMin(task.due.date, task.due.time, tz);
    const dur = task.durationMin ?? s.defaultDurationMin;
    if (start + dur <= nowMin) {
      // Pinned time already passed: keep a still-running block if any, never create one in the past.
      continue;
    }
    const id = prev?.id ?? uniqueId(`pin-${task.id}`, usedIds);
    const block: Block = {
      ...(prev ?? {}),
      id,
      taskId: task.id,
      start: fromMin(start),
      end: fromMin(start + dur),
      pinned: true,
      locked: prev?.locked ?? false,
      source: prev?.source ?? 'auto',
      busy: true,
    };
    keep(block);
    occ.add({ block, iv: { start, end: start + dur }, capped: true, flexible: false });
  }

  // ---- 3. Flexible habits --------------------------------------------------------------------
  if (habitsOn) {
    const habits = [...(input.habits ?? [])]
      .filter((h) => h.enabled)
      .sort((a, b) => a.id.localeCompare(b.id));
    for (const h of habits) placeHabit(h);
  }

  function habitWindow(h: Habit, date: ISODate): Interval[] {
    let win: Interval[] = [
      { start: localMin(date, h.windowStart, tz), end: localMin(date, h.windowEnd, tz) },
    ];
    if (h.timeMapId && s.customTimeMapsEnabled) {
      const m = s.timeMaps.find((x) => x.id === h.timeMapId);
      if (m) win = intersect(win, dayWindows(date, m, tz));
    }
    return subtract(win, [{ start: -Infinity, end: earliest }]);
  }

  function placeHabit(h: Habit) {
    for (let date = today; date < horizonEnd; date = addDays(date, 1)) {
      if (!h.days.includes(weekdayOf(date))) continue;
      if (habitFixed.has(`${h.id}|${date}`)) continue;
      const existing = habitExisting.get(`${h.id}|${date}`);
      if (h.skipped.includes(date)) {
        // A skipped instance doesn't move and isn't placed again (FREE, but its time stays reserved).
        if (existing) {
          const kept = existing.busy === false ? existing : { ...existing, busy: false };
          keep(kept);
          occ.add({
            block: kept,
            iv: { start: toMin(kept.start), end: toMin(kept.end) },
            capped: false,
            flexible: false,
          });
        }
        continue;
      }
      const win = habitWindow(h, date);
      const minDur = Math.max(SNAP, Math.min(h.minDurationMin, h.durationMin));
      if (existing) {
        const iv = { start: toMin(existing.start), end: toMin(existing.end) };
        const len = iv.end - iv.start;
        const inside = win.some((w) => w.start <= iv.start && iv.end <= w.end);
        if (inside && len >= minDur && len <= h.durationMin && occ.fits(iv)) {
          keep(existing);
          occ.add({ block: existing, iv, capped: false, flexible: false });
          continue;
        }
      }
      const ideal = localMin(date, h.idealTime, tz);
      // A deleted instance is placed again, but not back in its ideal slot.
      const exclusion = h.deleted.includes(date)
        ? [{ start: ideal, end: ideal + h.durationMin }]
        : [];
      const free = subtract(occ.free(win), exclusion);
      let best: Interval | null = null;
      for (let dur = h.durationMin; dur >= minDur && !best; dur -= SNAP) {
        for (const f of free) {
          const lo = snapUp(f.start);
          const hi = f.end - dur;
          if (hi < lo) continue;
          // Closest start to the ideal time within [lo, hi], on the 5-minute grid.
          const target = Math.min(Math.max(snapUp(ideal), lo), snapDown(hi));
          if (target < lo) continue;
          const cand = { start: target, end: target + dur };
          if (
            !best ||
            Math.abs(cand.start - ideal) < Math.abs(best.start - ideal) ||
            (Math.abs(cand.start - ideal) === Math.abs(best.start - ideal) &&
              cand.start < best.start)
          )
            best = cand;
        }
      }
      if (!best) continue;
      const block: Block = {
        id: existing?.id ?? uniqueId(`h-${h.id}-${date}`, usedIds),
        taskId: `habit:${h.id}`,
        habitId: h.id,
        habitDate: date,
        start: fromMin(best.start),
        end: fromMin(best.end),
        pinned: false,
        locked: false,
        source: 'auto',
        busy: true,
      };
      keep(block);
      occ.add({ block, iv: best, capped: false, flexible: false });
    }
  }

  // ---- 4. Tasks -------------------------------------------------------------------------------
  const unfit: Unfit[] = [];
  const schedulable = input.tasks
    .filter(
      (t) =>
        !t.completed &&
        t.autoSchedule &&
        !t.due?.time &&
        !t.sourceEventId &&
        !(openParents.has(t.id) && t.durationMin == null) &&
        (t.due !== null || t.deadline !== null || t.durationMin !== null) &&
        (!t.due || t.due.date < horizonEnd),
    )
    .sort((a, b) => compareRank(a, b, today));

  const states: TaskState[] = schedulable.map((task, rank) => {
    const total = task.durationMin ?? s.defaultDurationMin;
    const lastDone = task.history.length ? task.history[task.history.length - 1]!.at : null;
    const past = (pastByTask.get(task.id) ?? []).filter((b) => !lastDone || b.start >= lastDone);
    const pastMin = past.reduce((sum, b) => sum + durationOf(b), 0);
    const fixedMin = futureFixedMin.get(task.id) ?? 0;
    let need = total - pastMin - fixedMin;
    let missedCount: number | undefined;
    if (need <= 0 && fixedMin === 0 && past.length > 0) {
      // Every planned block passed and the task still isn't done: it was missed; place it again.
      need = total;
      missedCount = Math.max(...past.map((b) => b.missedCount ?? 0)) + 1;
    }
    return {
      task,
      rank,
      map: resolveTimeMap(task, input),
      total,
      chunked: total > s.chunkThresholdMin,
      need: Math.max(0, need),
      reuse: [],
      missedCount,
      blocks: [],
    };
  });

  const allowedWindows = (st: TaskState, date: ISODate): Interval[] =>
    subtract(dayWindows(date, st.map, tz), [
      ...lunchInterval(date, s),
      { start: -Infinity, end: earliest },
    ]);

  const startDate = (t: Task): ISODate => (t.due && t.due.date > today ? t.due.date : today);

  // Phase 1: keep valid existing flexible blocks (stability).
  for (const st of states) {
    const cands = candidates.get(st.task.id) ?? [];
    for (const b of cands) {
      const iv = { start: toMin(b.start), end: toMin(b.end) };
      const len = iv.end - iv.start;
      const date = localDate(iv.start, tz);
      const inWindow = allowedWindows(st, date).some((w) => w.start <= iv.start && iv.end <= w.end);
      const afterStart = date >= startDate(st.task);
      const notLate = !st.task.due || st.task.due.date < today || date <= st.task.due.date;
      const beforeDeadline =
        !st.task.deadline || iv.end <= endOfDay(st.task.deadline, tz) || st.task.deadline < today;
      const sizeOk = st.chunked
        ? len >= Math.min(s.chunkMinMin, st.need) &&
          len <= s.chunkMaxMin &&
          len <= st.need &&
          (st.need - len === 0 || st.need - len >= s.chunkMinMin)
        : len === st.need;
      const capOk = occ.capUsed(date) + len <= s.maxTaskMinutesPerDay;
      if (
        st.need > 0 &&
        inWindow &&
        afterStart &&
        notLate &&
        beforeDeadline &&
        sizeOk &&
        capOk &&
        occ.fits(iv)
      ) {
        const kept: Block = { ...b, busy: true };
        keep(kept);
        occ.add({ block: kept, iv, capped: true, flexible: true, rank: st.rank });
        st.blocks.push(kept);
        st.need -= len;
      } else {
        st.reuse.push(b.id);
      }
    }
  }

  // Phase 2: place what is still needed, in rank order, with push-out of lower-ranked blocks.
  const stateById = new Map(states.map((st) => [st.task.id, st]));
  const queue = states.filter((st) => st.need > 0);
  const tooLong = new Set<ID>();
  const unfitMap = new Map<ID, Unfit>();

  const targetDay = (t: Task): ISODate | null => {
    if (t.due) return t.due.date >= today ? t.due.date : today; // overdue: today
    if (t.deadline) return t.deadline >= today ? t.deadline : today;
    return null;
  };

  function search(st: TaskState, need: number, dryRun: boolean): Interval[] {
    const placed: Interval[] = [];
    let remaining = need;
    const tmpIds: ID[] = [];
    for (
      let date = startDate(st.task);
      date < horizonEnd && remaining > 0;
      date = addDays(date, 1)
    ) {
      const windows = allowedWindows(st, date);
      if (!windows.length) continue;
      let guard = 0;
      while (remaining > 0 && guard++ < 50) {
        const capLeft = s.maxTaskMinutesPerDay - occ.capUsed(date);
        if (capLeft <= 0) break;
        const free = occ.free(windows);
        let placedOne = false;
        for (const f of free) {
          const start = snapUp(f.start);
          const len = f.end - start;
          let size: number;
          if (!st.chunked) {
            if (len < remaining || capLeft < remaining) continue;
            size = remaining;
          } else {
            const room = Math.min(len, s.chunkMaxMin, capLeft);
            const minChunk = Math.min(s.chunkMinMin, remaining);
            if (remaining <= room) {
              size = remaining; // the rest fits: place it exactly (even if not a multiple of 5)
            } else {
              size = snapDown(room);
              // Always leave a remainder that is itself a placeable chunk.
              if (remaining - size < s.chunkMinMin) size = remaining - s.chunkMinMin;
            }
            if (size < minChunk) continue;
          }
          const iv = { start, end: start + size };
          placed.push(iv);
          remaining -= size;
          // Occupy temporarily so the next chunk respects buffers and the cap.
          const tmp: Block = {
            id: `__tmp_${placed.length}`,
            taskId: st.task.id,
            start: fromMin(iv.start),
            end: fromMin(iv.end),
            pinned: false,
            locked: false,
            source: 'auto',
          };
          occ.add({ block: tmp, iv, capped: true, flexible: false });
          tmpIds.push(tmp.id);
          placedOne = true;
          break;
        }
        if (!placedOne) break;
      }
    }
    for (const id of tmpIds) occ.remove(id);
    if (dryRun) return placed;
    return placed;
  }

  function maxWindowLen(st: TaskState): number {
    let max = 0;
    for (let i = 0; i < 7; i++) {
      const date = addDays(today, i + 1);
      const wins = subtract(dayWindows(date, st.map, tz), lunchInterval(date, s));
      for (const w of wins) max = Math.max(max, w.end - w.start);
    }
    return max;
  }

  const late: Late[] = [];
  const atRisk: AtRisk[] = [];
  let iterations = 0;

  while (queue.length && iterations++ < 10_000) {
    queue.sort((a, b) => a.rank - b.rank);
    const st = queue.shift()!;
    if (st.need <= 0) continue;

    if (!st.map.windows.length) {
      tooLong.add(st.task.id);
      unfitMap.set(st.task.id, {
        taskId: st.task.id,
        reason: 'no-window',
        detail: `"${st.map.name}" has no hours set`,
      });
      continue;
    }
    if (!st.chunked && st.need > s.maxTaskMinutesPerDay) {
      tooLong.add(st.task.id);
      unfitMap.set(st.task.id, {
        taskId: st.task.id,
        reason: 'too-long',
        detail: `Needs ${st.need} min in one go; the daily limit for task blocks is ${s.maxTaskMinutesPerDay} min`,
      });
      continue;
    }
    const longest = maxWindowLen(st);
    const minPiece = st.chunked ? Math.min(s.chunkMinMin, st.need) : st.need;
    if (longest < minPiece) {
      tooLong.add(st.task.id);
      unfitMap.set(st.task.id, {
        taskId: st.task.id,
        reason: 'too-long',
        detail: `Needs ${minPiece} min in one go; the longest free window in "${st.map.name}" is ${longest} min`,
      });
      continue;
    }

    const target = targetDay(st.task);
    const byTarget = (ivs: Interval[], need: number) =>
      ivs.reduce((sum, x) => sum + (x.end - x.start), 0) >= need &&
      (!target || ivs.every((x) => localDate(x.start, tz) <= target));

    let ivs = search(st, st.need, true);
    if (target && !byTarget(ivs, st.need)) {
      // Push out lower-ranked flexible blocks on days up to the target, lowest rank first, keeping
      // each eviction only if it lets more of this task land by the target day.
      const minutesBy = (list: Interval[]) =>
        list
          .filter((x) => localDate(x.start, tz) <= target)
          .reduce((sum, x) => sum + (x.end - x.start), 0);
      let best = minutesBy(ivs);
      const victims = occ
        .all()
        .filter(
          (p) =>
            p.flexible &&
            p.rank !== undefined &&
            p.rank > st.rank &&
            localDate(p.iv.start, tz) >= startDate(st.task) &&
            localDate(p.iv.start, tz) <= target,
        )
        .sort((a, b) => b.rank! - a.rank! || b.iv.start - a.iv.start);
      const evicted: Placed[] = [];
      for (const v of victims) {
        occ.remove(v.block.id);
        const trial = search(st, st.need, true);
        const got = minutesBy(trial);
        if (got > best) {
          evicted.push(v);
          best = got;
          ivs = trial;
          if (byTarget(ivs, st.need)) break;
        } else {
          occ.add(v); // didn't help: put it back
        }
      }
      for (const v of evicted) {
        const vs = stateById.get(v.block.taskId)!;
        vs.blocks = vs.blocks.filter((b) => b.id !== v.block.id);
        vs.need += v.iv.end - v.iv.start;
        vs.reuse.unshift(v.block.id);
        out.delete(v.block.id);
        usedIds.delete(v.block.id);
        if (!queue.includes(vs)) queue.push(vs);
      }
    }

    // Commit the placement.
    ivs.sort((a, b) => a.start - b.start);
    for (const iv of ivs) {
      const id = st.reuse.shift() ?? uniqueId(`b-${st.task.id}-${iv.start.toString(36)}`, usedIds);
      const block: Block = {
        id,
        taskId: st.task.id,
        start: fromMin(iv.start),
        end: fromMin(iv.end),
        pinned: false,
        locked: false,
        source: 'auto',
        busy: true,
        ...(st.missedCount ? { missedCount: st.missedCount } : {}),
      };
      keep(block);
      occ.add({ block, iv, capped: true, flexible: true, rank: st.rank });
      st.blocks.push(block);
      st.need -= iv.end - iv.start;
    }
  }
  for (const st of states) {
    if (st.need > 0 && !unfitMap.has(st.task.id)) {
      unfitMap.set(st.task.id, {
        taskId: st.task.id,
        reason: 'no-room',
        detail: `No free time in the next ${s.horizonDays} days for ${st.need} more min`,
      });
    }
  }
  unfit.push(...unfitMap.values());

  // Late and at-risk flags.
  for (const st of states) {
    if (tooLong.has(st.task.id)) continue;
    const ends = st.blocks.map((b) => toMin(b.end));
    const lastEnd = ends.length ? Math.max(...ends) : null;
    const due = st.task.due;
    if (due && due.date >= today && lastEnd !== null) {
      const placedDate = localDate(lastEnd - 1, tz);
      if (placedDate > due.date) late.push({ taskId: st.task.id, dueDate: due.date, placedDate });
    }
    if (st.task.deadline) {
      const cutoff = endOfDay(st.task.deadline, tz);
      if (st.need > 0 || (lastEnd !== null && lastEnd > cutoff) || cutoff <= nowMin) {
        atRisk.push({
          taskId: st.task.id,
          deadline: st.task.deadline,
          ...(lastEnd !== null ? { plannedEnd: fromMin(lastEnd) } : {}),
        });
      }
    }
  }

  // ---- 5. Free→busy defence ------------------------------------------------------------------
  if (s.freeBusyDefence) {
    for (const [id, b] of out) {
      if (b.habitId || b.pinned || b.source === 'external' || toMin(b.end) <= nowMin) continue;
      const task = taskById.get(b.taskId);
      if (!task || task.completed) continue;
      const st = stateById.get(task.id);
      const map = st?.map ?? resolveTimeMap(task, input);
      out.set(id, { ...b, busy: defended(b, task, map) });
    }
  }

  function defended(b: Block, task: Task, map: TimeMap): boolean {
    const cutoffDate = task.deadline ?? task.due?.date ?? null;
    if (!cutoffDate) return false;
    const cutoff = endOfDay(cutoffDate, tz);
    const start = toMin(b.start);
    if (workMinutesBetween(start, cutoff, map) <= s.freeBusyFlipWorkHours * 60) return true;
    // Last slot that still works: no other place for this block between its end and the cutoff.
    const len = toMin(b.end) - start;
    for (let date = localDate(toMin(b.end), tz); date <= cutoffDate; date = addDays(date, 1)) {
      const wins = subtract(dayWindows(date, map, tz), [
        ...lunchInterval(date, s),
        { start: -Infinity, end: toMin(b.end) },
        { start: cutoff, end: Infinity },
      ]);
      for (const f of occ.free(wins, b.id)) if (f.end - snapUp(f.start) >= len) return false;
    }
    return true;
  }

  function workMinutesBetween(from: number, to: number, map: TimeMap): number {
    if (to <= from) return 0;
    let total = 0;
    for (let date = localDate(from, tz); ; date = addDays(date, 1)) {
      const dayStart = toMin(zonedToInstant(date, 0, tz));
      if (dayStart >= to) break;
      for (const w of dayWindows(date, map, tz)) {
        const st = Math.max(w.start, from);
        const en = Math.min(w.end, to);
        if (en > st) total += en - st;
      }
      if (total > 100_000) break;
    }
    return total;
  }

  // ---- Assemble -------------------------------------------------------------------------------
  const blocks = [...out.values()].sort(
    (a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id),
  );
  return {
    blocks,
    unfit: unfit.sort((a, b) => a.taskId.localeCompare(b.taskId)),
    atRisk,
    late,
    diff: diffBlocks(input.existingBlocks, blocks),
  };
}

function uniqueId(base: string, used: Set<ID>): ID {
  let id = base;
  let n = 1;
  while (used.has(id)) id = `${base}-${n++}`;
  used.add(id);
  return id;
}

function sameBlock(a: Block, b: Block): boolean {
  return (
    a.start === b.start &&
    a.end === b.end &&
    (a.busy ?? true) === (b.busy ?? true) &&
    a.pinned === b.pinned &&
    a.locked === b.locked &&
    a.taskId === b.taskId &&
    (a.missedCount ?? 0) === (b.missedCount ?? 0)
  );
}

/** Create/move/delete diff between two block sets, keyed by block id. */
export function diffBlocks(before: Block[], after: Block[]): PlanDiff {
  const prev = new Map(before.map((b) => [b.id, b]));
  const next = new Map(after.map((b) => [b.id, b]));
  const diff: PlanDiff = { create: [], move: [], delete: [] };
  for (const b of after) {
    const p = prev.get(b.id);
    if (!p) diff.create.push(b);
    else if (!sameBlock(p, b)) diff.move.push({ before: p, after: b });
  }
  for (const b of before) if (!next.has(b.id)) diff.delete.push(b);
  return diff;
}
