import { describe, expect, it } from 'vitest';
import { defaultWorkspace } from '../domain/factory';
import type { Habit, Workspace } from '../domain/models';
import * as A from '../domain/actions';
import {
  GOOGLE_COLORS,
  addTimeMap,
  backupFilename,
  deleteTimeMap,
  describeDays,
  draftToHabit,
  dueFromPhrase,
  habitToDraft,
  outlookStatus,
  parseHours,
  parseWhole,
  recentLog,
  renameTimeMap,
  setTimeMapWindows,
  timeZoneOptions,
  validateChunks,
  validateRange,
  validateWindows,
} from './optionsForm';

const NOW = '2026-11-30T13:00:00.000Z';
const ws0 = (): Workspace => defaultWorkspace(NOW);

describe('GOOGLE_COLORS', () => {
  it('lists the 11 Google event colours by id', () => {
    expect(GOOGLE_COLORS).toHaveLength(11);
    expect(GOOGLE_COLORS[0]).toEqual({ id: '1', name: 'Lavender' });
    expect(GOOGLE_COLORS[8]).toEqual({ id: '9', name: 'Blueberry' });
    expect(GOOGLE_COLORS[10]).toEqual({ id: '11', name: 'Tomato' });
  });
});

describe('parseWhole', () => {
  it('accepts whole numbers in range', () => {
    expect(parseWhole('45', 5, 1440)).toEqual({ ok: true, value: 45 });
    expect(parseWhole(' 0 ', 0, 120)).toEqual({ ok: true, value: 0 });
  });
  it('rejects empty, fractional and out-of-range input with a message', () => {
    expect(parseWhole('', 5, 10)).toEqual({ ok: false, error: 'Enter a number.' });
    expect(parseWhole('abc', 5, 10)).toEqual({ ok: false, error: 'Enter a number.' });
    expect(parseWhole('7.5', 5, 10)).toEqual({ ok: false, error: 'Use a whole number.' });
    expect(parseWhole('4', 5, 10)).toEqual({ ok: false, error: 'Use a value from 5 to 10.' });
    expect(parseWhole('11', 5, 10)).toEqual({ ok: false, error: 'Use a value from 5 to 10.' });
  });
});

describe('parseHours', () => {
  it('converts hours to whole minutes within the allowed minute range', () => {
    expect(parseHours('5', 15, 1440)).toEqual({ ok: true, value: 300 });
    expect(parseHours('2.5', 15, 1440)).toEqual({ ok: true, value: 150 });
  });
  it('rejects values outside the range', () => {
    expect(parseHours('0.1', 15, 1440)).toEqual({
      ok: false,
      error: 'Use a value from 0.25 to 24 hours.',
    });
    expect(parseHours('25', 15, 1440).ok).toBe(false);
    expect(parseHours('', 15, 1440)).toEqual({ ok: false, error: 'Enter a number.' });
  });
});

describe('validateRange / validateWindows / validateChunks', () => {
  it('needs the end after the start', () => {
    expect(validateRange('09:00', '17:00')).toBeNull();
    expect(validateRange('17:00', '09:00')).toBe('End must be after start.');
    expect(validateRange('09:00', '09:00')).toBe('End must be after start.');
    expect(validateRange('', '09:00')).toBe('Enter a start and an end time.');
  });
  it('checks each window: days and times', () => {
    expect(
      validateWindows([
        { days: [1, 2], start: '09:00', end: '12:00' },
        { days: [], start: '09:00', end: '12:00' },
        { days: [3], start: '13:00', end: '12:00' },
      ]),
    ).toEqual([null, 'Pick at least one day.', 'End must be after start.']);
  });
  it('needs the shortest chunk to be no longer than the longest', () => {
    expect(validateChunks(30, 120)).toBeNull();
    expect(validateChunks(60, 60)).toBeNull();
    expect(validateChunks(90, 60)).toBe(
      "The shortest chunk can't be longer than the longest (60 min).",
    );
    expect(validateChunks(90, 60, 'max')).toBe(
      "The longest chunk can't be shorter than the shortest (90 min).",
    );
  });
});

describe('timeZoneOptions', () => {
  it('uses the supported list, sorted, and always includes the current zone', () => {
    const list = timeZoneOptions('Mars/Base', () => ['Europe/Paris', 'America/New_York']);
    expect(list).toEqual(['America/New_York', 'Europe/Paris', 'Mars/Base']);
  });
  it('falls back to a built-in list when the browser has none', () => {
    const list = timeZoneOptions('America/New_York', () => {
      throw new Error('unsupported');
    });
    expect(list).toContain('America/Los_Angeles');
    expect(list).toContain('Europe/London');
    expect(list).toContain('UTC');
    expect(new Set(list).size).toBe(list.length);
  });
});

describe('describeDays', () => {
  it('summarises weekday sets Monday first', () => {
    expect(describeDays([1, 2, 3, 4, 5])).toBe('Mon–Fri');
    expect(describeDays([0, 6])).toBe('Sat, Sun');
    expect(describeDays([5, 1, 3])).toBe('Mon, Wed, Fri');
    expect(describeDays([0, 1, 2, 3, 4, 5, 6])).toBe('Every day');
    expect(describeDays([])).toBe('No days');
  });
});

describe('habit drafts', () => {
  const habit: Habit = {
    id: 'h1',
    title: 'Run',
    days: [1, 3, 5],
    idealTime: '07:00',
    windowStart: '06:00',
    windowEnd: '09:00',
    durationMin: 45,
    minDurationMin: 30,
    enabled: true,
    skipped: [],
    deleted: [],
    timeMapId: null,
  };

  it('round-trips a habit through a draft', () => {
    const d = habitToDraft(habit);
    expect(d).toMatchObject({ title: 'Run', durationMin: '45', minDurationMin: '30' });
    expect(draftToHabit(d)).toEqual({
      ok: true,
      value: {
        title: 'Run',
        days: [1, 3, 5],
        idealTime: '07:00',
        windowStart: '06:00',
        windowEnd: '09:00',
        durationMin: 45,
        minDurationMin: 30,
        enabled: true,
      },
    });
  });

  it('starts a new draft with sensible defaults', () => {
    const d = habitToDraft();
    expect(d.title).toBe('');
    expect(d.days).toEqual([1, 2, 3, 4, 5]);
    expect(draftToHabit({ ...d, title: 'Read' }).ok).toBe(true);
  });

  it('reports every problem by field', () => {
    const r = draftToHabit({
      ...habitToDraft(habit),
      title: '  ',
      days: [],
      windowStart: '10:00',
      windowEnd: '09:00',
      durationMin: '3',
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toMatchObject({
      title: 'Give the habit a name.',
      days: 'Pick at least one day.',
      window: 'End must be after start.',
      durationMin: 'Use a value from 5 to 1440.',
    });
  });

  it('needs the ideal time inside the window, the minimum ≤ duration, and room for it', () => {
    const base = habitToDraft(habit);
    const outside = draftToHabit({ ...base, idealTime: '10:00' });
    expect(!outside.ok && outside.errors.idealTime).toBe('Pick a time inside the window.');
    const bigMin = draftToHabit({ ...base, minDurationMin: '60' });
    expect(!bigMin.ok && bigMin.errors.minDurationMin).toBe(
      "The minimum can't be longer than the duration.",
    );
    const tooLong = draftToHabit({ ...base, windowEnd: '06:20', idealTime: '06:00' });
    expect(!tooLong.ok && tooLong.errors.minDurationMin).toBe(
      'The window is too short for the minimum duration.',
    );
  });
});

describe('time maps', () => {
  it('adds a custom map with a trimmed name and default weekday window', () => {
    const ws = addTimeMap(ws0(), '  Deep work ', 'deep');
    const map = ws.settings.scheduler.timeMaps.find((m) => m.id === 'deep');
    expect(map).toEqual({
      id: 'deep',
      name: 'Deep work',
      windows: [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '12:00' }],
    });
  });

  it('ignores a blank name', () => {
    const ws = ws0();
    expect(addTimeMap(ws, '   ', 'x')).toBe(ws);
  });

  it('renames and replaces windows', () => {
    let ws = addTimeMap(ws0(), 'Admin', 'admin');
    ws = renameTimeMap(ws, 'admin', 'Admin time');
    ws = setTimeMapWindows(ws, 'admin', [{ days: [5], start: '16:00', end: '18:00' }]);
    expect(ws.settings.scheduler.timeMaps.find((m) => m.id === 'admin')).toEqual({
      id: 'admin',
      name: 'Admin time',
      windows: [{ days: [5], start: '16:00', end: '18:00' }],
    });
    expect(renameTimeMap(ws, 'admin', ' ')).toBe(ws);
  });

  it("deletes a custom map and moves its users back to defaults; Work and Personal can't be deleted", () => {
    let ws = addTimeMap(ws0(), 'Deep', 'deep');
    const r = A.addProject(ws, { name: 'Thesis', timeMapId: 'deep' }, { now: NOW });
    ws = r.ws;
    const l = A.addLabel(ws, { name: 'focus', timeMapId: 'deep' }, { now: NOW });
    ws = l.ws;
    const h = A.addHabit(
      ws,
      {
        title: 'Write',
        days: [1],
        idealTime: '09:00',
        windowStart: '08:00',
        windowEnd: '11:00',
        durationMin: 60,
        minDurationMin: 30,
        timeMapId: 'deep',
      },
      { now: NOW },
    );
    ws = h.ws;
    const out = deleteTimeMap(ws, 'deep');
    expect(out.settings.scheduler.timeMaps.map((m) => m.id)).toEqual(['work', 'personal']);
    expect(out.projects[r.project.id]?.timeMapId).toBe('work');
    expect(out.labels[l.label.id]?.timeMapId).toBeNull();
    expect(out.habits[h.habit.id]?.timeMapId).toBeNull();

    expect(deleteTimeMap(out, 'work')).toBe(out);
    expect(deleteTimeMap(out, 'personal')).toBe(out);
    expect(deleteTimeMap(out, 'missing')).toBe(out);
  });
});

describe('backupFilename', () => {
  it('names the file with the local date', () => {
    expect(backupFilename('2026-12-01T03:00:00.000Z', 'America/New_York')).toBe(
      '1-2task-backup-2026-11-30.json',
    );
  });
});

describe('dueFromPhrase', () => {
  it('builds a Due from a date phrase', () => {
    expect(dueFromPhrase('tomorrow', '2026-11-30')).toEqual({ date: '2026-12-01' });
    expect(dueFromPhrase('dec 3 5pm', '2026-11-30')).toEqual({ date: '2026-12-03', time: '17:00' });
  });
  it('keeps the phrase for recurring dates', () => {
    const d = dueFromPhrase('every mon', '2026-11-30');
    expect(d?.date).toBe('2026-11-30');
    expect(d?.string).toBe('every mon');
    expect(d?.recurrence?.freq).toBe('week');
  });
  it('returns null for blanks and non-dates', () => {
    expect(dueFromPhrase('', '2026-11-30')).toBeNull();
    expect(dueFromPhrase('no date', '2026-11-30')).toBeNull();
    expect(dueFromPhrase('banana', '2026-11-30')).toBeNull();
  });
});

describe('recentLog', () => {
  it('returns the last n entries newest first', () => {
    const log = Array.from({ length: 60 }, (_, i) => i);
    const out = recentLog(log, 50);
    expect(out).toHaveLength(50);
    expect(out[0]).toBe(59);
    expect(out[49]).toBe(10);
    expect(log[0]).toBe(0);
  });
});

describe('outlookStatus', () => {
  it('explains each state', () => {
    expect(outlookStatus('ok', true, 'artifact')).toMatchObject({ label: 'OK', tone: 'ok' });
    expect(outlookStatus('unavailable', true, 'artifact')).toMatchObject({
      label: 'Unavailable',
      tone: 'warn',
    });
    expect(outlookStatus('off', false, 'artifact')).toMatchObject({ label: 'Off', tone: '' });
    expect(outlookStatus('ok', false, 'artifact')).toMatchObject({ label: 'Off' });
    expect(outlookStatus('unknown', true, 'artifact')).toMatchObject({ label: 'Not checked yet' });
    expect(outlookStatus('unavailable', true, 'web')).toMatchObject({ label: 'Unavailable' });
    expect(outlookStatus('unavailable', true, 'web').detail).toMatch(/claude\.ai/);
  });
});
