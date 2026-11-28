/**
 * Core domain types for 1-2Task. Pure data, no behaviour.
 *
 * Conventions:
 * - `ISODate` is a calendar date `YYYY-MM-DD` in the settings time zone.
 * - `HHMM` is a wall-clock time `HH:mm` (24h) in the settings time zone.
 * - `ISOInstant` is an absolute UTC instant `YYYY-MM-DDTHH:mm:ss.sssZ`.
 * - Priority 1 is the highest (Todoist `p1`), 4 is the default (`p4`).
 */

export type ID = string;
export type ISODate = string;
export type HHMM = string;
export type ISOInstant = string;
export type Priority = 1 | 2 | 3 | 4;
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday

/** A structured recurrence rule, produced by the date parser and consumed by the recurrence engine. */
export interface Recurrence {
  /**
   * Base unit. `workday` = Monday–Friday days.
   * `week` with `byWeekday` = specific weekdays; `month` with `byMonthDay` or `bySetPos`+`byWeekday`.
   */
  freq: 'day' | 'workday' | 'week' | 'month' | 'year';
  /** Every N units (>= 1). "every other" = 2. */
  interval: number;
  /** `every!` / `after`: next occurrence counts from the completion date, not the due date. */
  fromCompletion: boolean;
  /** Weekdays for weekly rules ("every mon, fri"), or the weekday for an ordinal monthly rule. */
  byWeekday?: Weekday[];
  /** Days of month (1..31, -1 = last day) for monthly/yearly rules ("every 15th"). */
  byMonthDay?: number[];
  /** Ordinal position for monthly rules: 1 = first, 2 = second, ..., -1 = last ("every last workday"). */
  bySetPos?: number;
  /** Months 1..12 for yearly rules ("every 1st wed jan", "every jan 3"). */
  byMonth?: number[];
  /** Wall-clock time attached to each occurrence ("every last workday 3pm"). */
  time?: HHMM;
  /** First allowed occurrence date ("starting X"). */
  start?: ISODate;
  /** Last allowed occurrence date, inclusive ("until X", "ending X", "for 3 weeks"). */
  until?: ISODate;
}

export interface Due {
  /** Date to work on the task. */
  date: ISODate;
  /** Optional time; a due time means a fixed, pinned calendar block. */
  time?: HHMM;
  /** Present for recurring tasks. */
  recurrence?: Recurrence;
  /** The human phrase the due came from, for display ("every other fri"). */
  string?: string;
}

export interface Reminder {
  id: ID;
  /** Minutes before the due date/time ("!30m"). */
  minutesBefore: number;
  /** Set once the reminder has fired for the current occurrence. */
  firedFor?: string;
}

export interface Comment {
  id: ID;
  /** Light markdown. */
  text: string;
  createdAt: ISOInstant;
}

export interface CompletionRecord {
  /** When the user completed it. */
  at: ISOInstant;
  /** The due date that occurrence had, if any. */
  dueDate?: ISODate;
}

export interface Task {
  id: ID;
  title: string;
  /** Notes, light markdown. */
  description: string;
  projectId: ID;
  sectionId: ID | null;
  parentId: ID | null;
  /** Sort order within its parent/section. */
  order: number;
  priority: Priority;
  /** Label names (case preserved; matching is case-insensitive). */
  labels: string[];
  due: Due | null;
  /** Hard cutoff date (separate from the due date). */
  deadline: ISODate | null;
  /** Estimated duration in minutes. */
  durationMin: number | null;
  reminders: Reminder[];
  comments: Comment[];
  completed: boolean;
  completedAt: ISOInstant | null;
  /** Completion history; recurring tasks keep one record per completed occurrence. */
  history: CompletionRecord[];
  collapsed: boolean;
  /** Whether the scheduler may place blocks for this task. Turned off when the user deletes a block in the calendar. */
  autoSchedule: boolean;
  /** Set when the task was imported from a `todo:` / `task:` calendar event. */
  sourceEventId: string | null;
  createdAt: ISOInstant;
  updatedAt: ISOInstant;
}

export type TimeMapId = string;

/** A weekly window: on `days`, from `start` to `end` (wall clock, end exclusive). */
export interface TimeWindow {
  days: Weekday[];
  start: HHMM;
  end: HHMM;
}

export interface TimeMap {
  id: TimeMapId;
  name: string;
  windows: TimeWindow[];
}

export interface Project {
  id: ID;
  name: string;
  color: string;
  favorite: boolean;
  archived: boolean;
  parentId: ID | null;
  order: number;
  timeMapId: TimeMapId;
  /** Exactly one project is the Inbox. */
  isInbox: boolean;
}

export interface Section {
  id: ID;
  projectId: ID;
  name: string;
  order: number;
}

export interface Label {
  id: ID;
  name: string;
  color: string;
  favorite: boolean;
  /** Optional time map override for tasks carrying this label. */
  timeMapId: TimeMapId | null;
}

export interface SavedFilter {
  id: ID;
  name: string;
  query: string;
  color: string;
  favorite: boolean;
  order: number;
}

/** A calendar block placed for a task (one block = one calendar event). */
export interface Block {
  id: ID;
  taskId: ID;
  start: ISOInstant;
  end: ISOInstant;
  /** Pinned: from a due time or an imported event. Never moved by the scheduler. */
  pinned: boolean;
  /** Locked: the user moved/resized it (in the app or in the calendar). Never moved by the scheduler. */
  locked: boolean;
  /** Who created it. `external` = the task's imported source event (never written to the calendar). */
  source: 'auto' | 'manual' | 'external';
  /** Times a block for this task passed without the task being completed. */
  missedCount?: number;
  /** Availability to write: FREE under free→busy defence until it flips. */
  busy?: boolean;
  /** Set for a flexible-habit instance (then `taskId` is `habit:<habitId>`). */
  habitId?: ID;
  /** The date of the habit instance. */
  habitDate?: ISODate;
  /** Set when the occurrence this block was for got completed (recurring tasks): kept as ✓ history. */
  doneAt?: ISOInstant;
}

/** A flexible habit: a recurring routine the scheduler places near its ideal time. */
export interface Habit {
  id: ID;
  title: string;
  days: Weekday[];
  idealTime: HHMM;
  windowStart: HHMM;
  windowEnd: HHMM;
  durationMin: number;
  minDurationMin: number;
  enabled: boolean;
  /** Dates the user skipped: the instance stays where it was and is not re-placed. */
  skipped: ISODate[];
  /** Dates the user deleted the instance: it is placed again. */
  deleted: ISODate[];
  timeMapId: TimeMapId | null;
}

export type Theme = 'light' | 'dark' | 'system';

export interface SchedulerSettings {
  timeZone: string;
  timeMaps: TimeMap[];
  defaultDurationMin: number;
  bufferMin: number;
  lunch: { start: HHMM; end: HHMM } | null;
  maxTaskMinutesPerDay: number;
  chunkMinMin: number;
  chunkMaxMin: number;
  /** Tasks longer than this are split into chunks. */
  chunkThresholdMin: number;
  /** How many days ahead the scheduler plans. */
  horizonDays: number;
  previewFirst: boolean;
  freeBusyDefence: boolean;
  /** Work hours before the deadline when a FREE block flips to BUSY. */
  freeBusyFlipWorkHours: number;
  habitsEnabled: boolean;
  customTimeMapsEnabled: boolean;
}

export interface SyncSettings {
  enabled: boolean;
  pollMinutes: number;
  windowPastDays: number;
  windowFutureDays: number;
  /** Google Calendar colorId for app blocks. */
  colorId: string;
  /** Whether to read Outlook busy time (artifact only). */
  outlookEnabled: boolean;
  /** Import `todo:` / `task:` events as tasks. */
  importTodoEvents: boolean;
}

export interface Settings {
  scheduler: SchedulerSettings;
  sync: SyncSettings;
  theme: Theme;
  dailyGoal: number;
  weeklyGoal: number;
  vacationMode: boolean;
  /** Weekdays that are days off: skipped by streaks (they neither break nor extend one). */
  daysOff: Weekday[];
}

/** The whole persisted workspace. */
export interface Workspace {
  version: 1;
  tasks: Record<ID, Task>;
  projects: Record<ID, Project>;
  sections: Record<ID, Section>;
  labels: Record<ID, Label>;
  filters: Record<ID, SavedFilter>;
  blocks: Record<ID, Block>;
  habits: Record<ID, Habit>;
  settings: Settings;
}
