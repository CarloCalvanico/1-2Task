import type {
  ID,
  ISOInstant,
  Label,
  Project,
  SavedFilter,
  Section,
  Settings,
  Task,
  Workspace,
} from './models';

/** Random id (UUID v4 when available). */
export function newId(): ID {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export type IdGen = () => ID;

export function defaultSettings(): Settings {
  return {
    scheduler: {
      timeZone: 'America/New_York',
      timeMaps: [
        {
          id: 'work',
          name: 'Work',
          windows: [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' }],
        },
        {
          id: 'personal',
          name: 'Personal',
          windows: [
            { days: [1, 2, 3, 4, 5], start: '18:00', end: '21:00' },
            { days: [0, 6], start: '10:00', end: '18:00' },
          ],
        },
      ],
      defaultDurationMin: 30,
      bufferMin: 10,
      lunch: { start: '12:30', end: '13:30' },
      maxTaskMinutesPerDay: 300,
      chunkMinMin: 30,
      chunkMaxMin: 120,
      chunkThresholdMin: 120,
      horizonDays: 14,
      previewFirst: false,
      freeBusyDefence: false,
      freeBusyFlipWorkHours: 24,
      habitsEnabled: false,
      customTimeMapsEnabled: false,
    },
    sync: {
      enabled: true,
      pollMinutes: 3,
      windowPastDays: 1,
      windowFutureDays: 14,
      colorId: '9',
      outlookEnabled: true,
      importTodoEvents: true,
    },
    theme: 'system',
    dailyGoal: 5,
    weeklyGoal: 25,
    vacationMode: false,
    daysOff: [],
  };
}

export function createProject(
  fields: Partial<Project> & Pick<Project, 'name'>,
  idGen: IdGen = newId,
): Project {
  return {
    id: fields.id ?? idGen(),
    name: fields.name,
    color: fields.color ?? 'charcoal',
    favorite: fields.favorite ?? false,
    archived: fields.archived ?? false,
    parentId: fields.parentId ?? null,
    order: fields.order ?? 0,
    timeMapId: fields.timeMapId ?? 'work',
    isInbox: fields.isInbox ?? false,
  };
}

export function createSection(
  fields: Partial<Section> & Pick<Section, 'name' | 'projectId'>,
  idGen: IdGen = newId,
): Section {
  return {
    id: fields.id ?? idGen(),
    projectId: fields.projectId,
    name: fields.name,
    order: fields.order ?? 0,
  };
}

export function createLabel(
  fields: Partial<Label> & Pick<Label, 'name'>,
  idGen: IdGen = newId,
): Label {
  return {
    id: fields.id ?? idGen(),
    name: fields.name,
    color: fields.color ?? 'charcoal',
    favorite: fields.favorite ?? false,
    timeMapId: fields.timeMapId ?? null,
  };
}

export function createFilter(
  fields: Partial<SavedFilter> & Pick<SavedFilter, 'name' | 'query'>,
  idGen: IdGen = newId,
): SavedFilter {
  return {
    id: fields.id ?? idGen(),
    name: fields.name,
    query: fields.query,
    color: fields.color ?? 'charcoal',
    favorite: fields.favorite ?? false,
    order: fields.order ?? 0,
  };
}

export function createTask(
  fields: Partial<Task> & Pick<Task, 'title' | 'projectId'>,
  now: ISOInstant,
  idGen: IdGen = newId,
): Task {
  return {
    id: fields.id ?? idGen(),
    title: fields.title,
    description: fields.description ?? '',
    projectId: fields.projectId,
    sectionId: fields.sectionId ?? null,
    parentId: fields.parentId ?? null,
    order: fields.order ?? 0,
    priority: fields.priority ?? 4,
    labels: fields.labels ?? [],
    due: fields.due ?? null,
    deadline: fields.deadline ?? null,
    durationMin: fields.durationMin ?? null,
    reminders: fields.reminders ?? [],
    comments: fields.comments ?? [],
    completed: fields.completed ?? false,
    completedAt: fields.completedAt ?? null,
    history: fields.history ?? [],
    collapsed: fields.collapsed ?? false,
    autoSchedule: fields.autoSchedule ?? true,
    sourceEventId: fields.sourceEventId ?? null,
    createdAt: fields.createdAt ?? now,
    updatedAt: fields.updatedAt ?? now,
  };
}

export const INBOX_ID = 'inbox';
export const PERSONAL_ID = 'personal';

export function defaultWorkspace(_now: ISOInstant): Workspace {
  const inbox = createProject({
    id: INBOX_ID,
    name: 'Inbox',
    isInbox: true,
    timeMapId: 'work',
    order: 0,
  });
  const personal = createProject({
    id: PERSONAL_ID,
    name: 'Personal',
    timeMapId: 'personal',
    color: 'blue',
    order: 1,
  });
  return {
    version: 1,
    tasks: {},
    projects: { [inbox.id]: inbox, [personal.id]: personal },
    sections: {},
    labels: {},
    filters: {},
    blocks: {},
    habits: {},
    settings: defaultSettings(),
  };
}
