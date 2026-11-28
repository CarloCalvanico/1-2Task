import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Recurrence, Task, Weekday } from './models';
import { createTask } from './factory';
import { addDays, compareDates } from './time';
import {
  completeTask,
  describeRecurrence,
  firstOccurrence,
  matches,
  nextOccurrence,
} from './recurrence';

// 2026-11-28 is a Saturday. Fridays: Dec 4, 11, 18, 25. Last workdays: Nov 30 (Mon),
// Dec 31 (Thu), Jan 29 2027 (Fri). First Wednesdays of January: 2027-01-06, 2028-01-05.
const TODAY = '2026-11-28';
const NY = 'America/New_York';
const NOW = '2026-11-28T15:00:00.000Z';

function rule(r: Partial<Recurrence> & Pick<Recurrence, 'freq'>): Recurrence {
  return { interval: 1, fromCompletion: false, ...r };
}

const WORKDAYS: Weekday[] = [1, 2, 3, 4, 5];

describe('every day', () => {
  const r = rule({ freq: 'day' });
  it('starts today and advances one day', () => {
    expect(firstOccurrence(r, TODAY)).toBe(TODAY);
    expect(nextOccurrence(r, TODAY, TODAY)).toBe('2026-11-29');
  });
  it('every 3 days keeps the cadence from the due date', () => {
    const r3 = rule({ freq: 'day', interval: 3 });
    expect(nextOccurrence(r3, '2026-11-28', '2026-11-28')).toBe('2026-12-01');
    expect(matches(r3, '2026-12-04', '2026-11-28')).toBe(true);
    expect(matches(r3, '2026-12-03', '2026-11-28')).toBe(false);
  });
});

describe('every weekday (workday, interval 1)', () => {
  const r = rule({ freq: 'workday' });
  it('skips the weekend', () => {
    expect(firstOccurrence(r, TODAY)).toBe('2026-11-30');
    expect(nextOccurrence(r, '2026-12-04', '2026-12-04')).toBe('2026-12-07');
    expect(nextOccurrence(r, '2026-11-30', '2026-11-30')).toBe('2026-12-01');
  });
  it('never matches a weekend day', () => {
    expect(matches(r, '2026-12-05', '2026-11-30')).toBe(false);
  });
});

describe('every 3 workday', () => {
  const r = rule({ freq: 'workday', interval: 3 });
  it('counts workdays, not days', () => {
    expect(firstOccurrence(r, TODAY)).toBe('2026-11-30');
    expect(nextOccurrence(r, '2026-11-30', '2026-11-30')).toBe('2026-12-03');
    // Thu Dec 3 -> Fri 4 (1), Mon 7 (2), Tue 8 (3)
    expect(nextOccurrence(r, '2026-12-03', '2026-12-03')).toBe('2026-12-08');
  });
  it('counts from a weekend anchor as if adding workdays', () => {
    // Saturday anchor: Mon (1), Tue (2), Wed (3)
    expect(matches(r, '2026-12-02', TODAY)).toBe(true);
    expect(matches(r, '2026-11-30', TODAY)).toBe(false);
  });
  it('every! 3 workdays adds three workdays to the completion date', () => {
    const rc = rule({ freq: 'workday', interval: 3, fromCompletion: true });
    expect(nextOccurrence(rc, '2026-11-20', TODAY)).toBe('2026-12-02');
  });
});

describe('weekly rules', () => {
  it('every other fri starts on the 2nd Friday out, then every two weeks', () => {
    const r = rule({ freq: 'week', interval: 2, byWeekday: [5] });
    expect(firstOccurrence(r, TODAY)).toBe('2026-12-11');
    expect(nextOccurrence(r, '2026-12-11', '2026-12-11')).toBe('2026-12-25');
    expect(matches(r, '2026-12-18', '2026-12-11')).toBe(false);
    expect(matches(r, '2026-12-25', '2026-12-11')).toBe(true);
  });
  it('every other fri created on a Friday counts that Friday as the first one out', () => {
    const r = rule({ freq: 'week', interval: 2, byWeekday: [5] });
    expect(firstOccurrence(r, '2026-12-04')).toBe('2026-12-11');
  });
  it('every other fri with an explicit future start begins on the start week', () => {
    const r = rule({ freq: 'week', interval: 2, byWeekday: [5], start: '2026-12-18' });
    expect(firstOccurrence(r, TODAY)).toBe('2026-12-18');
  });
  it('every mon, fri picks every listed weekday', () => {
    const r = rule({ freq: 'week', byWeekday: [1, 5] });
    expect(firstOccurrence(r, TODAY)).toBe('2026-11-30');
    expect(nextOccurrence(r, '2026-11-30', '2026-11-30')).toBe('2026-12-04');
    expect(nextOccurrence(r, '2026-12-04', '2026-12-04')).toBe('2026-12-07');
  });
  it('every other week on mon, fri only uses active weeks (weeks start Monday)', () => {
    const r = rule({ freq: 'week', interval: 2, byWeekday: [1, 5] });
    // anchor Fri Dec 4 (week of Mon Nov 30); next active week starts Mon Dec 14
    expect(nextOccurrence(r, '2026-12-04', '2026-12-04')).toBe('2026-12-14');
    expect(matches(r, '2026-11-30', '2026-11-30')).toBe(true);
    expect(matches(r, '2026-12-04', '2026-11-30')).toBe(true);
  });
  it('every 2 weeks without weekdays uses the anchor weekday', () => {
    const r = rule({ freq: 'week', interval: 2 });
    expect(firstOccurrence(r, TODAY)).toBe(TODAY);
    expect(nextOccurrence(r, TODAY, TODAY)).toBe('2026-12-12');
    expect(matches(r, '2026-12-05', TODAY)).toBe(false);
  });
  it('a Sunday counts in the week that started the previous Monday', () => {
    const r = rule({ freq: 'week', interval: 2, byWeekday: [0, 1] });
    // Anchor Mon Nov 30; Sun Dec 6 is in the same (active) week, Mon Dec 7 is not.
    expect(matches(r, '2026-12-06', '2026-11-30')).toBe(true);
    expect(matches(r, '2026-12-07', '2026-11-30')).toBe(false);
  });
});

describe('monthly rules', () => {
  it('every last workday 3pm', () => {
    const r = rule({ freq: 'month', bySetPos: -1, byWeekday: WORKDAYS, time: '15:00' });
    expect(firstOccurrence(r, TODAY)).toBe('2026-11-30');
    expect(nextOccurrence(r, '2026-11-30', '2026-11-30')).toBe('2026-12-31');
    expect(nextOccurrence(r, '2026-12-31', '2026-12-31')).toBe('2027-01-29');
    expect(nextOccurrence(r, '2027-01-29', '2027-01-29')).toBe('2027-02-26');
  });
  it('1st Wednesday of each month', () => {
    const r = rule({ freq: 'month', bySetPos: 1, byWeekday: [3] });
    expect(firstOccurrence(r, TODAY)).toBe('2026-12-02');
    expect(nextOccurrence(r, '2026-12-02', '2026-12-02')).toBe('2027-01-06');
  });
  it('5th Wednesday only exists in some months', () => {
    const r = rule({ freq: 'month', bySetPos: 5, byWeekday: [3] });
    // Dec 2026 has Wednesdays 2, 9, 16, 23, 30.
    expect(firstOccurrence(r, TODAY)).toBe('2026-12-30');
    expect(matches(r, '2027-01-27', '2026-12-30')).toBe(false);
  });
  it('bySetPos without weekdays counts every day (-1 = last day)', () => {
    const r = rule({ freq: 'month', bySetPos: -1 });
    expect(firstOccurrence(r, TODAY)).toBe('2026-11-30');
  });
  it('byWeekday without bySetPos matches every such weekday in active months', () => {
    const r = rule({ freq: 'month', interval: 2, byWeekday: [1] });
    expect(matches(r, '2026-12-07', '2026-11-30')).toBe(false);
    expect(matches(r, '2027-01-04', '2026-11-30')).toBe(true);
  });
  it('the 15th every other month', () => {
    const r = rule({ freq: 'month', interval: 2, byMonthDay: [15] });
    expect(firstOccurrence(r, TODAY)).toBe('2026-12-15');
    expect(nextOccurrence(r, '2026-12-15', '2026-12-15')).toBe('2027-02-15');
    expect(matches(r, '2027-01-15', '2026-12-15')).toBe(false);
  });
  it('clamps the 31st to short months and returns to the 31st', () => {
    const r = rule({ freq: 'month', byMonthDay: [31] });
    expect(nextOccurrence(r, '2027-01-31', '2027-01-31')).toBe('2027-02-28');
    expect(nextOccurrence(r, '2027-02-28', '2027-02-28')).toBe('2027-03-31');
    expect(nextOccurrence(r, '2027-03-31', '2027-03-31')).toBe('2027-04-30');
  });
  it('-1 means the last day of the month', () => {
    const r = rule({ freq: 'month', byMonthDay: [-1] });
    expect(firstOccurrence(r, TODAY)).toBe('2026-11-30');
    expect(nextOccurrence(r, '2027-01-31', '2027-01-31')).toBe('2027-02-28');
    expect(nextOccurrence(r, '2028-01-31', '2028-01-31')).toBe('2028-02-29');
  });
  it('several month days', () => {
    const r = rule({ freq: 'month', byMonthDay: [1, 15] });
    expect(firstOccurrence(r, TODAY)).toBe('2026-12-01');
    expect(nextOccurrence(r, '2026-12-01', '2026-12-01')).toBe('2026-12-15');
  });
  it('without by-rules uses the anchor day of month, clamped (Jan 31 monthly)', () => {
    const r = rule({ freq: 'month' });
    expect(firstOccurrence(r, '2027-01-31')).toBe('2027-01-31');
    expect(nextOccurrence(r, '2027-01-31', '2027-01-31')).toBe('2027-02-28');
    expect(nextOccurrence(r, '2028-01-31', '2028-01-31')).toBe('2028-02-29');
  });
});

describe('yearly rules', () => {
  it('every 1st wed jan', () => {
    const r = rule({ freq: 'year', byMonth: [1], bySetPos: 1, byWeekday: [3] });
    expect(firstOccurrence(r, TODAY)).toBe('2027-01-06');
    expect(nextOccurrence(r, '2027-01-06', '2027-01-06')).toBe('2028-01-05');
  });
  it('every jan 3', () => {
    const r = rule({ freq: 'year', byMonth: [1], byMonthDay: [3] });
    expect(firstOccurrence(r, TODAY)).toBe('2027-01-03');
    expect(nextOccurrence(r, '2027-01-03', '2027-01-03')).toBe('2028-01-03');
  });
  it('every other year on jan 3', () => {
    const r = rule({ freq: 'year', interval: 2, byMonth: [1], byMonthDay: [3] });
    expect(nextOccurrence(r, '2027-01-03', '2027-01-03')).toBe('2029-01-03');
  });
  it('byMonth without a day rule uses the anchor day', () => {
    const r = rule({ freq: 'year', byMonth: [3, 9] });
    expect(nextOccurrence(r, '2027-03-10', '2027-03-10')).toBe('2027-09-10');
  });
  it('without by-rules repeats the anchor date; Feb 29 clamps in common years', () => {
    const r = rule({ freq: 'year' });
    expect(firstOccurrence(r, TODAY)).toBe(TODAY);
    expect(nextOccurrence(r, TODAY, TODAY)).toBe('2027-11-28');
    expect(nextOccurrence(r, '2028-02-29', '2028-02-29')).toBe('2029-02-28');
  });
  it('an explicit Feb 29 rule returns to the 29th in leap years', () => {
    const r = rule({ freq: 'year', byMonth: [2], byMonthDay: [29] });
    expect(nextOccurrence(r, '2028-02-29', '2028-02-29')).toBe('2029-02-28');
    expect(nextOccurrence(r, '2031-02-28', '2031-02-28')).toBe('2032-02-29');
  });
});

describe('from completion (every! / after)', () => {
  it('every! 10 days counts from the completion date', () => {
    const r = rule({ freq: 'day', interval: 10, fromCompletion: true });
    expect(nextOccurrence(r, '2026-11-20', '2026-11-28')).toBe('2026-12-08');
    expect(nextOccurrence(r, '2026-12-05', '2026-11-28')).toBe('2026-12-08');
  });
  it('every! month adds a month to the completion date, clamped', () => {
    const r = rule({ freq: 'month', fromCompletion: true });
    expect(nextOccurrence(r, '2026-11-01', '2026-11-28')).toBe('2026-12-28');
    expect(nextOccurrence(r, '2027-01-15', '2027-01-31')).toBe('2027-02-28');
  });
  it('every! week and every! year', () => {
    expect(nextOccurrence(rule({ freq: 'week', fromCompletion: true }), '2026-11-01', TODAY)).toBe(
      '2026-12-05',
    );
    expect(
      nextOccurrence(rule({ freq: 'year', fromCompletion: true }), '2027-01-01', '2028-02-29'),
    ).toBe('2029-02-28');
  });
  it('every! with a weekday rule anchors on the completion week', () => {
    const r = rule({ freq: 'week', byWeekday: [1], fromCompletion: true });
    expect(nextOccurrence(r, '2026-11-02', TODAY)).toBe('2026-11-30');
  });
});

describe('bounds', () => {
  it('starting X: no occurrence before the start date', () => {
    const r = rule({ freq: 'day', start: '2026-12-05' });
    expect(firstOccurrence(r, TODAY)).toBe('2026-12-05');
    expect(matches(r, '2026-12-04', '2026-12-01')).toBe(false);
    const wk = rule({ freq: 'week', byWeekday: [1], start: '2026-12-10' });
    expect(firstOccurrence(wk, TODAY)).toBe('2026-12-14');
  });
  it('starting X in the past has no effect', () => {
    expect(firstOccurrence(rule({ freq: 'day', start: '2026-01-01' }), TODAY)).toBe(TODAY);
  });
  it('until X: inclusive last date, then exhausted', () => {
    const r = rule({ freq: 'day', until: '2026-11-30' });
    expect(firstOccurrence(r, TODAY)).toBe(TODAY);
    expect(nextOccurrence(r, '2026-11-29', '2026-11-29')).toBe('2026-11-30');
    expect(nextOccurrence(r, '2026-11-30', '2026-11-30')).toBeNull();
    expect(matches(r, '2026-12-01', TODAY)).toBe(false);
  });
  it('until before the first occurrence yields no occurrence at all', () => {
    expect(firstOccurrence(rule({ freq: 'day', until: '2026-11-27' }), TODAY)).toBeNull();
    const eof = rule({ freq: 'week', interval: 2, byWeekday: [5], until: '2026-12-08' });
    expect(firstOccurrence(eof, TODAY)).toBeNull();
  });
  it('every fri for 3 weeks (until = today + 21 days)', () => {
    const r = rule({ freq: 'week', byWeekday: [5], until: addDays(TODAY, 21) });
    expect(firstOccurrence(r, TODAY)).toBe('2026-12-04');
    expect(nextOccurrence(r, '2026-12-04', '2026-12-04')).toBe('2026-12-11');
    expect(nextOccurrence(r, '2026-12-11', '2026-12-11')).toBe('2026-12-18');
    expect(nextOccurrence(r, '2026-12-18', '2026-12-18')).toBeNull();
  });
  it('returns null when no date in the search window matches', () => {
    // 5th Wednesday of February: only when Feb 1 is a Wednesday in a leap year (next: 2040).
    const r = rule({ freq: 'year', byMonth: [2], bySetPos: 5, byWeekday: [3] });
    expect(firstOccurrence(r, TODAY)).toBeNull();
  });
  it('matches is false before the anchor', () => {
    expect(matches(rule({ freq: 'day' }), '2026-11-27', TODAY)).toBe(false);
  });
});

describe('overdue and early completion (every)', () => {
  it('completing an overdue daily task lands tomorrow', () => {
    expect(nextOccurrence(rule({ freq: 'day' }), '2026-11-20', TODAY)).toBe('2026-11-29');
  });
  it('completing an overdue weekly task keeps the weekday', () => {
    const r = rule({ freq: 'week', byWeekday: [5] });
    expect(nextOccurrence(r, '2026-11-13', TODAY)).toBe('2026-12-04');
  });
  it('completing an overdue every-other-fri task keeps the fortnight cadence', () => {
    const r = rule({ freq: 'week', interval: 2, byWeekday: [5] });
    // Active weeks from Nov 13: Nov 27, Dec 11. Completed Sat Nov 28 -> Dec 11.
    expect(nextOccurrence(r, '2026-11-13', TODAY)).toBe('2026-12-11');
  });
  it('completing early still skips the current due date', () => {
    expect(nextOccurrence(rule({ freq: 'day' }), '2026-12-01', TODAY)).toBe('2026-12-02');
  });
});

function recurringTask(
  r: Recurrence,
  dueDate: string,
  extra: Partial<Task> = {},
  time?: string,
): Task {
  return createTask(
    {
      id: 't1',
      title: 'Water plants',
      projectId: 'inbox',
      due: { date: dueDate, recurrence: r, string: 'every day', ...(time ? { time } : {}) },
      reminders: [{ id: 'r1', minutesBefore: 30, firedFor: `${dueDate}` }],
      ...extra,
    },
    '2026-11-01T00:00:00.000Z',
  );
}

describe('completeTask', () => {
  it('completes a non-recurring task for good and records history', () => {
    const t = createTask(
      { id: 'a', title: 'Pay rent', projectId: 'inbox', due: { date: TODAY } },
      '2026-11-01T00:00:00.000Z',
    );
    const done = completeTask(t, NOW, NY);
    expect(done.completed).toBe(true);
    expect(done.completedAt).toBe(NOW);
    expect(done.updatedAt).toBe(NOW);
    expect(done.history).toEqual([{ at: NOW, dueDate: TODAY }]);
    expect(t.completed).toBe(false);
    expect(t.history).toEqual([]);
  });

  it('records no due date for an undated task', () => {
    const t = createTask({ id: 'a', title: 'Someday', projectId: 'inbox' }, NOW);
    expect(completeTask(t, NOW, NY).history).toEqual([{ at: NOW }]);
  });

  it('advances a recurring task, keeps it open and appends history', () => {
    const t = recurringTask(rule({ freq: 'day' }), TODAY);
    const next = completeTask(t, NOW, NY);
    expect(next.completed).toBe(false);
    expect(next.completedAt).toBeNull();
    expect(next.due?.date).toBe('2026-11-29');
    expect(next.due?.string).toBe('every day');
    expect(next.history).toEqual([{ at: NOW, dueDate: TODAY }]);
    expect(next.reminders).toEqual([{ id: 'r1', minutesBefore: 30 }]);
    expect(next.updatedAt).toBe(NOW);
  });

  it('keeps the history across repeated completions', () => {
    const t = recurringTask(rule({ freq: 'day' }), TODAY);
    const second = '2026-11-29T15:00:00.000Z';
    const twice = completeTask(completeTask(t, NOW, NY), second, NY);
    expect(twice.due?.date).toBe('2026-11-30');
    expect(twice.history).toEqual([
      { at: NOW, dueDate: TODAY },
      { at: second, dueDate: '2026-11-29' },
    ]);
  });

  it('never mutates the input task', () => {
    const t = recurringTask(rule({ freq: 'day' }), TODAY);
    const snapshot = structuredClone(t);
    completeTask(t, NOW, NY);
    expect(t).toEqual(snapshot);
  });

  it('uses the local completion date in the given time zone', () => {
    // 03:00 UTC on Nov 29 is still Nov 28 in New York.
    const late = '2026-11-29T03:00:00.000Z';
    const t = recurringTask(rule({ freq: 'day' }), TODAY);
    expect(completeTask(t, late, NY).due?.date).toBe('2026-11-29');
    expect(completeTask(t, late, 'UTC').due?.date).toBe('2026-11-30');
  });

  it('sets the rule time on the next due (every last workday 3pm)', () => {
    const r = rule({ freq: 'month', bySetPos: -1, byWeekday: WORKDAYS, time: '15:00' });
    const t = recurringTask(r, '2026-11-30', {}, '09:00');
    const next = completeTask(t, '2026-11-30T21:00:00.000Z', NY);
    expect(next.due).toMatchObject({ date: '2026-12-31', time: '15:00' });
  });

  it('keeps the existing due time when the rule has none', () => {
    const t = recurringTask(rule({ freq: 'day' }), TODAY, {}, '08:00');
    expect(completeTask(t, NOW, NY).due).toMatchObject({ date: '2026-11-29', time: '08:00' });
  });

  it('completes the task for good when the until bound is exhausted', () => {
    const t = recurringTask(rule({ freq: 'day', until: TODAY }), TODAY);
    const done = completeTask(t, NOW, NY);
    expect(done.completed).toBe(true);
    expect(done.completedAt).toBe(NOW);
    expect(done.due?.date).toBe(TODAY);
    expect(done.history).toEqual([{ at: NOW, dueDate: TODAY }]);
  });

  it('is a no-op on an already completed task', () => {
    const t = createTask(
      { id: 'a', title: 'x', projectId: 'inbox', completed: true, completedAt: NOW },
      NOW,
    );
    expect(completeTask(t, '2026-11-29T00:00:00.000Z', NY)).toBe(t);
  });
});

describe('describeRecurrence', () => {
  it.each<[Partial<Recurrence> & Pick<Recurrence, 'freq'>, string]>([
    [{ freq: 'day' }, 'every day'],
    [{ freq: 'day', interval: 2 }, 'every other day'],
    [{ freq: 'day', interval: 10, fromCompletion: true }, 'every! 10 days'],
    [{ freq: 'workday' }, 'every workday'],
    [{ freq: 'workday', interval: 2 }, 'every other workday'],
    [{ freq: 'workday', interval: 3 }, 'every 3 workdays'],
    [{ freq: 'week' }, 'every week'],
    [{ freq: 'week', interval: 2 }, 'every other week'],
    [{ freq: 'week', interval: 3 }, 'every 3 weeks'],
    [{ freq: 'week', byWeekday: [5] }, 'every Fri'],
    [{ freq: 'week', interval: 2, byWeekday: [5] }, 'every other Fri'],
    [{ freq: 'week', byWeekday: [5, 1] }, 'every Mon, Fri'],
    [{ freq: 'week', interval: 3, byWeekday: [0] }, 'every 3 weeks on Sun'],
    [{ freq: 'week', byWeekday: WORKDAYS }, 'every weekday'],
    [{ freq: 'month' }, 'every month'],
    [{ freq: 'month', interval: 2 }, 'every other month'],
    [{ freq: 'month', interval: 6 }, 'every 6 months'],
    [{ freq: 'month', byMonthDay: [15] }, 'every 15th'],
    [
      { freq: 'month', byMonthDay: [1, 2, 3, 11, 12, 13, 21, 22, 23] },
      'every 1st, 2nd, 3rd, 11th, 12th, 13th, 21st, 22nd, 23rd',
    ],
    [{ freq: 'month', byMonthDay: [-1] }, 'every last day'],
    [{ freq: 'month', interval: 2, byMonthDay: [15] }, 'every other month on the 15th'],
    [{ freq: 'month', bySetPos: -1, byWeekday: WORKDAYS }, 'every last workday'],
    [{ freq: 'month', bySetPos: 1, byWeekday: [3] }, 'every 1st Wed'],
    [{ freq: 'month', bySetPos: -2, byWeekday: [5] }, 'every 2nd last Fri'],
    [{ freq: 'month', bySetPos: -1 }, 'every last day'],
    [{ freq: 'month', byWeekday: [1] }, 'every month on Mon'],
    [{ freq: 'month', interval: 3, bySetPos: 2, byWeekday: [2] }, 'every 3 months on the 2nd Tue'],
    [{ freq: 'year' }, 'every year'],
    [{ freq: 'year', interval: 2 }, 'every other year'],
    [{ freq: 'year', byMonth: [1], byMonthDay: [3] }, 'every Jan 3'],
    [{ freq: 'year', byMonth: [1], bySetPos: 1, byWeekday: [3] }, 'every 1st Wed Jan'],
    [{ freq: 'year', byMonth: [3, 9] }, 'every year in Mar, Sep'],
    [{ freq: 'year', interval: 4, byMonth: [2], byMonthDay: [29] }, 'every 4 years on Feb 29'],
    [{ freq: 'year', byMonth: [2], byMonthDay: [-1] }, 'every last day of Feb'],
    [{ freq: 'year', bySetPos: -1, byWeekday: [5] }, 'every year on the last Fri'],
  ])('%j -> %s', (partial, text) => {
    expect(describeRecurrence(rule(partial))).toBe(text);
  });

  it('adds time and bounds', () => {
    expect(
      describeRecurrence(rule({ freq: 'month', bySetPos: -1, byWeekday: WORKDAYS, time: '15:00' })),
    ).toBe('every last workday at 15:00');
    expect(
      describeRecurrence(rule({ freq: 'day', start: '2027-01-03', until: '2027-08-03' })),
    ).toBe('every day starting 2027-01-03 until 2027-08-03');
  });
});

describe('properties', () => {
  const ruleArb: fc.Arbitrary<Recurrence> = fc.oneof(
    fc.record({
      freq: fc.constantFrom<'day' | 'workday'>('day', 'workday'),
      interval: fc.integer({ min: 1, max: 12 }),
      fromCompletion: fc.boolean(),
    }),
    fc.record({
      freq: fc.constant<'week'>('week'),
      interval: fc.integer({ min: 1, max: 4 }),
      fromCompletion: fc.boolean(),
      byWeekday: fc.uniqueArray(fc.integer({ min: 0, max: 6 }) as fc.Arbitrary<Weekday>, {
        minLength: 1,
        maxLength: 7,
      }),
    }),
    fc.record({
      freq: fc.constant<'month'>('month'),
      interval: fc.integer({ min: 1, max: 6 }),
      fromCompletion: fc.boolean(),
      byMonthDay: fc.uniqueArray(fc.oneof(fc.integer({ min: 1, max: 31 }), fc.constant(-1)), {
        minLength: 1,
        maxLength: 3,
      }),
    }),
    fc.record({
      freq: fc.constant<'month'>('month'),
      interval: fc.integer({ min: 1, max: 6 }),
      fromCompletion: fc.boolean(),
      bySetPos: fc.constantFrom(1, 2, 3, 4, -1),
      byWeekday: fc.uniqueArray(fc.integer({ min: 0, max: 6 }) as fc.Arbitrary<Weekday>, {
        minLength: 1,
        maxLength: 5,
      }),
    }),
    fc.record({
      freq: fc.constant<'year'>('year'),
      interval: fc.integer({ min: 1, max: 3 }),
      fromCompletion: fc.boolean(),
    }),
  );
  const dateArb = fc.integer({ min: 0, max: 3000 }).map((n) => addDays('2025-01-01', n));

  it('next occurrence is after the floor date, matches, and nothing in between matches', () => {
    fc.assert(
      fc.property(ruleArb, dateArb, fc.integer({ min: -40, max: 40 }), (r, due, delta) => {
        const done = addDays(due, delta);
        const next = nextOccurrence(r, due, done);
        if (next === null) return;
        // every: strictly after both dates; every!: strictly after the completion date only.
        const floor = r.fromCompletion || compareDates(done, due) > 0 ? done : due;
        expect(compareDates(next, floor)).toBe(1);
        const anchor = r.fromCompletion ? done : due;
        expect(matches(r, next, anchor)).toBe(true);
        for (let d = addDays(floor, 1); d < next; d = addDays(d, 1)) {
          expect(matches(r, d, anchor)).toBe(false);
        }
      }),
      { seed: 20261128, numRuns: 300 },
    );
  });

  it('first occurrence is on or after from and matches when anchored at itself', () => {
    fc.assert(
      fc.property(ruleArb, dateArb, (r, from) => {
        const first = firstOccurrence(r, from);
        if (first === null) return;
        expect(compareDates(first, from)).toBeGreaterThanOrEqual(0);
        expect(matches(r, first, first)).toBe(true);
      }),
      { seed: 20261128, numRuns: 300 },
    );
  });
});
