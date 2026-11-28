/**
 * Productivity stats in the spirit of Todoist Karma: completions per day and week, daily and
 * weekly goals, and streaks.
 *
 * Every completed occurrence is one `CompletionRecord` in a task's `history`; it counts for the
 * local calendar date of its `at` instant in the settings time zone. Weeks run Monday..Sunday.
 *
 * Streak rules:
 * - A day extends the daily streak when its count reaches `dailyGoal`; a week extends the weekly
 *   streak when its count reaches `weeklyGoal`. A goal below 1 disables its streak.
 * - Skipped days (weekdays in `settings.daysOff`, dates in `vacationDays`, and today while
 *   `settings.vacationMode` is on) neither break nor extend the daily streak. A week is skipped
 *   when all seven of its days are skipped.
 * - Today (and the current week) is in progress: meeting the goal extends the current streak,
 *   missing it does not break it.
 */
import type { ISODate, Settings, Task } from './models';
import { addDays, instantToZoned, todayIn, weekdayOf } from './time';

export interface DayCount {
  date: ISODate;
  count: number;
}

export interface WeekCount {
  weekStart: ISODate;
  count: number;
}

export interface Stats {
  today: number;
  /** Completions in the Monday..Sunday week containing today. */
  thisWeek: number;
  dailyGoal: number;
  weeklyGoal: number;
  dailyGoalMet: boolean;
  weeklyGoalMet: boolean;
  /** Oldest first, ending today. */
  last7Days: DayCount[];
  /** Oldest first, ending this week. */
  last4Weeks: WeekCount[];
  /** Consecutive days meeting `dailyGoal`. */
  currentDailyStreak: number;
  longestDailyStreak: number;
  /** Consecutive weeks meeting `weeklyGoal`. */
  currentWeeklyStreak: number;
  longestWeeklyStreak: number;
  totalCompleted: number;
}

/** Completions per local date of their `at` instant. Unparseable instants are ignored. */
export function countCompletions(tasks: Task[], timeZone: string): Map<ISODate, number> {
  const counts = new Map<ISODate, number>();
  for (const task of tasks) {
    for (const record of task.history) {
      if (Number.isNaN(new Date(record.at).getTime())) continue;
      const date = instantToZoned(record.at, timeZone).date;
      counts.set(date, (counts.get(date) ?? 0) + 1);
    }
  }
  return counts;
}

/** Monday of the week containing `date`. */
function weekStartOf(date: ISODate): ISODate {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

interface StreakUnit {
  met: boolean;
  skipped: boolean;
}

/**
 * Current and longest run over `units` (oldest first). The last unit is the one in progress: it
 * extends the run when met but never resets it.
 */
function streaks(units: StreakUnit[]): { current: number; longest: number } {
  let run = 0;
  let longest = 0;
  units.forEach((unit, i) => {
    if (unit.skipped) return;
    if (unit.met) {
      run += 1;
      longest = Math.max(longest, run);
    } else if (i < units.length - 1) {
      run = 0;
    }
  });
  return { current: run, longest };
}

export function computeStats(
  tasks: Task[],
  settings: Settings,
  now: Date | string,
  vacationDays: ISODate[] = [],
): Stats {
  const counts = countCompletions(tasks, settings.scheduler.timeZone);
  const today = todayIn(settings.scheduler.timeZone, now);
  const thisWeekStart = weekStartOf(today);
  const countOn = (date: ISODate): number => counts.get(date) ?? 0;
  const countWeek = (start: ISODate): number => {
    let sum = 0;
    for (let i = 0; i < 7; i++) sum += countOn(addDays(start, i));
    return sum;
  };

  const { dailyGoal, weeklyGoal } = settings;
  const todayCount = countOn(today);
  const thisWeek = countWeek(thisWeekStart);

  const last7Days: DayCount[] = [];
  for (let i = 6; i >= 0; i--) {
    const date = addDays(today, -i);
    last7Days.push({ date, count: countOn(date) });
  }
  const last4Weeks: WeekCount[] = [];
  for (let i = 3; i >= 0; i--) {
    const weekStart = addDays(thisWeekStart, -7 * i);
    last4Weeks.push({ weekStart, count: countWeek(weekStart) });
  }

  let totalCompleted = 0;
  for (const n of counts.values()) totalCompleted += n;

  const daysOff = new Set(settings.daysOff);
  const vacation = new Set(vacationDays);
  const isSkipped = (date: ISODate): boolean =>
    daysOff.has(weekdayOf(date)) || vacation.has(date) || (settings.vacationMode && date === today);

  // Streaks only look at the past: from the earliest completion up to today.
  let earliest: ISODate | null = null;
  for (const date of counts.keys()) {
    if (date <= today && (earliest === null || date < earliest)) earliest = date;
  }

  let daily = { current: 0, longest: 0 };
  let weekly = { current: 0, longest: 0 };
  if (earliest !== null && dailyGoal >= 1) {
    const days: StreakUnit[] = [];
    for (let d = earliest; d <= today; d = addDays(d, 1)) {
      days.push({ met: countOn(d) >= dailyGoal, skipped: isSkipped(d) });
    }
    daily = streaks(days);
  }
  if (earliest !== null && weeklyGoal >= 1) {
    const weeks: StreakUnit[] = [];
    for (let w = weekStartOf(earliest); w <= thisWeekStart; w = addDays(w, 7)) {
      let allSkipped = true;
      for (let i = 0; i < 7 && allSkipped; i++) allSkipped = isSkipped(addDays(w, i));
      weeks.push({ met: countWeek(w) >= weeklyGoal, skipped: allSkipped });
    }
    weekly = streaks(weeks);
  }

  return {
    today: todayCount,
    thisWeek,
    dailyGoal,
    weeklyGoal,
    dailyGoalMet: dailyGoal >= 1 && todayCount >= dailyGoal,
    weeklyGoalMet: weeklyGoal >= 1 && thisWeek >= weeklyGoal,
    last7Days,
    last4Weeks,
    currentDailyStreak: daily.current,
    longestDailyStreak: daily.longest,
    currentWeeklyStreak: weekly.current,
    longestWeeklyStreak: weekly.longest,
    totalCompleted,
  };
}
