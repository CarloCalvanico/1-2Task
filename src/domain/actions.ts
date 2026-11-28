/**
 * Pure workspace actions. Every function returns a new Workspace (or the same object when nothing
 * changed) and never mutates its input, so the store can keep snapshots for undo/redo.
 */
import type {
  Block,
  Habit,
  ID,
  ISODate,
  ISOInstant,
  Label,
  Project,
  SavedFilter,
  Section,
  Settings,
  Task,
  Workspace,
} from './models';
import {
  createFilter,
  createLabel,
  createProject,
  createSection,
  createTask,
  INBOX_ID,
  newId,
  type IdGen,
} from './factory';
import { completeTask as completeRecurring } from './recurrence';
import { formatHHMM, instantToZoned } from './time';
import type { QuickAddResult } from './quickadd';

export interface ActionCtx {
  now: ISOInstant;
  idGen?: IdGen;
}

function gen(ctx: ActionCtx): IdGen {
  return ctx.idGen ?? newId;
}

function inboxId(ws: Workspace): ID {
  return Object.values(ws.projects).find((p) => p.isInbox)?.id ?? INBOX_ID;
}

function siblings(ws: Workspace, t: Pick<Task, 'projectId' | 'sectionId' | 'parentId'>): Task[] {
  return Object.values(ws.tasks)
    .filter(
      (x) =>
        x.projectId === t.projectId && x.sectionId === t.sectionId && x.parentId === t.parentId,
    )
    .sort((a, b) => a.order - b.order);
}

function nextOrder(list: { order: number }[]): number {
  return list.reduce((m, x) => Math.max(m, x.order), -1) + 1;
}

/** All descendant task ids of `id` (not including `id`). */
export function descendantIds(ws: Workspace, id: ID): ID[] {
  const out: ID[] = [];
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const t of Object.values(ws.tasks)) {
      if (t.parentId === cur) {
        out.push(t.id);
        stack.push(t.id);
      }
    }
  }
  return out;
}

function withTasks(ws: Workspace, tasks: Record<ID, Task>): Workspace {
  return { ...ws, tasks };
}

// ---------------------------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------------------------

export function addTask(
  ws: Workspace,
  fields: Partial<Task> & Pick<Task, 'title'>,
  ctx: ActionCtx,
): { ws: Workspace; task: Task } {
  const parent = fields.parentId ? ws.tasks[fields.parentId] : undefined;
  const projectId = fields.projectId ?? parent?.projectId ?? inboxId(ws);
  const sectionId = fields.sectionId !== undefined ? fields.sectionId : (parent?.sectionId ?? null);
  const parentId = fields.parentId ?? null;
  const order = fields.order ?? nextOrder(siblings(ws, { projectId, sectionId, parentId }));
  const task = createTask({ ...fields, projectId, sectionId, parentId, order }, ctx.now, gen(ctx));
  return { ws: withTasks(ws, { ...ws.tasks, [task.id]: task }), task };
}

export interface QuickAddDefaults {
  projectId?: ID;
  sectionId?: ID | null;
  parentId?: ID | null;
  labels?: string[];
  due?: Task['due'];
}

/** Creates a task from a Quick Add parse, creating any new project, section or labels it names. */
export function addTaskFromQuickAdd(
  ws: Workspace,
  qa: QuickAddResult,
  defaults: QuickAddDefaults,
  ctx: ActionCtx,
): { ws: Workspace; task: Task } {
  let next = ws;
  let projectId = qa.projectId ?? (qa.projectName ? undefined : defaults.projectId);
  if (!projectId && qa.projectName) {
    const existing = Object.values(next.projects).find(
      (p) => p.name.toLowerCase() === qa.projectName!.toLowerCase(),
    );
    if (existing) projectId = existing.id;
    else {
      const r = addProject(next, { name: qa.projectName }, ctx);
      next = r.ws;
      projectId = r.project.id;
    }
  }
  projectId ??= inboxId(next);

  const sectionIn = (id: ID | null | undefined): ID | null =>
    id && next.sections[id]?.projectId === projectId ? id : null;
  let sectionId: ID | null =
    sectionIn(qa.sectionId) ??
    (projectId === defaults.projectId ? sectionIn(defaults.sectionId) : null);
  if (!qa.sectionId && qa.sectionName) {
    const existing = Object.values(next.sections).find(
      (s) => s.projectId === projectId && s.name.toLowerCase() === qa.sectionName!.toLowerCase(),
    );
    if (existing) sectionId = existing.id;
    else {
      const r = addSection(next, { name: qa.sectionName, projectId }, ctx);
      next = r.ws;
      sectionId = r.section.id;
    }
  }

  const labels = [...(defaults.labels ?? [])];
  for (const l of qa.labels)
    if (!labels.some((x) => x.toLowerCase() === l.toLowerCase())) labels.push(l);
  for (const name of labels) {
    if (!Object.values(next.labels).some((l) => l.name.toLowerCase() === name.toLowerCase())) {
      next = addLabel(next, { name }, ctx).ws;
    }
  }

  const idGen = gen(ctx);
  const fields: Partial<Task> & Pick<Task, 'title'> = {
    title: qa.title || 'Untitled task',
    projectId,
    sectionId,
    parentId: defaults.parentId ?? null,
    labels,
    priority: qa.priority ?? 4,
    due: qa.due === undefined ? (defaults.due ?? null) : qa.due,
    deadline: qa.deadline ?? null,
    durationMin: qa.durationMin ?? null,
    reminders: (qa.reminderMinutes ?? []).map((m) => ({ id: idGen(), minutesBefore: m })),
  };
  return addTask(next, fields, { ...ctx, idGen });
}

export function updateTask(ws: Workspace, id: ID, patch: Partial<Task>, ctx: ActionCtx): Workspace {
  const t = ws.tasks[id];
  if (!t) return ws;
  const updated: Task = { ...t, ...patch, id, updatedAt: ctx.now };
  return withTasks(ws, { ...ws.tasks, [id]: updated });
}

/** Completes a task. Recurring tasks advance to their next occurrence; others complete with their subtasks. */
export function completeTask(ws: Workspace, id: ID, ctx: ActionCtx): Workspace {
  const t = ws.tasks[id];
  if (!t || t.completed) return ws;
  const next = completeRecurring(t, ctx.now, ws.settings.scheduler.timeZone);
  const tasks = { ...ws.tasks, [id]: next };
  let blocks = ws.blocks;
  if (!next.completed) {
    // A recurring parent moved to its next occurrence: its checklist starts over (Todoist behaviour).
    for (const d of descendantIds(ws, id)) {
      const c = tasks[d]!;
      if (c.completed) tasks[d] = { ...c, completed: false, completedAt: null, updatedAt: ctx.now };
    }
    // The completed occurrence's blocks stay on the calendar as ✓ history.
    for (const b of Object.values(ws.blocks)) {
      if (b.taskId === id && !b.doneAt) {
        if (blocks === ws.blocks) blocks = { ...ws.blocks };
        blocks[b.id] = { ...b, doneAt: ctx.now, busy: false };
      }
    }
  } else {
    for (const d of descendantIds(ws, id)) {
      const c = tasks[d]!;
      if (!c.completed)
        tasks[d] = {
          ...c,
          completed: true,
          completedAt: ctx.now,
          updatedAt: ctx.now,
          history: [...c.history, { at: ctx.now, ...(c.due ? { dueDate: c.due.date } : {}) }],
        };
    }
  }
  return { ...ws, tasks, blocks };
}

export function uncompleteTask(ws: Workspace, id: ID, ctx: ActionCtx): Workspace {
  const t = ws.tasks[id];
  if (!t || !t.completed) return ws;
  return withTasks(ws, {
    ...ws.tasks,
    [id]: {
      ...t,
      completed: false,
      completedAt: null,
      history: t.history.slice(0, -1),
      updatedAt: ctx.now,
    },
  });
}

/** Deletes a task, its subtasks and all their blocks. */
export function deleteTask(ws: Workspace, id: ID): Workspace {
  if (!ws.tasks[id]) return ws;
  const ids = new Set([id, ...descendantIds(ws, id)]);
  return removeTasks(ws, ids);
}

function removeTasks(ws: Workspace, ids: Set<ID>): Workspace {
  const tasks: Record<ID, Task> = {};
  for (const [k, v] of Object.entries(ws.tasks)) if (!ids.has(k)) tasks[k] = v;
  const blocks: Record<ID, Block> = {};
  for (const [k, v] of Object.entries(ws.blocks)) if (!ids.has(v.taskId)) blocks[k] = v;
  return { ...ws, tasks, blocks };
}

export interface MoveTarget {
  projectId?: ID;
  sectionId?: ID | null;
  parentId?: ID | null;
  /** Position among the new siblings; defaults to the end. */
  index?: number;
}

/** Moves a task (and its subtasks) to another project/section/parent. */
export function moveTask(ws: Workspace, id: ID, target: MoveTarget, ctx: ActionCtx): Workspace {
  const t = ws.tasks[id];
  if (!t) return ws;
  const projectId = target.projectId ?? t.projectId;
  const projectChanged = projectId !== t.projectId;
  let parentId =
    target.parentId !== undefined ? target.parentId : projectChanged ? null : t.parentId;
  if (parentId && (parentId === id || descendantIds(ws, id).includes(parentId)))
    parentId = t.parentId;
  const parent = parentId ? ws.tasks[parentId] : undefined;
  const sectionId =
    target.sectionId !== undefined
      ? target.sectionId
      : parent
        ? parent.sectionId
        : projectChanged
          ? null
          : t.sectionId;
  const sibs = siblings(ws, { projectId, sectionId, parentId }).filter((x) => x.id !== id);
  const index = Math.max(0, Math.min(target.index ?? sibs.length, sibs.length));
  sibs.splice(index, 0, t);
  const tasks = { ...ws.tasks };
  sibs.forEach((s, i) => {
    tasks[s.id] = { ...tasks[s.id]!, order: i };
  });
  tasks[id] = { ...tasks[id]!, projectId, sectionId, parentId, updatedAt: ctx.now };
  for (const d of descendantIds(ws, id)) {
    tasks[d] = { ...tasks[d]!, projectId, sectionId, updatedAt: ctx.now };
  }
  return withTasks(ws, tasks);
}

/** Makes the task a subtask of the sibling above it (Ctrl+]). No-op at the top of a list. */
export function indentTask(ws: Workspace, id: ID, ctx: ActionCtx): Workspace {
  const t = ws.tasks[id];
  if (!t) return ws;
  const sibs = siblings(ws, t);
  const i = sibs.findIndex((s) => s.id === id);
  if (i <= 0) return ws;
  const newParent = sibs[i - 1]!;
  return moveTask(ws, id, { parentId: newParent.id, sectionId: newParent.sectionId }, ctx);
}

/** Moves a subtask up one level, right after its former parent (Ctrl+[). */
export function outdentTask(ws: Workspace, id: ID, ctx: ActionCtx): Workspace {
  const t = ws.tasks[id];
  if (!t || !t.parentId) return ws;
  const parent = ws.tasks[t.parentId];
  if (!parent) return ws;
  const sibs = siblings(ws, parent);
  const index = sibs.findIndex((s) => s.id === parent.id) + 1;
  return moveTask(ws, id, { parentId: parent.parentId, sectionId: parent.sectionId, index }, ctx);
}

export function reorderTasks(ws: Workspace, orderedIds: ID[], ctx: ActionCtx): Workspace {
  const tasks = { ...ws.tasks };
  orderedIds.forEach((id, i) => {
    const t = tasks[id];
    if (t) tasks[id] = { ...t, order: i, updatedAt: ctx.now };
  });
  return withTasks(ws, tasks);
}

export function addComment(ws: Workspace, taskId: ID, text: string, ctx: ActionCtx): Workspace {
  const t = ws.tasks[taskId];
  if (!t || !text.trim()) return ws;
  const comment = { id: gen(ctx)(), text, createdAt: ctx.now };
  return updateTask(ws, taskId, { comments: [...t.comments, comment] }, ctx);
}

export function deleteComment(ws: Workspace, taskId: ID, commentId: ID, ctx: ActionCtx): Workspace {
  const t = ws.tasks[taskId];
  if (!t) return ws;
  return updateTask(ws, taskId, { comments: t.comments.filter((c) => c.id !== commentId) }, ctx);
}

// ---------------------------------------------------------------------------------------------
// Projects, sections, labels, filters
// ---------------------------------------------------------------------------------------------

export function addProject(
  ws: Workspace,
  fields: Partial<Project> & Pick<Project, 'name'>,
  ctx: ActionCtx,
): { ws: Workspace; project: Project } {
  const project = createProject(
    { ...fields, order: fields.order ?? nextOrder(Object.values(ws.projects)), isInbox: false },
    gen(ctx),
  );
  return { ws: { ...ws, projects: { ...ws.projects, [project.id]: project } }, project };
}

export function updateProject(ws: Workspace, id: ID, patch: Partial<Project>): Workspace {
  const p = ws.projects[id];
  if (!p) return ws;
  const safe = { ...patch };
  if (p.isInbox) {
    delete safe.archived;
    delete safe.parentId;
  }
  return { ...ws, projects: { ...ws.projects, [id]: { ...p, ...safe, id, isInbox: p.isInbox } } };
}

/** Deletes a project with its sub-projects, sections and tasks. The Inbox can't be deleted. */
export function deleteProject(ws: Workspace, id: ID): Workspace {
  const p = ws.projects[id];
  if (!p || p.isInbox) return ws;
  const ids = new Set<ID>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const q of Object.values(ws.projects))
      if (q.parentId && ids.has(q.parentId) && !ids.has(q.id)) {
        ids.add(q.id);
        grew = true;
      }
  }
  const projects: Record<ID, Project> = {};
  for (const [k, v] of Object.entries(ws.projects)) if (!ids.has(k)) projects[k] = v;
  const sections: Record<ID, Section> = {};
  for (const [k, v] of Object.entries(ws.sections)) if (!ids.has(v.projectId)) sections[k] = v;
  const doomed = new Set(
    Object.values(ws.tasks)
      .filter((t) => ids.has(t.projectId))
      .map((t) => t.id),
  );
  return removeTasks({ ...ws, projects, sections }, doomed);
}

export function addSection(
  ws: Workspace,
  fields: Partial<Section> & Pick<Section, 'name' | 'projectId'>,
  ctx: ActionCtx,
): { ws: Workspace; section: Section } {
  const inProject = Object.values(ws.sections).filter((s) => s.projectId === fields.projectId);
  const section = createSection(
    { ...fields, order: fields.order ?? nextOrder(inProject) },
    gen(ctx),
  );
  return { ws: { ...ws, sections: { ...ws.sections, [section.id]: section } }, section };
}

export function updateSection(ws: Workspace, id: ID, patch: Partial<Section>): Workspace {
  const s = ws.sections[id];
  if (!s) return ws;
  return { ...ws, sections: { ...ws.sections, [id]: { ...s, ...patch, id } } };
}

export function deleteSection(ws: Workspace, id: ID): Workspace {
  if (!ws.sections[id]) return ws;
  const sections = { ...ws.sections };
  delete sections[id];
  const doomed = new Set(
    Object.values(ws.tasks)
      .filter((t) => t.sectionId === id)
      .map((t) => t.id),
  );
  return removeTasks({ ...ws, sections }, doomed);
}

export function addLabel(
  ws: Workspace,
  fields: Partial<Label> & Pick<Label, 'name'>,
  ctx: ActionCtx,
): { ws: Workspace; label: Label } {
  const label = createLabel(fields, gen(ctx));
  return { ws: { ...ws, labels: { ...ws.labels, [label.id]: label } }, label };
}

export function updateLabel(
  ws: Workspace,
  id: ID,
  patch: Partial<Label>,
  ctx: ActionCtx,
): Workspace {
  const l = ws.labels[id];
  if (!l) return ws;
  const next: Workspace = { ...ws, labels: { ...ws.labels, [id]: { ...l, ...patch, id } } };
  if (patch.name && patch.name !== l.name) {
    const old = l.name.toLowerCase();
    const tasks = { ...next.tasks };
    for (const t of Object.values(tasks)) {
      if (t.labels.some((x) => x.toLowerCase() === old)) {
        tasks[t.id] = {
          ...t,
          labels: t.labels.map((x) => (x.toLowerCase() === old ? patch.name! : x)),
          updatedAt: ctx.now,
        };
      }
    }
    next.tasks = tasks;
  }
  return next;
}

export function deleteLabel(ws: Workspace, id: ID, ctx: ActionCtx): Workspace {
  const l = ws.labels[id];
  if (!l) return ws;
  const labels = { ...ws.labels };
  delete labels[id];
  const name = l.name.toLowerCase();
  const tasks = { ...ws.tasks };
  for (const t of Object.values(tasks)) {
    if (t.labels.some((x) => x.toLowerCase() === name)) {
      tasks[t.id] = {
        ...t,
        labels: t.labels.filter((x) => x.toLowerCase() !== name),
        updatedAt: ctx.now,
      };
    }
  }
  return { ...ws, labels, tasks };
}

export function addFilter(
  ws: Workspace,
  fields: Partial<SavedFilter> & Pick<SavedFilter, 'name' | 'query'>,
  ctx: ActionCtx,
): { ws: Workspace; filter: SavedFilter } {
  const filter = createFilter(
    { ...fields, order: fields.order ?? nextOrder(Object.values(ws.filters)) },
    gen(ctx),
  );
  return { ws: { ...ws, filters: { ...ws.filters, [filter.id]: filter } }, filter };
}

export function updateFilter(ws: Workspace, id: ID, patch: Partial<SavedFilter>): Workspace {
  const f = ws.filters[id];
  if (!f) return ws;
  return { ...ws, filters: { ...ws.filters, [id]: { ...f, ...patch, id } } };
}

export function deleteFilter(ws: Workspace, id: ID): Workspace {
  if (!ws.filters[id]) return ws;
  const filters = { ...ws.filters };
  delete filters[id];
  return { ...ws, filters };
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

export interface SettingsPatch extends Omit<Partial<Settings>, 'scheduler' | 'sync'> {
  scheduler?: Partial<Settings['scheduler']>;
  sync?: Partial<Settings['sync']>;
}

export function updateSettings(ws: Workspace, patch: SettingsPatch): Workspace {
  const { scheduler, sync, ...rest } = patch;
  return {
    ...ws,
    settings: {
      ...ws.settings,
      ...rest,
      scheduler: { ...ws.settings.scheduler, ...(scheduler ?? {}) },
      sync: { ...ws.settings.sync, ...(sync ?? {}) },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Blocks and scheduling flags
// ---------------------------------------------------------------------------------------------

/** Replaces all blocks (the scheduler's output). */
export function setBlocks(ws: Workspace, blocks: Block[]): Workspace {
  const map: Record<ID, Block> = {};
  for (const b of blocks) map[b.id] = b;
  return { ...ws, blocks: map };
}

export function upsertBlock(ws: Workspace, block: Block): Workspace {
  return { ...ws, blocks: { ...ws.blocks, [block.id]: block } };
}

export function removeBlock(ws: Workspace, id: ID): Workspace {
  if (!ws.blocks[id]) return ws;
  const blocks = { ...ws.blocks };
  delete blocks[id];
  return { ...ws, blocks };
}

/** Moves or resizes a block; a user move locks it so the scheduler won't move it again. */
export function moveBlock(ws: Workspace, id: ID, start: ISOInstant, end: ISOInstant): Workspace {
  const b = ws.blocks[id];
  if (!b) return ws;
  let next = upsertBlock(ws, { ...b, start, end, locked: true });
  const task = ws.tasks[b.taskId];
  if (!task) return next;
  const minutes = Math.round((Date.parse(end) - Date.parse(start)) / 60000);
  const patch: Partial<Task> = {};
  if (b.pinned && task.due?.time) {
    // A pinned block is the task's due time: moving it reschedules the task.
    const z = instantToZoned(start, ws.settings.scheduler.timeZone);
    patch.due = { ...task.due, date: z.date, time: formatHHMM(z.minutes) };
  }
  const onlyBlock = Object.values(ws.blocks).every((x) => x.taskId !== b.taskId || x.id === id);
  if (onlyBlock && minutes > 0 && minutes !== task.durationMin) patch.durationMin = minutes;
  if (Object.keys(patch).length)
    next = { ...next, tasks: { ...next.tasks, [task.id]: { ...task, ...patch } } };
  return next;
}

/** Removes the task's future blocks and turns off auto-scheduling (the user took it off the calendar). */
export function unscheduleTask(ws: Workspace, taskId: ID, ctx: ActionCtx): Workspace {
  const blocks: Record<ID, Block> = {};
  const nowMs = Date.parse(ctx.now);
  for (const [k, v] of Object.entries(ws.blocks)) {
    if (v.taskId === taskId && Date.parse(v.end) > nowMs) continue;
    blocks[k] = v;
  }
  return updateTask({ ...ws, blocks }, taskId, { autoSchedule: false }, ctx);
}

export function setAutoSchedule(ws: Workspace, taskId: ID, on: boolean, ctx: ActionCtx): Workspace {
  return updateTask(ws, taskId, { autoSchedule: on }, ctx);
}

// ---------------------------------------------------------------------------------------------
// Habits
// ---------------------------------------------------------------------------------------------

export function addHabit(
  ws: Workspace,
  fields: Omit<Habit, 'id' | 'enabled' | 'skipped' | 'deleted' | 'timeMapId'> & Partial<Habit>,
  ctx: ActionCtx,
): { ws: Workspace; habit: Habit } {
  const habit: Habit = {
    enabled: true,
    skipped: [],
    deleted: [],
    timeMapId: null,
    ...fields,
    id: fields.id ?? gen(ctx)(),
  };
  return { ws: { ...ws, habits: { ...ws.habits, [habit.id]: habit } }, habit };
}

export function updateHabit(ws: Workspace, id: ID, patch: Partial<Habit>): Workspace {
  const h = ws.habits[id];
  if (!h) return ws;
  return { ...ws, habits: { ...ws.habits, [id]: { ...h, ...patch, id } } };
}

export function deleteHabit(ws: Workspace, id: ID): Workspace {
  if (!ws.habits[id]) return ws;
  const habits = { ...ws.habits };
  delete habits[id];
  return { ...ws, habits };
}

/** Skip: the instance stays where it was and is not re-placed. */
export function skipHabitInstance(ws: Workspace, id: ID, date: ISODate): Workspace {
  const h = ws.habits[id];
  if (!h || h.skipped.includes(date)) return ws;
  return updateHabit(ws, id, { skipped: [...h.skipped, date] });
}

/** Delete: the instance is removed and placed again by the scheduler. */
export function deleteHabitInstance(ws: Workspace, id: ID, date: ISODate): Workspace {
  const h = ws.habits[id];
  if (!h || h.deleted.includes(date)) return ws;
  return updateHabit(ws, id, { deleted: [...h.deleted, date] });
}
