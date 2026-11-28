import { describe, expect, it } from 'vitest';
import { createTask, defaultSettings, defaultWorkspace, newId } from './factory';

describe('factories', () => {
  it('creates a default workspace with Inbox (Work) and Personal (Personal) projects', () => {
    const ws = defaultWorkspace('2026-11-28T12:00:00.000Z');
    const projects = Object.values(ws.projects);
    const inbox = projects.find((p) => p.isInbox);
    const personal = projects.find((p) => p.name === 'Personal');
    expect(inbox?.name).toBe('Inbox');
    expect(inbox?.timeMapId).toBe('work');
    expect(personal?.timeMapId).toBe('personal');
    expect(ws.version).toBe(1);
  });

  it('has the spec defaults in settings', () => {
    const s = defaultSettings();
    expect(s.scheduler.timeZone).toBe('America/New_York');
    expect(s.scheduler.defaultDurationMin).toBe(30);
    expect(s.scheduler.bufferMin).toBe(10);
    expect(s.scheduler.lunch).toEqual({ start: '12:30', end: '13:30' });
    expect(s.scheduler.maxTaskMinutesPerDay).toBe(300);
    expect(s.scheduler.chunkThresholdMin).toBe(120);
    expect(s.scheduler.chunkMinMin).toBe(30);
    expect(s.scheduler.chunkMaxMin).toBe(120);
    expect(s.scheduler.previewFirst).toBe(false);
    expect(s.scheduler.freeBusyDefence).toBe(false);
    expect(s.scheduler.freeBusyFlipWorkHours).toBe(24);
    expect(s.scheduler.habitsEnabled).toBe(false);
    expect(s.scheduler.customTimeMapsEnabled).toBe(false);
    expect(s.dailyGoal).toBe(5);
    expect(s.weeklyGoal).toBe(25);
    expect(s.sync.pollMinutes).toBe(3);
    expect(s.sync.windowPastDays).toBe(1);
    expect(s.sync.windowFutureDays).toBe(14);
    const work = s.scheduler.timeMaps.find((m) => m.id === 'work');
    expect(work?.windows).toEqual([{ days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' }]);
    const personal = s.scheduler.timeMaps.find((m) => m.id === 'personal');
    expect(personal?.windows).toEqual([
      { days: [1, 2, 3, 4, 5], start: '18:00', end: '21:00' },
      { days: [0, 6], start: '10:00', end: '18:00' },
    ]);
  });

  it('creates a task with sane defaults and overrides', () => {
    const t = createTask(
      { title: 'Write report', projectId: 'p1' },
      '2026-11-28T12:00:00.000Z',
      () => 'id1',
    );
    expect(t).toMatchObject({
      id: 'id1',
      title: 'Write report',
      projectId: 'p1',
      priority: 4,
      labels: [],
      due: null,
      completed: false,
      autoSchedule: true,
      createdAt: '2026-11-28T12:00:00.000Z',
    });
  });

  it('generates unique ids', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newId()));
    expect(ids.size).toBe(50);
  });
});
