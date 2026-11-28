import { describe, expect, it } from 'vitest';
import * as A from './actions';
import * as V from './views';
import { defaultWorkspace, INBOX_ID, PERSONAL_ID } from './factory';
import type { Block, Workspace } from './models';

const NOW = '2026-11-28T15:00:00.000Z'; // 10:00 in New York
const vctx = { today: '2026-11-28', nowMinutes: 600, timeZone: 'America/New_York' };

function build() {
  let n = 0;
  const ctx = { now: NOW, idGen: () => `t${++n}` };
  let ws: Workspace = defaultWorkspace(NOW);
  const add = (fields: Parameters<typeof A.addTask>[1]) => {
    const r = A.addTask(ws, fields, ctx);
    ws = r.ws;
    return r.task;
  };
  const overdue = add({ title: 'overdue', due: { date: '2026-11-26' } });
  const todayLate = add({
    title: 'today 3pm',
    due: { date: '2026-11-28', time: '15:00' },
    priority: 3,
  });
  const todayEarly = add({ title: 'today 9am', due: { date: '2026-11-28', time: '09:00' } });
  const todayP1 = add({ title: 'today p1', due: { date: '2026-11-28' }, priority: 1 });
  const tomorrow = add({
    title: 'tomorrow',
    due: { date: '2026-11-29' },
    projectId: PERSONAL_ID,
    labels: ['Home'],
  });
  const nextWeek = add({ title: 'in 8 days', due: { date: '2026-12-06' } });
  const parent = add({ title: 'parent', description: 'has the word banana' });
  const child = add({ title: 'child', parentId: parent.id });
  const done = add({ title: 'done', due: { date: '2026-11-28' } });
  ws = A.completeTask(ws, done.id, ctx);
  return {
    ws,
    ctx,
    ids: { overdue, todayLate, todayEarly, todayP1, tomorrow, nextWeek, parent, child, done },
  };
}

describe('views', () => {
  it('Today lists overdue separately and sorts timed tasks first, then priority', () => {
    const { ws, ids } = build();
    const t = V.todayView(ws, vctx);
    expect(t.overdue.map((x) => x.id)).toEqual([ids.overdue.id]);
    expect(t.today.map((x) => x.title)).toEqual(['today 9am', 'today 3pm', 'today p1']);
  });

  it('Upcoming has 7 days of tasks and blocks', () => {
    const { ws, ids } = build();
    const block: Block = {
      id: 'b1',
      taskId: ids.parent.id,
      start: '2026-11-29T15:00:00.000Z',
      end: '2026-11-29T15:30:00.000Z',
      pinned: false,
      locked: false,
      source: 'auto',
    };
    const up = V.upcomingView({ ...ws, blocks: { b1: block } }, vctx, 7);
    expect(up).toHaveLength(7);
    expect(up[0]?.date).toBe('2026-11-28');
    expect(up[1]?.tasks.map((x) => x.title)).toEqual(['tomorrow']);
    expect(up[1]?.blocks.map((b) => b.id)).toEqual(['b1']);
    expect(up.flatMap((d) => d.tasks).some((x) => x.title === 'in 8 days')).toBe(false);
  });

  it('Inbox and project views build trees grouped by section', () => {
    const { ws, ids } = build();
    const s = A.addSection(
      ws,
      { name: 'Later', projectId: INBOX_ID },
      { now: NOW, idGen: () => 's1' },
    );
    const ws2 = A.moveTask(s.ws, ids.nextWeek.id, { sectionId: 's1' }, { now: NOW });
    const view = V.projectView(ws2, INBOX_ID);
    expect(view[0]?.section).toBeNull();
    const parentNode = view[0]?.nodes.find((n) => n.task.id === ids.parent.id);
    expect(parentNode?.children.map((c) => c.task.id)).toEqual([ids.child.id]);
    expect(view[1]?.section?.name).toBe('Later');
    expect(view[1]?.nodes.map((n) => n.task.id)).toEqual([ids.nextWeek.id]);
    expect(view[0]?.nodes.some((n) => n.task.id === ids.done.id)).toBe(false);
  });

  it('flattens trees for keyboard navigation, respecting collapsed parents', () => {
    const { ws, ids, ctx } = build();
    const view = V.projectView(ws, INBOX_ID);
    const flat = V.flattenNodes(view[0]!.nodes);
    expect(flat.map((n) => n.task.id)).toContain(ids.child.id);
    const collapsed = A.updateTask(ws, ids.parent.id, { collapsed: true }, ctx);
    const flat2 = V.flattenNodes(V.projectView(collapsed, INBOX_ID)[0]!.nodes);
    expect(flat2.map((n) => n.task.id)).not.toContain(ids.child.id);
    expect(flat2.find((n) => n.task.id === ids.parent.id)?.depth).toBe(0);
  });

  it('label view, search and filter view', () => {
    const { ws, ids } = build();
    expect(V.labelView(ws, 'home').map((t) => t.id)).toEqual([ids.tomorrow.id]);
    expect(V.searchTasks(ws, 'BANANA').map((t) => t.id)).toEqual([ids.parent.id]);
    expect(V.searchTasks(ws, '').length).toBe(0);
    const lists = V.filterView(ws, 'today | overdue, #Personal', vctx);
    expect(lists[0]?.map((t) => t.title).sort()).toEqual(
      ['overdue', 'today 3pm', 'today 9am', 'today p1'].sort(),
    );
    expect(lists[1]?.map((t) => t.id)).toEqual([ids.tomorrow.id]);
    expect(V.filterView(ws, 'due before: tomorrow', vctx)[0]?.length).toBe(4);
  });

  it('lists unscheduled open tasks for the calendar side panel', () => {
    const { ws, ids } = build();
    const block: Block = {
      id: 'b1',
      taskId: ids.parent.id,
      start: '2026-11-29T15:00:00.000Z',
      end: '2026-11-29T15:30:00.000Z',
      pinned: false,
      locked: false,
      source: 'auto',
    };
    const un = V.unscheduledTasks({ ...ws, blocks: { b1: block } }, NOW);
    expect(un.some((t) => t.id === ids.parent.id)).toBe(false);
    expect(un.some((t) => t.id === ids.child.id)).toBe(true);
    expect(un.some((t) => t.id === ids.done.id)).toBe(false);
  });

  it('reports subtask progress', () => {
    const { ws, ids, ctx } = build();
    expect(V.subtaskProgress(ws, ids.parent.id)).toEqual({ done: 0, total: 1 });
    const w2 = A.completeTask(ws, ids.child.id, ctx);
    expect(V.subtaskProgress(w2, ids.parent.id)).toEqual({ done: 1, total: 1 });
  });

  it('builds a filter context with a date parser', () => {
    const { ws } = build();
    const fc = V.filterContext(ws, vctx);
    expect(fc.parseDate('tomorrow')).toBe('2026-11-29');
    expect(fc.parseDate('gibberish')).toBeNull();
  });

  it('sorts completed tasks newest first', () => {
    const { ws } = build();
    expect(V.completedTasks(ws).map((t) => t.title)).toEqual(['done']);
  });
});

describe('review regressions', () => {
  it('shows a task whose section belongs to another project in the no-section group', () => {
    const { ws, ids, ctx } = build();
    const s = A.addSection(
      ws,
      { name: 'Elsewhere', projectId: PERSONAL_ID },
      { now: NOW, idGen: () => 'sx' },
    );
    const broken = A.updateTask(s.ws, ids.parent.id, { sectionId: 'sx' }, ctx);
    const view = V.projectView(broken, INBOX_ID);
    expect(view[0]?.nodes.some((n) => n.task.id === ids.parent.id)).toBe(true);
  });
});
