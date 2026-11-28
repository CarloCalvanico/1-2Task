/**
 * Date and time-zone helpers. All scheduler and recurrence maths goes through here.
 *
 * Calendar dates (`ISODate`) are zone-free `YYYY-MM-DD` strings; arithmetic on them uses UTC
 * internally so it never depends on the machine's zone. Conversions between a wall-clock time in
 * the settings zone and an absolute instant use `@date-fns/tz`, which handles DST:
 * a nonexistent spring-forward time shifts forward, an ambiguous fall-back time takes the earlier
 * instant.
 */
import { TZDate, tzOffset } from '@date-fns/tz';
import type { ISODate, Weekday } from './models';

const MS_PER_DAY = 86_400_000;
const MS_PER_MIN = 60_000;

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

export function splitDate(date: ISODate): { y: number; m: number; d: number } {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return { y, m, d };
}

export function makeDate(y: number, m: number, d: number): ISODate {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

export function isValidDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const { y, m, d } = splitDate(date);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

function toUtcMs(date: ISODate): number {
  const { y, m, d } = splitDate(date);
  return Date.UTC(y, m - 1, d);
}

function fromUtcMs(ms: number): ISODate {
  const dt = new Date(ms);
  return makeDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function addDays(date: ISODate, n: number): ISODate {
  return fromUtcMs(toUtcMs(date) + n * MS_PER_DAY);
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Adds calendar months, clamping the day to the target month's length. */
export function addMonths(date: ISODate, n: number): ISODate {
  const { y, m, d } = splitDate(date);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return makeDate(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

export function addYears(date: ISODate, n: number): ISODate {
  return addMonths(date, n * 12);
}

export function weekdayOf(date: ISODate): Weekday {
  return new Date(toUtcMs(date)).getUTCDay() as Weekday;
}

/** Whole days from `a` to `b` (positive when `b` is later). */
export function diffDays(a: ISODate, b: ISODate): number {
  return Math.round((toUtcMs(b) - toUtcMs(a)) / MS_PER_DAY);
}

export function compareDates(a: ISODate, b: ISODate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function minDate(a: ISODate, b: ISODate): ISODate {
  return a <= b ? a : b;
}

export function maxDate(a: ISODate, b: ISODate): ISODate {
  return a >= b ? a : b;
}

export function lastDayOfMonth(date: ISODate): ISODate {
  const { y, m } = splitDate(date);
  return makeDate(y, m, daysInMonth(y, m));
}

export function firstDayOfMonth(date: ISODate): ISODate {
  const { y, m } = splitDate(date);
  return makeDate(y, m, 1);
}

export function isWorkday(date: ISODate): boolean {
  const wd = weekdayOf(date);
  return wd >= 1 && wd <= 5;
}

/** Minutes since midnight from `HH:mm`. */
export function parseHHMM(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

export function formatHHMM(minutes: number): string {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

/** The instant at which the wall clock in `timeZone` shows `date` + `minutes`. */
export function zonedToInstant(date: ISODate, minutes: number, timeZone: string): Date {
  const { y, m, d } = splitDate(date);
  const dayOffset = Math.floor(minutes / 1440);
  const within = minutes - dayOffset * 1440;
  const base = dayOffset === 0 ? { y, m, d } : splitDate(addDays(date, dayOffset));
  const tzd = new TZDate(
    base.y,
    base.m - 1,
    base.d,
    Math.floor(within / 60),
    within % 60,
    timeZone,
  );
  return new Date(tzd.getTime());
}

export interface ZonedParts {
  date: ISODate;
  minutes: number;
  weekday: Weekday;
}

export function instantToZoned(instant: Date | string | number, timeZone: string): ZonedParts {
  const ms = new Date(instant).getTime();
  const offset = tzOffset(timeZone, new Date(ms));
  const local = new Date(ms + offset * MS_PER_MIN);
  const date = makeDate(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate());
  return {
    date,
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
    weekday: local.getUTCDay() as Weekday,
  };
}

export function todayIn(timeZone: string, now: Date | string | number): ISODate {
  return instantToZoned(now, timeZone).date;
}

/** Start (inclusive) and end (exclusive) instants of a calendar day in a zone. */
export function zonedDayBounds(date: ISODate, timeZone: string): { start: Date; end: Date } {
  return {
    start: zonedToInstant(date, 0, timeZone),
    end: zonedToInstant(addDays(date, 1), 0, timeZone),
  };
}

export function minutesBetween(a: Date | string, b: Date | string): number {
  return Math.round((new Date(b).getTime() - new Date(a).getTime()) / MS_PER_MIN);
}

export function addMinutes(instant: Date | string, minutes: number): Date {
  return new Date(new Date(instant).getTime() + minutes * MS_PER_MIN);
}

export function toISO(instant: Date | string | number): string {
  return new Date(instant).toISOString();
}

/** Local wall-clock ISO without offset or `Z` (`YYYY-MM-DDTHH:mm:ss`), as the Google connector expects. */
export function toLocalISO(instant: Date | string, timeZone: string): string {
  const z = instantToZoned(instant, timeZone);
  return `${z.date}T${formatHHMM(z.minutes)}:00`;
}

/** Parses a local wall-clock ISO (`YYYY-MM-DDTHH:mm[:ss]`) in `timeZone` into an instant. */
export function fromLocalISO(local: string, timeZone: string): Date {
  const [date, time = '00:00'] = local.split('T') as [string, string?];
  return zonedToInstant(date, parseHHMM(time.slice(0, 5)), timeZone);
}
