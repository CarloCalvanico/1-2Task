/**
 * Read-only selectors that turn the workspace into what each view shows.
 */
import type { Block, ID, ISODate, Section, Task, Workspace } from './models';
import { addDays, instantToZoned, parseHHMM } from './time';
import { applyFilter, type FilterContext } from './filters';
import { parseDateOnly } from './dates/parseDate';

export interface ViewCtx {
  today: ISODate;
  nowMinutes: number;
  timeZone: string;
}

export interface TaskNode {
  task: Task;
  children: TaskNode[];
  depth: number;
}

export function openTasks(ws: Workspace): Task[] {
  return Object.values(ws.tasks).filter((t) => !t.completed);
}

const byOrder = (a: Task, b: Task) => a.order - b.order || a.createdAt.localeCompare(b.createdAt);

/** Timed tasks first by time, then by priority, then manual order. */
export function compareForDay(a: Task, b: Task): number {
  const at = a.due?.time;
  const bt = b.due?.time;
  if (at && bt && at !== bt) return parseHHMM(at) - parseHHMM(bt);
  if (at && !bt) return -1;
  if (!at && bt) return 1;
  return a.priority - b.priority || byOrder(a, b);
}

/** Builds parent/child trees from a flat list (children whose parent isn't in the list become roots). */
export function buildTree(tasks: Task[]): TaskNode[] {
  const ids = new Set(tasks.map((t) => t.id));
  const kids = new Map<ID | null, Task[]>();
  for (const t of tasks) {
    const key = t.parentId && ids.has(t.parentId) ? t.parentId : null;
    const list = kids.get(key) ?? [];
    list.push(t);
    kids.set(key, list);
  }
  const make = (parent: ID | null, depth: number): TaskNode[] =>
    (kids.get(parent) ?? [])
      .sort(byOrder)
      .map((task) => ({ task, depth, children: make(task.id, depth + 1) }));
  return make(null, 0);
}

/** Depth-first list of nodes; children of collapsed tasks are hidden unless `showCollapsed`. */
export function flattenNodes(nodes: TaskNode[], showCollapsed = false): TaskNode[] {
  const out: TaskNode[] = [];
  const walk = (list: TaskNode[]) => {
    for (const n of list) {
      out.push(n);
      if (showCollapsed || !n.task.collapsed) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

export interface SectionGroup {
  section: Section | null;
  nodes: TaskNode[];
}

/** Open tasks of a project grouped by section (no-section group first), as trees. */
export function projectView(ws: Workspace, projectId: ID): SectionGroup[] {
  const tasks = openTasks(ws).filter((t) => t.projectId === projectId);
  const sections = Object.values(ws.sections)
    .filter((s) => s.projectId === projectId)
    .sort((a, b) => a.order - b.order);
  const groups: SectionGroup[] = [
    {
      section: null,
      // Tasks whose section is missing or belongs to another project still show up here.
      nodes: buildTree(
        tasks.filter((t) => !t.sectionId || ws.sections[t.sectionId]?.projectId !== projectId),
      ),
    },
  ];
  for (const s of sections)
    groups.push({ section: s, nodes: buildTree(tasks.filter((t) => t.sectionId === s.id)) });
  return groups;
}

export function inboxView(ws: Workspace): SectionGroup[] {
  const inbox = Object.values(ws.projects).find((p) => p.isInbox);
  return inbox ? projectView(ws, inbox.id) : [];
}

export function todayView(ws: Workspace, ctx: ViewCtx): { overdue: Task[]; today: Task[] } {
  const overdue: Task[] = [];
  const today: Task[] = [];
  for (const t of openTasks(ws)) {
    if (!t.due) continue;
    if (t.due.date < ctx.today) overdue.push(t);
    else if (t.due.date === ctx.today) today.push(t);
  }
  overdue.sort((a, b) => a.due!.date.localeCompare(b.due!.date) || compareForDay(a, b));
  today.sort(compareForDay);
  return { overdue, today };
}

export interface UpcomingDay {
  date: ISODate;
  tasks: Task[];
  blocks: Block[];
}

/** The next `days` days (today first): tasks due that day and calendar blocks starting that day. */
export function upcomingView(ws: Workspace, ctx: ViewCtx, days = 7): UpcomingDay[] {
  const out: UpcomingDay[] = [];
  const index = new Map<ISODate, UpcomingDay>();
  for (let i = 0; i < days; i++) {
    const date = addDays(ctx.today, i);
    const day = { date, tasks: [], blocks: [] };
    out.push(day);
    index.set(date, day);
  }
  for (const t of openTasks(ws)) {
    if (t.due) index.get(t.due.date)?.tasks.push(t);
  }
  for (const b of Object.values(ws.blocks)) {
    const date = instantToZoned(b.start, ctx.timeZone).date;
    index.get(date)?.blocks.push(b);
  }
  for (const d of out) {
    d.tasks.sort(compareForDay);
    d.blocks.sort((a, b) => a.start.localeCompare(b.start));
  }
  return out;
}

export function labelView(ws: Workspace, label: string): Task[] {
  const l = label.toLowerCase();
  return openTasks(ws)
    .filter((t) => t.labels.some((x) => x.toLowerCase() === l))
    .sort(byOrder);
}

/** Case-insensitive search in titles, notes and comments; open tasks first. */
export function searchTasks(ws: Workspace, query: string): Task[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return Object.values(ws.tasks)
    .filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.comments.some((c) => c.text.toLowerCase().includes(q)),
    )
    .sort((a, b) => Number(a.completed) - Number(b.completed) || byOrder(a, b));
}

export function hasFutureBlock(ws: Workspace, taskId: ID, now: string): boolean {
  const nowMs = Date.parse(now);
  return Object.values(ws.blocks).some((b) => b.taskId === taskId && Date.parse(b.end) > nowMs);
}

export function filterContext(ws: Workspace, ctx: ViewCtx): FilterContext {
  const scheduled = new Set(Object.values(ws.blocks).map((b) => b.taskId));
  return {
    today: ctx.today,
    nowMinutes: ctx.nowMinutes,
    projects: ws.projects,
    sections: ws.sections,
    hasBlock: (id) => scheduled.has(id),
    parseDate: (phrase) => parseDateOnly(phrase, { today: ctx.today, nowMinutes: ctx.nowMinutes }),
  };
}

export function filterView(ws: Workspace, query: string, ctx: ViewCtx): Task[][] {
  const lists = applyFilter(query, Object.values(ws.tasks), filterContext(ws, ctx));
  return lists.map((l) =>
    [...l].sort(
      (a, b) => (a.due?.date ?? '9999').localeCompare(b.due?.date ?? '9999') || compareForDay(a, b),
    ),
  );
}

/** Open tasks without a future calendar block (the calendar's drag-in panel). */
export function unscheduledTasks(ws: Workspace, now: string): Task[] {
  return openTasks(ws)
    .filter((t) => !hasFutureBlock(ws, t.id, now))
    .sort((a, b) => a.priority - b.priority || byOrder(a, b));
}

export function subtaskProgress(ws: Workspace, id: ID): { done: number; total: number } {
  const kids = Object.values(ws.tasks).filter((t) => t.parentId === id);
  return { done: kids.filter((k) => k.completed).length, total: kids.length };
}

export function completedTasks(ws: Workspace, limit = 200): Task[] {
  return Object.values(ws.tasks)
    .filter((t) => t.completed)
    .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))
    .slice(0, limit);
}

export function blocksForTask(ws: Workspace, taskId: ID): Block[] {
  return Object.values(ws.blocks)
    .filter((b) => b.taskId === taskId)
    .sort((a, b) => a.start.localeCompare(b.start));
}
