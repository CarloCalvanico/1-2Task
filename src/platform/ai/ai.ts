/**
 * Optional Claude helpers (artifact only, `sample` capability). Called only on a user action.
 * `not_granted` hides the features for the session; `rate_limited` backs off for a minute.
 * Model output is untrusted: every field is validated and only used as plain text.
 */
import type { SampleLike } from '../claudeRuntime';
import type { Due, HHMM, ISODate, Priority } from '../../domain/models';

export interface AiQuickAdd {
  title: string;
  due?: Due;
  priority?: Priority;
  labels?: string[];
  durationMin?: number;
}

export interface AiDayPlan {
  blocks: { taskId: string; start: HHMM; end: HHMM }[];
  note: string;
}

export interface AiApi {
  readonly available: boolean;
  readonly coolingDown: boolean;
  quickAdd(text: string, today: ISODate): Promise<AiQuickAdd>;
  estimateDuration(task: { title: string; description: string }): Promise<number>;
  breakIntoSubtasks(task: { title: string; description: string }): Promise<string[]>;
  planMyDay(input: {
    date: ISODate;
    tasks: {
      id: string;
      title: string;
      durationMin: number;
      priority: number;
      deadline?: string | null;
    }[];
    busy: { start: HHMM; end: HHMM }[];
  }): Promise<AiDayPlan>;
}

export class NoneAi implements AiApi {
  readonly available = false;
  readonly coolingDown = false;
  private fail(): never {
    throw {
      code: 'not_granted',
      message: 'Claude helpers are only available in the claude.ai artifact.',
    };
  }
  quickAdd(): Promise<AiQuickAdd> {
    return Promise.reject(this.fail());
  }
  estimateDuration(): Promise<number> {
    return Promise.reject(this.fail());
  }
  breakIntoSubtasks(): Promise<string[]> {
    return Promise.reject(this.fail());
  }
  planMyDay(): Promise<AiDayPlan> {
    return Promise.reject(this.fail());
  }
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const BACKOFF_MS = 60_000;

export class SampleAi implements AiApi {
  private disabled = false;
  private coolUntil = 0;

  constructor(
    private readonly sample: SampleLike,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  get available(): boolean {
    return !this.disabled;
  }

  get coolingDown(): boolean {
    return this.clock() < this.coolUntil;
  }

  private async ask<T>(prompt: string): Promise<T> {
    if (this.disabled)
      throw { code: 'not_granted', message: 'Claude helpers are turned off for this page.' };
    if (this.coolingDown)
      throw { code: 'rate_limited', message: 'Claude is busy; try again in a minute.' };
    try {
      return await this.sample.json<T>(prompt, { modelTier: 'quick' });
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === 'not_granted' || code === 'sampling_disabled' || code === 'not_declared')
        this.disabled = true;
      if (code === 'rate_limited') this.coolUntil = this.clock() + BACKOFF_MS;
      throw e;
    }
  }

  async quickAdd(text: string, today: ISODate): Promise<AiQuickAdd> {
    const r = await this.ask<Record<string, unknown>>(
      [
        'You turn a to-do written in natural language into structured fields.',
        `Today is ${today}. Reply with ONLY a JSON object with these optional keys:`,
        '"title" (string, the task without date/priority words), "date" (YYYY-MM-DD), "time" (HH:mm, 24h),',
        '"priority" (1 = urgent … 4 = normal), "labels" (array of short strings), "durationMin" (number).',
        'Omit keys you are unsure about. Text:',
        JSON.stringify(text),
      ].join('\n'),
    );
    const out: AiQuickAdd = {
      title:
        typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 300) : text.trim(),
    };
    if (typeof r.date === 'string' && DATE_RE.test(r.date)) {
      out.due = { date: r.date };
      if (typeof r.time === 'string' && HHMM_RE.test(r.time)) out.due.time = r.time;
    }
    if (r.priority === 1 || r.priority === 2 || r.priority === 3 || r.priority === 4)
      out.priority = r.priority;
    if (Array.isArray(r.labels)) {
      const labels = r.labels.filter(
        (l): l is string => typeof l === 'string' && /^[\p{L}\p{N}_-]{1,40}$/u.test(l),
      );
      if (labels.length) out.labels = labels.slice(0, 5);
    }
    if (typeof r.durationMin === 'number' && r.durationMin > 0 && r.durationMin <= 1440)
      out.durationMin = Math.round(r.durationMin);
    return out;
  }

  async estimateDuration(task: { title: string; description: string }): Promise<number> {
    const r = await this.ask<{ minutes?: unknown }>(
      [
        'Estimate how many minutes of focused work this task takes for one person.',
        'Reply with ONLY {"minutes": <number>}.',
        `Task: ${JSON.stringify(task.title)}`,
        task.description ? `Notes: ${JSON.stringify(task.description.slice(0, 1000))}` : '',
      ].join('\n'),
    );
    const m = typeof r.minutes === 'number' && Number.isFinite(r.minutes) ? r.minutes : 30;
    return Math.min(480, Math.max(5, Math.round(m / 5) * 5));
  }

  async breakIntoSubtasks(task: { title: string; description: string }): Promise<string[]> {
    const r = await this.ask<{ subtasks?: unknown }>(
      [
        'Break this task into 3–7 concrete, short subtasks (imperative mood, under 80 characters each).',
        'Reply with ONLY {"subtasks": ["...", "..."]}.',
        `Task: ${JSON.stringify(task.title)}`,
        task.description ? `Notes: ${JSON.stringify(task.description.slice(0, 1000))}` : '',
      ].join('\n'),
    );
    const list = Array.isArray(r.subtasks) ? r.subtasks : [];
    return list
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map((s) => s.trim().slice(0, 120))
      .slice(0, 8);
  }

  async planMyDay(input: Parameters<AiApi['planMyDay']>[0]): Promise<AiDayPlan> {
    const r = await this.ask<{ blocks?: unknown; note?: unknown }>(
      [
        `Plan the working day ${input.date} (09:00–18:00, keep 12:30–13:30 free, 10 minutes between blocks).`,
        'Place the most important tasks first; do not overlap the busy times. Reply with ONLY',
        '{"blocks": [{"taskId": "...", "start": "HH:mm", "end": "HH:mm"}], "note": "one short sentence"}.',
        `Tasks: ${JSON.stringify(input.tasks)}`,
        `Busy: ${JSON.stringify(input.busy)}`,
      ].join('\n'),
    );
    const ids = new Set(input.tasks.map((t) => t.id));
    const blocks = (Array.isArray(r.blocks) ? r.blocks : [])
      .filter((b): b is { taskId: string; start: string; end: string } => {
        const x = b as Record<string, unknown>;
        return (
          typeof x?.taskId === 'string' &&
          ids.has(x.taskId) &&
          typeof x.start === 'string' &&
          typeof x.end === 'string' &&
          HHMM_RE.test(x.start) &&
          HHMM_RE.test(x.end) &&
          x.start < x.end
        );
      })
      .map((b) => ({ taskId: b.taskId, start: b.start, end: b.end }));
    return { blocks, note: typeof r.note === 'string' ? r.note.slice(0, 300) : '' };
  }
}
