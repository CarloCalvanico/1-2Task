import { describe, expect, it } from 'vitest';
import { createTask, defaultSettings } from './factory';
import type { ISODate, Settings, Task } from './models';
import { computeStats, countCompletions } from './stats';
import { addDays, parseHHMM, zonedToInstant } from './time';

const NY = 'America/New_York';
const CREATED = '2026-01-01T00:00:00.000Z';
// Wednesday 2026-11-25, 12:00 in New York. Its week runs Mon 2026-11-23 .. Sun 2026-11-29.
const NOW = '2026-11-25T17:00:00.000Z';
const TODAY = '2026-11-25';

/** The instant at which the New York wall clock shows `date` `hhmm`. */
function at(date: ISODate, hhmm = '12:00', timeZone = NY): string {
  return zonedToInstant(date, parseHHMM(hhmm), timeZone).toISOString();
}

function taskWith(id: string, instants: string[]): Task {
  return createTask(
    { id, title: id, projectId: 'inbox', history: instants.map((i) => ({ at: i })) },
    CREATED,
  );
}

/** One task whose history holds `n` completions at noon on each listed date. */
function doneOn(counts: Record<ISODate, number>): Task[] {
  const instants = Object.entries(counts).flatMap(([date, n]) =>
    Array.from({ length: n }, () => at(date)),
  );
  return [taskWith('t', instants)];
}

/** `n` completions on every date from `from` to `to`, inclusive. */
function range(from: ISODate, to: ISODate, n: number): Record<ISODate, number> {
  const out: Record<ISODate, number> = {};
  for (let d = from; d <= to; d = addDays(d, 1)) out[d] = n;
  return out;
}

function settings(over: Partial<Settings> = {}): Settings {
  return { ...defaultSettings(), dailyGoal: 2, weeklyGoal: 5, ...over };
}

describe('countCompletions', () => {
  it('counts every history record by its local date, across tasks', () => {
    const tasks = [
      taskWith('a', [at('2026-11-24'), at('2026-11-25', '08:00')]),
      taskWith('b', [at('2026-11-25', '23:59')]),
    ];
    const counts = countCompletions(tasks, NY);
    expect(counts.get('2026-11-24')).toBe(1);
    expect(counts.get('2026-11-25')).toBe(2);
    expect(counts.size).toBe(2);
  });

  it('uses the given time zone for the day boundary', () => {
    const tasks = [taskWith('a', ['2026-12-01T03:30:00.000Z'])];
    expect([...countCompletions(tasks, NY)]).toEqual([['2026-11-30', 1]]);
    expect([...countCompletions(tasks, 'UTC')]).toEqual([['2026-12-01', 1]]);
  });

  it('handles the fall-back day boundary in New York', () => {
    // 2026-11-01 00:30 EDT = 04:30Z; 2026-10-31 23:59 EDT = 03:59Z.
    const tasks = [taskWith('a', ['2026-11-01T04:30:00.000Z', '2026-11-01T03:59:00.000Z'])];
    const counts = countCompletions(tasks, NY);
    expect(counts.get('2026-11-01')).toBe(1);
    expect(counts.get('2026-10-31')).toBe(1);
  });

  it('returns an empty map without completions and skips unparseable instants', () => {
    expect(countCompletions([], NY).size).toBe(0);
    const tasks = [taskWith('a', ['not a date', at('2026-11-25')])];
    expect([...countCompletions(tasks, NY)]).toEqual([['2026-11-25', 1]]);
  });
});

describe('computeStats: counts and goals', () => {
  const tasks = doneOn({
    '2026-11-22': 4, // Sunday of the previous week
    '2026-11-23': 1,
    '2026-11-24': 2,
    '2026-11-25': 3,
  });

  it('counts today, this week (Mon..Sun) and the total', () => {
    const s = computeStats(tasks, settings(), NOW);
    expect(s.today).toBe(3);
    expect(s.thisWeek).toBe(6);
    expect(s.totalCompleted).toBe(10);
  });

  it('accepts a Date for now', () => {
    expect(computeStats(tasks, settings(), new Date(NOW)).today).toBe(3);
  });

  it('reports the goals and whether they are met', () => {
    const met = computeStats(tasks, settings({ dailyGoal: 3, weeklyGoal: 6 }), NOW);
    expect(met).toMatchObject({
      dailyGoal: 3,
      weeklyGoal: 6,
      dailyGoalMet: true,
      weeklyGoalMet: true,
    });
    const unmet = computeStats(tasks, settings({ dailyGoal: 4, weeklyGoal: 7 }), NOW);
    expect(unmet).toMatchObject({ dailyGoalMet: false, weeklyGoalMet: false });
  });

  it('lists the last 7 days oldest first, ending today, with zeros', () => {
    const s = computeStats(tasks, settings(), NOW);
    expect(s.last7Days).toEqual([
      { date: '2026-11-19', count: 0 },
      { date: '2026-11-20', count: 0 },
      { date: '2026-11-21', count: 0 },
      { date: '2026-11-22', count: 4 },
      { date: '2026-11-23', count: 1 },
      { date: '2026-11-24', count: 2 },
      { date: '2026-11-25', count: 3 },
    ]);
  });

  it('lists the last 4 Monday-start weeks oldest first, ending this week', () => {
    const more = [...tasks, ...doneOn({ '2026-11-02': 2, '2026-11-15': 1, '2026-10-26': 9 })];
    const s = computeStats(more, settings(), NOW);
    expect(s.last4Weeks).toEqual([
      { weekStart: '2026-11-02', count: 2 },
      { weekStart: '2026-11-09', count: 1 },
      { weekStart: '2026-11-16', count: 4 },
      { weekStart: '2026-11-23', count: 6 },
    ]);
  });

  it('starts the week on Monday when today is Sunday or Monday', () => {
    const sunday = computeStats(tasks, settings(), at('2026-11-29'));
    expect(sunday.thisWeek).toBe(6);
    expect(sunday.last4Weeks.at(-1)?.weekStart).toBe('2026-11-23');
    const upToMonday = doneOn({ '2026-11-22': 4, '2026-11-23': 1 });
    const monday = computeStats(upToMonday, settings(), at('2026-11-23'));
    expect(monday.today).toBe(1);
    expect(monday.thisWeek).toBe(1);
    expect(monday.last4Weeks.at(-1)?.weekStart).toBe('2026-11-23');
  });

  it('derives today from the settings time zone', () => {
    // 2026-11-26T03:30Z is still 2026-11-25 in New York but already the 26th in UTC.
    const late = '2026-11-26T03:30:00.000Z';
    expect(computeStats(tasks, settings(), late).today).toBe(3);
    const utc = settings({ scheduler: { ...defaultSettings().scheduler, timeZone: 'UTC' } });
    expect(computeStats(tasks, utc, late).today).toBe(0);
  });

  it('returns zeros without any completions', () => {
    const s = computeStats([], settings(), NOW);
    expect(s).toMatchObject({
      today: 0,
      thisWeek: 0,
      totalCompleted: 0,
      dailyGoalMet: false,
      weeklyGoalMet: false,
      currentDailyStreak: 0,
      longestDailyStreak: 0,
      currentWeeklyStreak: 0,
      longestWeeklyStreak: 0,
    });
    expect(s.last7Days.map((d) => d.count)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(s.last4Weeks.map((w) => w.count)).toEqual([0, 0, 0, 0]);
  });
});

describe('computeStats: daily streak', () => {
  it('includes today when today meets the goal', () => {
    const s = computeStats(doneOn(range('2026-11-21', TODAY, 2)), settings(), NOW);
    expect(s.currentDailyStreak).toBe(5);
    expect(s.longestDailyStreak).toBe(5);
  });

  it('counts back from yesterday while today is still in progress', () => {
    const tasks = doneOn({ ...range('2026-11-22', '2026-11-24', 2), [TODAY]: 1 });
    const s = computeStats(tasks, settings(), NOW);
    expect(s.currentDailyStreak).toBe(3);
    expect(s.longestDailyStreak).toBe(3);
  });

  it('is zero when neither today nor yesterday meets the goal', () => {
    const tasks = doneOn({ ...range('2026-11-20', '2026-11-23', 3), '2026-11-24': 1 });
    const s = computeStats(tasks, settings(), NOW);
    expect(s.currentDailyStreak).toBe(0);
    expect(s.longestDailyStreak).toBe(4);
  });

  it('breaks on an unmet day and keeps the longest run separately', () => {
    const tasks = doneOn({
      ...range('2026-11-10', '2026-11-15', 2), // 6 days
      '2026-11-16': 1, // breaks
      ...range('2026-11-24', TODAY, 5), // 2 days
    });
    const s = computeStats(tasks, settings(), NOW);
    expect(s.currentDailyStreak).toBe(2);
    expect(s.longestDailyStreak).toBe(6);
  });

  it('skips days off: they neither break nor extend the streak', () => {
    // Fri 20 met, weekend empty, Mon 23 .. Wed 25 met.
    const tasks = doneOn({ '2026-11-20': 2, ...range('2026-11-23', TODAY, 2) });
    const weekendOff = settings({ daysOff: [0, 6] });
    expect(computeStats(tasks, weekendOff, NOW).currentDailyStreak).toBe(4);
    expect(computeStats(tasks, settings(), NOW).currentDailyStreak).toBe(3);
    // Completions on a day off do not extend it either.
    const withSaturday = doneOn({
      '2026-11-20': 2,
      '2026-11-21': 9,
      ...range('2026-11-23', TODAY, 2),
    });
    expect(computeStats(withSaturday, weekendOff, NOW).currentDailyStreak).toBe(4);
  });

  it('skips vacation days', () => {
    const tasks = doneOn({
      ...range('2026-11-18', '2026-11-19', 2),
      ...range('2026-11-24', TODAY, 2),
    });
    const vacation = ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23'];
    expect(computeStats(tasks, settings(), NOW, vacation).currentDailyStreak).toBe(4);
    expect(computeStats(tasks, settings(), NOW).currentDailyStreak).toBe(2);
  });

  it('in vacation mode treats today as skipped and relies on vacationDays for the past days', () => {
    const tasks = doneOn({ '2026-11-21': 2, '2026-11-22': 2, [TODAY]: 3 });
    const vacationMode = settings({ vacationMode: true });
    const s = computeStats(tasks, vacationMode, NOW, ['2026-11-23', '2026-11-24']);
    expect(s.currentDailyStreak).toBe(2); // today is skipped, so its 3 completions do not count
    expect(s.dailyGoalMet).toBe(true); // the goal flag still reflects today's count
    // Without the vacation days, the empty 23rd and 24th break the streak.
    expect(computeStats(tasks, vacationMode, NOW).currentDailyStreak).toBe(0);
  });

  it('counts completions by the local day of the settings zone', () => {
    // Two completions at 2026-11-25T03:30Z = 2026-11-24 22:30 in New York (yesterday there).
    const tasks = [taskWith('a', ['2026-11-25T03:30:00.000Z', '2026-11-25T03:30:00.000Z'])];
    const ny = computeStats(tasks, settings(), NOW);
    expect(ny.today).toBe(0);
    expect(ny.currentDailyStreak).toBe(1);
    const utc = settings({ scheduler: { ...defaultSettings().scheduler, timeZone: 'UTC' } });
    const u = computeStats(tasks, utc, NOW);
    expect(u.today).toBe(2);
    expect(u.currentDailyStreak).toBe(1);
  });

  it('treats a goal below 1 as disabled', () => {
    const tasks = doneOn(range('2026-11-20', TODAY, 3));
    const s = computeStats(tasks, settings({ dailyGoal: 0, weeklyGoal: 0 }), NOW);
    expect(s).toMatchObject({
      dailyGoalMet: false,
      weeklyGoalMet: false,
      currentDailyStreak: 0,
      longestDailyStreak: 0,
      currentWeeklyStreak: 0,
      longestWeeklyStreak: 0,
    });
  });

  it('ignores completions dated after today for streaks but still totals them', () => {
    const tasks = doneOn({ '2026-11-24': 2, '2026-11-27': 2 });
    const s = computeStats(tasks, settings(), NOW);
    expect(s.currentDailyStreak).toBe(1);
    expect(s.longestDailyStreak).toBe(1);
    expect(s.totalCompleted).toBe(4);
  });

  it('terminates when every weekday is a day off', () => {
    const s = computeStats(
      doneOn(range('2026-11-20', TODAY, 3)),
      settings({ daysOff: [0, 1, 2, 3, 4, 5, 6] }),
      NOW,
    );
    expect(s.currentDailyStreak).toBe(0);
    expect(s.longestDailyStreak).toBe(0);
  });
});

describe('computeStats: weekly streak', () => {
  it('counts the current week only once it meets the goal', () => {
    const inProgress = doneOn({ '2026-11-02': 5, '2026-11-10': 6, '2026-11-20': 5, [TODAY]: 2 });
    const a = computeStats(inProgress, settings(), NOW);
    expect(a.currentWeeklyStreak).toBe(3);
    expect(a.longestWeeklyStreak).toBe(3);
    const met = doneOn({ '2026-11-20': 5, [TODAY]: 5 });
    expect(computeStats(met, settings(), NOW).currentWeeklyStreak).toBe(2);
  });

  it('breaks on an unmet past week and tracks the longest run', () => {
    const tasks = doneOn({
      '2026-10-05': 5,
      '2026-10-12': 5,
      '2026-10-19': 5,
      '2026-10-26': 5,
      // week of 2026-11-02 empty
      '2026-11-09': 5,
      '2026-11-16': 5,
    });
    const s = computeStats(tasks, settings(), NOW);
    expect(s.currentWeeklyStreak).toBe(2);
    expect(s.longestWeeklyStreak).toBe(4);
  });

  it('is zero when last week missed and this week is still in progress', () => {
    const tasks = doneOn({ '2026-11-09': 5, '2026-11-16': 4, [TODAY]: 1 });
    const s = computeStats(tasks, settings(), NOW);
    expect(s.currentWeeklyStreak).toBe(0);
    expect(s.longestWeeklyStreak).toBe(1);
  });

  it('skips a week in which every day is a vacation day or a day off', () => {
    const tasks = doneOn({ '2026-11-02': 5, '2026-11-16': 5 });
    const wholeWeek = Object.keys(range('2026-11-09', '2026-11-15', 0));
    expect(computeStats(tasks, settings(), NOW, wholeWeek).currentWeeklyStreak).toBe(2);
    const weekdays = Object.keys(range('2026-11-09', '2026-11-13', 0));
    const weekendOff = settings({ daysOff: [0, 6] });
    expect(computeStats(tasks, weekendOff, NOW, weekdays).currentWeeklyStreak).toBe(2);
    // A partly protected week that misses the goal still breaks the streak.
    expect(computeStats(tasks, settings(), NOW, weekdays).currentWeeklyStreak).toBe(1);
  });
});
