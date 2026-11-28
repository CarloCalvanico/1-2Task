/**
 * Reminders while the page is open (spec §2.1).
 *
 * A reminder fires `minutesBefore` real minutes before the task's due instant: the due date and
 * time in the settings zone, or 09:00 local for a due date without a time. Minutes are elapsed
 * time, so a reminder across a DST change still fires exactly that long before the due instant.
 *
 * Each firing is recorded per occurrence (`firedFor = occurrenceKey(due)`), so a recurring task
 * re-arms its reminders once it moves to its next occurrence, and so does a rescheduled task.
 */
import type { Due, ISOInstant, Reminder, Task } from './models';
import { addMinutes, parseHHMM, zonedToInstant } from './time';

/** The usual reminder offset suggested in the UI. Documentation only; never applied automatically. */
export const DEFAULT_REMINDER_MINUTES = 30;

/** Local time used for reminders on a due date without a time. */
const ALL_DAY_REMINDER_TIME = '09:00';
const DEFAULT_LOOKBACK_MIN = 10;

export interface DueReminder {
  taskId: string;
  reminderId: string;
  title: string;
  fireAt: ISOInstant;
  occurrenceKey: string;
}

/** Identifies one occurrence of a due date (`YYYY-MM-DDTHH:mm`, or `YYYY-MM-DDT` without a time). */
export function occurrenceKey(due: Due): string {
  return `${due.date}T${due.time ?? ''}`;
}

/** When `reminder` fires for the task's current occurrence, or null when the task has no due date. */
export function reminderFireTime(task: Task, reminder: Reminder, timeZone: string): Date | null {
  return task.due ? fireTimeFor(task.due, reminder, timeZone) : null;
}

function fireTimeFor(due: Due, reminder: Reminder, timeZone: string): Date {
  const minutes = parseHHMM(due.time ?? ALL_DAY_REMINDER_TIME);
  return addMinutes(zonedToInstant(due.date, minutes, timeZone), -reminder.minutesBefore);
}

interface Armed {
  task: Task;
  reminder: Reminder;
  key: string;
  fireAt: Date;
}

/** Reminders of open tasks that have not fired for the current occurrence yet. */
function armedReminders(tasks: Task[], timeZone: string): Armed[] {
  const out: Armed[] = [];
  for (const task of tasks) {
    if (task.completed || !task.due) continue;
    const key = occurrenceKey(task.due);
    for (const reminder of task.reminders) {
      if (reminder.firedFor === key) continue;
      out.push({ task, reminder, key, fireAt: fireTimeFor(task.due, reminder, timeZone) });
    }
  }
  return out;
}

/**
 * Reminders whose fire time falls in `(now - lookbackMin, now]`, oldest first. The lookback lets a
 * timer that ran late (a throttled background tab) still deliver recent reminders without
 * replaying old ones.
 */
export function dueReminders(
  tasks: Task[],
  now: Date | string,
  timeZone: string,
  lookbackMin = DEFAULT_LOOKBACK_MIN,
): DueReminder[] {
  const nowMs = new Date(now).getTime();
  const fromMs = nowMs - lookbackMin * 60_000;
  return armedReminders(tasks, timeZone)
    .filter(({ fireAt }) => fireAt.getTime() > fromMs && fireAt.getTime() <= nowMs)
    .sort(
      (a, b) =>
        a.fireAt.getTime() - b.fireAt.getTime() ||
        a.task.id.localeCompare(b.task.id) ||
        a.reminder.id.localeCompare(b.reminder.id),
    )
    .map(({ task, reminder, key, fireAt }) => ({
      taskId: task.id,
      reminderId: reminder.id,
      title: task.title,
      fireAt: fireAt.toISOString(),
      occurrenceKey: key,
    }));
}

/** The earliest fire time strictly after `now`, for scheduling the next timer; null if none. */
export function nextReminderAt(tasks: Task[], now: Date | string, timeZone: string): Date | null {
  const nowMs = new Date(now).getTime();
  let next: Date | null = null;
  for (const { fireAt } of armedReminders(tasks, timeZone)) {
    if (fireAt.getTime() > nowMs && (next === null || fireAt < next)) next = fireAt;
  }
  return next;
}

/**
 * Marks `reminderId` as fired for the task's current occurrence. Returns the same task when the
 * task has no due date or no such reminder. Leaves `updatedAt` alone: firing is not a user edit.
 */
export function markFired(task: Task, reminderId: string): Task {
  if (!task.due || !task.reminders.some((r) => r.id === reminderId)) return task;
  const key = occurrenceKey(task.due);
  return {
    ...task,
    reminders: task.reminders.map((r) => (r.id === reminderId ? { ...r, firedFor: key } : r)),
  };
}
