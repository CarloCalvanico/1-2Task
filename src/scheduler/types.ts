import type {
  Block,
  Habit,
  ID,
  ISODate,
  ISOInstant,
  Label,
  Project,
  SchedulerSettings,
  Task,
} from '../domain/models';

/** A busy interval from the calendars (already filtered: BUSY, not declined, not the app's own). */
export interface BusyInterval {
  start: ISOInstant;
  end: ISOInstant;
  id?: string;
}

export interface PlanInput {
  tasks: Task[];
  projects: Record<ID, Project>;
  labels?: Record<ID, Label>;
  busy: BusyInterval[];
  existingBlocks: Block[];
  habits?: Habit[];
  settings: SchedulerSettings;
  now: ISOInstant | Date;
}

export type UnfitReason = 'no-window' | 'too-long' | 'no-room';

export interface Unfit {
  taskId: ID;
  reason: UnfitReason;
  /** Human-readable reason for the "Couldn't fit" list. */
  detail: string;
}

export interface AtRisk {
  taskId: ID;
  deadline: ISODate;
  /** End of the last planned block, if any. */
  plannedEnd?: ISOInstant;
}

/** A task placed after its due date because its due date had no room. */
export interface Late {
  taskId: ID;
  dueDate: ISODate;
  placedDate: ISODate;
}

export interface PlanDiff {
  create: Block[];
  move: { before: Block; after: Block }[];
  delete: Block[];
}

export interface PlanResult {
  blocks: Block[];
  unfit: Unfit[];
  atRisk: AtRisk[];
  late: Late[];
  diff: PlanDiff;
}
