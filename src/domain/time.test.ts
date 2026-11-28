import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  compareDates,
  daysInMonth,
  diffDays,
  formatHHMM,
  instantToZoned,
  isWorkday,
  lastDayOfMonth,
  parseHHMM,
  todayIn,
  weekdayOf,
  zonedToInstant,
  zonedDayBounds,
  minutesBetween,
} from './time';

const NY = 'America/New_York';

describe('calendar date arithmetic', () => {
  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('adds months and clamps to the last day', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-11-15', 2)).toBe('2027-01-15');
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
  });

  it('computes weekdays (0 = Sunday)', () => {
    expect(weekdayOf('2026-11-28')).toBe(6); // Saturday
    expect(weekdayOf('2026-11-30')).toBe(1); // Monday
  });

  it('diffs and compares dates', () => {
    expect(diffDays('2026-11-28', '2026-12-05')).toBe(7);
    expect(diffDays('2026-12-05', '2026-11-28')).toBe(-7);
    expect(compareDates('2026-01-01', '2026-01-02')).toBeLessThan(0);
    expect(compareDates('2026-01-02', '2026-01-02')).toBe(0);
  });

  it('knows month lengths and workdays', () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(lastDayOfMonth('2026-04-10')).toBe('2026-04-30');
    expect(isWorkday('2026-11-27')).toBe(true); // Friday
    expect(isWorkday('2026-11-28')).toBe(false); // Saturday
  });
});

describe('wall-clock times', () => {
  it('parses and formats HH:mm', () => {
    expect(parseHHMM('09:30')).toBe(570);
    expect(parseHHMM('00:00')).toBe(0);
    expect(formatHHMM(570)).toBe('09:30');
    expect(formatHHMM(1439)).toBe('23:59');
  });
});

describe('time-zone conversion', () => {
  it('converts a wall-clock time in New York to a UTC instant (standard time)', () => {
    expect(zonedToInstant('2026-12-01', 540, NY).toISOString()).toBe('2026-12-01T14:00:00.000Z');
  });

  it('converts in daylight time', () => {
    expect(zonedToInstant('2026-07-01', 540, NY).toISOString()).toBe('2026-07-01T13:00:00.000Z');
  });

  it('shifts a nonexistent spring-forward time forward', () => {
    // 2026-03-08 02:30 does not exist in New York.
    expect(zonedToInstant('2026-03-08', 150, NY).toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  it('picks the earlier instant for an ambiguous fall-back time', () => {
    expect(zonedToInstant('2026-11-01', 90, NY).toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  it('converts an instant back to zoned date, minutes and weekday', () => {
    expect(instantToZoned('2026-12-01T14:00:00.000Z', NY)).toEqual({
      date: '2026-12-01',
      minutes: 540,
      weekday: 2,
    });
    // 03:30 UTC on Dec 1 is still Nov 30 in New York.
    expect(instantToZoned(new Date('2026-12-01T03:30:00.000Z'), NY)).toEqual({
      date: '2026-11-30',
      minutes: 1350,
      weekday: 1,
    });
  });

  it('gives today in a zone', () => {
    expect(todayIn(NY, new Date('2026-12-01T03:30:00.000Z'))).toBe('2026-11-30');
  });

  it('gives day bounds that are 23h and 25h long on DST days', () => {
    const spring = zonedDayBounds('2026-03-08', NY);
    expect(minutesBetween(spring.start, spring.end)).toBe(23 * 60);
    const fall = zonedDayBounds('2026-11-01', NY);
    expect(minutesBetween(fall.start, fall.end)).toBe(25 * 60);
  });
});
