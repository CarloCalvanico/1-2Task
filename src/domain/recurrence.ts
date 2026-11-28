/**
 * Recurrence engine: which dates a `Recurrence` rule produces, and what completing a recurring
 * task does. Pure functions over zone-free `ISODate`s (see `time.ts`).
 *
 * A rule is evaluated relative to an *anchor* date: interval phases (every N days, workdays,
 * weeks, months, years) are counted from the anchor, and rules without explicit by-parts take the
 * missing weekday / day of month / month from the anchor. Dates before the anchor never match.
 *
 * - `every` (fromCompletion false): anchor = the previous due date, so the cadence is kept even
 *   when a task is completed late or early.
 * - `every!` / `after` (fromCompletion true): anchor = the completion date.
 */
import type {
  CompletionRecord,
  Due,
  ISODate,
  ISOInstant,
  Recurrence,
  Task,
  Weekday,
} from './models';
import {
  addDays,
  compareDates,
  daysInMonth,
  diffDays,
  instantToZoned,
  isWorkday,
  makeDate,
  splitDate,
  weekdayOf,
} from './time';

/** Days searched ahead before giving up (about 11 years). */
const SEARCH_DAYS = 4000;
/** A Monday, used to count workdays and weeks in O(1). */
const EPOCH_MONDAY = '1970-01-05';
const ALL_WEEKDAYS: Weekday[] = [0, 1, 2, 3, 4, 5, 6];
const UNIT_DAYS: Record<Recurrence['freq'], number> = {
  day: 1,
  workday: 2,
  week: 7,
  month: 31,
  year: 366,
};

function mod(a: number, n: number): number {
  return ((a % n) + n) % n;
}

function intervalOf(rule: Recurrence): number {
  const n = Math.floor(rule.interval);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

function hasItems<T>(list: T[] | undefined): list is T[] {
  return list !== undefined && list.length > 0;
}

/** Number of workdays from the epoch Monday up to and including `date`. */
function workdayIndex(date: ISODate): number {
  const i = diffDays(EPOCH_MONDAY, date);
  return Math.floor(i / 7) * 5 + Math.min(mod(i, 7) + 1, 5);
}

/** Monday of the week containing `date` (weeks start Monday). */
function mondayOf(date: ISODate): ISODate {
  return addDays(date, -mod(weekdayOf(date) - 1, 7));
}

function monthIndex(date: ISODate): number {
  const { y, m } = splitDate(date);
  return y * 12 + m - 1;
}

/** Resolves a by-month-day value in a month of `dim` days: 31 clamps, -1 = last day. */
function resolveMonthDay(value: number, dim: number): number {
  if (value > 0) return Math.min(value, dim);
  if (value < 0) return Math.max(1, dim + 1 + value);
  return 0;
}

/** Day-of-month part of monthly and yearly rules. */
function dayRuleMatches(rule: Recurrence, date: ISODate, anchor: ISODate): boolean {
  const { y, m, d } = splitDate(date);
  const dim = daysInMonth(y, m);
  if (hasItems(rule.byMonthDay)) {
    return rule.byMonthDay.some((v) => resolveMonthDay(v, dim) === d);
  }
  if (rule.bySetPos !== undefined) {
    const days = hasItems(rule.byWeekday) ? rule.byWeekday : ALL_WEEKDAYS;
    const firstWeekday = weekdayOf(makeDate(y, m, 1));
    const candidates: number[] = [];
    for (let i = 1; i <= dim; i++) {
      if (days.includes(mod(firstWeekday + i - 1, 7) as Weekday)) candidates.push(i);
    }
    const pos = rule.bySetPos;
    const pick = pos > 0 ? candidates[pos - 1] : candidates[candidates.length + pos];
    return pick === d;
  }
  if (hasItems(rule.byWeekday)) return rule.byWeekday.includes(weekdayOf(date));
  return d === Math.min(splitDate(anchor).d, dim);
}

/** Whether `date` is an occurrence of `rule` anchored at `anchor` (bounds included). */
export function matches(rule: Recurrence, date: ISODate, anchor: ISODate): boolean {
  if (compareDates(date, anchor) < 0) return false;
  if (rule.start !== undefined && compareDates(date, rule.start) < 0) return false;
  if (rule.until !== undefined && compareDates(date, rule.until) > 0) return false;
  const n = intervalOf(rule);
  switch (rule.freq) {
    case 'day':
      return diffDays(anchor, date) % n === 0;
    case 'workday':
      // Workdays counted after the anchor, so a weekend anchor behaves like "add N workdays".
      return isWorkday(date) && (workdayIndex(date) - workdayIndex(anchor)) % n === 0;
    case 'week': {
      const weeks = diffDays(mondayOf(anchor), mondayOf(date)) / 7;
      if (weeks % n !== 0) return false;
      const days = hasItems(rule.byWeekday) ? rule.byWeekday : [weekdayOf(anchor)];
      return days.includes(weekdayOf(date));
    }
    case 'month':
      if ((monthIndex(date) - monthIndex(anchor)) % n !== 0) return false;
      return dayRuleMatches(rule, date, anchor);
    case 'year': {
      const { y, m } = splitDate(date);
      const a = splitDate(anchor);
      if ((y - a.y) % n !== 0) return false;
      const months = hasItems(rule.byMonth) ? rule.byMonth : [a.m];
      if (!months.includes(m)) return false;
      return dayRuleMatches(rule, date, anchor);
    }
  }
}

function searchLimit(rule: Recurrence): number {
  return Math.max(SEARCH_DAYS, UNIT_DAYS[rule.freq] * (intervalOf(rule) + 1));
}

/**
 * First date on or after `from` (and on or after `rule.start`) that matches. `anchor` null means
 * each candidate is its own anchor. Null when `rule.until` passes or the search window ends.
 */
function search(rule: Recurrence, from: ISODate, anchor: ISODate | null): ISODate | null {
  let d = rule.start !== undefined && compareDates(rule.start, from) > 0 ? rule.start : from;
  const limit = searchLimit(rule);
  for (let i = 0; i <= limit; i++, d = addDays(d, 1)) {
    if (rule.until !== undefined && compareDates(d, rule.until) > 0) return null;
    if (matches(rule, d, anchor ?? d)) return d;
  }
  return null;
}

/**
 * First due date for a recurring task created on `from` (today): the first date on or after
 * `max(from, start)` that is an occurrence of the rule anchored at itself.
 *
 * Exception (Todoist parity): a weekly rule with interval N > 1 and weekdays ("every other fri")
 * starts on the Nth matching weekday out, i.e. the first matching weekday on or after `from`
 * plus N-1 weeks. The skip is not applied when an explicit `start` lies after `from`, since the
 * user then named the week the series begins.
 */
export function firstOccurrence(rule: Recurrence, from: ISODate): ISODate | null {
  const first = search(rule, from, null);
  if (first === null) return null;
  const n = intervalOf(rule);
  const explicitStart = rule.start !== undefined && compareDates(rule.start, from) > 0;
  if (rule.freq === 'week' && n > 1 && hasItems(rule.byWeekday) && !explicitStart) {
    const skipped = addDays(first, 7 * (n - 1));
    if (rule.until !== undefined && compareDates(skipped, rule.until) > 0) return null;
    return skipped;
  }
  return first;
}

/**
 * The due date after completing the occurrence due `prevDue` on `completedOn`.
 * - every: anchored at `prevDue`; strictly after both `prevDue` and `completedOn`, so an overdue
 *   daily task lands tomorrow and an early completion still skips its current date.
 * - every!: anchored at `completedOn`; strictly after `completedOn`.
 * Null when the rule is exhausted (`until`) or nothing matches within the search window.
 */
export function nextOccurrence(
  rule: Recurrence,
  prevDue: ISODate,
  completedOn: ISODate,
): ISODate | null {
  if (rule.fromCompletion) return search(rule, addDays(completedOn, 1), completedOn);
  const after = compareDates(completedOn, prevDue) > 0 ? completedOn : prevDue;
  return search(rule, addDays(after, 1), prevDue);
}

/**
 * Completes `task` at `completedAt`. Non-recurring (or exhausted recurring) tasks are completed
 * for good; recurring tasks move to their next occurrence and stay open. Either way one history
 * record is appended. Already completed tasks are returned unchanged. Never mutates the input.
 */
export function completeTask(task: Task, completedAt: ISOInstant, timeZone: string): Task {
  if (task.completed) return task;
  const record: CompletionRecord = task.due
    ? { at: completedAt, dueDate: task.due.date }
    : { at: completedAt };
  const history = [...task.history, record];
  const rule = task.due?.recurrence;
  const completedOn = instantToZoned(completedAt, timeZone).date;
  const next = task.due && rule ? nextOccurrence(rule, task.due.date, completedOn) : null;
  if (!task.due || !rule || next === null) {
    return { ...task, completed: true, completedAt, history, updatedAt: completedAt };
  }
  const due: Due = { ...task.due, date: next };
  if (rule.time !== undefined) due.time = rule.time;
  const reminders = task.reminders.map(({ firedFor: _firedFor, ...rest }) => rest);
  return { ...task, due, reminders, history, completed: false, updatedAt: completedAt };
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function ordinal(n: number): string {
  if (n === -1) return 'last';
  if (n < -1) return `${ordinal(-n)} last`;
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

function isWorkdaySet(days: Weekday[]): boolean {
  const set = new Set(days);
  return set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d as Weekday));
}

/** Weekday names, Monday first. */
function weekdayList(days: Weekday[]): string {
  return [...new Set(days)]
    .sort((a, b) => mod(a - 1, 7) - mod(b - 1, 7))
    .map((d) => WEEKDAY_NAMES[d])
    .join(', ');
}

function monthList(months: number[]): string {
  return months.map((m) => MONTH_NAMES[m - 1] ?? String(m)).join(', ');
}

/** "day", "other day", "3 days". */
function count(n: number, one: string, many: string): string {
  if (n === 1) return one;
  if (n === 2) return `other ${one}`;
  return `${n} ${many}`;
}

/** "15th", "last day", "1st Wed", "last workday"; null when the rule has no day part. */
function dayPart(rule: Recurrence): string | null {
  if (hasItems(rule.byMonthDay)) {
    return rule.byMonthDay.map((v) => (v === -1 ? 'last day' : ordinal(v))).join(', ');
  }
  if (rule.bySetPos !== undefined) {
    const what = !hasItems(rule.byWeekday)
      ? 'day'
      : isWorkdaySet(rule.byWeekday)
        ? 'workday'
        : weekdayList(rule.byWeekday);
    return `${ordinal(rule.bySetPos)} ${what}`;
  }
  return null;
}

function describeBody(rule: Recurrence, n: number): string {
  switch (rule.freq) {
    case 'day':
      return count(n, 'day', 'days');
    case 'workday':
      return count(n, 'workday', 'workdays');
    case 'week': {
      if (!hasItems(rule.byWeekday)) return count(n, 'week', 'weeks');
      if (n === 1) return isWorkdaySet(rule.byWeekday) ? 'weekday' : weekdayList(rule.byWeekday);
      if (n === 2) return `other ${weekdayList(rule.byWeekday)}`;
      return `${n} weeks on ${weekdayList(rule.byWeekday)}`;
    }
    case 'month': {
      const day = dayPart(rule);
      const unit = count(n, 'month', 'months');
      if (day !== null) return n === 1 ? day : `${unit} on the ${day}`;
      if (hasItems(rule.byWeekday)) return `${unit} on ${weekdayList(rule.byWeekday)}`;
      return unit;
    }
    case 'year': {
      const unit = count(n, 'year', 'years');
      const day = dayPart(rule);
      if (hasItems(rule.byMonth)) {
        const months = monthList(rule.byMonth);
        let when: string | null = null;
        if (hasItems(rule.byMonthDay) && rule.byMonthDay.every((v) => v > 0)) {
          when = `${months} ${rule.byMonthDay.join(', ')}`;
        } else if (hasItems(rule.byMonthDay)) {
          when = `${day} of ${months}`;
        } else if (day !== null) {
          when = `${day} ${months}`;
        }
        if (when === null) return `${unit} in ${months}`;
        return n === 1 ? when : `${unit} on ${when}`;
      }
      return day !== null ? `${unit} on the ${day}` : unit;
    }
  }
}

/** Short human text: "every other Fri", "every 3 workdays", "every last workday at 15:00". */
export function describeRecurrence(rule: Recurrence): string {
  const head = rule.fromCompletion ? 'every!' : 'every';
  let text = `${head} ${describeBody(rule, intervalOf(rule))}`;
  if (rule.time !== undefined) text += ` at ${rule.time}`;
  if (rule.start !== undefined) text += ` starting ${rule.start}`;
  if (rule.until !== undefined) text += ` until ${rule.until}`;
  return text;
}
