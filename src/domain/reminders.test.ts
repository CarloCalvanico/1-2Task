import { describe, expect, it } from 'vitest';
import { createTask } from './factory';
import type { Due, Reminder, Task } from './models';
import {
  DEFAULT_REMINDER_MINUTES,
  dueReminders,
  markFired,
  nextReminderAt,
  occurrenceKey,
  reminderFireTime,
} from './reminders';

const NY = 'America/New_York';
const MIN = 60_000;

function task(id: string, due: Due | null, reminders: Reminder[], extra: Partial<Task> = {}): Task {
  return createTask(
    { id, title: `Task ${id}`, projectId: 'inbox', due, reminders, ...extra },
    '2026-11-01T00:00:00.000Z',
  );
}

function fire(due: Due | null, minutesBefore: number, timeZone = NY): string | null {
  const r: Reminder = { id: 'r', minutesBefore };
  return reminderFireTime(task('t', due, [r]), r, timeZone)?.toISOString() ?? null;
}

function shift(iso: string, ms: number): string {
  return new Date(new Date(iso).getTime() + ms).toISOString();
}

describe('reminderFireTime', () => {
  it('subtracts minutesBefore from the due date and time', () => {
    // 10:00 EST = 15:00Z.
    expect(fire({ date: '2026-12-02', time: '10:00' }, 30)).toBe('2026-12-02T14:30:00.000Z');
    expect(fire({ date: '2026-12-02', time: '10:00' }, 0)).toBe('2026-12-02T15:00:00.000Z');
  });

  it('uses 09:00 local for a due date without a time', () => {
    expect(fire({ date: '2026-12-02' }, 0)).toBe('2026-12-02T14:00:00.000Z');
    expect(fire({ date: '2026-12-02' }, 60)).toBe('2026-12-02T13:00:00.000Z');
  });

  it('returns null without a due date', () => {
    expect(fire(null, 30)).toBeNull();
  });

  it('uses the given time zone', () => {
    expect(fire({ date: '2026-12-02', time: '09:00' }, 0, 'Asia/Tokyo')).toBe(
      '2026-12-02T00:00:00.000Z',
    );
  });

  it('converts in daylight time around the spring-forward change (2026-03-08)', () => {
    expect(fire({ date: '2026-03-07' }, 0)).toBe('2026-03-07T14:00:00.000Z'); // 09:00 EST
    expect(fire({ date: '2026-03-08' }, 0)).toBe('2026-03-08T13:00:00.000Z'); // 09:00 EDT
    expect(fire({ date: '2026-03-09', time: '09:00' }, 30)).toBe('2026-03-09T12:30:00.000Z');
  });

  it('counts minutesBefore as elapsed time across the spring-forward gap', () => {
    // 03:00 EDT = 07:00Z; one real hour earlier is 01:00 EST (02:00 does not exist).
    expect(fire({ date: '2026-03-08', time: '03:00' }, 60)).toBe('2026-03-08T06:00:00.000Z');
    // A day before 09:00 EDT is 24 real hours earlier: 08:00 EST on the 7th.
    expect(fire({ date: '2026-03-08', time: '09:00' }, 1440)).toBe('2026-03-07T13:00:00.000Z');
  });

  it('converts around the fall-back change (2026-11-01)', () => {
    expect(fire({ date: '2026-10-31' }, 0)).toBe('2026-10-31T13:00:00.000Z'); // 09:00 EDT
    expect(fire({ date: '2026-11-01' }, 30)).toBe('2026-11-01T13:30:00.000Z'); // 08:30 EST
    // Ambiguous 01:30 takes the earlier (EDT) instant.
    expect(fire({ date: '2026-11-01', time: '01:30' }, 0)).toBe('2026-11-01T05:30:00.000Z');
    // 02:00 EST = 07:00Z; one real hour earlier is the second 01:00 (EST).
    expect(fire({ date: '2026-11-01', time: '02:00' }, 60)).toBe('2026-11-01T06:00:00.000Z');
  });
});

describe('occurrenceKey', () => {
  it('is the due date plus the time, or an empty time', () => {
    expect(occurrenceKey({ date: '2026-12-02', time: '10:00' })).toBe('2026-12-02T10:00');
    expect(occurrenceKey({ date: '2026-12-02' })).toBe('2026-12-02T');
  });
});

describe('dueReminders', () => {
  const due: Due = { date: '2026-12-02', time: '10:00' };
  const FIRE = '2026-12-02T14:30:00.000Z'; // 30 min before 10:00 EST
  const t = task('a', due, [{ id: 'r1', minutesBefore: 30 }]);

  it('returns a reminder whose fire time is now', () => {
    expect(dueReminders([t], FIRE, NY)).toEqual([
      {
        taskId: 'a',
        reminderId: 'r1',
        title: 'Task a',
        fireAt: FIRE,
        occurrenceKey: '2026-12-02T10:00',
      },
    ]);
  });

  it('uses the half-open window (now - lookback, now], 10 minutes by default', () => {
    expect(dueReminders([t], shift(FIRE, -1), NY)).toEqual([]);
    expect(dueReminders([t], shift(FIRE, 10 * MIN - 1), NY)).toHaveLength(1);
    expect(dueReminders([t], shift(FIRE, 10 * MIN), NY)).toEqual([]);
  });

  it('accepts a custom lookback and a Date for now', () => {
    const now = new Date(shift(FIRE, 45 * MIN));
    expect(dueReminders([t], now, NY)).toEqual([]);
    expect(dueReminders([t], now, NY, 60)).toHaveLength(1);
  });

  it('skips completed tasks and tasks without a due date', () => {
    const done = task('b', due, [{ id: 'r1', minutesBefore: 30 }], { completed: true });
    const undated = task('c', null, [{ id: 'r1', minutesBefore: 0 }]);
    expect(dueReminders([done, undated], FIRE, NY)).toEqual([]);
  });

  it('skips a reminder already fired for this occurrence', () => {
    const fired = task('a', due, [{ id: 'r1', minutesBefore: 30, firedFor: '2026-12-02T10:00' }]);
    expect(dueReminders([fired], FIRE, NY)).toEqual([]);
  });

  it('re-arms when the due date changes (e.g. the next recurring occurrence)', () => {
    const fired = markFired(t, 'r1');
    expect(dueReminders([fired], FIRE, NY)).toEqual([]);
    const moved: Task = { ...fired, due: { ...due, date: '2026-12-03' } };
    const nextFire = '2026-12-03T14:30:00.000Z';
    expect(dueReminders([moved], nextFire, NY)).toEqual([
      expect.objectContaining({ reminderId: 'r1', occurrenceKey: '2026-12-03T10:00' }),
    ]);
    // Changing only the time is a new occurrence too.
    const retimed: Task = { ...fired, due: { ...due, time: '10:05' } };
    expect(dueReminders([retimed], shift(FIRE, 5 * MIN), NY)).toHaveLength(1);
  });

  it('returns several reminders sorted by fire time', () => {
    const multi = task('m', due, [
      { id: 'late', minutesBefore: 25 },
      { id: 'early', minutesBefore: 32 },
      { id: 'tooEarly', minutesBefore: 120 },
    ]);
    const other = task('o', { date: '2026-12-02', time: '09:58' }, [{ id: 'x', minutesBefore: 0 }]);
    const now = shift(FIRE, 5 * MIN); // 14:35Z
    expect(dueReminders([multi, other], now, NY).map((d) => d.reminderId)).toEqual([
      'early', // 14:28Z
      'late', // 14:35Z
    ]);
    const later = '2026-12-02T15:00:00.000Z';
    expect(dueReminders([multi, other], later, NY).map((d) => d.reminderId)).toEqual(['x']);
  });

  it('breaks fire-time ties by task id, then reminder id', () => {
    const z = task('z', due, [{ id: 'r', minutesBefore: 30 }]);
    const y = task('y', due, [
      { id: 'r2', minutesBefore: 30 },
      { id: 'r1', minutesBefore: 30 },
    ]);
    expect(dueReminders([z, y], FIRE, NY).map((d) => `${d.taskId}/${d.reminderId}`)).toEqual([
      'y/r1',
      'y/r2',
      'z/r',
    ]);
  });
});

describe('nextReminderAt', () => {
  const now = '2026-12-02T12:00:00.000Z';

  it('returns the earliest future fire time across tasks', () => {
    const a = task('a', { date: '2026-12-02', time: '10:00' }, [{ id: 'r', minutesBefore: 30 }]);
    const b = task('b', { date: '2026-12-02' }, [
      { id: 'r1', minutesBefore: 0 },
      { id: 'r2', minutesBefore: 15 },
    ]);
    expect(nextReminderAt([a, b], now, NY)?.toISOString()).toBe('2026-12-02T13:45:00.000Z');
  });

  it('ignores past and current fire times, completed tasks and fired reminders', () => {
    const past = task('p', { date: '2026-12-02', time: '06:00' }, [{ id: 'r', minutesBefore: 0 }]);
    const exactlyNow = task('n', { date: '2026-12-02', time: '07:00' }, [
      { id: 'r', minutesBefore: 0 },
    ]);
    const done = task('d', { date: '2026-12-03' }, [{ id: 'r', minutesBefore: 0 }], {
      completed: true,
    });
    const fired = task('f', { date: '2026-12-03' }, [
      { id: 'r', minutesBefore: 0, firedFor: '2026-12-03T' },
    ]);
    const undated = task('u', null, [{ id: 'r', minutesBefore: 0 }]);
    expect(nextReminderAt([past, exactlyNow, done, fired, undated], now, NY)).toBeNull();
    const future = task('x', { date: '2026-12-04' }, [{ id: 'r', minutesBefore: 0 }]);
    expect(nextReminderAt([past, future], new Date(now), NY)?.toISOString()).toBe(
      '2026-12-04T14:00:00.000Z',
    );
  });
});

describe('markFired', () => {
  const t = task('a', { date: '2026-12-02', time: '10:00' }, [
    { id: 'r1', minutesBefore: 30 },
    { id: 'r2', minutesBefore: 5 },
  ]);

  it('sets firedFor to the current occurrence key without mutating the input', () => {
    const fired = markFired(t, 'r1');
    expect(fired.reminders).toEqual([
      { id: 'r1', minutesBefore: 30, firedFor: '2026-12-02T10:00' },
      { id: 'r2', minutesBefore: 5 },
    ]);
    expect(t.reminders[0]).toEqual({ id: 'r1', minutesBefore: 30 });
    expect(fired).not.toBe(t);
    expect(fired.reminders[1]).toBe(t.reminders[1]);
  });

  it('returns the same task for an unknown reminder or a task without a due date', () => {
    expect(markFired(t, 'nope')).toBe(t);
    const undated = task('u', null, [{ id: 'r1', minutesBefore: 0 }]);
    expect(markFired(undated, 'r1')).toBe(undated);
  });
});

describe('DEFAULT_REMINDER_MINUTES', () => {
  it('is 30 minutes', () => {
    expect(DEFAULT_REMINDER_MINUTES).toBe(30);
  });
});
