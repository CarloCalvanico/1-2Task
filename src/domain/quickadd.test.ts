import { describe, expect, it } from 'vitest';
import { parseQuickAdd, type QuickAddContext } from './quickadd';
import { createLabel, createProject, createSection } from './factory';

const work = createProject({ id: 'p-work', name: 'Work' });
const home = createProject({ id: 'p-home', name: 'Home Renovation' });
const inbox = createProject({ id: 'inbox', name: 'Inbox', isInbox: true });
const meetings = createSection({ id: 's-meet', name: 'Meetings', projectId: 'p-work' });
const backlog = createSection({ id: 's-back', name: 'Backlog', projectId: 'p-home' });
const errands = createLabel({ id: 'l-err', name: 'errands' });

const ctx: QuickAddContext = {
  today: '2026-11-28',
  nowMinutes: 600,
  projects: [inbox, work, home],
  sections: [meetings, backlog],
  labels: [errands],
};

describe('parseQuickAdd', () => {
  it('returns the plain title when there are no tokens', () => {
    const r = parseQuickAdd('Buy milk', ctx);
    expect(r.title).toBe('Buy milk');
    expect(r.tokens).toEqual([]);
    expect(r.confidence).toBe(1);
  });

  it('parses project, section, labels, priority and date', () => {
    const r = parseQuickAdd('Prepare slides #Work /Meetings @errands %deep p1 tomorrow 5pm', ctx);
    expect(r.title).toBe('Prepare slides');
    expect(r.projectId).toBe('p-work');
    expect(r.sectionId).toBe('s-meet');
    expect(r.labels).toEqual(['errands', 'deep']);
    expect(r.priority).toBe(1);
    expect(r.due).toEqual({ date: '2026-11-29', time: '17:00' });
    expect(r.tokens.map((t) => t.type).sort()).toEqual(
      ['date', 'label', 'label', 'priority', 'project', 'section'].sort(),
    );
  });

  it('matches multi-word project names and their sections', () => {
    const r = parseQuickAdd('Paint wall #Home Renovation /Backlog', ctx);
    expect(r.projectId).toBe('p-home');
    expect(r.sectionId).toBe('s-back');
    expect(r.title).toBe('Paint wall');
  });

  it('keeps an unknown project or section as a new name', () => {
    const r = parseQuickAdd('Plan trip #Travel /Ideas', ctx);
    expect(r.projectId).toBeUndefined();
    expect(r.projectName).toBe('Travel');
    expect(r.sectionName).toBe('Ideas');
    expect(r.tokens.find((t) => t.type === 'project')?.unknown).toBe(true);
  });

  it('gives token offsets that point at the original text, for highlighting', () => {
    const input = 'Call Sam #Work tomorrow';
    const r = parseQuickAdd(input, ctx);
    for (const t of r.tokens) expect(input.slice(t.start, t.end)).toBe(t.text);
    expect(r.tokens.find((t) => t.type === 'date')?.text).toBe('tomorrow');
  });

  it('parses durations', () => {
    expect(parseQuickAdd('Write report 30m', ctx).durationMin).toBe(30);
    expect(parseQuickAdd('Write report 1h30', ctx).durationMin).toBe(90);
    expect(parseQuickAdd('Write report 1h30m', ctx).durationMin).toBe(90);
    expect(parseQuickAdd('Write report 2h', ctx).durationMin).toBe(120);
    expect(parseQuickAdd('Write report for 45m', ctx).durationMin).toBe(45);
    expect(parseQuickAdd('Write report for 45 minutes', ctx).durationMin).toBe(45);
    expect(parseQuickAdd('Write report for 1 hour', ctx).durationMin).toBe(60);
    expect(parseQuickAdd('Write report 45min', ctx).title).toBe('Write report');
  });

  it('turns a time range into due time plus duration', () => {
    const r = parseQuickAdd('Standup tomorrow 9:30-10:00', ctx);
    expect(r.due).toEqual({ date: '2026-11-29', time: '09:30' });
    expect(r.durationMin).toBe(30);
    expect(r.title).toBe('Standup');
  });

  it('parses a deadline in braces', () => {
    const r = parseQuickAdd('Tax return {jan 15} p2', ctx);
    expect(r.deadline).toBe('2027-01-15');
    expect(r.priority).toBe(2);
    expect(r.title).toBe('Tax return');
  });

  it('flags an unparseable deadline and lowers confidence', () => {
    const r = parseQuickAdd('Tax return {whenever}', ctx);
    expect(r.deadline).toBeUndefined();
    expect(r.confidence).toBeLessThan(0.7);
  });

  it('parses a reminder', () => {
    expect(parseQuickAdd('Dentist tomorrow 3pm !30m', ctx).reminderMinutes).toEqual([30]);
    expect(parseQuickAdd('Dentist tomorrow 3pm !1h', ctx).reminderMinutes).toEqual([60]);
    expect(parseQuickAdd('Flight !1d', ctx).reminderMinutes).toEqual([1440]);
  });

  it('parses recurring dates and keeps the phrase', () => {
    const r = parseQuickAdd('Water plants every other fri #Home Renovation', ctx);
    expect(r.title).toBe('Water plants');
    expect(r.due?.recurrence).toMatchObject({ freq: 'week', interval: 2, byWeekday: [5] });
    expect(r.due?.string).toBe('every other fri');
    expect(r.due?.date).toBe('2026-12-11');
  });

  it('supports "no date"', () => {
    const r = parseQuickAdd('Someday maybe no date', ctx);
    expect(r.due).toBeNull();
    expect(r.title).toBe('Someday maybe');
  });

  it('uses the last priority token and ignores p5 or words like "pp1"', () => {
    expect(parseQuickAdd('x p3 p2', ctx).priority).toBe(2);
    expect(parseQuickAdd('Fix p5 bug', ctx).priority).toBeUndefined();
    expect(parseQuickAdd('pp1 thing', ctx).title).toBe('pp1 thing');
  });

  it('does not treat dates like 3/1 as sections', () => {
    const r = parseQuickAdd('Pay rent 3/1', ctx);
    expect(r.sectionName).toBeUndefined();
    expect(r.due?.date).toBe('2027-03-01');
  });

  it('lowers confidence when date-like words are left in the title', () => {
    const r = parseQuickAdd('Meet Ana tomorow at 5', ctx);
    expect(r.confidence).toBeLessThan(0.7);
    expect(r.issues.length).toBeGreaterThan(0);
  });

  it('lowers confidence when the title is empty', () => {
    expect(parseQuickAdd('tomorrow #Work', ctx).confidence).toBeLessThan(0.7);
  });

  it('does not count email addresses as labels', () => {
    const r = parseQuickAdd('Email ana@example.com', ctx);
    expect(r.labels).toEqual([]);
    expect(r.title).toBe('Email ana@example.com');
  });
});

describe('review regressions', () => {
  it('does not turn #<number> into a project', () => {
    const r = parseQuickAdd('Review PR #42', ctx);
    expect(r.projectName).toBeUndefined();
    expect(r.title).toBe('Review PR #42');
  });

  it("treats /Section as new when the project is new, never borrowing another project's section", () => {
    const r = parseQuickAdd('Plan #Travel /Meetings', ctx);
    expect(r.sectionId).toBeUndefined();
    expect(r.sectionName).toBe('Meetings');
  });

  it('does not lower confidence for ordinary words that resemble date words', () => {
    for (const title of [
      'Watch movie',
      'Patch the fridge',
      'Plan the event',
      'Count money',
      'Fix the warning',
    ]) {
      expect(parseQuickAdd(title, ctx).confidence).toBe(1);
    }
    expect(parseQuickAdd('Call mom tomorow', ctx).confidence).toBeLessThan(0.7);
  });
});
