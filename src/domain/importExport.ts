/**
 * JSON backup export/import and Todoist CSV template import. Pure: every function returns a new
 * workspace and never mutates its input.
 */
import type {
  Block,
  Comment,
  CompletionRecord,
  Due,
  Habit,
  ID,
  ISOInstant,
  Label,
  Priority,
  Project,
  Recurrence,
  Reminder,
  SavedFilter,
  Section,
  Settings,
  Task,
  TimeMap,
  TimeWindow,
  Weekday,
  Workspace,
} from './models';
import {
  createFilter,
  createLabel,
  createProject,
  createSection,
  createTask,
  defaultSettings,
  INBOX_ID,
  newId,
} from './factory';
import { CSVError, parseCSV } from './csv';
import { isValidDate } from './time';

export class ImportError extends Error {
  override name = 'ImportError';
}

const APP = '1-2task';
const FORMAT_VERSION = 1;

// ---------------------------------------------------------------------------------------------
// JSON export

export function exportJSON(ws: Workspace, now: ISOInstant): string {
  return JSON.stringify(
    { app: APP, version: FORMAT_VERSION, exportedAt: now, workspace: ws },
    null,
    2,
  );
}

// ---------------------------------------------------------------------------------------------
// Validation helpers

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

interface Kind<T> {
  test: (v: unknown) => v is T;
  desc: string;
}

function kind<T>(desc: string, test: (v: unknown) => boolean): Kind<T> {
  return { desc, test: test as (v: unknown) => v is T };
}

const str = kind<string>('a string', (v) => typeof v === 'string');
const num = kind<number>('a number', (v) => typeof v === 'number' && Number.isFinite(v));
const bool = kind<boolean>('true or false', (v) => typeof v === 'boolean');
const int = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v);
const positiveInt = kind<number>('a positive whole number', (v) => int(v) && (v as number) >= 1);
const isoDate = kind<string>('a date (YYYY-MM-DD)', (v) => typeof v === 'string' && isValidDate(v));
const hhmm = kind<string>(
  'a time (HH:mm)',
  (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
);
const instant = kind<string>(
  'an ISO timestamp',
  (v) =>
    typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v) &&
    !Number.isNaN(Date.parse(v)),
);
const weekday = (v: unknown): boolean => int(v) && (v as number) >= 0 && (v as number) <= 6;
const weekdays = kind<Weekday[]>(
  'a list of weekdays (0-6)',
  (v) => Array.isArray(v) && v.every(weekday),
);
const strings = kind<string[]>(
  'a list of strings',
  (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
);
const dates = kind<string[]>('a list of dates', (v) => Array.isArray(v) && v.every(isoDate.test));

function nullable<T>(k: Kind<T>): Kind<T | null> {
  return kind<T | null>(`${k.desc} or null`, (v) => v === null || k.test(v));
}

function oneOf<T extends string | number>(values: readonly T[]): Kind<T> {
  return kind<T>(`one of ${values.join(', ')}`, (v) => values.includes(v as T));
}

function intList(desc: string, ok: (n: number) => boolean): Kind<number[]> {
  return kind<number[]>(desc, (v) => Array.isArray(v) && v.every((x) => int(x) && ok(x as number)));
}

/** Optional field: undefined when missing (null counts as missing unless the kind allows null). */
function opt<T>(o: Obj, key: string, k: Kind<T>, path: string): T | undefined {
  const v = o[key];
  if (v === undefined || (v === null && !k.test(null))) return undefined;
  if (k.test(v)) return v;
  throw new ImportError(`${path}.${key} must be ${k.desc}`);
}

function req<T>(o: Obj, key: string, k: Kind<T>, path: string): T {
  const v = opt(o, key, k, path);
  if (v === undefined) throw new ImportError(`${path}.${key} is missing (expected ${k.desc})`);
  return v;
}

/** Drops keys whose value is undefined, so optional fields stay absent. */
function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

function parseList<T>(
  v: unknown,
  path: string,
  item: (o: Obj, path: string) => T,
): T[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new ImportError(`${path} must be a list`);
  return v.map((x: unknown, i) => {
    const p = `${path}[${i}]`;
    if (!isObj(x)) throw new ImportError(`${p} must be an object`);
    return item(x, p);
  });
}

function parseRecord<T extends { id: ID }>(
  v: unknown,
  name: string,
  parse: (key: string, o: Obj, path: string) => T,
): Record<ID, T> {
  if (v === undefined || v === null) return {};
  if (!isObj(v)) throw new ImportError(`${name} must be an object keyed by id`);
  const out: Record<ID, T> = {};
  for (const [key, item] of Object.entries(v)) {
    const path = `${name}.${key}`;
    if (!isObj(item)) throw new ImportError(`${path} must be an object`);
    const entity = parse(key, item, path);
    if (entity.id !== key)
      throw new ImportError(`${path}: its id "${entity.id}" doesn't match its key`);
    out[entity.id] = entity;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Entity parsers

const FREQS = ['day', 'workday', 'week', 'month', 'year'] as const;

function parseRecurrence(o: Obj, path: string): Recurrence {
  return compact<Recurrence>({
    freq: req(o, 'freq', oneOf(FREQS), path),
    interval: opt(o, 'interval', positiveInt, path) ?? 1,
    fromCompletion: opt(o, 'fromCompletion', bool, path) ?? false,
    byWeekday: opt(o, 'byWeekday', weekdays, path),
    byMonthDay: opt(
      o,
      'byMonthDay',
      intList('a list of days of month (1-31, -1 = last)', (n) => n !== 0 && n >= -31 && n <= 31),
      path,
    ),
    bySetPos: opt(
      o,
      'bySetPos',
      kind<number>(
        'a position (1-5 or -1..-5)',
        (v) => int(v) && v !== 0 && Math.abs(v as number) <= 5,
      ),
      path,
    ),
    byMonth: opt(
      o,
      'byMonth',
      intList('a list of months (1-12)', (n) => n >= 1 && n <= 12),
      path,
    ),
    time: opt(o, 'time', hhmm, path),
    start: opt(o, 'start', isoDate, path),
    until: opt(o, 'until', isoDate, path),
  });
}

function parseDueField(v: unknown, path: string): Due | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (!isObj(v)) throw new ImportError(`${path} must be an object or null`);
  const rec = v.recurrence;
  if (rec !== undefined && rec !== null && !isObj(rec)) {
    throw new ImportError(`${path}.recurrence must be an object`);
  }
  return compact<Due>({
    date: req(v, 'date', isoDate, path),
    time: opt(v, 'time', hhmm, path),
    recurrence: isObj(rec) ? parseRecurrence(rec, `${path}.recurrence`) : undefined,
    string: opt(v, 'string', str, path),
  });
}

function parseTask(key: string, o: Obj, path: string, now: ISOInstant): Task {
  const id = opt(o, 'id', str, path) ?? key;
  return createTask(
    {
      id,
      title: req(o, 'title', str, path),
      description: opt(o, 'description', str, path),
      // Missing or dangling projects are repaired to the Inbox later.
      projectId: opt(o, 'projectId', str, path) ?? '',
      sectionId: opt(o, 'sectionId', nullable(str), path),
      parentId: opt(o, 'parentId', nullable(str), path),
      order: opt(o, 'order', num, path),
      priority: opt(o, 'priority', oneOf<Priority>([1, 2, 3, 4]), path),
      labels: opt(o, 'labels', strings, path),
      due: parseDueField(o.due, `${path}.due`),
      deadline: opt(o, 'deadline', nullable(isoDate), path),
      durationMin: inRangeOrNull(opt(o, 'durationMin', nullable(num), path), 1, 24 * 60),
      reminders: parseList(o.reminders, `${path}.reminders`, (r, p): Reminder =>
        compact<Reminder>({
          id: opt(r, 'id', str, p) ?? newId(),
          minutesBefore: req(r, 'minutesBefore', num, p),
          firedFor: opt(r, 'firedFor', str, p),
        }),
      )?.filter((r) => r.minutesBefore >= 0 && r.minutesBefore <= MAX_REMINDER_MIN),
      comments: parseList(o.comments, `${path}.comments`, (c, p): Comment => ({
        id: opt(c, 'id', str, p) ?? newId(),
        text: req(c, 'text', str, p),
        createdAt: opt(c, 'createdAt', instant, p) ?? now,
      })),
      completed: opt(o, 'completed', bool, path),
      completedAt: opt(o, 'completedAt', nullable(instant), path),
      history: parseList(o.history, `${path}.history`, (h, p): CompletionRecord =>
        compact<CompletionRecord>({
          at: req(h, 'at', instant, p),
          dueDate: opt(h, 'dueDate', isoDate, p),
        }),
      ),
      collapsed: opt(o, 'collapsed', bool, path),
      autoSchedule: opt(o, 'autoSchedule', bool, path),
      sourceEventId: opt(o, 'sourceEventId', nullable(str), path),
      createdAt: opt(o, 'createdAt', instant, path),
      updatedAt: opt(o, 'updatedAt', instant, path),
    },
    now,
  );
}

function parseProject(key: string, o: Obj, path: string): Project {
  return createProject({
    id: opt(o, 'id', str, path) ?? key,
    name: req(o, 'name', str, path),
    color: opt(o, 'color', str, path),
    favorite: opt(o, 'favorite', bool, path),
    archived: opt(o, 'archived', bool, path),
    parentId: opt(o, 'parentId', nullable(str), path),
    order: opt(o, 'order', num, path),
    timeMapId: opt(o, 'timeMapId', str, path),
    isInbox: opt(o, 'isInbox', bool, path),
  });
}

function parseSection(key: string, o: Obj, path: string): Section {
  return createSection({
    id: opt(o, 'id', str, path) ?? key,
    projectId: req(o, 'projectId', str, path),
    name: req(o, 'name', str, path),
    order: opt(o, 'order', num, path),
  });
}

function parseLabel(key: string, o: Obj, path: string): Label {
  return createLabel({
    id: opt(o, 'id', str, path) ?? key,
    name: req(o, 'name', str, path),
    color: opt(o, 'color', str, path),
    favorite: opt(o, 'favorite', bool, path),
    timeMapId: opt(o, 'timeMapId', nullable(str), path),
  });
}

function parseFilter(key: string, o: Obj, path: string): SavedFilter {
  return createFilter({
    id: opt(o, 'id', str, path) ?? key,
    name: req(o, 'name', str, path),
    query: req(o, 'query', str, path),
    color: opt(o, 'color', str, path),
    favorite: opt(o, 'favorite', bool, path),
    order: opt(o, 'order', num, path),
  });
}

function parseBlock(key: string, o: Obj, path: string): Block {
  return compact<Block>({
    id: opt(o, 'id', str, path) ?? key,
    taskId: req(o, 'taskId', str, path),
    start: req(o, 'start', instant, path),
    end: req(o, 'end', instant, path),
    pinned: opt(o, 'pinned', bool, path) ?? false,
    locked: opt(o, 'locked', bool, path) ?? false,
    source:
      opt(o, 'source', oneOf<Block['source']>(['auto', 'manual', 'external']), path) ?? 'auto',
    missedCount: opt(o, 'missedCount', num, path),
    busy: opt(o, 'busy', bool, path),
    habitId: opt(o, 'habitId', str, path),
    habitDate: opt(o, 'habitDate', isoDate, path),
  });
}

function parseHabit(key: string, o: Obj, path: string): Habit {
  const durationMin = req(o, 'durationMin', num, path);
  if (durationMin < 5 || durationMin > 24 * 60)
    throw new ImportError(`${path}.durationMin must be between 5 and 1440`);
  return {
    id: opt(o, 'id', str, path) ?? key,
    title: req(o, 'title', str, path),
    days: req(o, 'days', weekdays, path),
    idealTime: req(o, 'idealTime', hhmm, path),
    windowStart: req(o, 'windowStart', hhmm, path),
    windowEnd: req(o, 'windowEnd', hhmm, path),
    durationMin,
    minDurationMin: Math.min(
      durationMin,
      Math.max(5, opt(o, 'minDurationMin', num, path) ?? durationMin),
    ),
    enabled: opt(o, 'enabled', bool, path) ?? true,
    skipped: opt(o, 'skipped', dates, path) ?? [],
    deleted: opt(o, 'deleted', dates, path) ?? [],
    timeMapId: opt(o, 'timeMapId', nullable(str), path) ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Settings

/** Overlays `val` on `def` key by key, keeping only keys of `def` and values of the same type. */
function mergeLike<T>(def: T, val: unknown): T {
  if (val === undefined || val === null) return def;
  if (Array.isArray(def)) return (Array.isArray(val) ? val : def) as T;
  if (isObj(def)) {
    if (!isObj(val)) return def;
    const out: Obj = {};
    for (const k of Object.keys(def)) out[k] = mergeLike(def[k], val[k]);
    return out as T;
  }
  return (typeof val === typeof def ? val : def) as T;
}

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function parseTimeMaps(v: unknown): TimeMap[] | null {
  if (!Array.isArray(v)) return null;
  const maps = v.filter(
    (m: unknown): m is TimeMap =>
      isObj(m) &&
      str.test(m.id) &&
      str.test(m.name) &&
      Array.isArray(m.windows) &&
      m.windows.every(
        (w: unknown): w is TimeWindow =>
          isObj(w) && weekdays.test(w.days) && hhmm.test(w.start) && hhmm.test(w.end),
      ),
  );
  return maps.length > 0 ? maps : null;
}

function parseSettings(v: unknown): Settings {
  const def = defaultSettings();
  const s = mergeLike(def, v);
  const raw = isObj(v) ? v : {};
  const rawScheduler = isObj(raw.scheduler) ? raw.scheduler : {};
  if (!oneOf(['light', 'dark', 'system']).test(s.theme)) s.theme = def.theme;
  s.daysOff = Array.isArray(raw.daysOff)
    ? raw.daysOff.filter((d: unknown): d is Weekday => weekday(d))
    : def.daysOff;
  if (!isTimeZone(s.scheduler.timeZone)) s.scheduler.timeZone = def.scheduler.timeZone;
  const lunch = rawScheduler.lunch;
  if (lunch === null) s.scheduler.lunch = null;
  else if (isObj(lunch) && hhmm.test(lunch.start) && hhmm.test(lunch.end)) {
    s.scheduler.lunch = { start: lunch.start, end: lunch.end };
  } else s.scheduler.lunch = def.scheduler.lunch;
  s.scheduler.timeMaps = parseTimeMaps(rawScheduler.timeMaps) ?? def.scheduler.timeMaps;
  for (const [key, [lo, hi]] of Object.entries(SCHEDULER_RANGES) as [
    keyof Settings['scheduler'],
    [number, number],
  ][]) {
    const v = s.scheduler[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi)
      (s.scheduler[key] as number) = def.scheduler[key] as number;
  }
  if (s.scheduler.chunkMaxMin < s.scheduler.chunkMinMin) {
    s.scheduler.chunkMinMin = def.scheduler.chunkMinMin;
    s.scheduler.chunkMaxMin = def.scheduler.chunkMaxMin;
  }
  for (const [key, [lo, hi]] of Object.entries(SYNC_RANGES) as [
    keyof Settings['sync'],
    [number, number],
  ][]) {
    const v = s.sync[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi)
      (s.sync[key] as number) = def.sync[key] as number;
  }
  if (!Number.isFinite(s.dailyGoal) || s.dailyGoal < 0 || s.dailyGoal > 1000)
    s.dailyGoal = def.dailyGoal;
  if (!Number.isFinite(s.weeklyGoal) || s.weeklyGoal < 0 || s.weeklyGoal > 10000)
    s.weeklyGoal = def.weeklyGoal;
  return s;
}

/** Allowed ranges for numeric settings; anything outside falls back to the default. */
const SCHEDULER_RANGES: Partial<Record<keyof Settings['scheduler'], [number, number]>> = {
  defaultDurationMin: [5, 1440],
  bufferMin: [0, 120],
  maxTaskMinutesPerDay: [15, 1440],
  chunkMinMin: [5, 480],
  chunkMaxMin: [15, 1440],
  chunkThresholdMin: [15, 1440],
  horizonDays: [1, 60],
  freeBusyFlipWorkHours: [0, 240],
};
const SYNC_RANGES: Partial<Record<keyof Settings['sync'], [number, number]>> = {
  pollMinutes: [1, 60],
  windowPastDays: [0, 30],
  windowFutureDays: [1, 60],
};
const MAX_REMINDER_MIN = 60 * 24 * 30;

function inRangeOrNull(
  v: number | null | undefined,
  lo: number,
  hi: number,
): number | null | undefined {
  if (v === null || v === undefined) return v;
  return v >= lo && v <= hi ? v : null;
}

// ---------------------------------------------------------------------------------------------
// JSON import

function unwrap(text: string): Obj {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new ImportError(`The file is not valid JSON (${(e as Error).message})`);
  }
  if (!isObj(data)) throw new ImportError('Not a 1-2Task backup: expected a JSON object');
  let raw: unknown;
  if ('workspace' in data) {
    if (data.app !== undefined && data.app !== APP) {
      throw new ImportError(`Not a 1-2Task backup (it was made by "${String(data.app)}")`);
    }
    if (typeof data.version === 'number' && data.version > FORMAT_VERSION) {
      throw new ImportError(
        `This backup was made by a newer version of 1-2Task (format ${data.version}); update the app first`,
      );
    }
    raw = data.workspace;
  } else if ('tasks' in data || 'projects' in data) {
    raw = data;
  } else {
    throw new ImportError('Not a 1-2Task backup: no workspace found in the file');
  }
  if (!isObj(raw)) throw new ImportError('The backup is damaged: workspace must be an object');
  if (raw.version !== undefined && raw.version !== 1) {
    throw new ImportError(`Unsupported workspace version ${JSON.stringify(raw.version)}`);
  }
  return raw;
}

/** Makes exactly one project the Inbox, creating one if needed. Returns its id. */
function ensureSingleInbox(projects: Record<ID, Project>): ID {
  const flagged = Object.values(projects).filter((p) => p.isInbox);
  let inbox: Project | undefined =
    flagged.find((p) => p.id === INBOX_ID) ??
    flagged.reduce<Project | undefined>(
      (best, p) => (!best || p.order < best.order ? p : best),
      undefined,
    );
  if (!inbox) {
    const existing = projects[INBOX_ID];
    inbox = existing
      ? { ...existing, isInbox: true }
      : createProject({ id: INBOX_ID, name: 'Inbox', isInbox: true, timeMapId: 'work', order: 0 });
  }
  for (const p of flagged) if (p.id !== inbox.id) projects[p.id] = { ...p, isInbox: false };
  projects[inbox.id] = inbox;
  return inbox.id;
}

/**
 * Cuts parent cycles in place (the record is owned by the caller): walking up from each entity,
 * the link that closes a loop is set to null, so exactly one link per cycle is removed.
 */
function breakCycles<T extends { id: ID; parentId: ID | null }>(items: Record<ID, T>): void {
  for (const id of Object.keys(items)) {
    const seen = new Set<ID>([id]);
    let current = items[id];
    while (current && current.parentId !== null) {
      if (seen.has(current.parentId)) {
        items[current.id] = { ...current, parentId: null };
        break;
      }
      seen.add(current.parentId);
      current = items[current.parentId];
    }
  }
}

export function importJSON(text: string, now: ISOInstant): Workspace {
  const raw = unwrap(text);

  const projects = parseRecord(raw.projects, 'projects', parseProject);
  for (const p of Object.values(projects)) {
    if (p.parentId !== null && !Object.hasOwn(projects, p.parentId))
      projects[p.id] = { ...p, parentId: null };
  }
  breakCycles(projects);
  const inboxId = ensureSingleInbox(projects);

  const sections: Record<ID, Section> = {};
  for (const s of Object.values(parseRecord(raw.sections, 'sections', parseSection))) {
    if (Object.hasOwn(projects, s.projectId)) sections[s.id] = s;
  }

  const parsedTasks = parseRecord(raw.tasks, 'tasks', (k, o, p) => parseTask(k, o, p, now));
  const tasks: Record<ID, Task> = {};
  for (const t of Object.values(parsedTasks)) {
    const projectId = Object.hasOwn(projects, t.projectId) ? t.projectId : inboxId;
    const section = t.sectionId === null ? undefined : sections[t.sectionId];
    const parentOk = t.parentId !== null && Object.hasOwn(parsedTasks, t.parentId);
    tasks[t.id] = {
      ...t,
      projectId,
      sectionId: section && section.projectId === projectId ? section.id : null,
      parentId: parentOk ? t.parentId : null,
    };
  }
  breakCycles(tasks);

  const habits = parseRecord(raw.habits, 'habits', parseHabit);
  const blocks: Record<ID, Block> = {};
  for (const b of Object.values(parseRecord(raw.blocks, 'blocks', parseBlock))) {
    // Habit instances carry `habitId` (their taskId is `habit:<habitId>`); others need a task.
    if (b.habitId !== undefined ? Object.hasOwn(habits, b.habitId) : Object.hasOwn(tasks, b.taskId))
      blocks[b.id] = b;
  }

  return {
    version: 1,
    tasks,
    projects,
    sections,
    labels: parseRecord(raw.labels, 'labels', parseLabel),
    filters: parseRecord(raw.filters, 'filters', parseFilter),
    blocks,
    habits,
    settings: parseSettings(raw.settings),
  };
}

// ---------------------------------------------------------------------------------------------
// Todoist CSV import

export interface TodoistImportOptions {
  workspace: Workspace;
  projectName: string;
  now: ISOInstant;
  parseDue: (text: string) => Due | null;
  idGen?: () => string;
}

export interface TodoistImportResult {
  workspace: Workspace;
  created: { tasks: number; sections: number; comments: number };
  warnings: string[];
}

/** Minutes in a "day" of duration (Todoist DURATION_UNIT=day). */
const MINUTES_PER_DAY = 480;
/** `@label` at the start or after whitespace (so e-mail addresses are left alone). */
const LABEL_TOKEN = /(^|\s+)@([^\s@]+)/g;

function extractLabels(content: string): { title: string; labels: string[] } {
  const labels: string[] = [];
  const title = content
    .replace(LABEL_TOKEN, (_match, _lead: string, name: string) => {
      labels.push(name);
      return '';
    })
    .trim();
  return { title: title === '' ? content : title, labels };
}

function nextOrder(items: { order: number }[]): number {
  return items.length === 0 ? 0 : Math.max(...items.map((i) => i.order)) + 1;
}

const isBlankRow = (row: string[]): boolean => row.every((c) => c.trim() === '');

/**
 * Imports Todoist's CSV template into the project named `projectName` (created if missing).
 * Rows: `section` starts a section, `task` adds a task (INDENT 2+ = subtask), `note` adds a
 * comment to the most recent task, `meta` is ignored; blank rows are skipped, other types warn.
 */
export function importTodoistCSV(csvText: string, opts: TodoistImportOptions): TodoistImportResult {
  const idGen = opts.idGen ?? newId;
  let rows: string[][];
  try {
    rows = parseCSV(csvText);
  } catch (e) {
    if (e instanceof CSVError) throw new ImportError(`Could not read the CSV: ${e.message}`);
    throw e;
  }
  const headerIndex = rows.findIndex((r) => !isBlankRow(r));
  const headerRow = rows[headerIndex];
  if (headerIndex < 0 || !headerRow) throw new ImportError('The CSV file is empty');
  const header = headerRow.map((h) => h.trim().toUpperCase());
  if (!header.includes('TYPE') || !header.includes('CONTENT')) {
    throw new ImportError('Not a Todoist CSV: the header row needs TYPE and CONTENT columns');
  }
  const cell = (row: string[], name: string, trim = true): string => {
    const i = header.indexOf(name);
    const v = i < 0 ? '' : (row[i] ?? '');
    return trim ? v.trim() : v;
  };

  const src = opts.workspace;
  const ws: Workspace = {
    ...src,
    tasks: { ...src.tasks },
    projects: { ...src.projects },
    sections: { ...src.sections },
    labels: { ...src.labels },
  };
  const warnings: string[] = [];
  const created = { tasks: 0, sections: 0, comments: 0 };

  const name = opts.projectName.trim() || 'Todoist import';
  let project = Object.values(ws.projects).find(
    (p) => !p.archived && p.name.toLowerCase() === name.toLowerCase(),
  );
  if (!project) {
    project = createProject(
      { name, timeMapId: 'work', order: nextOrder(Object.values(ws.projects)) },
      idGen,
    );
    ws.projects[project.id] = project;
  }
  const projectId = project.id;

  const labelNames = new Map<string, string>();
  for (const l of Object.values(ws.labels)) labelNames.set(l.name.toLowerCase(), l.name);
  const resolveLabel = (raw: string): string => {
    const known = labelNames.get(raw.toLowerCase());
    if (known !== undefined) return known;
    const label = createLabel({ name: raw }, idGen);
    ws.labels[label.id] = label;
    labelNames.set(raw.toLowerCase(), raw);
    return raw;
  };

  let taskOrder = nextOrder(Object.values(ws.tasks).filter((t) => t.projectId === projectId));
  let sectionOrder = nextOrder(Object.values(ws.sections).filter((s) => s.projectId === projectId));
  let sectionId: ID | null = null;
  /** parents[k] = id of the latest task at indent level k (1 = top level). */
  let parents: ID[] = [];
  let lastTaskId: ID | null = null;

  for (let r = headerIndex + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    if (isBlankRow(row)) continue;
    const at = `Row ${r + 1}`;
    const type = cell(row, 'TYPE').toLowerCase();
    const content = cell(row, 'CONTENT');

    if (type === 'meta') continue;

    if (type === 'section') {
      if (content === '') {
        warnings.push(`${at}: section without a name skipped`);
        continue;
      }
      const section = createSection({ name: content, projectId, order: sectionOrder++ }, idGen);
      ws.sections[section.id] = section;
      created.sections++;
      sectionId = section.id;
      parents = [];
      continue;
    }

    if (type === 'note') {
      const task = lastTaskId === null ? undefined : ws.tasks[lastTaskId];
      if (content === '') warnings.push(`${at}: empty note skipped`);
      else if (!task) warnings.push(`${at}: note with no task before it skipped`);
      else {
        const comment: Comment = { id: idGen(), text: content, createdAt: opts.now };
        ws.tasks[task.id] = { ...task, comments: [...task.comments, comment] };
        created.comments++;
      }
      continue;
    }

    if (type !== 'task') {
      warnings.push(`${at}: unknown TYPE "${cell(row, 'TYPE')}" skipped`);
      continue;
    }

    if (content === '') {
      warnings.push(`${at}: task with no content skipped`);
      continue;
    }
    const { title, labels: rawLabels } = extractLabels(content);
    const labels: string[] = [];
    for (const raw of rawLabels) {
      const resolved = resolveLabel(raw);
      if (!labels.some((l) => l.toLowerCase() === resolved.toLowerCase())) labels.push(resolved);
    }

    const indent = Math.max(1, Number.parseInt(cell(row, 'INDENT'), 10) || 1);
    let parentId: ID | null = null;
    let level = 1;
    for (let k = indent - 1; k >= 1; k--) {
      const candidate = parents[k];
      if (candidate !== undefined) {
        parentId = candidate;
        level = k + 1;
        break;
      }
    }
    if (indent > 1 && parentId === null) {
      warnings.push(`${at}: indent ${indent} with no parent task; imported as a top-level task`);
    }

    const priorityText = cell(row, 'PRIORITY');
    const csvPriority = Number(priorityText);
    let priority: Priority = 4;
    if ([1, 2, 3, 4].includes(csvPriority)) priority = csvPriority as Priority;
    else if (priorityText !== '') warnings.push(`${at}: priority "${priorityText}" ignored`);

    const dateText = cell(row, 'DATE');
    const due = dateText === '' ? null : opts.parseDue(dateText);
    if (dateText !== '' && due === null) {
      warnings.push(`${at}: could not understand date "${dateText}"; imported without a date`);
    }

    let durationMin: number | null = null;
    const durationText = cell(row, 'DURATION');
    if (durationText !== '') {
      const amount = Number(durationText);
      const unit = cell(row, 'DURATION_UNIT').toLowerCase();
      if (!Number.isFinite(amount) || amount <= 0) {
        warnings.push(`${at}: duration "${durationText}" ignored`);
      } else if (unit === '' || unit === 'minute' || unit === 'minutes') {
        durationMin = Math.round(amount);
      } else if (unit === 'day' || unit === 'days') {
        durationMin = Math.round(amount * MINUTES_PER_DAY);
      } else {
        warnings.push(`${at}: duration unit "${cell(row, 'DURATION_UNIT')}" ignored`);
      }
    }

    let deadline: string | null = null;
    const deadlineText = cell(row, 'DEADLINE');
    if (deadlineText !== '') {
      deadline = isValidDate(deadlineText)
        ? deadlineText
        : (opts.parseDue(deadlineText)?.date ?? null);
      if (deadline === null) warnings.push(`${at}: deadline "${deadlineText}" ignored`);
    }

    const task = createTask(
      {
        title,
        description: cell(row, 'DESCRIPTION', false),
        projectId,
        sectionId,
        parentId,
        order: taskOrder++,
        priority,
        labels,
        due,
        deadline,
        durationMin,
      },
      opts.now,
      idGen,
    );
    ws.tasks[task.id] = task;
    created.tasks++;
    lastTaskId = task.id;
    parents = parents.slice(0, level);
    parents[level] = task.id;
  }

  return { workspace: ws, created, warnings };
}
