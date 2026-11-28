import { describe, expect, it } from 'vitest';
import * as A from './actions';
import { defaultWorkspace, INBOX_ID, PERSONAL_ID } from './factory';
import type { Block, Workspace } from './models';
import { parseQuickAdd } from './quickadd';

const NOW = '2026-11-28T15:00:00.000Z';

function seq() {
  let n = 0;
  return () => `id${++n}`;
}

function setup() {
  const idGen = seq();
  const ctx = { now: NOW, idGen };
  return { ws: defaultWorkspace(NOW), ctx };
}

describe('tasks', () => {
  it('adds a task to the Inbox by default and updates it', () => {
    const { ws, ctx } = setup();
    const r = A.addTask(ws, { title: 'Write' }, ctx);
    expect(r.task.projectId).toBe(INBOX_ID);
    expect(r.ws.tasks[r.task.id]?.title).toBe('Write');
    expect(ws.tasks).toEqual({}); // immutable
    const ws2 = A.updateTask(
      r.ws,
      r.task.id,
      { title: 'Write more', priority: 1 },
      { ...ctx, now: '2026-11-28T16:00:00.000Z' },
    );
    expect(ws2.tasks[r.task.id]).toMatchObject({
      title: 'Write more',
      priority: 1,
      updatedAt: '2026-11-28T16:00:00.000Z',
    });
  });

  it('places new tasks at the end of their list', () => {
    const { ws, ctx } = setup();
    const a = A.addTask(ws, { title: 'a' }, ctx);
    const b = A.addTask(a.ws, { title: 'b' }, ctx);
    expect(b.task.order).toBeGreaterThan(a.task.order);
  });

  it('adds from a Quick Add result, creating new projects, sections and labels', () => {
    const { ws, ctx } = setup();
    const qa = parseQuickAdd('Plan trip #Travel /Ideas @fun p2 tomorrow 30m !15m {dec 20}', {
      today: '2026-11-28',
      nowMinutes: 600,
      projects: Object.values(ws.projects),
      sections: [],
      labels: [],
    });
    const r = A.addTaskFromQuickAdd(ws, qa, {}, ctx);
    const project = Object.values(r.ws.projects).find((p) => p.name === 'Travel');
    const section = Object.values(r.ws.sections).find((s) => s.name === 'Ideas');
    expect(project).toBeDefined();
    expect(section?.projectId).toBe(project?.id);
    expect(Object.values(r.ws.labels).map((l) => l.name)).toEqual(['fun']);
    expect(r.task).toMatchObject({
      title: 'Plan trip',
      projectId: project?.id,
      sectionId: section?.id,
      labels: ['fun'],
      priority: 2,
      due: { date: '2026-11-29' },
      durationMin: 30,
      deadline: '2026-12-20',
    });
    expect(r.task.reminders.map((x) => x.minutesBefore)).toEqual([15]);
  });

  it('uses defaults from the current view when Quick Add names no project', () => {
    const { ws, ctx } = setup();
    const qa = parseQuickAdd('Groceries', {
      today: '2026-11-28',
      projects: [],
      sections: [],
      labels: [],
    });
    const r = A.addTaskFromQuickAdd(ws, qa, { projectId: PERSONAL_ID }, ctx);
    expect(r.task.projectId).toBe(PERSONAL_ID);
  });

  it('completes a non-recurring task and its subtasks', () => {
    const { ws, ctx } = setup();
    const p = A.addTask(ws, { title: 'parent' }, ctx);
    const c = A.addTask(p.ws, { title: 'child', parentId: p.task.id }, ctx);
    const done = A.completeTask(c.ws, p.task.id, ctx);
    expect(done.tasks[p.task.id]?.completed).toBe(true);
    expect(done.tasks[c.task.id]?.completed).toBe(true);
    expect(done.tasks[p.task.id]?.history).toHaveLength(1);
  });

  it('advances a recurring task instead of completing it', () => {
    const { ws, ctx } = setup();
    const r = A.addTask(
      ws,
      {
        title: 'daily',
        due: {
          date: '2026-11-28',
          recurrence: { freq: 'day', interval: 1, fromCompletion: false },
        },
      },
      ctx,
    );
    const done = A.completeTask(r.ws, r.task.id, ctx);
    expect(done.tasks[r.task.id]?.completed).toBe(false);
    expect(done.tasks[r.task.id]?.due?.date).toBe('2026-11-29');
  });

  it('uncompletes a task', () => {
    const { ws, ctx } = setup();
    const r = A.addTask(ws, { title: 'x' }, ctx);
    const done = A.completeTask(r.ws, r.task.id, ctx);
    const undone = A.uncompleteTask(done, r.task.id, ctx);
    expect(undone.tasks[r.task.id]).toMatchObject({
      completed: false,
      completedAt: null,
      history: [],
    });
  });

  it('deletes a task with its subtasks and blocks', () => {
    const { ws, ctx } = setup();
    const p = A.addTask(ws, { title: 'parent' }, ctx);
    const c = A.addTask(p.ws, { title: 'child', parentId: p.task.id }, ctx);
    const block: Block = {
      id: 'b1',
      taskId: c.task.id,
      start: NOW,
      end: NOW,
      pinned: false,
      locked: false,
      source: 'auto',
    };
    const withBlock: Workspace = { ...c.ws, blocks: { b1: block } };
    const del = A.deleteTask(withBlock, p.task.id);
    expect(del.tasks).toEqual({});
    expect(del.blocks).toEqual({});
  });

  it('indents under the previous sibling and outdents back', () => {
    const { ws, ctx } = setup();
    const a = A.addTask(ws, { title: 'a' }, ctx);
    const b = A.addTask(a.ws, { title: 'b' }, ctx);
    const ind = A.indentTask(b.ws, b.task.id, ctx);
    expect(ind.tasks[b.task.id]?.parentId).toBe(a.task.id);
    expect(A.indentTask(ind, a.task.id, ctx)).toBe(ind); // nothing above a: no-op
    const out = A.outdentTask(ind, b.task.id, ctx);
    expect(out.tasks[b.task.id]?.parentId).toBeNull();
    expect(out.tasks[b.task.id]!.order).toBeGreaterThan(out.tasks[a.task.id]!.order);
  });

  it('moves a task with its subtasks to another project', () => {
    const { ws, ctx } = setup();
    const p = A.addTask(ws, { title: 'parent' }, ctx);
    const c = A.addTask(p.ws, { title: 'child', parentId: p.task.id }, ctx);
    const moved = A.moveTask(c.ws, p.task.id, { projectId: PERSONAL_ID, sectionId: null }, ctx);
    expect(moved.tasks[p.task.id]?.projectId).toBe(PERSONAL_ID);
    expect(moved.tasks[c.task.id]?.projectId).toBe(PERSONAL_ID);
  });

  it('moving a subtask to another project detaches it from its parent', () => {
    const { ws, ctx } = setup();
    const p = A.addTask(ws, { title: 'parent' }, ctx);
    const c = A.addTask(p.ws, { title: 'child', parentId: p.task.id }, ctx);
    const moved = A.moveTask(c.ws, c.task.id, { projectId: PERSONAL_ID }, ctx);
    expect(moved.tasks[c.task.id]?.parentId).toBeNull();
  });

  it('reorders tasks', () => {
    const { ws, ctx } = setup();
    const a = A.addTask(ws, { title: 'a' }, ctx);
    const b = A.addTask(a.ws, { title: 'b' }, ctx);
    const re = A.reorderTasks(b.ws, [b.task.id, a.task.id], ctx);
    expect(re.tasks[b.task.id]!.order).toBeLessThan(re.tasks[a.task.id]!.order);
  });

  it('adds and deletes comments', () => {
    const { ws, ctx } = setup();
    const r = A.addTask(ws, { title: 'x' }, ctx);
    const withC = A.addComment(r.ws, r.task.id, 'note **bold**', ctx);
    const cid = withC.tasks[r.task.id]!.comments[0]!.id;
    expect(withC.tasks[r.task.id]!.comments[0]!.text).toBe('note **bold**');
    expect(A.deleteComment(withC, r.task.id, cid, ctx).tasks[r.task.id]!.comments).toEqual([]);
  });

  it('ignores unknown ids', () => {
    const { ws, ctx } = setup();
    expect(A.updateTask(ws, 'nope', { title: 'x' }, ctx)).toBe(ws);
    expect(A.completeTask(ws, 'nope', ctx)).toBe(ws);
    expect(A.deleteTask(ws, 'nope')).toBe(ws);
  });
});

describe('projects, sections, labels, filters', () => {
  it('adds, updates, archives and deletes projects (never the Inbox)', () => {
    const { ws, ctx } = setup();
    const r = A.addProject(ws, { name: 'Work' }, ctx);
    const t = A.addTask(r.ws, { title: 'x', projectId: r.project.id }, ctx);
    const upd = A.updateProject(t.ws, r.project.id, { color: 'red', favorite: true });
    expect(upd.projects[r.project.id]).toMatchObject({ color: 'red', favorite: true });
    expect(
      A.updateProject(upd, r.project.id, { archived: true }).projects[r.project.id]?.archived,
    ).toBe(true);
    const del = A.deleteProject(upd, r.project.id);
    expect(del.projects[r.project.id]).toBeUndefined();
    expect(del.tasks[t.task.id]).toBeUndefined();
    expect(A.deleteProject(del, INBOX_ID)).toBe(del);
  });

  it('deletes sub-projects with their parent', () => {
    const { ws, ctx } = setup();
    const p = A.addProject(ws, { name: 'P' }, ctx);
    const c = A.addProject(p.ws, { name: 'C', parentId: p.project.id }, ctx);
    expect(A.deleteProject(c.ws, p.project.id).projects[c.project.id]).toBeUndefined();
  });

  it('adds, renames and deletes sections; deleting removes their tasks', () => {
    const { ws, ctx } = setup();
    const s = A.addSection(ws, { name: 'Doing', projectId: INBOX_ID }, ctx);
    const t = A.addTask(s.ws, { title: 'x', sectionId: s.section.id }, ctx);
    expect(A.updateSection(t.ws, s.section.id, { name: 'Now' }).sections[s.section.id]?.name).toBe(
      'Now',
    );
    const del = A.deleteSection(t.ws, s.section.id);
    expect(del.sections[s.section.id]).toBeUndefined();
    expect(del.tasks[t.task.id]).toBeUndefined();
  });

  it('renaming a label renames it on tasks; deleting removes it from tasks', () => {
    const { ws, ctx } = setup();
    const l = A.addLabel(ws, { name: 'home' }, ctx);
    const t = A.addTask(l.ws, { title: 'x', labels: ['Home', 'other'] }, ctx);
    const ren = A.updateLabel(t.ws, l.label.id, { name: 'house' }, ctx);
    expect(ren.tasks[t.task.id]?.labels).toEqual(['house', 'other']);
    const del = A.deleteLabel(ren, l.label.id, ctx);
    expect(del.labels[l.label.id]).toBeUndefined();
    expect(del.tasks[t.task.id]?.labels).toEqual(['other']);
  });

  it('adds, updates and deletes saved filters', () => {
    const { ws, ctx } = setup();
    const f = A.addFilter(ws, { name: 'Urgent', query: 'p1 & today' }, ctx);
    expect(A.updateFilter(f.ws, f.filter.id, { query: 'p1' }).filters[f.filter.id]?.query).toBe(
      'p1',
    );
    expect(A.deleteFilter(f.ws, f.filter.id).filters).toEqual({});
  });
});

describe('settings', () => {
  it('deep-merges scheduler and sync settings', () => {
    const { ws } = setup();
    const s = A.updateSettings(ws, {
      scheduler: { bufferMin: 15 },
      sync: { pollMinutes: 5 },
      theme: 'dark',
    });
    expect(s.settings.scheduler.bufferMin).toBe(15);
    expect(s.settings.scheduler.defaultDurationMin).toBe(30);
    expect(s.settings.sync.pollMinutes).toBe(5);
    expect(s.settings.theme).toBe('dark');
  });
});

describe('blocks and scheduling flags', () => {
  const b = (id: string, taskId: string, start: string): Block => ({
    id,
    taskId,
    start,
    end: start,
    pinned: false,
    locked: false,
    source: 'auto',
  });

  it('moving a block locks it', () => {
    const { ws } = setup();
    const w: Workspace = { ...ws, blocks: { b1: b('b1', 't1', NOW) } };
    const moved = A.moveBlock(w, 'b1', '2026-11-29T15:00:00.000Z', '2026-11-29T15:30:00.000Z');
    expect(moved.blocks.b1).toMatchObject({ start: '2026-11-29T15:00:00.000Z', locked: true });
  });

  it('unscheduling removes future blocks and turns off auto-scheduling', () => {
    const { ws, ctx } = setup();
    const t = A.addTask(ws, { title: 'x' }, ctx);
    const w: Workspace = {
      ...t.ws,
      blocks: {
        past: b('past', t.task.id, '2026-11-27T15:00:00.000Z'),
        fut: b('fut', t.task.id, '2026-11-29T15:00:00.000Z'),
      },
    };
    const u = A.unscheduleTask(w, t.task.id, ctx);
    expect(Object.keys(u.blocks)).toEqual(['past']);
    expect(u.tasks[t.task.id]?.autoSchedule).toBe(false);
    expect(A.setAutoSchedule(u, t.task.id, true, ctx).tasks[t.task.id]?.autoSchedule).toBe(true);
  });

  it('replaces blocks wholesale', () => {
    const { ws } = setup();
    const s = A.setBlocks(ws, [b('x', 't', NOW)]);
    expect(Object.keys(s.blocks)).toEqual(['x']);
  });
});

describe('habits', () => {
  it('adds habits, skips and deletes instances', () => {
    const { ws, ctx } = setup();
    const h = A.addHabit(
      ws,
      {
        title: 'Run',
        days: [1, 3, 5],
        idealTime: '07:00',
        windowStart: '06:00',
        windowEnd: '09:00',
        durationMin: 45,
        minDurationMin: 20,
      },
      ctx,
    );
    const skipped = A.skipHabitInstance(h.ws, h.habit.id, '2026-11-30');
    expect(skipped.habits[h.habit.id]?.skipped).toEqual(['2026-11-30']);
    const deleted = A.deleteHabitInstance(skipped, h.habit.id, '2026-12-02');
    expect(deleted.habits[h.habit.id]?.deleted).toEqual(['2026-12-02']);
    expect(A.updateHabit(deleted, h.habit.id, { enabled: false }).habits[h.habit.id]?.enabled).toBe(
      false,
    );
    expect(A.deleteHabit(deleted, h.habit.id).habits).toEqual({});
  });
});

describe('review regressions', () => {
  it('creates a new #Project even when the view supplies a default project', () => {
    const { ws, ctx } = setup();
    const qa = parseQuickAdd('Book flights #Travel', {
      today: '2026-11-28',
      projects: Object.values(ws.projects),
      sections: [],
      labels: [],
    });
    const r = A.addTaskFromQuickAdd(ws, qa, { projectId: PERSONAL_ID }, ctx);
    const travel = Object.values(r.ws.projects).find((p) => p.name === 'Travel');
    expect(travel).toBeDefined();
    expect(r.task.projectId).toBe(travel?.id);
  });

  it('drops a section that belongs to another project', () => {
    const { ws, ctx } = setup();
    const s = A.addSection(ws, { name: 'Meetings', projectId: PERSONAL_ID }, ctx);
    const r = A.addTaskFromQuickAdd(
      s.ws,
      {
        title: 'x',
        labels: [],
        tokens: [],
        confidence: 1,
        issues: [],
        projectId: INBOX_ID,
        sectionId: s.section.id,
      },
      {},
      ctx,
    );
    expect(r.task.sectionId).toBeNull();
  });

  it('resets subtasks when a recurring parent advances', () => {
    const { ws, ctx } = setup();
    const p = A.addTask(
      ws,
      {
        title: 'weekly review',
        due: {
          date: '2026-11-28',
          recurrence: { freq: 'week', interval: 1, fromCompletion: false },
        },
      },
      ctx,
    );
    const c = A.addTask(p.ws, { title: 'inbox zero', parentId: p.task.id }, ctx);
    const childDone = A.completeTask(c.ws, c.task.id, ctx);
    const advanced = A.completeTask(childDone, p.task.id, ctx);
    expect(advanced.tasks[p.task.id]?.due?.date).toBe('2026-12-05');
    expect(advanced.tasks[c.task.id]).toMatchObject({ completed: false, completedAt: null });
  });
});

describe('moveBlock keeps the task in step', () => {
  it("moving a pinned block moves the task's due date and time", () => {
    const { ws, ctx } = setup();
    const t = A.addTask(
      ws,
      { title: 'call', due: { date: '2026-11-30', time: '10:00' }, durationMin: 30 },
      ctx,
    );
    const w = A.upsertBlock(t.ws, {
      id: 'p',
      taskId: t.task.id,
      start: '2026-11-30T15:00:00.000Z',
      end: '2026-11-30T15:30:00.000Z',
      pinned: true,
      locked: false,
      source: 'auto',
    });
    const moved = A.moveBlock(w, 'p', '2026-12-01T20:00:00.000Z', '2026-12-01T21:00:00.000Z');
    expect(moved.tasks[t.task.id]).toMatchObject({
      due: { date: '2026-12-01', time: '15:00' },
      durationMin: 60,
    });
    expect(moved.blocks.p).toMatchObject({ locked: true, pinned: true });
  });

  it("resizing a task's only block sets its duration; chunked tasks keep theirs", () => {
    const { ws, ctx } = setup();
    const t = A.addTask(ws, { title: 'write', durationMin: 30 }, ctx);
    let w = A.upsertBlock(t.ws, {
      id: 'a',
      taskId: t.task.id,
      start: '2026-11-30T15:00:00.000Z',
      end: '2026-11-30T15:30:00.000Z',
      pinned: false,
      locked: false,
      source: 'auto',
    });
    expect(
      A.moveBlock(w, 'a', '2026-11-30T15:00:00.000Z', '2026-11-30T16:00:00.000Z').tasks[t.task.id]
        ?.durationMin,
    ).toBe(60);
    w = A.upsertBlock(w, {
      id: 'b',
      taskId: t.task.id,
      start: '2026-11-30T17:00:00.000Z',
      end: '2026-11-30T17:30:00.000Z',
      pinned: false,
      locked: false,
      source: 'auto',
    });
    expect(
      A.moveBlock(w, 'a', '2026-11-30T15:00:00.000Z', '2026-11-30T16:00:00.000Z').tasks[t.task.id]
        ?.durationMin,
    ).toBe(30);
  });
});

describe('recurring completion keeps calendar history', () => {
  it("marks the completed occurrence's blocks as done (FREE) instead of moving them", () => {
    const { ws, ctx } = setup();
    const t = A.addTask(
      ws,
      {
        title: 'daily',
        due: {
          date: '2026-11-28',
          recurrence: { freq: 'day', interval: 1, fromCompletion: false },
        },
      },
      ctx,
    );
    const w = A.upsertBlock(t.ws, {
      id: 'b1',
      taskId: t.task.id,
      start: '2026-11-28T16:00:00.000Z',
      end: '2026-11-28T16:30:00.000Z',
      pinned: false,
      locked: false,
      source: 'auto',
      busy: true,
    });
    const done = A.completeTask(w, t.task.id, ctx);
    expect(done.blocks.b1).toMatchObject({
      doneAt: NOW,
      busy: false,
      start: '2026-11-28T16:00:00.000Z',
    });
    expect(done.tasks[t.task.id]?.completed).toBe(false);
  });
});
