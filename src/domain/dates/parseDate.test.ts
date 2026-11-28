import { describe, expect, it } from 'vitest';
import { findDate, parseDatePhrase } from './parseDate';

// Fixed reference: Saturday 2026-11-28, 10:00 local.
const ctx = { today: '2026-11-28', nowMinutes: 600 };

function d(phrase: string) {
  const m = parseDatePhrase(phrase, ctx);
  return m ? { date: m.date, time: m.time } : null;
}

describe('relative dates', () => {
  it.each([
    ['today', '2026-11-28'],
    ['tod', '2026-11-28'],
    ['Today', '2026-11-28'],
    ['tomorrow', '2026-11-29'],
    ['tom', '2026-11-29'],
    ['tmr', '2026-11-29'],
    ['yesterday', '2026-11-27'],
    ['mon', '2026-11-30'],
    ['monday', '2026-11-30'],
    ['sat', '2026-11-28'],
    ['friday', '2026-12-04'],
    ['next mon', '2026-11-30'],
    ['next fri', '2026-12-04'],
    ['next week', '2026-11-30'],
    ['next month', '2026-12-01'],
    ['next year', '2027-01-01'],
    ['this weekend', '2026-11-28'],
    ['weekend', '2026-11-28'],
    ['next weekend', '2026-12-05'],
    ['in 5 days', '2026-12-03'],
    ['in 1 day', '2026-11-29'],
    ['in 2 weeks', '2026-12-12'],
    ['in a week', '2026-12-05'],
    ['in 1 month', '2026-12-28'],
    ['in 3 months', '2027-02-28'],
    ['in 1 year', '2027-11-28'],
    ['end of month', '2026-11-30'],
    ['eom', '2026-11-30'],
    ['end of week', '2026-12-04'],
    ['mid jan', '2027-01-15'],
    ['mid january', '2027-01-15'],
    ['mid december', '2026-12-15'],
    ['mid nov', '2027-11-15'],
    ['mid month', '2026-12-15'],
  ])('%s → %s', (phrase, date) => {
    expect(d(phrase)?.date).toBe(date);
  });

  it('parses "no date"', () => {
    expect(parseDatePhrase('no date', ctx)).toMatchObject({ noDate: true });
  });
});

describe('absolute dates', () => {
  it.each([
    ['jan 3', '2027-01-03'],
    ['january 3', '2027-01-03'],
    ['Jan 3rd', '2027-01-03'],
    ['3 jan', '2027-01-03'],
    ['3rd of january', '2027-01-03'],
    ['dec 25', '2026-12-25'],
    ['nov 1', '2027-11-01'],
    ['nov 28', '2026-11-28'],
    ['jan 3 2028', '2028-01-03'],
    ['jan 3, 2028', '2028-01-03'],
    ['3/1', '2027-03-01'],
    ['12/31', '2026-12-31'],
    ['11/1', '2027-11-01'],
    ['3/1/2028', '2028-03-01'],
    ['3/1/28', '2028-03-01'],
    ['2027-02-14', '2027-02-14'],
    ['the 15th', '2026-12-15'],
    ['the 30th', '2026-11-30'],
  ])('%s → %s', (phrase, date) => {
    expect(d(phrase)?.date).toBe(date);
  });

  it('rejects impossible dates', () => {
    expect(d('feb 30')).toBeNull();
    expect(d('13/1')).toBeNull();
  });
});

describe('times', () => {
  it.each([
    ['tomorrow 5pm', '2026-11-29', '17:00'],
    ['tomorrow at 5pm', '2026-11-29', '17:00'],
    ['tom morning', '2026-11-29', '09:00'],
    ['tomorrow afternoon', '2026-11-29', '13:00'],
    ['tomorrow evening', '2026-11-29', '19:00'],
    ['tonight', '2026-11-28', '20:00'],
    ['5pm tomorrow', '2026-11-29', '17:00'],
    ['jan 3 at 9:30am', '2027-01-03', '09:30'],
    ['jan 3 9:30 am', '2027-01-03', '09:30'],
    ['mon 21:00', '2026-11-30', '21:00'],
    ['today noon', '2026-11-28', '12:00'],
    ['12am tomorrow', '2026-11-29', '00:00'],
    ['12pm', '2026-11-28', '12:00'],
    ['5pm', '2026-11-28', '17:00'],
    ['9am', '2026-11-29', '09:00'], // already past today → tomorrow
    ['at 14:30', '2026-11-28', '14:30'],
  ])('%s → %s %s', (phrase, date, time) => {
    expect(d(phrase)).toEqual({ date, time });
  });

  it('parses a time range for durations', () => {
    expect(parseDatePhrase('tomorrow 9:30-10:00', ctx)).toMatchObject({
      date: '2026-11-29',
      time: '09:30',
      endTime: '10:00',
    });
    expect(parseDatePhrase('2pm-3:30pm', ctx)).toMatchObject({ time: '14:00', endTime: '15:30' });
  });

  it('does not treat bare numbers as times', () => {
    expect(parseDatePhrase('5', ctx)).toBeNull();
    expect(parseDatePhrase('25:00', ctx)).toBeNull();
  });
});

describe('recurring phrases', () => {
  function r(phrase: string) {
    return parseDatePhrase(phrase, ctx);
  }

  it('every day / daily', () => {
    expect(r('every day')).toMatchObject({
      date: '2026-11-28',
      recurrence: { freq: 'day', interval: 1, fromCompletion: false },
    });
    expect(r('daily')?.recurrence).toMatchObject({ freq: 'day', interval: 1 });
    expect(r('every 3 days')?.recurrence).toMatchObject({ freq: 'day', interval: 3 });
    expect(r('every other day')?.recurrence).toMatchObject({ freq: 'day', interval: 2 });
  });

  it('every weekday / workday', () => {
    expect(r('every weekday')).toMatchObject({
      date: '2026-11-30',
      recurrence: { freq: 'workday', interval: 1 },
    });
    expect(r('every workday')?.recurrence).toMatchObject({ freq: 'workday', interval: 1 });
    expect(r('every 3 workday')).toMatchObject({
      date: '2026-11-30',
      recurrence: { freq: 'workday', interval: 3 },
    });
    expect(r('every 3 workdays')?.recurrence).toMatchObject({ freq: 'workday', interval: 3 });
  });

  it('weekly by weekday, including "every other fri" starting the 2nd Friday out', () => {
    expect(r('every mon')).toMatchObject({
      date: '2026-11-30',
      recurrence: { freq: 'week', interval: 1, byWeekday: [1] },
    });
    expect(r('every mon, wed')?.recurrence).toMatchObject({ byWeekday: [1, 3] });
    expect(r('every tue and thu')?.recurrence).toMatchObject({ byWeekday: [2, 4] });
    expect(r('every other fri')).toMatchObject({
      date: '2026-12-11',
      recurrence: { freq: 'week', interval: 2, byWeekday: [5] },
    });
    expect(r('every week')?.recurrence).toMatchObject({ freq: 'week', interval: 1 });
    expect(r('weekly')?.recurrence).toMatchObject({ freq: 'week', interval: 1 });
    expect(r('every 2 weeks')?.recurrence).toMatchObject({ freq: 'week', interval: 2 });
    expect(r('every weekend')?.recurrence).toMatchObject({ freq: 'week', byWeekday: [0, 6] });
  });

  it('monthly', () => {
    expect(r('every month')?.recurrence).toMatchObject({ freq: 'month', interval: 1 });
    expect(r('monthly')?.recurrence).toMatchObject({ freq: 'month', interval: 1 });
    expect(r('every 15th')).toMatchObject({
      date: '2026-12-15',
      recurrence: { freq: 'month', byMonthDay: [15] },
    });
    expect(r('every last day')?.recurrence).toMatchObject({ freq: 'month', byMonthDay: [-1] });
    expect(r('every last workday 3pm')).toMatchObject({
      date: '2026-11-30',
      time: '15:00',
      recurrence: {
        freq: 'month',
        bySetPos: -1,
        byWeekday: [1, 2, 3, 4, 5],
        time: '15:00',
      },
    });
    expect(r('every last workday at 3pm')?.recurrence).toMatchObject({ time: '15:00' });
    expect(r('every 1st wed')?.recurrence).toMatchObject({
      freq: 'month',
      bySetPos: 1,
      byWeekday: [3],
    });
    expect(r('every first workday')?.recurrence).toMatchObject({
      freq: 'month',
      bySetPos: 1,
      byWeekday: [1, 2, 3, 4, 5],
    });
  });

  it('anchors plain monthly and yearly rules to the first date so month ends do not drift', () => {
    const eom = parseDatePhrase('every month', { today: '2027-01-31' });
    expect(eom?.recurrence).toMatchObject({ freq: 'month', byMonthDay: [31] });
    expect(parseDatePhrase('every year', ctx)?.recurrence).toMatchObject({
      freq: 'year',
      byMonth: [11],
      byMonthDay: [28],
    });
  });

  it('yearly', () => {
    expect(r('every 1st wed jan')).toMatchObject({
      date: '2027-01-06',
      recurrence: { freq: 'year', byMonth: [1], bySetPos: 1, byWeekday: [3] },
    });
    expect(r('every jan 3')).toMatchObject({
      date: '2027-01-03',
      recurrence: { freq: 'year', byMonth: [1], byMonthDay: [3] },
    });
    expect(r('every year')?.recurrence).toMatchObject({ freq: 'year', interval: 1 });
    expect(r('yearly')?.recurrence).toMatchObject({ freq: 'year' });
  });

  it('from completion: every! and after', () => {
    expect(r('every! 10 days')).toMatchObject({
      recurrence: { freq: 'day', interval: 10, fromCompletion: true },
    });
    expect(r('after 10 days')).toMatchObject({
      recurrence: { freq: 'day', interval: 10, fromCompletion: true },
    });
    expect(r('every! week')?.recurrence).toMatchObject({ freq: 'week', fromCompletion: true });
  });

  it('with a time', () => {
    expect(r('every day at 9am')).toMatchObject({
      date: '2026-11-29', // 9am today already passed
      time: '09:00',
      recurrence: { freq: 'day', time: '09:00' },
    });
    expect(r('every mon 9am')).toMatchObject({ date: '2026-11-30', time: '09:00' });
  });

  it('bounds: starting, until, ending, for N weeks', () => {
    expect(r('every mon starting dec 7')).toMatchObject({
      date: '2026-12-07',
      recurrence: { byWeekday: [1], start: '2026-12-07' },
    });
    expect(r('every day until dec 31')?.recurrence).toMatchObject({ until: '2026-12-31' });
    expect(r('every day ending dec 31')?.recurrence).toMatchObject({ until: '2026-12-31' });
    expect(r('every day for 3 weeks')?.recurrence).toMatchObject({ until: '2026-12-18' });
    expect(r('every day starting dec 1 for 2 weeks')?.recurrence).toMatchObject({
      start: '2026-12-01',
      until: '2026-12-14',
    });
  });

  it('keeps the matched phrase as the due string', () => {
    expect(r('every other fri')?.text).toBe('every other fri');
  });
});

describe('findDate inside text', () => {
  it('finds the longest date phrase and its position', () => {
    const text = 'Call mom tomorrow 5pm about the trip';
    const m = findDate(text, ctx);
    expect(m).toMatchObject({ date: '2026-11-29', time: '17:00', text: 'tomorrow 5pm' });
    expect(text.slice(m!.start, m!.end)).toBe('tomorrow 5pm');
  });

  it('finds recurring phrases in text', () => {
    const m = findDate('Pay rent every 1st', ctx);
    expect(m?.recurrence).toMatchObject({ freq: 'month', byMonthDay: [1] });
    expect(m?.text).toBe('every 1st');
  });

  it('ignores ordinary words and numbers', () => {
    expect(findDate('Buy 5 apples and a mango', ctx)).toBeNull();
    expect(findDate('Read chapter 12', ctx)).toBeNull();
  });

  it('respects a mask of already-consumed ranges', () => {
    const text = 'Plan #today trip tomorrow';
    const m = findDate(text, ctx, [[5, 11]]);
    expect(m?.text).toBe('tomorrow');
  });
});

describe('review regressions', () => {
  it('does not pin "every!"/"after" monthly or yearly rules to the first date', async () => {
    const { completeTask } = await import('../recurrence');
    const { createTask } = await import('../factory');
    for (const [phrase, completedOn, expected] of [
      ['every! month', '2026-12-05', '2027-01-05'],
      ['after 2 months', '2026-12-05', '2027-02-05'],
      ['every! year', '2026-12-05', '2027-12-05'],
    ] as const) {
      const m = parseDatePhrase(phrase, ctx)!;
      expect(m.recurrence?.byMonthDay).toBeUndefined();
      const t = createTask(
        { title: 'x', projectId: 'p', due: { date: m.date!, recurrence: m.recurrence! } },
        '2026-11-28T00:00:00.000Z',
      );
      expect(completeTask(t, `${completedOn}T17:00:00.000Z`, 'America/New_York').due?.date).toBe(
        expected,
      );
    }
  });

  it('only reads a bare ordinal as a date after "the" or "on"', () => {
    expect(findDate('Finish 1st draft', ctx)).toBeNull();
    expect(findDate('Book 3rd floor room', ctx)).toBeNull();
    expect(d('on the 3rd')?.date).toBe('2026-12-03');
    expect(d('on 3rd')?.date).toBe('2026-12-03');
  });

  it('only accepts am/pm as meridiems', () => {
    expect(findDate('Meet in room 4a', ctx)).toBeNull();
    expect(findDate('Buy 2p stamps', ctx)).toBeNull();
    expect(d('4am')?.time).toBe('04:00');
  });

  it('reads 1:00–7:59 without am/pm as afternoon, but keeps leading-zero 24h times', () => {
    expect(findDate('Pick up 2 kids at 3:15', ctx)).toMatchObject({ time: '15:15' });
    expect(d('07:30')?.time).toBe('07:30');
    expect(d('9:30')?.time).toBe('09:30');
  });

  it('parses ordinal intervals like "every 3rd day"', () => {
    expect(parseDatePhrase('every 3rd day', ctx)?.recurrence).toMatchObject({
      freq: 'day',
      interval: 3,
    });
    expect(parseDatePhrase('every 2nd week', ctx)?.recurrence).toMatchObject({
      freq: 'week',
      interval: 2,
    });
  });

  it('ignores Object.prototype names', () => {
    expect(findDate('fix constructor bug', ctx)).toBeNull();
    expect(findDate('every __proto__', ctx)).toBeNull();
  });
});
