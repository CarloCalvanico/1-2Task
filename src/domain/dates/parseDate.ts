/**
 * Natural-language date parser for Quick Add, filters and imports.
 *
 * Deterministic, English only, Todoist-flavoured. Works on whitespace tokens; each matcher takes a
 * token index and returns how far it got. `findDate` scans a text for the longest date phrase
 * (earliest on ties), skipping masked ranges that other Quick Add tokens already consumed.
 *
 * Conventions (logged in docs/DECISIONS.md):
 * - A weekday name means the next such day on or after today ("sat" on a Saturday = today).
 * - "next <weekday>" means that weekday in next week (weeks start Monday); "next week" = next Monday.
 * - Dates without a year resolve to the next occurrence on or after today.
 * - A time alone means today, or tomorrow when that time has already passed.
 * - morning 09:00, afternoon 13:00, evening 19:00, tonight/night 20:00, noon 12:00, midnight 00:00.
 * - "3/1" is US order: March 1.
 */
import type { HHMM, ISODate, Recurrence, Weekday } from '../models';
import {
  addDays,
  addMonths,
  addYears,
  daysInMonth,
  formatHHMM,
  isValidDate,
  lastDayOfMonth,
  makeDate,
  splitDate,
  weekdayOf,
} from '../time';
import { firstOccurrence } from '../recurrence';

export interface DateParseContext {
  today: ISODate;
  /** Minutes since local midnight; used to roll a past time-only phrase to tomorrow. */
  nowMinutes?: number;
}

export interface DateMatch {
  /** Start/end character offsets of the phrase in the input. */
  start: number;
  end: number;
  /** The matched phrase as typed. */
  text: string;
  date?: ISODate;
  time?: HHMM;
  /** End of a time range ("9:30-10:00"), used by Quick Add as a duration. */
  endTime?: HHMM;
  recurrence?: Recurrence;
  /** "no date": explicitly clear the due date. */
  noDate?: boolean;
}

interface Tok {
  norm: string;
  start: number;
  end: number;
}

interface M<T> {
  next: number;
  value: T;
}

const WEEKDAYS: Record<string, Weekday> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

const ORDINAL_WORDS: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  last: -1,
};

const WORKDAYS: Weekday[] = [1, 2, 3, 4, 5];

type Unit = 'day' | 'week' | 'month' | 'year';

const UNITS: Record<string, Unit> = {
  d: 'day',
  day: 'day',
  days: 'day',
  w: 'week',
  wk: 'week',
  wks: 'week',
  week: 'week',
  weeks: 'week',
  mo: 'month',
  month: 'month',
  months: 'month',
  y: 'year',
  yr: 'year',
  yrs: 'year',
  year: 'year',
  years: 'year',
};

const TIME_OF_DAY: Record<string, number> = {
  morning: 9 * 60,
  afternoon: 13 * 60,
  evening: 19 * 60,
  night: 20 * 60,
};

export function tokenize(text: string): Tok[] {
  const toks: Tok[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let raw = m[0];
    let end = m.index + raw.length;
    // Strip trailing punctuation that is never part of a date token (keep "!" for "every!").
    while (raw.length > 1 && /[,.;)]$/.test(raw)) {
      raw = raw.slice(0, -1);
      end -= 1;
    }
    let start = m.index;
    while (raw.length > 1 && raw.startsWith('(')) {
      raw = raw.slice(1);
      start += 1;
    }
    toks.push({ norm: raw.toLowerCase(), start, end });
  }
  return toks;
}

/** Own-property lookup, so words like "constructor" never match. */
function own<T>(obj: Record<string, T>, key: string | undefined): T | undefined {
  return key !== undefined && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function at(toks: Tok[], i: number): string | undefined {
  return toks[i]?.norm;
}

function addUnit(date: ISODate, n: number, unit: Unit): ISODate {
  switch (unit) {
    case 'day':
      return addDays(date, n);
    case 'week':
      return addDays(date, 7 * n);
    case 'month':
      return addMonths(date, n);
    case 'year':
      return addYears(date, n);
  }
}

function isoWeekday(date: ISODate): number {
  const wd = weekdayOf(date);
  return wd === 0 ? 7 : wd;
}

function nextWeekday(today: ISODate, wd: Weekday): ISODate {
  const delta = (wd - weekdayOf(today) + 7) % 7;
  return addDays(today, delta);
}

function nextMonday(today: ISODate): ISODate {
  return addDays(today, 8 - isoWeekday(today));
}

function parseNumber(s: string | undefined): number | null {
  if (s === undefined) return null;
  if (/^\d{1,3}$/.test(s)) return Number(s);
  return own(NUMBER_WORDS, s) ?? null;
}

/** "3rd", "15th", "1st" → 3, 15, 1 (1..31). */
function parseOrdinalDay(s: string | undefined): number | null {
  if (!s) return null;
  const m = /^(\d{1,2})(st|nd|rd|th)$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 31 ? n : null;
}

/** "first".."fifth", "last", "1st".."5th" → 1..5, -1. */
function parseSetPos(s: string | undefined): number | null {
  if (!s) return null;
  if (Object.hasOwn(ORDINAL_WORDS, s)) return ORDINAL_WORDS[s]!;
  const n = parseOrdinalDay(s);
  return n !== null && n <= 5 ? n : null;
}

function parseDayNumber(s: string | undefined): number | null {
  if (!s) return null;
  const ord = parseOrdinalDay(s);
  if (ord !== null) return ord;
  if (/^\d{1,2}$/.test(s)) {
    const n = Number(s);
    return n >= 1 && n <= 31 ? n : null;
  }
  return null;
}

/** Month+day with no year → next occurrence on or after today. Returns null for impossible dates. */
function resolveMonthDay(
  today: ISODate,
  month: number,
  day: number,
  year?: number,
): ISODate | null {
  const { y } = splitDate(today);
  if (year !== undefined) {
    const date = makeDate(year, month, day);
    return isValidDate(date) ? date : null;
  }
  for (const yy of [y, y + 1, y + 2, y + 3, y + 4]) {
    const date = makeDate(yy, month, day);
    if (isValidDate(date) && date >= today) return date;
    // Feb 29 only exists in leap years; keep looking.
  }
  return null;
}

function parseYear(s: string | undefined): number | null {
  if (!s || !/^\d{4}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1970 && n <= 2200 ? n : null;
}

// ---------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------

function matchDate(toks: Tok[], i: number, ctx: DateParseContext): M<ISODate> | null {
  const cands: M<ISODate>[] = [];
  const core = matchDateCore(toks, i, ctx);
  if (core) cands.push(core);
  if (at(toks, i) === 'on') {
    const after = matchDateCore(toks, i + 1, ctx);
    if (after) cands.push(after);
    // "on 3rd": a bare ordinal is a date only after "on" or "the".
    const ord = parseOrdinalDay(at(toks, i + 1));
    const date = ord !== null ? nextMonthDay(ctx.today, ord) : null;
    if (date) cands.push({ next: i + 2, value: date });
  }
  return longest(cands);
}

function matchDateCore(toks: Tok[], i: number, ctx: DateParseContext): M<ISODate> | null {
  const { today } = ctx;
  const w = at(toks, i);
  if (w === undefined) return null;
  const candidates: M<ISODate>[] = [];
  const push = (next: number, value: ISODate | null) => {
    if (value) candidates.push({ next, value });
  };

  if (w === 'today' || w === 'tod' || w === 'tdy') push(i + 1, today);
  if (w === 'tomorrow' || w === 'tom' || w === 'tmr' || w === 'tmrw' || w === 'tmw')
    push(i + 1, addDays(today, 1));
  if (w === 'yesterday') push(i + 1, addDays(today, -1));
  if (Object.hasOwn(WEEKDAYS, w)) push(i + 1, nextWeekday(today, WEEKDAYS[w]!));
  if (w === 'weekend') push(i + 1, weekendDate(today));
  if (w === 'eom') push(i + 1, lastDayOfMonth(today));

  const w1 = at(toks, i + 1);
  if (w === 'this' && w1 !== undefined) {
    if (Object.hasOwn(WEEKDAYS, w1)) push(i + 2, nextWeekday(today, WEEKDAYS[w1]!));
    if (w1 === 'weekend') push(i + 2, weekendDate(today));
  }
  if (w === 'next' && w1 !== undefined) {
    const mon = nextMonday(today);
    if (Object.hasOwn(WEEKDAYS, w1)) push(i + 2, addDays(mon, (WEEKDAYS[w1]! + 6) % 7));
    if (w1 === 'week') push(i + 2, mon);
    if (w1 === 'weekend') push(i + 2, addDays(mon, 5));
    if (w1 === 'month') {
      const { y, m } = splitDate(addMonths(today, 1));
      push(i + 2, makeDate(y, m, 1));
    }
    if (w1 === 'year') push(i + 2, makeDate(splitDate(today).y + 1, 1, 1));
  }
  if (w === 'in') {
    const n = parseNumber(w1);
    const unit = own(UNITS, at(toks, i + 2));
    if (n !== null && n > 0 && unit) push(i + 3, addUnit(today, n, unit));
  }
  if (w === 'end' && w1 === 'of') {
    const w2 = at(toks, i + 2);
    if (w2 === 'month') push(i + 3, lastDayOfMonth(today));
    if (w2 === 'week') push(i + 3, nextWeekday(today, 5));
    if (w2 === 'year') push(i + 3, makeDate(splitDate(today).y, 12, 31));
  }
  if (w === 'mid' && w1 !== undefined) {
    if (Object.hasOwn(MONTHS, w1)) push(i + 2, resolveMonthDay(today, MONTHS[w1]!, 15));
    if (w1 === 'month') {
      const { y, m, d } = splitDate(today);
      push(i + 2, d <= 15 ? makeDate(y, m, 15) : addMonths(makeDate(y, m, 15), 1));
    }
  }

  // Month name + day [+ year]: "jan 3", "january 3rd", "jan 3 2028"
  if (Object.hasOwn(MONTHS, w)) {
    const day = parseDayNumber(w1);
    if (day !== null) {
      const year = parseYear(at(toks, i + 2));
      if (year !== null) push(i + 3, resolveMonthDay(today, MONTHS[w]!, day, year));
      push(i + 2, resolveMonthDay(today, MONTHS[w]!, day));
    }
  }
  // Day + month [+ year]: "3 jan", "3rd of january"
  const dayFirst = parseDayNumber(w);
  if (dayFirst !== null) {
    let j = i + 1;
    if (at(toks, j) === 'of') j += 1;
    const mon = at(toks, j);
    if (mon !== undefined && Object.hasOwn(MONTHS, mon)) {
      const year = parseYear(at(toks, j + 1));
      if (year !== null) push(j + 2, resolveMonthDay(today, MONTHS[mon]!, dayFirst, year));
      push(j + 1, resolveMonthDay(today, MONTHS[mon]!, dayFirst));
    }
  }
  // Ordinal day of month: "the 15th" (a bare "15th" is too often part of a title, e.g. "1st draft").
  if (w === 'the') {
    const ord = parseOrdinalDay(w1);
    if (ord !== null) push(i + 2, nextMonthDay(today, ord));
  }
  // Numeric: 3/1, 3/1/2028, 3/1/28 (US order) and ISO 2027-02-14
  const slash = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(w);
  if (slash) {
    const month = Number(slash[1]);
    const day = Number(slash[2]);
    let year: number | undefined;
    if (slash[3]) year = slash[3].length === 2 ? 2000 + Number(slash[3]) : Number(slash[3]);
    if (month >= 1 && month <= 12) push(i + 1, resolveMonthDay(today, month, day, year));
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(w) && isValidDate(w)) push(i + 1, w);

  return longest(candidates);
}

function weekendDate(today: ISODate): ISODate {
  const wd = weekdayOf(today);
  return wd === 6 || wd === 0 ? today : nextWeekday(today, 6);
}

function nextMonthDay(today: ISODate, day: number): ISODate | null {
  let { y, m } = splitDate(today);
  for (let k = 0; k < 24; k++) {
    if (day <= daysInMonth(y, m)) {
      const date = makeDate(y, m, day);
      if (date >= today) return date;
    }
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return null;
}

function longest<T>(cands: M<T>[]): M<T> | null {
  let best: M<T> | null = null;
  for (const c of cands) if (!best || c.next > best.next) best = c;
  return best;
}

// ---------------------------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------------------------

interface TimeValue {
  minutes: number;
  endMinutes?: number;
}

/** Parses one clock token: "5pm", "9:30am", "17:00", "9:30" (+ optional following "am"/"pm" token). */
function parseClock(s: string, suffix?: string): { minutes: number; hadMeridiem: boolean } | null {
  const m = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  let mer = m[3];
  if (!mer && suffix && /^(am|pm|a\.m\.|p\.m\.)$/.test(suffix)) mer = suffix[0];
  if (min > 59) return null;
  if (mer) {
    if (h < 1 || h > 12) return null;
    const pm = mer.startsWith('p');
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
    return { minutes: h * 60 + min, hadMeridiem: true };
  }
  // 24h clock needs a colon so bare numbers are never times.
  if (!m[2] || h > 23) return null;
  // "at 3:15" means the afternoon; "03:15" (leading zero) stays 24-hour.
  if (h >= 1 && h <= 7 && !s.startsWith('0')) h += 12;
  return { minutes: h * 60 + min, hadMeridiem: false };
}

function matchClock(toks: Tok[], i: number): M<number> | null {
  const w = at(toks, i);
  if (w === undefined) return null;
  if (w === 'noon' || w === 'midday') return { next: i + 1, value: 12 * 60 };
  if (w === 'midnight') return { next: i + 1, value: 0 };
  const suffix = at(toks, i + 1);
  const withSuffix = suffix && /^(am|pm)$/.test(suffix) ? parseClock(w, suffix) : null;
  if (withSuffix && !/(am|pm)$/.test(w)) return { next: i + 2, value: withSuffix.minutes };
  const c = parseClock(w);
  return c ? { next: i + 1, value: c.minutes } : null;
}

function parseRangeToken(w: string): TimeValue | null {
  const parts = w.split('-');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [a, b] = parts as [string, string];
  const right = parseClock(b);
  if (!right) {
    return null;
  }
  // "9-10am": the left side inherits the right's meridiem.
  const rightMer = /(am|pm)$/.exec(b)?.[1];
  const left = parseClock(a) ?? (rightMer ? parseClock(a + rightMer) : null);
  if (!left) return null;
  if (!/[:apm]/.test(a) && !/[:apm]/.test(b)) return null;
  return { minutes: left.minutes, endMinutes: right.minutes };
}

function matchTime(toks: Tok[], i: number): M<TimeValue> | null {
  let j = i;
  if (at(toks, j) === 'at' || at(toks, j) === '@') j += 1;
  const w = at(toks, j);
  if (w === undefined) return null;
  const range = parseRangeToken(w);
  if (range) return { next: j + 1, value: range };
  const clock = matchClock(toks, j);
  if (!clock) return null;
  // "9:30 - 10:00" / "9:30 to 10:00"
  const sep = at(toks, clock.next);
  if (sep === '-' || sep === 'to' || sep === '–') {
    const end = matchClock(toks, clock.next + 1);
    if (end) return { next: end.next, value: { minutes: clock.value, endMinutes: end.value } };
  }
  return { next: clock.next, value: { minutes: clock.value } };
}

function matchTimeOfDay(toks: Tok[], i: number): M<number> | null {
  const w = at(toks, i);
  if (w !== undefined && Object.hasOwn(TIME_OF_DAY, w))
    return { next: i + 1, value: TIME_OF_DAY[w]! };
  return null;
}

// ---------------------------------------------------------------------------------------------
// Date + time combinations
// ---------------------------------------------------------------------------------------------

interface DateTimeValue {
  date?: ISODate;
  time?: number;
  endTime?: number;
}

function matchDateTime(toks: Tok[], i: number, ctx: DateParseContext): M<DateTimeValue> | null {
  const cands: M<DateTimeValue>[] = [];
  const w = at(toks, i);
  if (w === 'tonight') cands.push({ next: i + 1, value: { date: ctx.today, time: 20 * 60 } });
  if (w === 'this') {
    const tod = matchTimeOfDay(toks, i + 1);
    if (tod) cands.push({ next: tod.next, value: { date: ctx.today, time: tod.value } });
  }

  const date = matchDate(toks, i, ctx);
  if (date) {
    cands.push({ next: date.next, value: { date: date.value } });
    const time = matchTime(toks, date.next);
    if (time)
      cands.push({
        next: time.next,
        value: { date: date.value, time: time.value.minutes, endTime: time.value.endMinutes },
      });
    const tod = matchTimeOfDay(toks, date.next);
    if (tod) cands.push({ next: tod.next, value: { date: date.value, time: tod.value } });
  }

  const time = matchTime(toks, i);
  if (time) {
    const after = matchDate(toks, time.next, ctx);
    if (after)
      cands.push({
        next: after.next,
        value: { date: after.value, time: time.value.minutes, endTime: time.value.endMinutes },
      });
    const date0 =
      ctx.nowMinutes !== undefined && time.value.minutes <= ctx.nowMinutes
        ? addDays(ctx.today, 1)
        : ctx.today;
    cands.push({
      next: time.next,
      value: { date: date0, time: time.value.minutes, endTime: time.value.endMinutes },
    });
  }
  return longest(cands);
}

// ---------------------------------------------------------------------------------------------
// Recurrence
// ---------------------------------------------------------------------------------------------

type RuleBody = Omit<Recurrence, 'fromCompletion'>;

function matchWeekdayList(toks: Tok[], i: number): M<Weekday[]> | null {
  const days: Weekday[] = [];
  let j = i;
  let last = -1;
  while (true) {
    const w = at(toks, j);
    if (w === undefined) break;
    // Allow "mon,wed" glued together.
    const parts = w.split(',').filter(Boolean);
    if (parts.length > 0 && parts.every((p) => Object.hasOwn(WEEKDAYS, p))) {
      for (const p of parts) days.push(WEEKDAYS[p]!);
      j += 1;
      last = j;
      const sep = at(toks, j);
      if (sep === 'and' || sep === '&' || sep === ',') j += 1;
      continue;
    }
    break;
  }
  if (days.length === 0) return null;
  return { next: last, value: [...new Set(days)].sort((a, b) => a - b) as Weekday[] };
}

function matchRuleBody(toks: Tok[], i: number): M<RuleBody> | null {
  const cands: M<RuleBody>[] = [];
  const w = at(toks, i);
  if (w === undefined) return null;
  const w1 = at(toks, i + 1);

  // Interval: "3 days", "other day", or bare unit "day".
  let interval = 1;
  let j = i;
  const n = parseNumber(w);
  if (w === 'other') {
    interval = 2;
    j = i + 1;
  } else if (n !== null && n > 0 && w !== 'a' && w !== 'an') {
    interval = n;
    j = i + 1;
  } else {
    // "every 3rd day", "every 2nd week"
    const ord = parseOrdinalDay(w);
    if (ord !== null && own(UNITS, w1)) {
      interval = ord;
      j = i + 1;
    }
  }
  const u = at(toks, j);
  if (u !== undefined) {
    const unit = own(UNITS, u);
    if (unit && u !== 'd' && u !== 'w' && u !== 'y' && u !== 'mo') {
      const base: RuleBody = { freq: unit, interval };
      cands.push({ next: j + 1, value: base });
      if (unit === 'week' && at(toks, j + 1) === 'on') {
        const list = matchWeekdayList(toks, j + 2);
        if (list) cands.push({ next: list.next, value: { ...base, byWeekday: list.value } });
      }
    }
    if (u === 'weekday' || u === 'weekdays' || u === 'workday' || u === 'workdays') {
      cands.push({ next: j + 1, value: { freq: 'workday', interval } });
    }
    if (u === 'work' && at(toks, j + 1) === 'day') {
      cands.push({ next: j + 2, value: { freq: 'workday', interval } });
    }
    if (u === 'weekend' || u === 'weekends') {
      cands.push({ next: j + 1, value: { freq: 'week', interval, byWeekday: [0, 6] } });
    }
    const list = matchWeekdayList(toks, j);
    if (list)
      cands.push({ next: list.next, value: { freq: 'week', interval, byWeekday: list.value } });
  }

  // Monthly by day: "15th", "1st, 15th"
  {
    const days: number[] = [];
    let k = i;
    while (true) {
      const d = parseOrdinalDay(at(toks, k));
      if (d === null) break;
      days.push(d);
      k += 1;
      if (at(toks, k) === 'and' || at(toks, k) === '&') k += 1;
    }
    if (days.length > 0) {
      const mon = at(toks, k);
      if (days.length === 1 && mon !== undefined && Object.hasOwn(MONTHS, mon)) {
        cands.push({
          next: k + 1,
          value: { freq: 'year', interval: 1, byMonth: [MONTHS[mon]!], byMonthDay: days },
        });
      }
      cands.push({
        next: k,
        value: { freq: 'month', interval: 1, byMonthDay: [...new Set(days)].sort((a, b) => a - b) },
      });
    }
  }
  if (w === 'last' && w1 === 'day') {
    cands.push({ next: i + 2, value: { freq: 'month', interval: 1, byMonthDay: [-1] } });
  }

  // Ordinal weekday / workday: "last workday", "1st wed", "1st wed jan", "first monday of jan"
  const pos = parseSetPos(w);
  if (pos !== null && w1 !== undefined) {
    let byWeekday: Weekday[] | null = null;
    if (w1 === 'workday' || w1 === 'weekday') byWeekday = WORKDAYS;
    else if (Object.hasOwn(WEEKDAYS, w1)) byWeekday = [WEEKDAYS[w1]!];
    if (byWeekday) {
      const monthly: RuleBody = { freq: 'month', interval: 1, bySetPos: pos, byWeekday };
      cands.push({ next: i + 2, value: monthly });
      let k = i + 2;
      if (at(toks, k) === 'of' || at(toks, k) === 'in') k += 1;
      const mon = at(toks, k);
      if (mon !== undefined && Object.hasOwn(MONTHS, mon)) {
        cands.push({
          next: k + 1,
          value: { freq: 'year', interval: 1, bySetPos: pos, byWeekday, byMonth: [MONTHS[mon]!] },
        });
      }
    }
  }

  // Yearly by date: "jan 3", "3 jan"
  if (Object.hasOwn(MONTHS, w)) {
    const day = parseDayNumber(w1);
    if (day !== null)
      cands.push({
        next: i + 2,
        value: { freq: 'year', interval: 1, byMonth: [MONTHS[w]!], byMonthDay: [day] },
      });
  }
  {
    const day = parseDayNumber(w);
    const mon = w1;
    if (day !== null && mon !== undefined && Object.hasOwn(MONTHS, mon))
      cands.push({
        next: i + 2,
        value: { freq: 'year', interval: 1, byMonth: [MONTHS[mon]!], byMonthDay: [day] },
      });
  }
  return longest(cands);
}

interface Bounds {
  start?: ISODate;
  until?: ISODate;
  forSpan?: { n: number; unit: Unit };
}

function matchBounds(toks: Tok[], i: number, ctx: DateParseContext): M<Bounds> {
  const bounds: Bounds = {};
  let j = i;
  for (let guard = 0; guard < 4; guard++) {
    const w = at(toks, j);
    if (w === 'starting' || w === 'from' || w === 'beginning') {
      let k = j + 1;
      if (at(toks, k) === 'on' || at(toks, k) === 'from') k += 1;
      const d = matchDate(toks, k, ctx);
      if (d) {
        bounds.start = d.value;
        j = d.next;
        continue;
      }
    }
    if (w === 'until' || w === 'ending' || w === 'till' || w === 'til') {
      let k = j + 1;
      if (at(toks, k) === 'on') k += 1;
      const d = matchDate(toks, k, ctx);
      if (d) {
        bounds.until = d.value;
        j = d.next;
        continue;
      }
    }
    if (w === 'for') {
      const n = parseNumber(at(toks, j + 1));
      const unit = own(UNITS, at(toks, j + 2));
      if (n !== null && n > 0 && unit) {
        bounds.forSpan = { n, unit };
        j += 3;
        continue;
      }
    }
    break;
  }
  return { next: j, value: bounds };
}

interface RecurrenceValue {
  rule: Recurrence;
  time?: number;
}

function matchRecurrence(toks: Tok[], i: number, ctx: DateParseContext): M<RecurrenceValue> | null {
  const w = at(toks, i);
  if (w === undefined) return null;
  let body: M<RuleBody> | null = null;
  let fromCompletion = false;

  const ONE_WORD: Record<string, RuleBody> = {
    daily: { freq: 'day', interval: 1 },
    weekly: { freq: 'week', interval: 1 },
    monthly: { freq: 'month', interval: 1 },
    yearly: { freq: 'year', interval: 1 },
    annually: { freq: 'year', interval: 1 },
  };
  if (Object.hasOwn(ONE_WORD, w)) {
    body = { next: i + 1, value: ONE_WORD[w]! };
  } else if (w === 'every' || w === 'ev' || w === 'every!' || w === 'ev!' || w === 'after') {
    fromCompletion = w.endsWith('!') || w === 'after';
    body = matchRuleBody(toks, i + 1);
  }
  if (!body) return null;
  // "after" only makes sense with an interval unit: "after 10 days", not "after jan 3".
  if (w === 'after' && (body.value.byMonthDay || body.value.bySetPos || body.value.byMonth))
    return null;

  let j = body.next;
  let time: number | undefined;
  const t = matchTime(toks, j);
  if (t) {
    time = t.value.minutes;
    j = t.next;
  }
  const bounds = matchBounds(toks, j, ctx);
  j = bounds.next;
  if (time === undefined) {
    const t2 = matchTime(toks, j);
    if (t2) {
      time = t2.value.minutes;
      j = t2.next;
    }
  }

  const rule: Recurrence = { ...body.value, fromCompletion };
  if (time !== undefined) rule.time = formatHHMM(time);
  if (bounds.value.start) rule.start = bounds.value.start;
  if (bounds.value.until) rule.until = bounds.value.until;
  if (bounds.value.forSpan) {
    const from = rule.start ?? ctx.today;
    rule.until = addDays(addUnit(from, bounds.value.forSpan.n, bounds.value.forSpan.unit), -1);
  }
  return { next: j, value: { rule, time } };
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

function matchAt(
  toks: Tok[],
  i: number,
  ctx: DateParseContext,
): M<Omit<DateMatch, 'start' | 'end' | 'text'>> | null {
  const cands: M<Omit<DateMatch, 'start' | 'end' | 'text'>>[] = [];
  const w = at(toks, i);
  if (w === 'no' && at(toks, i + 1) === 'date')
    cands.push({ next: i + 2, value: { noDate: true } });
  if (w === 'no' && at(toks, i + 1) === 'due' && at(toks, i + 2) === 'date')
    cands.push({ next: i + 3, value: { noDate: true } });

  const rec = matchRecurrence(toks, i, ctx);
  if (rec) {
    const { rule, time } = rec.value;
    let date = firstOccurrence(rule, ctx.today);
    if (
      date &&
      time !== undefined &&
      date === ctx.today &&
      ctx.nowMinutes !== undefined &&
      time <= ctx.nowMinutes
    ) {
      date = firstOccurrence(rule, addDays(ctx.today, 1));
    }
    // Anchor plain monthly/yearly rules to the first date's day so month-end dates don't drift
    // (Jan 31 → Feb 28 → Mar 31, not Mar 28).
    if (date && !rule.fromCompletion && !rule.byMonthDay && !rule.bySetPos) {
      const { m, d } = splitDate(date);
      if (rule.freq === 'month') rule.byMonthDay = [d];
      if (rule.freq === 'year' && !rule.byMonth) {
        rule.byMonth = [m];
        rule.byMonthDay = [d];
      }
    }
    const value: Omit<DateMatch, 'start' | 'end' | 'text'> = { recurrence: rule };
    if (date) value.date = date;
    if (time !== undefined) value.time = formatHHMM(time);
    cands.push({ next: rec.next, value });
  }

  const dt = matchDateTime(toks, i, ctx);
  if (dt) {
    const value: Omit<DateMatch, 'start' | 'end' | 'text'> = {};
    if (dt.value.date) value.date = dt.value.date;
    if (dt.value.time !== undefined) value.time = formatHHMM(dt.value.time);
    if (dt.value.endTime !== undefined) value.endTime = formatHHMM(dt.value.endTime);
    cands.push({ next: dt.next, value });
  }
  return longest(cands);
}

/**
 * Finds the longest date phrase in `text` (earliest on ties). `mask` lists [start, end) character
 * ranges that must not be part of the phrase (already consumed by other Quick Add tokens).
 */
export function findDate(
  text: string,
  ctx: DateParseContext,
  mask: Array<[number, number]> = [],
): DateMatch | null {
  const all = tokenize(text);
  const blocked = (t: Tok) => mask.some(([s, e]) => t.start < e && t.end > s);
  // Split into runs of unmasked tokens so a phrase never spans a masked token.
  const runs: Tok[][] = [];
  let cur: Tok[] = [];
  for (const t of all) {
    if (blocked(t)) {
      if (cur.length) runs.push(cur);
      cur = [];
    } else cur.push(t);
  }
  if (cur.length) runs.push(cur);

  let best: DateMatch | null = null;
  let bestLen = 0;
  for (const toks of runs) {
    for (let i = 0; i < toks.length; i++) {
      const m = matchAt(toks, i, ctx);
      if (!m) continue;
      const len = m.next - i;
      if (len > bestLen) {
        const start = toks[i]!.start;
        const end = toks[m.next - 1]!.end;
        best = { start, end, text: text.slice(start, end), ...m.value };
        bestLen = len;
      }
    }
  }
  return best;
}

/** Parses `phrase` as a whole; returns null unless the entire phrase is one date expression. */
export function parseDatePhrase(phrase: string, ctx: DateParseContext): DateMatch | null {
  const toks = tokenize(phrase);
  if (toks.length === 0) return null;
  const m = matchAt(toks, 0, ctx);
  if (!m || m.next !== toks.length) return null;
  const start = toks[0]!.start;
  const end = toks[toks.length - 1]!.end;
  return { start, end, text: phrase.slice(start, end), ...m.value };
}

/** Convenience for filters and imports: phrase → date (null if not a plain date phrase). */
export function parseDateOnly(phrase: string, ctx: DateParseContext): ISODate | null {
  return parseDatePhrase(phrase, ctx)?.date ?? null;
}
