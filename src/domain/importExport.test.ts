import { describe, expect, it } from 'vitest';
import type { Due, Task, Workspace } from './models';
import {
  createFilter,
  createLabel,
  createProject,
  createSection,
  createTask,
  defaultSettings,
  defaultWorkspace,
  INBOX_ID,
  PERSONAL_ID,
} from './factory';
import { ImportError, exportJSON, importJSON, importTodoistCSV } from './importExport';

const NOW = '2026-11-28T15:00:00.000Z';
const LATER = '2026-11-29T10:00:00.000Z';

function sampleWorkspace(): Workspace {
  const ws = defaultWorkspace(NOW);
  const work = createProject({ id: 'p-work', name: 'Work', order: 2, color: 'red' });
  const section = createSection({ id: 's-1', projectId: 'p-work', name: 'Doing', order: 0 });
  const parent = createTask(
    {
      id: 't-1',
      title: 'Write report',
      projectId: 'p-work',
      sectionId: 's-1',
      priority: 1,
      labels: ['deep'],
      due: {
        date: '2026-12-11',
        time: '15:00',
        string: 'every other fri 3pm',
        recurrence: {
          freq: 'week',
          interval: 2,
          fromCompletion: false,
          byWeekday: [5],
          time: '15:00',
        },
      },
      deadline: '2026-12-31',
      durationMin: 90,
      reminders: [{ id: 'r-1', minutesBefore: 30, firedFor: '2026-12-11' }],
      comments: [{ id: 'c-1', text: 'see **doc**', createdAt: NOW }],
      history: [{ at: NOW, dueDate: '2026-11-27' }],
    },
    NOW,
  );
  const child = createTask(
    { id: 't-2', title: 'Outline', projectId: 'p-work', sectionId: 's-1', parentId: 't-1' },
    NOW,
  );
  const inboxTask = createTask(
    { id: 't-3', title: 'Done thing', projectId: INBOX_ID, completed: true, completedAt: NOW },
    NOW,
  );
  return {
    ...ws,
    projects: { ...ws.projects, [work.id]: work },
    sections: { [section.id]: section },
    tasks: { [parent.id]: parent, [child.id]: child, [inboxTask.id]: inboxTask },
    labels: { 'l-1': createLabel({ id: 'l-1', name: 'deep', timeMapId: 'work' }) },
    filters: { 'f-1': createFilter({ id: 'f-1', name: 'Urgent', query: 'p1 & today' }) },
    blocks: {
      'b-1': {
        id: 'b-1',
        taskId: 't-1',
        start: '2026-12-11T20:00:00.000Z',
        end: '2026-12-11T21:30:00.000Z',
        pinned: true,
        locked: false,
        source: 'auto',
        missedCount: 1,
        busy: false,
      },
      'b-2': {
        id: 'b-2',
        taskId: 'habit:h-1',
        start: '2026-11-30T17:30:00.000Z',
        end: '2026-11-30T18:00:00.000Z',
        pinned: false,
        locked: false,
        source: 'auto',
        habitId: 'h-1',
        habitDate: '2026-11-30',
      },
    },
    habits: {
      'h-1': {
        id: 'h-1',
        title: 'Lunch walk',
        days: [1, 2, 3, 4, 5],
        idealTime: '12:30',
        windowStart: '12:00',
        windowEnd: '14:00',
        durationMin: 30,
        minDurationMin: 15,
        enabled: true,
        skipped: ['2026-11-27'],
        deleted: [],
        timeMapId: null,
      },
    },
  };
}

function backup(workspace: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ app: '1-2task', version: 1, exportedAt: NOW, workspace, ...extra });
}

describe('exportJSON', () => {
  it('wraps the workspace in an envelope', () => {
    const ws = sampleWorkspace();
    const parsed: unknown = JSON.parse(exportJSON(ws, NOW));
    expect(parsed).toEqual({ app: '1-2task', version: 1, exportedAt: NOW, workspace: ws });
  });

  it('round-trips through importJSON unchanged', () => {
    const ws = sampleWorkspace();
    expect(importJSON(exportJSON(ws, NOW), LATER)).toEqual(ws);
  });

  it('round-trips the default workspace', () => {
    const ws = defaultWorkspace(NOW);
    expect(importJSON(exportJSON(ws, NOW), LATER)).toEqual(ws);
  });
});

describe('importJSON: file-level validation', () => {
  it('rejects text that is not JSON', () => {
    expect(() => importJSON('{nope', NOW)).toThrow(ImportError);
    expect(() => importJSON('{nope', NOW)).toThrow(/not valid JSON/i);
  });

  it('rejects JSON that is not an object', () => {
    expect(() => importJSON('[1,2]', NOW)).toThrow(/expected a JSON object/);
    expect(() => importJSON('42', NOW)).toThrow(ImportError);
  });

  it('rejects another app’s file', () => {
    expect(() => importJSON(JSON.stringify({ app: 'todoist', workspace: {} }), NOW)).toThrow(
      /not a 1-2Task backup/i,
    );
  });

  it('rejects a backup from a newer format version', () => {
    expect(() => importJSON(backup({}, { version: 2 }), NOW)).toThrow(/newer version/);
  });

  it('rejects an unsupported workspace version', () => {
    expect(() => importJSON(backup({ version: 3 }), NOW)).toThrow(/workspace version/);
  });

  it('rejects an object without a workspace', () => {
    expect(() => importJSON(JSON.stringify({ hello: 'world' }), NOW)).toThrow(/no workspace/i);
  });

  it('rejects a workspace that is not an object', () => {
    expect(() => importJSON(backup([]), NOW)).toThrow(/workspace must be an object/);
  });

  it('accepts a bare workspace without the envelope', () => {
    const ws = sampleWorkspace();
    expect(importJSON(JSON.stringify(ws), NOW)).toEqual(ws);
  });

  it('rejects collections that are not objects keyed by id', () => {
    expect(() => importJSON(backup({ tasks: [] }), NOW)).toThrow(/tasks must be an object/);
    expect(() => importJSON(backup({ tasks: { a: 'x' } }), NOW)).toThrow(
      /tasks\.a must be an object/,
    );
  });

  it('fills missing collections and settings', () => {
    const ws = importJSON(backup({}), NOW);
    expect(ws.version).toBe(1);
    expect(ws.tasks).toEqual({});
    expect(ws.sections).toEqual({});
    expect(ws.labels).toEqual({});
    expect(ws.filters).toEqual({});
    expect(ws.blocks).toEqual({});
    expect(ws.habits).toEqual({});
    expect(ws.settings).toEqual(defaultSettings());
    const inboxes = Object.values(ws.projects).filter((p) => p.isInbox);
    expect(inboxes).toHaveLength(1);
    expect(inboxes[0]).toMatchObject({ id: INBOX_ID, name: 'Inbox', timeMapId: 'work' });
  });
});

describe('importJSON: tasks', () => {
  const minimal = (task: Record<string, unknown>): string =>
    backup({
      projects: { inbox: { id: 'inbox', name: 'Inbox', isInbox: true } },
      tasks: { a: task },
    });

  it('fills missing optional fields with factory defaults and takes the id from the key', () => {
    const ws = importJSON(minimal({ title: 'Hello', projectId: 'inbox' }), NOW);
    expect(ws.tasks.a).toEqual(createTask({ id: 'a', title: 'Hello', projectId: 'inbox' }, NOW));
  });

  it('treats null in a non-nullable optional field as missing', () => {
    const ws = importJSON(minimal({ title: 'Hello', projectId: 'inbox', description: null }), NOW);
    expect(ws.tasks.a?.description).toBe('');
  });

  it('requires a title', () => {
    expect(() => importJSON(minimal({ projectId: 'inbox' }), NOW)).toThrow(
      /tasks\.a\.title is missing/,
    );
    expect(() => importJSON(minimal({ title: 5, projectId: 'inbox' }), NOW)).toThrow(
      /tasks\.a\.title must be a string/,
    );
  });

  it('rejects a bad priority, label list, due or recurrence', () => {
    expect(() => importJSON(minimal({ title: 'x', priority: 7 }), NOW)).toThrow(
      /tasks\.a\.priority must be one of 1, 2, 3, 4/,
    );
    expect(() => importJSON(minimal({ title: 'x', labels: 'home' }), NOW)).toThrow(/labels/);
    expect(() => importJSON(minimal({ title: 'x', due: { date: '2026-13-01' } }), NOW)).toThrow(
      /tasks\.a\.due\.date must be a date \(YYYY-MM-DD\)/,
    );
    expect(() => importJSON(minimal({ title: 'x', due: 'tomorrow' }), NOW)).toThrow(
      /tasks\.a\.due must be an object or null/,
    );
    expect(() =>
      importJSON(minimal({ title: 'x', due: { date: '2026-12-01', time: '25:00' } }), NOW),
    ).toThrow(/due\.time must be a time/);
    expect(() =>
      importJSON(
        minimal({ title: 'x', due: { date: '2026-12-01', recurrence: { freq: 'hourly' } } }),
        NOW,
      ),
    ).toThrow(/due\.recurrence\.freq must be one of/);
    expect(() =>
      importJSON(
        minimal({
          title: 'x',
          due: { date: '2026-12-01', recurrence: { freq: 'day', interval: 0 } },
        }),
        NOW,
      ),
    ).toThrow(/interval must be a positive whole number/);
    expect(() =>
      importJSON(
        minimal({
          title: 'x',
          due: { date: '2026-12-01', recurrence: { freq: 'week', byWeekday: [7] } },
        }),
        NOW,
      ),
    ).toThrow(/byWeekday/);
  });

  it('keeps every recurrence field and rejects malformed ones', () => {
    const recurrence = {
      freq: 'year',
      interval: 2,
      fromCompletion: true,
      byWeekday: [3],
      byMonthDay: [-1, 15],
      bySetPos: -1,
      byMonth: [1, 7],
      time: '09:30',
      start: '2026-12-01',
      until: '2030-12-31',
    };
    const ws = importJSON(minimal({ title: 'x', due: { date: '2026-12-01', recurrence } }), NOW);
    expect(ws.tasks.a?.due?.recurrence).toEqual(recurrence);
    const bad = (r: unknown): string =>
      minimal({ title: 'x', due: { date: '2026-12-01', recurrence: r } });
    expect(() => importJSON(bad('daily'), NOW)).toThrow(/due\.recurrence must be an object/);
    expect(() => importJSON(bad({ freq: 'month', bySetPos: 0 }), NOW)).toThrow(/bySetPos/);
    expect(() => importJSON(bad({ freq: 'month', byMonthDay: [0] }), NOW)).toThrow(/byMonthDay/);
    expect(() => importJSON(bad({ freq: 'year', byMonth: [13] }), NOW)).toThrow(/byMonth/);
  });

  it('fills recurrence defaults (interval 1, every not every!)', () => {
    const ws = importJSON(
      minimal({ title: 'x', due: { date: '2026-12-01', recurrence: { freq: 'day' } } }),
      NOW,
    );
    expect(ws.tasks.a?.due).toEqual({
      date: '2026-12-01',
      recurrence: { freq: 'day', interval: 1, fromCompletion: false },
    });
  });

  it('validates nested reminders, comments and history', () => {
    expect(() =>
      importJSON(minimal({ title: 'x', reminders: [{ id: 'r', minutesBefore: 'soon' }] }), NOW),
    ).toThrow(/tasks\.a\.reminders\[0\]\.minutesBefore must be a number/);
    expect(() => importJSON(minimal({ title: 'x', comments: {} }), NOW)).toThrow(
      /comments must be a list/,
    );
    expect(() => importJSON(minimal({ title: 'x', comments: ['hi'] }), NOW)).toThrow(
      /comments\[0\] must be an object/,
    );
    expect(() => importJSON(minimal({ title: 'x', history: [{ at: 'yesterday' }] }), NOW)).toThrow(
      /history\[0\]\.at must be an ISO timestamp/,
    );
    const ws = importJSON(
      minimal({
        title: 'x',
        reminders: [{ minutesBefore: 10 }],
        comments: [{ text: 'hi' }],
        history: [{ at: NOW }],
      }),
      LATER,
    );
    const t = ws.tasks.a as Task;
    expect(t.reminders[0]?.minutesBefore).toBe(10);
    expect(typeof t.reminders[0]?.id).toBe('string');
    expect(t.comments[0]).toMatchObject({ text: 'hi', createdAt: LATER });
    expect(t.history).toEqual([{ at: NOW }]);
  });

  it('repairs dangling references', () => {
    const ws = importJSON(
      backup({
        projects: { p: { id: 'p', name: 'P' } },
        sections: {
          s: { id: 's', projectId: 'p', name: 'S' },
          gone: { id: 'gone', projectId: 'missing', name: 'Orphan' },
        },
        tasks: {
          a: { id: 'a', title: 'A', projectId: 'missing', sectionId: 'nope', parentId: 'nope' },
          b: { id: 'b', title: 'B', projectId: 'p', sectionId: 's', parentId: 'b' },
          c: { id: 'c', title: 'C', projectId: INBOX_ID, sectionId: 's' },
          d: { id: 'd', title: 'D' },
        },
        blocks: {
          x: { id: 'x', taskId: 'zzz', start: NOW, end: LATER },
          y: { id: 'y', taskId: 'b', start: NOW, end: LATER },
          h: { id: 'h', taskId: 'habit:gone', habitId: 'gone', start: NOW, end: LATER },
        },
      }),
      NOW,
    );
    expect(ws.tasks.a).toMatchObject({ projectId: INBOX_ID, sectionId: null, parentId: null });
    expect(ws.tasks.b).toMatchObject({ projectId: 'p', sectionId: 's', parentId: null });
    // section s belongs to project p, not the inbox
    expect(ws.tasks.c?.sectionId).toBeNull();
    expect(ws.tasks.d?.projectId).toBe(INBOX_ID);
    expect(Object.keys(ws.sections)).toEqual(['s']);
    expect(Object.keys(ws.blocks)).toEqual(['y']);
    expect(ws.blocks.y).toMatchObject({ pinned: false, locked: false, source: 'auto' });
  });
});

describe('importJSON: parent cycles', () => {
  it('breaks task and project parent cycles', () => {
    const ws = importJSON(
      backup({
        projects: {
          p: { id: 'p', name: 'P', parentId: 'q' },
          q: { id: 'q', name: 'Q', parentId: 'p' },
        },
        tasks: {
          a: { id: 'a', title: 'A', parentId: 'c' },
          b: { id: 'b', title: 'B', parentId: 'a' },
          c: { id: 'c', title: 'C', parentId: 'b' },
          d: { id: 'd', title: 'D', parentId: 'c' },
        },
      }),
      NOW,
    );
    const hasCycle = (start: string, parentOf: (id: string) => string | null): boolean => {
      const seen = new Set<string>();
      for (let id: string | null = start; id !== null; id = parentOf(id)) {
        if (seen.has(id)) return true;
        seen.add(id);
      }
      return false;
    };
    for (const id of Object.keys(ws.tasks)) {
      expect(hasCycle(id, (x) => ws.tasks[x]?.parentId ?? null)).toBe(false);
    }
    for (const id of Object.keys(ws.projects)) {
      expect(hasCycle(id, (x) => ws.projects[x]?.parentId ?? null)).toBe(false);
    }
    // Exactly one link per cycle is cut; the tail task keeps its parent.
    expect(Object.values(ws.tasks).filter((t) => t.parentId === null)).toHaveLength(1);
    expect(ws.tasks.d?.parentId).toBe('c');
    expect(
      [ws.projects.p?.parentId, ws.projects.q?.parentId].filter((x) => x === null),
    ).toHaveLength(1);
  });
});

describe('importJSON: projects and the Inbox', () => {
  it('requires a project name and fills project defaults', () => {
    expect(() => importJSON(backup({ projects: { p: { id: 'p' } } }), NOW)).toThrow(
      /projects\.p\.name is missing/,
    );
    const ws = importJSON(backup({ projects: { p: { name: 'P', parentId: 'ghost' } } }), NOW);
    expect(ws.projects.p).toEqual(createProject({ id: 'p', name: 'P' }));
  });

  it('keeps exactly one Inbox, preferring the one with the Inbox id', () => {
    const ws = importJSON(
      backup({
        projects: {
          a: { id: 'a', name: 'Inbox copy', isInbox: true, order: -5 },
          inbox: { id: 'inbox', name: 'Inbox', isInbox: true, order: 3 },
        },
      }),
      NOW,
    );
    expect(ws.projects.inbox?.isInbox).toBe(true);
    expect(ws.projects.a?.isInbox).toBe(false);
  });

  it('otherwise keeps the Inbox with the lowest order', () => {
    const ws = importJSON(
      backup({
        projects: {
          b: { id: 'b', name: 'B', isInbox: true, order: 4 },
          a: { id: 'a', name: 'A', isInbox: true, order: 1 },
        },
      }),
      NOW,
    );
    expect(ws.projects.a?.isInbox).toBe(true);
    expect(ws.projects.b?.isInbox).toBe(false);
  });

  it('promotes an unflagged project with the Inbox id', () => {
    const ws = importJSON(backup({ projects: { inbox: { id: 'inbox', name: 'Inbox' } } }), NOW);
    expect(ws.projects.inbox?.isInbox).toBe(true);
    expect(Object.keys(ws.projects)).toEqual(['inbox']);
  });

  it('creates an Inbox when there is none', () => {
    const ws = importJSON(
      backup({ projects: { [PERSONAL_ID]: { name: 'Personal', timeMapId: 'personal' } } }),
      NOW,
    );
    expect(ws.projects[INBOX_ID]).toMatchObject({ name: 'Inbox', isInbox: true });
    expect(ws.projects[PERSONAL_ID]?.isInbox).toBe(false);
  });

  it('fills label, filter and habit defaults and validates them', () => {
    const ws = importJSON(
      backup({
        labels: { l: { name: 'home' } },
        filters: { f: { name: 'Today', query: 'today' } },
        habits: {
          h: {
            title: 'Walk',
            days: [1],
            idealTime: '12:00',
            windowStart: '11:00',
            windowEnd: '14:00',
            durationMin: 30,
          },
        },
      }),
      NOW,
    );
    expect(ws.labels.l).toEqual(createLabel({ id: 'l', name: 'home' }));
    expect(ws.filters.f).toEqual(createFilter({ id: 'f', name: 'Today', query: 'today' }));
    expect(ws.habits.h).toMatchObject({
      minDurationMin: 30,
      enabled: true,
      skipped: [],
      deleted: [],
      timeMapId: null,
    });
    expect(() => importJSON(backup({ filters: { f: { name: 'x' } } }), NOW)).toThrow(
      /filters\.f\.query is missing/,
    );
    expect(() =>
      importJSON(
        backup({ blocks: { b: { taskId: 't', start: NOW, end: LATER, source: 'x' } } }),
        NOW,
      ),
    ).toThrow(/blocks\.b\.source must be one of/);
  });
});

describe('importJSON: settings', () => {
  it('merges partial settings over the defaults and drops unknown keys', () => {
    const ws = importJSON(
      backup({
        settings: {
          theme: 'dark',
          dailyGoal: 8,
          bogus: true,
          scheduler: { timeZone: 'Europe/Rome', bufferMin: 'lots', lunch: null, extra: 1 },
          sync: { pollMinutes: 5 },
        },
      }),
      NOW,
    );
    const def = defaultSettings();
    expect(ws.settings).toEqual({
      ...def,
      theme: 'dark',
      dailyGoal: 8,
      scheduler: { ...def.scheduler, timeZone: 'Europe/Rome', lunch: null },
      sync: { ...def.sync, pollMinutes: 5 },
    });
  });

  it('replaces invalid values with defaults', () => {
    const ws = importJSON(
      backup({
        settings: {
          theme: 'neon',
          daysOff: [0, 9, 'x', 6],
          scheduler: {
            timeZone: 'Mars/Olympus',
            lunch: { start: 'noon', end: '13:00' },
            timeMaps: [
              { id: 'work', name: 'Work', windows: [{ days: [1], start: '08:00', end: '16:00' }] },
              { id: 'bad', windows: 'none' },
            ],
          },
        },
      }),
      NOW,
    );
    const def = defaultSettings();
    expect(ws.settings.theme).toBe('system');
    expect(ws.settings.daysOff).toEqual([0, 6]);
    expect(ws.settings.scheduler.timeZone).toBe(def.scheduler.timeZone);
    expect(ws.settings.scheduler.lunch).toEqual(def.scheduler.lunch);
    expect(ws.settings.scheduler.timeMaps).toEqual([
      { id: 'work', name: 'Work', windows: [{ days: [1], start: '08:00', end: '16:00' }] },
    ]);
  });

  it('falls back to the default time maps when none are valid', () => {
    const ws = importJSON(backup({ settings: { scheduler: { timeMaps: [{ id: 1 }] } } }), NOW);
    expect(ws.settings.scheduler.timeMaps).toEqual(defaultSettings().scheduler.timeMaps);
  });
});

// ---------------------------------------------------------------------------------------------
// Todoist CSV

const HEADER =
  'TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE,DURATION,DURATION_UNIT,DEADLINE,DEADLINE_LANG';

const EVERY_OTHER_FRI: Due = {
  date: '2026-12-11',
  string: 'every other fri',
  recurrence: { freq: 'week', interval: 2, fromCompletion: false, byWeekday: [5] },
};

function parseDue(text: string): Due | null {
  const table: Record<string, Due> = {
    tomorrow: { date: '2026-11-29', string: 'tomorrow' },
    'every other fri': EVERY_OTHER_FRI,
    'next friday': { date: '2026-12-04', string: 'next friday' },
  };
  return table[text.trim().toLowerCase()] ?? null;
}

function counter(prefix = 'id'): () => string {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

const SAMPLE_CSV = [
  HEADER,
  'meta,view_style=list,,,,,,,,,,,,',
  'task,Buy milk @errands @Home,"2% please,\nthe big one",1,1,Ann (1),,tomorrow,en,America/New_York,30,minute,,',
  'task,Pick brand,,4,2,,,,,,,,,',
  'task,Compare prices,,3,3,,,,,,,,,',
  'note,Check the coupon,,,,,,,,,,,,',
  ',,,,,,,,,,,,,',
  '',
  'section,Work,,,,,,,,,,,,',
  'task,"Write report, v2",,2,1,,,every other fri,en,,1,day,2026-12-15,en',
  'task,Plan offsite,,,1,,,someday maybe,,,,,next friday,en',
  'weird,Something,,,,,,,,,,,,',
  'note,Book the venue,,,,,,,,,,,,',
].join('\r\n');

function tasksByTitle(ws: Workspace): Record<string, Task> {
  return Object.fromEntries(Object.values(ws.tasks).map((t) => [t.title, t]));
}

describe('importTodoistCSV', () => {
  it("maps PRIORITY as Todoist's CSV docs do: 1 = p1 (highest) … 4 = p4", () => {
    const csv = [HEADER, 'task,One,,1,1,,,,,,,,,', 'task,Four,,4,1,,,,,,,,,'].join('\n');
    const t = tasksByTitle(run(csv).result.workspace);
    expect(t.One?.priority).toBe(1);
    expect(t.Four?.priority).toBe(4);
  });

  function run(csv = SAMPLE_CSV, projectName = 'Imported', workspace?: Workspace) {
    const base = workspace ?? {
      ...defaultWorkspace(NOW),
      labels: { 'l-home': createLabel({ id: 'l-home', name: 'home' }) },
    };
    return {
      base,
      result: importTodoistCSV(csv, {
        workspace: base,
        projectName,
        now: NOW,
        parseDue,
        idGen: counter(),
      }),
    };
  }

  it('creates the target project with the work time map', () => {
    const { result } = run();
    const project = Object.values(result.workspace.projects).find((p) => p.name === 'Imported');
    expect(project).toMatchObject({ timeMapId: 'work', isInbox: false, order: 2 });
    expect(Object.values(result.workspace.projects)).toHaveLength(3);
  });

  it('imports tasks with titles, labels, descriptions, priorities, dates and durations', () => {
    const { result } = run();
    const project = Object.values(result.workspace.projects).find((p) => p.name === 'Imported');
    const t = tasksByTitle(result.workspace);
    expect(Object.keys(t)).toEqual([
      'Buy milk',
      'Pick brand',
      'Compare prices',
      'Write report, v2',
      'Plan offsite',
    ]);
    expect(t['Buy milk']).toMatchObject({
      projectId: project?.id,
      sectionId: null,
      parentId: null,
      labels: ['errands', 'home'],
      description: '2% please,\nthe big one',
      priority: 1,
      due: { date: '2026-11-29', string: 'tomorrow' },
      durationMin: 30,
      deadline: null,
      order: 0,
      createdAt: NOW,
    });
    expect(t['Pick brand']).toMatchObject({ priority: 4, parentId: t['Buy milk']?.id, order: 1 });
    expect(t['Compare prices']).toMatchObject({
      priority: 3,
      parentId: t['Pick brand']?.id,
      order: 2,
    });
    expect(t['Write report, v2']).toMatchObject({
      priority: 2,
      due: EVERY_OTHER_FRI,
      durationMin: 480,
      deadline: '2026-12-15',
      parentId: null,
      order: 3,
    });
    expect(t['Plan offsite']).toMatchObject({
      priority: 4,
      due: null,
      deadline: '2026-12-04',
      order: 4,
    });
  });

  it('creates sections and puts the following tasks in them', () => {
    const { result } = run();
    const sections = Object.values(result.workspace.sections);
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ name: 'Work', order: 0 });
    const t = tasksByTitle(result.workspace);
    expect(t['Write report, v2']?.sectionId).toBe(sections[0]?.id);
    expect(t['Plan offsite']?.sectionId).toBe(sections[0]?.id);
    expect(t['Compare prices']?.sectionId).toBeNull();
  });

  it('attaches notes as comments on the most recent task', () => {
    const { result } = run();
    const t = tasksByTitle(result.workspace);
    expect(t['Compare prices']?.comments).toEqual([
      { id: expect.any(String) as string, text: 'Check the coupon', createdAt: NOW },
    ]);
    expect(t['Plan offsite']?.comments.map((c) => c.text)).toEqual(['Book the venue']);
    expect(t['Buy milk']?.comments).toEqual([]);
  });

  it('creates missing labels once and reuses existing ones case-insensitively', () => {
    const { result } = run();
    const names = Object.values(result.workspace.labels).map((l) => l.name);
    expect(names.sort()).toEqual(['errands', 'home']);
  });

  it('reports counts and warnings', () => {
    const { result } = run();
    expect(result.created).toEqual({ tasks: 5, sections: 1, comments: 2 });
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toMatch(/row 11.*someday maybe/i);
    expect(result.warnings[1]).toMatch(/row 12.*unknown type "weird"/i);
  });

  it('never mutates the input workspace', () => {
    const base = defaultWorkspace(NOW);
    const snapshot = structuredClone(base);
    const { result } = run(SAMPLE_CSV, 'Imported', base);
    expect(base).toEqual(snapshot);
    expect(result.workspace).not.toBe(base);
  });

  it('imports into an existing project (case-insensitive) after its tasks and sections', () => {
    const base = defaultWorkspace(NOW);
    const existing = createTask({ id: 'old', title: 'Old', projectId: PERSONAL_ID, order: 7 }, NOW);
    const sec = createSection({ id: 'old-s', projectId: PERSONAL_ID, name: 'Old', order: 3 });
    const ws = { ...base, tasks: { old: existing }, sections: { 'old-s': sec } };
    const csv = [HEADER, 'section,New,,,,,,,,,,,,', 'task,First,,,,,,,,,,,,'].join('\n');
    const { result } = run(csv, 'personal', ws);
    expect(Object.keys(result.workspace.projects)).toHaveLength(2);
    const first = tasksByTitle(result.workspace).First;
    expect(first).toMatchObject({ projectId: PERSONAL_ID, order: 8 });
    const newSection = Object.values(result.workspace.sections).find((s) => s.name === 'New');
    expect(newSection).toMatchObject({ projectId: PERSONAL_ID, order: 4 });
  });

  it('tolerates missing optional columns and a lowercase header', () => {
    const { result } = run('type,content\ntask,Just a title\n');
    expect(tasksByTitle(result.workspace)['Just a title']).toMatchObject({
      priority: 4,
      due: null,
      durationMin: null,
      parentId: null,
    });
    expect(result.warnings).toEqual([]);
  });

  it('rejects a file without TYPE and CONTENT columns', () => {
    expect(() => run('title,date\nx,y')).toThrow(ImportError);
    expect(() => run('title,date\nx,y')).toThrow(/TYPE and CONTENT/);
  });

  it('rejects an empty file and unreadable CSV', () => {
    expect(() => run('')).toThrow(/empty/);
    expect(() => run('\n,,\n')).toThrow(/empty/);
    expect(() => run(`${HEADER}\ntask,"unclosed`)).toThrow(/Could not read the CSV/);
  });

  it('warns about rows it cannot use', () => {
    const csv = [
      HEADER,
      'note,Orphan note,,,,,,,,,,,,',
      'task,,,,,,,,,,,,,',
      'task,Deep,,,3,,,,,,,,,',
      'task,Bad numbers,,9,,,,,,,abc,minute,someday,',
      'task,Odd unit,,,,,,,,,15,hour,,',
      'section,,,,,,,,,,,,,',
      'note,,,,,,,,,,,,,',
    ].join('\n');
    const { result } = run(csv);
    expect(result.created.tasks).toBe(3);
    expect(result.created.comments).toBe(0);
    expect(result.created.sections).toBe(0);
    const w = result.warnings.join('\n');
    expect(w).toMatch(/row 2.*no task/i);
    expect(w).toMatch(/row 3.*no content/i);
    expect(w).toMatch(/row 4.*indent 3/i);
    expect(w).toMatch(/row 5.*priority "9"/i);
    expect(w).toMatch(/row 5.*duration "abc"/i);
    expect(w).toMatch(/row 5.*deadline "someday"/i);
    expect(w).toMatch(/row 6.*duration unit "hour"/i);
    expect(w).toMatch(/row 7.*section without a name/i);
    expect(w).toMatch(/row 8.*empty note/i);
    const t = tasksByTitle(result.workspace);
    expect(t.Deep?.parentId).toBeNull();
    expect(t['Bad numbers']).toMatchObject({ priority: 4, durationMin: null, deadline: null });
  });

  it('attaches a deeper indent to the nearest available ancestor', () => {
    const csv = [HEADER, 'task,Top,,,1,,,,,,,,,', 'task,Skip a level,,,3,,,,,,,,,'].join('\n');
    const t = tasksByTitle(run(csv).result.workspace);
    expect(t['Skip a level']?.parentId).toBe(t.Top?.id);
  });

  it('keeps the raw content as the title when it is only labels', () => {
    const csv = [HEADER, 'task,@home,,,,,,,,,,,,'].join('\n');
    const t = Object.values(run(csv).result.workspace.tasks)[0];
    expect(t).toMatchObject({ title: '@home', labels: ['home'] });
  });

  it('does not treat e-mail addresses as labels', () => {
    const csv = [HEADER, 'task,Mail bob@example.com @work,,,,,,,,,,,,'].join('\n');
    const t = Object.values(run(csv).result.workspace.tasks)[0];
    expect(t).toMatchObject({ title: 'Mail bob@example.com', labels: ['work'] });
  });

  it('starts a new subtask tree after a section', () => {
    const csv = [
      HEADER,
      'task,Top,,,1,,,,,,,,,',
      'section,S,,,,,,,,,,,,',
      'task,Child?,,,2,,,,,,,,,',
    ].join('\n');
    const { result } = run(csv);
    expect(tasksByTitle(result.workspace)['Child?']?.parentId).toBeNull();
    expect(result.warnings.join()).toMatch(/indent 2/);
  });
});

describe('importJSON hardening (review findings)', () => {
  const wrap = (workspace: unknown) => JSON.stringify({ app: '1-2task', version: 1, workspace });
  const base = (tasks: Record<string, unknown>, settings?: unknown) =>
    wrap({
      version: 1,
      projects: { inbox: { id: 'inbox', name: 'Inbox', isInbox: true } },
      tasks,
      ...(settings ? { settings } : {}),
    });

  it('falls back to defaults for out-of-range numeric settings', () => {
    const ws = importJSON(
      base(
        {},
        {
          scheduler: { horizonDays: 1e12, chunkMinMin: 0, bufferMin: -50 },
          sync: { pollMinutes: 0 },
          dailyGoal: -3,
        },
      ),
      NOW,
    );
    expect(ws.settings.scheduler).toMatchObject({
      horizonDays: 14,
      chunkMinMin: 30,
      bufferMin: 10,
    });
    expect(ws.settings.sync.pollMinutes).toBe(3);
    expect(ws.settings.dailyGoal).toBe(5);
  });

  it('drops impossible durations and reminder offsets', () => {
    const ws = importJSON(
      base({
        a: {
          id: 'a',
          title: 'x',
          projectId: 'inbox',
          durationMin: -100,
          reminders: [{ minutesBefore: -1e9 }, { minutesBefore: 30 }],
        },
      }),
      NOW,
    );
    expect(ws.tasks.a?.durationMin).toBeNull();
    expect(ws.tasks.a?.reminders.map((r) => r.minutesBefore)).toEqual([30]);
  });

  it('does not treat inherited property names as existing ids', () => {
    const ws = importJSON(
      base({ a: { id: 'a', title: 'x', projectId: 'constructor', parentId: 'toString' } }),
      NOW,
    );
    expect(ws.tasks.a).toMatchObject({ projectId: 'inbox', parentId: null });
  });

  it('rejects an entity whose id does not match its key', () => {
    expect(() =>
      importJSON(base({ a: { id: 'a', title: 'x' }, b: { id: 'a', title: 'y' } }), NOW),
    ).toThrow(/doesn't match its key/);
  });
});
