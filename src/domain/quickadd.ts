/**
 * Quick Add: natural-language task entry with token highlighting.
 *
 * Recognised tokens (anything left over becomes the title):
 *   #Project  /Section  @label  %label  p1–p4  {deadline phrase}  !30m (reminder)
 *   durations: 30m, 1h30, 45min, for 45m, for 1 hour, and time ranges 9:30-10:00
 *   dates (see dates/parseDate.ts), including recurring phrases and "no date"
 *
 * Every token carries [start, end) offsets into the original input so the UI can highlight it.
 * `confidence` drops when date-like words are left in the title, the title is empty, or a
 * deadline could not be parsed; the UI then offers the optional AI fallback.
 */
import type { Due, ISODate, Label, Priority, Project, Section } from './models';
import { findDate, parseDatePhrase, type DateParseContext } from './dates/parseDate';
import { parseHHMM } from './time';

export type QuickAddTokenType =
  'project' | 'section' | 'label' | 'priority' | 'date' | 'deadline' | 'duration' | 'reminder';

export interface QuickAddToken {
  type: QuickAddTokenType;
  start: number;
  end: number;
  text: string;
  /** Set when the token names a project/section that doesn't exist yet, or a deadline that didn't parse. */
  unknown?: boolean;
}

export interface QuickAddContext extends DateParseContext {
  projects: Project[];
  sections: Section[];
  labels: Label[];
}

export interface QuickAddResult {
  title: string;
  projectId?: string;
  /** Name of a project that doesn't exist yet. */
  projectName?: string;
  sectionId?: string;
  sectionName?: string;
  labels: string[];
  priority?: Priority;
  /** `null` means "no date" was typed: clear the due date. */
  due?: Due | null;
  deadline?: ISODate;
  durationMin?: number;
  reminderMinutes?: number[];
  tokens: QuickAddToken[];
  confidence: number;
  issues: string[];
}

type Range = [number, number];

const LABEL_CHARS = /[\p{L}\p{N}_\-.]/u;

function overlaps(ranges: Range[], s: number, e: number): boolean {
  return ranges.some(([a, b]) => s < b && e > a);
}

function isBoundaryBefore(text: string, i: number): boolean {
  return i === 0 || /\s/.test(text[i - 1]!);
}

function isBoundaryAfter(text: string, i: number): boolean {
  return i >= text.length || /[\s,.;!?]/.test(text[i]!);
}

/** Longest name from `names` that `text` has at `pos` (case-insensitive), ending at a boundary. */
function matchName<T extends { name: string }>(text: string, pos: number, items: T[]): T | null {
  const lower = text.toLowerCase();
  let best: T | null = null;
  for (const item of items) {
    const n = item.name.toLowerCase();
    if (!n) continue;
    if (lower.startsWith(n, pos) && isBoundaryAfter(text, pos + n.length)) {
      if (!best || n.length > best.name.length) best = item;
    }
  }
  return best;
}

function readWord(text: string, pos: number): string {
  let e = pos;
  while (e < text.length && LABEL_CHARS.test(text[e]!)) e++;
  let word = text.slice(pos, e);
  // Trailing dots/dashes are punctuation, not part of the name.
  word = word.replace(/[.-]+$/, '');
  return word;
}

const DATE_WORDS = [
  'today',
  'tomorrow',
  'tonight',
  'yesterday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'january',
  'february',
  'april',
  'july',
  'september',
  'october',
  'november',
  'december',
];

/** Ordinary words one edit away from a date word. */
const NOT_DATE_WORDS = new Set(['event', 'events', 'sunbay', 'mondays']);

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...Array<number>(b.length).fill(0),
  ]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
  return dp[a.length]![b.length]!;
}

/** Words left in the title that look like a date the parser didn't understand. */
function dateLikeLeftovers(title: string): string[] {
  const out: string[] = [];
  const words = title.toLowerCase().split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!.replace(/[,.;!?]+$/, '');
    if (DATE_WORDS.includes(w)) {
      out.push(w);
      continue;
    }
    if (
      w.length >= 5 &&
      !NOT_DATE_WORDS.has(w) &&
      DATE_WORDS.some(
        (d) => d.length >= 6 && editDistance(w, d) <= (w.length >= 8 && d.length >= 8 ? 2 : 1),
      )
    ) {
      out.push(w);
      continue;
    }
    if (/^\d{1,2}(:\d{2})?\s?(am|pm)$/.test(w)) out.push(w);
    if (w === 'at' && /^\d{1,2}(:\d{2})?$/.test(words[i + 1] ?? '')) out.push(`at ${words[i + 1]}`);
  }
  return out;
}

const DURATION_RE =
  /(?:for\s+)?(\d+(?:\.\d+)?)\s?(hours|hour|hrs|hr|h)(?:\s?(\d{1,2})\s?(?:minutes|minute|mins|min|m)?)?|(?:for\s+)?(\d+)\s?(minutes|minute|mins|min|m)/giy;

export function parseQuickAdd(input: string, ctx: QuickAddContext): QuickAddResult {
  const tokens: QuickAddToken[] = [];
  const consumed: Range[] = [];
  const issues: string[] = [];
  let confidence = 1;
  const result: QuickAddResult = { title: '', labels: [], tokens, confidence, issues };

  const take = (
    type: QuickAddTokenType,
    start: number,
    end: number,
    extra: Partial<QuickAddToken> = {},
  ) => {
    tokens.push({ type, start, end, text: input.slice(start, end), ...extra });
    consumed.push([start, end]);
  };

  // 1. Deadline in braces.
  for (const m of input.matchAll(/\{([^}]*)\}/g)) {
    const start = m.index;
    const end = start + m[0].length;
    const parsed = parseDatePhrase(m[1]!.trim(), ctx);
    if (parsed?.date && !parsed.recurrence) {
      result.deadline = parsed.date;
      take('deadline', start, end);
    } else {
      take('deadline', start, end, { unknown: true });
      issues.push(`Couldn't read the deadline "${m[1]!.trim()}"`);
      confidence -= 0.5;
    }
  }

  // 2. Reminders: !30m, !1h, !1d
  for (const m of input.matchAll(/!(\d+)\s?(m|min|mins|h|hr|hrs|d|day|days)?(?=\s|$)/g)) {
    const start = m.index;
    if (!isBoundaryBefore(input, start) || overlaps(consumed, start, start + m[0].length)) continue;
    const n = Number(m[1]);
    const unit = (m[2] ?? 'm')[0];
    const minutes = unit === 'h' ? n * 60 : unit === 'd' ? n * 1440 : n;
    (result.reminderMinutes ??= []).push(minutes);
    take('reminder', start, start + m[0].length);
  }

  // 3. Priority: last p1..p4 wins.
  for (const m of input.matchAll(/p([1-4])(?=[\s,.;!?]|$)/gi)) {
    const start = m.index;
    if (!isBoundaryBefore(input, start) || overlaps(consumed, start, start + 2)) continue;
    result.priority = Number(m[1]) as Priority;
    take('priority', start, start + 2);
  }

  // 4. Labels: @label and %label (not inside words such as email addresses).
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if ((ch !== '@' && ch !== '%') || !isBoundaryBefore(input, i) || overlaps(consumed, i, i + 1))
      continue;
    const known = matchName(input, i + 1, ctx.labels);
    const word = known ? input.slice(i + 1, i + 1 + known.name.length) : readWord(input, i + 1);
    if (!word) continue;
    const name = known ? known.name : word;
    if (!result.labels.some((l) => l.toLowerCase() === name.toLowerCase()))
      result.labels.push(name);
    take('label', i, i + 1 + word.length);
  }

  // 5. Project: #Name (longest known name, else one word as a new project).
  for (let i = 0; i < input.length; i++) {
    if (input[i] !== '#' || !isBoundaryBefore(input, i) || overlaps(consumed, i, i + 1)) continue;
    const known = matchName(
      input,
      i + 1,
      ctx.projects.filter((p) => !p.archived),
    );
    if (known) {
      result.projectId = known.id;
      delete result.projectName;
      take('project', i, i + 1 + known.name.length);
    } else {
      const word = readWord(input, i + 1);
      // "#42" is an issue or PR number, not a project.
      if (!word || /^\d+$/.test(word)) continue;
      result.projectName = word;
      delete result.projectId;
      take('project', i, i + 1 + word.length, { unknown: true });
      issues.push(`New project "${word}"`);
      confidence -= 0.1;
    }
  }

  // 6. Section: /Name, preferring sections of the chosen project.
  for (let i = 0; i < input.length; i++) {
    if (input[i] !== '/' || !isBoundaryBefore(input, i) || overlaps(consumed, i, i + 1)) continue;
    const pool = result.projectName
      ? [] // a new project has no sections yet
      : result.projectId
        ? ctx.sections.filter((s) => s.projectId === result.projectId)
        : ctx.sections;
    const known = matchName(input, i + 1, pool);
    if (known) {
      result.sectionId = known.id;
      if (!result.projectId && !result.projectName) result.projectId = known.projectId;
      take('section', i, i + 1 + known.name.length);
    } else {
      const word = readWord(input, i + 1);
      if (!word) continue;
      result.sectionName = word;
      take('section', i, i + 1 + word.length, { unknown: true });
    }
  }

  // 7. Durations.
  for (let i = 0; i < input.length; i++) {
    if (!isBoundaryBefore(input, i) || overlaps(consumed, i, i + 1)) continue;
    DURATION_RE.lastIndex = i;
    const m = DURATION_RE.exec(input);
    if (!m || m.index !== i) continue;
    const end = i + m[0].length;
    if (!isBoundaryAfter(input, end) || overlaps(consumed, i, end)) continue;
    // Bare "45 min" with a space needs "for": "Read 5 min" stays text unless written "5min".
    const hasFor = /^for\s/i.test(m[0]);
    if (!hasFor && /\d\s+[a-z]/i.test(m[0])) continue;
    let minutes: number;
    if (m[1] !== undefined) {
      minutes = Math.round(Number(m[1]) * 60) + (m[3] ? Number(m[3]) : 0);
    } else {
      minutes = Number(m[4]);
    }
    if (minutes <= 0 || minutes > 24 * 60) continue;
    result.durationMin = minutes;
    take('duration', i, end);
    i = end - 1;
  }

  // 8. Date (longest phrase in the unconsumed text).
  const dm = findDate(input, ctx, consumed);
  if (dm) {
    take('date', dm.start, dm.end);
    if (dm.noDate) {
      result.due = null;
    } else if (dm.date) {
      const due: Due = { date: dm.date };
      if (dm.time) due.time = dm.time;
      if (dm.recurrence) {
        due.recurrence = dm.recurrence;
        due.string = dm.text;
      }
      result.due = due;
      if (dm.time && dm.endTime) {
        const d = parseHHMM(dm.endTime) - parseHHMM(dm.time);
        if (d > 0) result.durationMin = d;
      }
    } else if (dm.recurrence) {
      issues.push('That repeat rule has no future dates');
      confidence -= 0.4;
    }
  }

  // Title = everything not consumed, whitespace collapsed.
  tokens.sort((a, b) => a.start - b.start);
  let title = '';
  let pos = 0;
  for (const [s, e] of [...consumed].sort((a, b) => a[0] - b[0])) {
    if (s > pos) title += input.slice(pos, s);
    title += ' ';
    pos = Math.max(pos, e);
  }
  title += input.slice(pos);
  result.title = title.replace(/\s+/g, ' ').trim();

  if (!result.title) {
    issues.push('No task name');
    confidence -= 0.5;
  }
  const leftovers = dateLikeLeftovers(result.title);
  if (leftovers.length > 0) {
    issues.push(`Didn't understand: ${leftovers.join(', ')}`);
    confidence -= 0.35 * leftovers.length;
  }
  result.confidence = Math.max(0, Math.min(1, Math.round(confidence * 100) / 100));
  return result;
}
