/**
 * Pure helpers for the Settings view: parsing and validating form input, time-map edits and small
 * display helpers. No React, no store.
 */
import type {
  Due,
  HHMM,
  Habit,
  ISODate,
  ISOInstant,
  TimeMap,
  TimeMapId,
  TimeWindow,
  Weekday,
  Workspace,
} from '../domain/models';
import * as A from '../domain/actions';
import { parseDatePhrase } from '../domain/dates/parseDate';
import { parseHHMM, todayIn } from '../domain/time';

/** Google Calendar event colours (colorId 1–11). */
export const GOOGLE_COLORS: readonly { id: string; name: string }[] = [
  { id: '1', name: 'Lavender' },
  { id: '2', name: 'Sage' },
  { id: '3', name: 'Grape' },
  { id: '4', name: 'Flamingo' },
  { id: '5', name: 'Banana' },
  { id: '6', name: 'Tangerine' },
  { id: '7', name: 'Peacock' },
  { id: '8', name: 'Graphite' },
  { id: '9', name: 'Blueberry' },
  { id: '10', name: 'Basil' },
  { id: '11', name: 'Tomato' },
];

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const WEEKDAY_LONG = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;
/** Display order: weeks start on Monday (same convention as the date parser). */
export const WEEK_ORDER: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0];

/** The two built-in time maps; they can't be deleted. */
export const PROTECTED_TIME_MAPS: readonly TimeMapId[] = ['work', 'personal'];

/**
 * Allowed ranges for numeric settings. Mirrors SCHEDULER_RANGES / SYNC_RANGES in
 * src/domain/importExport.ts so values saved here survive a backup round trip.
 */
export const RANGES = {
  defaultDurationMin: [5, 1440],
  bufferMin: [0, 120],
  maxTaskMinutesPerDay: [15, 1440],
  chunkMinMin: [5, 480],
  chunkMaxMin: [15, 1440],
  chunkThresholdMin: [15, 1440],
  horizonDays: [1, 60],
  freeBusyFlipWorkHours: [0, 240],
  pollMinutes: [1, 60],
  windowPastDays: [0, 30],
  windowFutureDays: [1, 60],
  habitDurationMin: [5, 1440],
} as const satisfies Record<string, readonly [number, number]>;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** A whole number in [lo, hi] from a text field. */
export function parseWhole(raw: string, lo: number, hi: number): Parsed<number> {
  const t = raw.trim();
  const n = t === '' ? NaN : Number(t);
  if (!Number.isFinite(n)) return { ok: false, error: 'Enter a number.' };
  if (!Number.isInteger(n)) return { ok: false, error: 'Use a whole number.' };
  if (n < lo || n > hi) return { ok: false, error: `Use a value from ${lo} to ${hi}.` };
  return { ok: true, value: n };
}

/** Hours typed by the user (decimals allowed) → whole minutes in [loMin, hiMin]. */
export function parseHours(raw: string, loMin: number, hiMin: number): Parsed<number> {
  const t = raw.trim();
  const h = t === '' ? NaN : Number(t);
  if (!Number.isFinite(h)) return { ok: false, error: 'Enter a number.' };
  const minutes = Math.round(h * 60);
  if (minutes < loMin || minutes > hiMin)
    return { ok: false, error: `Use a value from ${loMin / 60} to ${hiMin / 60} hours.` };
  return { ok: true, value: minutes };
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const isHHMM = (v: string): boolean => HHMM_RE.test(v);

/** A wall-clock range that must end after it starts (no crossing midnight). */
export function validateRange(start: HHMM, end: HHMM): string | null {
  if (!isHHMM(start) || !isHHMM(end)) return 'Enter a start and an end time.';
  if (parseHHMM(end) <= parseHHMM(start)) return 'End must be after start.';
  return null;
}

/** One message (or null) per window. */
export function validateWindows(windows: TimeWindow[]): (string | null)[] {
  return windows.map((w) =>
    w.days.length === 0 ? 'Pick at least one day.' : validateRange(w.start, w.end),
  );
}

/** Shortest chunk ≤ longest chunk; the message names the field being edited. */
export function validateChunks(
  minMin: number,
  maxMin: number,
  edited: 'min' | 'max' = 'min',
): string | null {
  if (minMin <= maxMin) return null;
  return edited === 'min'
    ? `The shortest chunk can't be longer than the longest (${maxMin} min).`
    : `The longest chunk can't be shorter than the shortest (${minMin} min).`;
}

/** Common IANA zones for browsers without `Intl.supportedValuesOf`. */
export const FALLBACK_TIME_ZONES: readonly string[] = [
  'UTC',
  'Pacific/Honolulu',
  'America/Anchorage',
  'America/Los_Angeles',
  'America/Phoenix',
  'America/Denver',
  'America/Chicago',
  'America/New_York',
  'America/Halifax',
  'America/St_Johns',
  'America/Mexico_City',
  'America/Bogota',
  'America/Sao_Paulo',
  'America/Argentina/Buenos_Aires',
  'Atlantic/Reykjavik',
  'Europe/London',
  'Europe/Dublin',
  'Europe/Lisbon',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Amsterdam',
  'Europe/Stockholm',
  'Europe/Warsaw',
  'Europe/Athens',
  'Europe/Istanbul',
  'Europe/Moscow',
  'Africa/Cairo',
  'Africa/Johannesburg',
  'Africa/Lagos',
  'Africa/Nairobi',
  'Asia/Dubai',
  'Asia/Karachi',
  'Asia/Kolkata',
  'Asia/Dhaka',
  'Asia/Bangkok',
  'Asia/Jakarta',
  'Asia/Singapore',
  'Asia/Hong_Kong',
  'Asia/Shanghai',
  'Asia/Taipei',
  'Asia/Seoul',
  'Asia/Tokyo',
  'Australia/Perth',
  'Australia/Adelaide',
  'Australia/Brisbane',
  'Australia/Sydney',
  'Pacific/Auckland',
];

function browserTimeZones(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: 'timeZone') => string[] };
  if (typeof intl.supportedValuesOf !== 'function') throw new Error('unsupported');
  return intl.supportedValuesOf('timeZone');
}

/** Sorted, de-duplicated zone list that always contains `current`. */
export function timeZoneOptions(
  current: string,
  supported: () => string[] = browserTimeZones,
): string[] {
  let list: string[];
  try {
    list = supported();
    if (!Array.isArray(list) || list.length === 0) list = [...FALLBACK_TIME_ZONES];
  } catch {
    list = [...FALLBACK_TIME_ZONES];
  }
  return [...new Set([...list, current])].sort((a, b) => a.localeCompare(b));
}

/** "Mon–Fri", "Sat, Sun", "Mon, Wed, Fri", "Every day". */
export function describeDays(days: Weekday[]): string {
  if (days.length === 0) return 'No days';
  if (new Set(days).size === 7) return 'Every day';
  const idx = WEEK_ORDER.map((d) => days.includes(d));
  const parts: string[] = [];
  let i = 0;
  while (i < 7) {
    if (!idx[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < 7 && idx[j + 1]) j++;
    const a = WEEKDAY_SHORT[WEEK_ORDER[i]!];
    const b = WEEKDAY_SHORT[WEEK_ORDER[j]!];
    if (j - i >= 2) parts.push(`${a}–${b}`);
    else for (let k = i; k <= j; k++) parts.push(WEEKDAY_SHORT[WEEK_ORDER[k]!]);
    i = j + 1;
  }
  return parts.join(', ');
}

/** Toggles a weekday in a list, keeping the list sorted. */
export function toggleDay(days: Weekday[], d: Weekday): Weekday[] {
  return days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------------------------
// Habits

export interface HabitDraft {
  title: string;
  days: Weekday[];
  idealTime: string;
  windowStart: string;
  windowEnd: string;
  durationMin: string;
  minDurationMin: string;
  enabled: boolean;
}

export type HabitFields = Pick<
  Habit,
  | 'title'
  | 'days'
  | 'idealTime'
  | 'windowStart'
  | 'windowEnd'
  | 'durationMin'
  | 'minDurationMin'
  | 'enabled'
>;

export type HabitErrors = Partial<Record<keyof HabitDraft | 'window', string>>;

export function habitToDraft(h?: Habit): HabitDraft {
  if (!h)
    return {
      title: '',
      days: [1, 2, 3, 4, 5],
      idealTime: '08:00',
      windowStart: '07:00',
      windowEnd: '10:00',
      durationMin: '30',
      minDurationMin: '15',
      enabled: true,
    };
  return {
    title: h.title,
    days: [...h.days],
    idealTime: h.idealTime,
    windowStart: h.windowStart,
    windowEnd: h.windowEnd,
    durationMin: String(h.durationMin),
    minDurationMin: String(h.minDurationMin),
    enabled: h.enabled,
  };
}

export function draftToHabit(
  d: HabitDraft,
): { ok: true; value: HabitFields } | { ok: false; errors: HabitErrors } {
  const errors: HabitErrors = {};
  const title = d.title.trim();
  if (!title) errors.title = 'Give the habit a name.';
  if (d.days.length === 0) errors.days = 'Pick at least one day.';
  const windowError = validateRange(d.windowStart, d.windowEnd);
  if (windowError) errors.window = windowError;
  const [lo, hi] = RANGES.habitDurationMin;
  const dur = parseWhole(d.durationMin, lo, hi);
  if (!dur.ok) errors.durationMin = dur.error;
  const min = parseWhole(d.minDurationMin, lo, hi);
  if (!min.ok) errors.minDurationMin = min.error;
  if (!isHHMM(d.idealTime)) errors.idealTime = 'Enter a time.';
  else if (
    !windowError &&
    (parseHHMM(d.idealTime) < parseHHMM(d.windowStart) ||
      parseHHMM(d.idealTime) >= parseHHMM(d.windowEnd))
  )
    errors.idealTime = 'Pick a time inside the window.';
  if (dur.ok && min.ok && !errors.minDurationMin) {
    if (min.value > dur.value)
      errors.minDurationMin = "The minimum can't be longer than the duration.";
    else if (!windowError && parseHHMM(d.windowEnd) - parseHHMM(d.windowStart) < min.value)
      errors.minDurationMin = 'The window is too short for the minimum duration.';
  }
  if (Object.keys(errors).length > 0 || !dur.ok || !min.ok) return { ok: false, errors };
  return {
    ok: true,
    value: {
      title,
      days: [...d.days].sort((a, b) => a - b),
      idealTime: d.idealTime,
      windowStart: d.windowStart,
      windowEnd: d.windowEnd,
      durationMin: dur.value,
      minDurationMin: min.value,
      enabled: d.enabled,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Time maps

function withTimeMaps(ws: Workspace, timeMaps: TimeMap[]): Workspace {
  return A.updateSettings(ws, { scheduler: { timeMaps } });
}

export function addTimeMap(ws: Workspace, name: string, id: TimeMapId): Workspace {
  const n = name.trim();
  const maps = ws.settings.scheduler.timeMaps;
  if (!n || maps.some((m) => m.id === id)) return ws;
  return withTimeMaps(ws, [
    ...maps,
    { id, name: n, windows: [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '12:00' }] },
  ]);
}

export function renameTimeMap(ws: Workspace, id: TimeMapId, name: string): Workspace {
  const n = name.trim();
  const maps = ws.settings.scheduler.timeMaps;
  const map = maps.find((m) => m.id === id);
  if (!n || !map || map.name === n) return ws;
  return withTimeMaps(
    ws,
    maps.map((m) => (m.id === id ? { ...m, name: n } : m)),
  );
}

export function setTimeMapWindows(ws: Workspace, id: TimeMapId, windows: TimeWindow[]): Workspace {
  const maps = ws.settings.scheduler.timeMaps;
  if (!maps.some((m) => m.id === id)) return ws;
  return withTimeMaps(
    ws,
    maps.map((m) => (m.id === id ? { ...m, windows: windows.map((w) => ({ ...w })) } : m)),
  );
}

/**
 * Deletes a custom time map. Projects on it go back to Work; labels and habits lose their override.
 * Work and Personal can't be deleted.
 */
export function deleteTimeMap(ws: Workspace, id: TimeMapId): Workspace {
  const maps = ws.settings.scheduler.timeMaps;
  if (PROTECTED_TIME_MAPS.includes(id) || !maps.some((m) => m.id === id)) return ws;
  let next = withTimeMaps(
    ws,
    maps.filter((m) => m.id !== id),
  );
  for (const p of Object.values(next.projects))
    if (p.timeMapId === id) next = A.updateProject(next, p.id, { timeMapId: 'work' });
  const labels = { ...next.labels };
  let labelsChanged = false;
  for (const l of Object.values(labels))
    if (l.timeMapId === id) {
      labels[l.id] = { ...l, timeMapId: null };
      labelsChanged = true;
    }
  if (labelsChanged) next = { ...next, labels };
  for (const h of Object.values(next.habits))
    if (h.timeMapId === id) next = A.updateHabit(next, h.id, { timeMapId: null });
  return next;
}

// ---------------------------------------------------------------------------------------------
// Import / export and display

export function backupFilename(now: ISOInstant, timeZone: string): string {
  return `1-2task-backup-${todayIn(timeZone, now)}.json`;
}

/** Todoist DUE_DATE text → Due, via the app's date parser. */
export function dueFromPhrase(text: string, today: ISODate): Due | null {
  const t = text.trim();
  if (!t) return null;
  const m = parseDatePhrase(t, { today });
  if (!m || m.noDate || !m.date) return null;
  return {
    date: m.date,
    ...(m.time ? { time: m.time } : {}),
    ...(m.recurrence ? { recurrence: m.recurrence, string: m.text } : {}),
  };
}

/** The last `n` entries, newest first (does not mutate). */
export function recentLog<T>(log: readonly T[], n = 50): T[] {
  return log.slice(-n).reverse();
}

export type OutlookState = 'unknown' | 'ok' | 'unavailable' | 'off';

export function outlookStatus(
  state: OutlookState,
  enabled: boolean,
  mode: 'artifact' | 'web',
): { label: string; tone: '' | 'ok' | 'warn'; detail: string } {
  if (!enabled || state === 'off')
    return {
      label: 'Off',
      tone: '',
      detail: 'Outlook events are not counted as busy time.',
    };
  if (mode === 'web')
    return {
      label: 'Unavailable',
      tone: 'warn',
      detail:
        'Outlook busy time is read only in the claude.ai artifact, through the Microsoft 365 connector.',
    };
  switch (state) {
    case 'ok':
      return {
        label: 'OK',
        tone: 'ok',
        detail: 'Outlook events that are not free count as busy time (read only).',
      };
    case 'unavailable':
      return {
        label: 'Unavailable',
        tone: 'warn',
        detail:
          "Couldn't read Outlook. Allow the Microsoft 365 connector for this artifact on claude.ai to count Outlook events as busy.",
      };
    default:
      return {
        label: 'Not checked yet',
        tone: '',
        detail: 'Outlook is checked on the next sync.',
      };
  }
}
