/**
 * Todoist-style filter language: parse a query into ASTs and match tasks against them.
 *
 * Grammar (keywords case-insensitive, whitespace-tolerant):
 *
 *   query   := expr (',' expr)*          one independent result list per expr
 *   expr    := and ('|' and)*
 *   and     := unary ('&' unary)*
 *   unary   := '!' unary | primary
 *   primary := '(' expr ')' | term
 *
 * Terms: `#Name`, `##Name`, `/Name`, `@label`, `p1`..`p4`, `today`, `tomorrow`, `overdue`,
 * `no date`, `no time`, `no deadline`, `no labels`, `recurring`, `subtask`, `scheduled`,
 * `unscheduled`, `due before: X`, `due after: X`, `deadline before: X`, `deadline after: X`,
 * `next N days`, `search: text`.
 *
 * Free text (location names, date phrases, search text) runs until one of `& | ) ,` or the end
 * and is trimmed. Error positions are 0-based character offsets into the query.
 */
import type { ISODate, Priority, Project, Section, Task } from './models';
import { addDays, diffDays, parseHHMM } from './time';

export class FilterSyntaxError extends Error {
  /** 0-based character offset in the query where the error was detected. */
  readonly position: number;

  constructor(message: string, position: number) {
    super(message);
    this.name = 'FilterSyntaxError';
    this.position = position;
  }
}

export type FilterKeyword =
  | 'today'
  | 'tomorrow'
  | 'overdue'
  | 'noDate'
  | 'noTime'
  | 'noDeadline'
  | 'noLabels'
  | 'recurring'
  | 'subtask'
  | 'scheduled'
  | 'unscheduled';

export type FilterNode =
  | { kind: 'or'; children: FilterNode[] }
  | { kind: 'and'; children: FilterNode[] }
  | { kind: 'not'; child: FilterNode }
  | { kind: 'project'; name: string; includeSubprojects: boolean }
  | { kind: 'section'; name: string }
  | { kind: 'label'; name: string }
  | { kind: 'priority'; priority: Priority }
  | { kind: 'keyword'; keyword: FilterKeyword }
  | { kind: 'dateCompare'; field: 'due' | 'deadline'; op: 'before' | 'after'; phrase: string }
  | { kind: 'nextDays'; days: number }
  | { kind: 'search'; text: string };

export interface FilterContext {
  /** Today in the settings time zone. */
  today: ISODate;
  /** Minutes since local midnight, for `overdue` on today's timed tasks. */
  nowMinutes: number;
  projects: Record<string, Project>;
  sections: Record<string, Section>;
  /** True if the task has a calendar block (is scheduled). */
  hasBlock: (taskId: string) => boolean;
  /** Natural-language date parser ("tomorrow", "jan 3", "next mon"); null when unparseable. */
  parseDate: (phrase: string) => ISODate | null;
}

// ---------------------------------------------------------------------------------------------
// Parser

/** Characters that end free text and separate terms. */
const TERMINATORS = new Set(['&', '|', ')', ',']);

const SIMPLE_KEYWORDS: ReadonlyArray<readonly [RegExp, FilterKeyword]> = [
  [/today\b/iy, 'today'],
  [/tomorrow\b/iy, 'tomorrow'],
  [/overdue\b/iy, 'overdue'],
  [/no\s+date\b/iy, 'noDate'],
  [/no\s+time\b/iy, 'noTime'],
  [/no\s+deadline\b/iy, 'noDeadline'],
  [/no\s+labels\b/iy, 'noLabels'],
  [/recurring\b/iy, 'recurring'],
  [/subtask\b/iy, 'subtask'],
  [/scheduled\b/iy, 'scheduled'],
  [/unscheduled\b/iy, 'unscheduled'],
];
const PRIORITY_RE = /p([1-4])\b/iy;
const DATE_COMPARE_RE = /(due|deadline)\s+(before|after)\s*:/iy;
const SEARCH_RE = /search\s*:/iy;
const NEXT_DAYS_RE = /next\s+(\d+)\s+days?\b/iy;
const WORD_RE = /[^\s&|(),!]+/y;
/** Maximum depth of nested `(` and `!`, so hostile input cannot overflow the stack. */
const MAX_NESTING = 100;

class Parser {
  private pos = 0;
  private depth = 0;

  constructor(private readonly src: string) {}

  parseQuery(): FilterNode[] {
    const lists: FilterNode[] = [];
    for (;;) {
      lists.push(this.parseOr());
      this.skipWs();
      const c = this.src[this.pos];
      if (c === undefined) return lists;
      if (c === ',') {
        this.pos += 1;
        continue;
      }
      if (c === ')') throw this.error("Unexpected ')'");
      throw this.error('Expected an operator (&, |) or a comma');
    }
  }

  private parseOr(): FilterNode {
    const children = [this.parseAnd()];
    while (this.consume('|')) children.push(this.parseAnd());
    return children.length === 1 ? (children[0] as FilterNode) : { kind: 'or', children };
  }

  private parseAnd(): FilterNode {
    const children = [this.parseUnary()];
    while (this.consume('&')) children.push(this.parseUnary());
    return children.length === 1 ? (children[0] as FilterNode) : { kind: 'and', children };
  }

  private parseUnary(): FilterNode {
    this.skipWs();
    if (this.src[this.pos] !== '!') return this.parsePrimary();
    this.enter();
    const child = this.parseUnary();
    this.depth -= 1;
    return { kind: 'not', child };
  }

  private parsePrimary(): FilterNode {
    this.skipWs();
    const c = this.src[this.pos];
    if (c === undefined) {
      throw this.error(this.src.trim() === '' ? 'Empty filter' : 'Expected a filter term');
    }
    if (TERMINATORS.has(c)) throw this.error('Expected a filter term');
    if (c === '(') {
      this.enter();
      const node = this.parseOr();
      if (this.consume(')')) {
        this.depth -= 1;
        return node;
      }
      throw this.error(
        this.pos >= this.src.length ? "Expected ')'" : "Expected an operator (&, |) or ')'",
      );
    }
    if (c === '#') {
      const includeSubprojects = this.src[this.pos + 1] === '#';
      this.pos += includeSubprojects ? 2 : 1;
      return { kind: 'project', name: this.readText('a project name'), includeSubprojects };
    }
    if (c === '/') {
      this.pos += 1;
      return { kind: 'section', name: this.readText('a section name') };
    }
    if (c === '@') {
      this.pos += 1;
      return { kind: 'label', name: this.readText('a label name') };
    }
    return this.parseKeyword();
  }

  private parseKeyword(): FilterNode {
    const start = this.pos;
    for (const [re, keyword] of SIMPLE_KEYWORDS) {
      if (this.match(re)) return { kind: 'keyword', keyword };
    }
    const priority = this.match(PRIORITY_RE);
    if (priority) return { kind: 'priority', priority: Number(priority[1]) as Priority };

    const compare = this.match(DATE_COMPARE_RE);
    if (compare) {
      return {
        kind: 'dateCompare',
        field: (compare[1] as string).toLowerCase() as 'due' | 'deadline',
        op: (compare[2] as string).toLowerCase() as 'before' | 'after',
        phrase: this.readText('a date'),
      };
    }
    if (this.match(SEARCH_RE)) return { kind: 'search', text: this.readText('search text') };

    const next = this.match(NEXT_DAYS_RE);
    if (next) {
      const digits = next[1] as string;
      const days = Number(digits);
      if (!Number.isSafeInteger(days) || days < 1) {
        throw new FilterSyntaxError(
          'Expected a whole number of days of at least 1',
          start + next[0].indexOf(digits),
        );
      }
      return { kind: 'nextDays', days };
    }

    const word = this.match(WORD_RE)?.[0] ?? '';
    throw new FilterSyntaxError(`Unknown filter term "${word}"`, start);
  }

  /** Reads trimmed free text up to a terminator; it must not be empty. */
  private readText(what: string): string {
    const start = this.pos;
    while (this.pos < this.src.length && !TERMINATORS.has(this.src[this.pos] as string)) {
      this.pos += 1;
    }
    const text = this.src.slice(start, this.pos).trim();
    if (text === '') throw new FilterSyntaxError(`Expected ${what}`, start);
    return text;
  }

  /** Runs a sticky regex at the cursor; on success advances past the match. */
  private match(re: RegExp): RegExpExecArray | null {
    re.lastIndex = this.pos;
    const m = re.exec(this.src);
    if (m) this.pos += m[0].length;
    return m;
  }

  /** Steps over a `(` or `!` at the cursor, enforcing the nesting limit. */
  private enter(): void {
    if (this.depth >= MAX_NESTING) throw this.error('Filter is nested too deeply');
    this.depth += 1;
    this.pos += 1;
  }

  private consume(ch: string): boolean {
    this.skipWs();
    if (this.src[this.pos] !== ch) return false;
    this.pos += 1;
    return true;
  }

  private skipWs(): void {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos] as string)) this.pos += 1;
  }

  private error(message: string): FilterSyntaxError {
    return new FilterSyntaxError(message, this.pos);
  }
}

/** Parses a query into one AST per comma-separated list. Throws `FilterSyntaxError`. */
export function parseFilter(query: string): FilterNode[] {
  return new Parser(query).parseQuery();
}

export function validateFilter(
  query: string,
): { ok: true } | { ok: false; message: string; position: number } {
  try {
    parseFilter(query);
    return { ok: true };
  } catch (e) {
    if (e instanceof FilterSyntaxError)
      return { ok: false, message: e.message, position: e.position };
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Matching

function sameName(actual: string | undefined, wanted: string): boolean {
  return actual !== undefined && actual.toLowerCase() === wanted.toLowerCase();
}

/** True if the task's project, or any of its ancestors, has the given name. */
function inProjectTree(
  projectId: string,
  name: string,
  projects: Record<string, Project>,
): boolean {
  const seen = new Set<string>();
  let current = projects[projectId];
  while (current && !seen.has(current.id)) {
    if (sameName(current.name, name)) return true;
    seen.add(current.id);
    current = current.parentId === null ? undefined : projects[current.parentId];
  }
  return false;
}

function isOverdue(task: Task, ctx: FilterContext): boolean {
  const due = task.due;
  if (!due) return false;
  if (due.date < ctx.today) return true;
  return due.date === ctx.today && due.time !== undefined && parseHHMM(due.time) < ctx.nowMinutes;
}

function matchKeyword(keyword: FilterKeyword, task: Task, ctx: FilterContext): boolean {
  switch (keyword) {
    case 'today':
      return task.due?.date === ctx.today;
    case 'tomorrow':
      return task.due?.date === addDays(ctx.today, 1);
    case 'overdue':
      return isOverdue(task, ctx);
    case 'noDate':
      return task.due === null;
    case 'noTime':
      return task.due?.time === undefined;
    case 'noDeadline':
      return task.deadline === null;
    case 'noLabels':
      return task.labels.length === 0;
    case 'recurring':
      return task.due?.recurrence !== undefined;
    case 'subtask':
      return task.parentId !== null;
    case 'scheduled':
      return ctx.hasBlock(task.id);
    case 'unscheduled':
      return !task.completed && !ctx.hasBlock(task.id);
  }
}

export function matchTask(node: FilterNode, task: Task, ctx: FilterContext): boolean {
  switch (node.kind) {
    case 'or':
      return node.children.some((child) => matchTask(child, task, ctx));
    case 'and':
      return node.children.every((child) => matchTask(child, task, ctx));
    case 'not':
      return !matchTask(node.child, task, ctx);
    case 'project':
      return node.includeSubprojects
        ? inProjectTree(task.projectId, node.name, ctx.projects)
        : sameName(ctx.projects[task.projectId]?.name, node.name);
    case 'section':
      return task.sectionId !== null && sameName(ctx.sections[task.sectionId]?.name, node.name);
    case 'label':
      return task.labels.some((label) => sameName(label, node.name));
    case 'priority':
      return task.priority === node.priority;
    case 'keyword':
      return matchKeyword(node.keyword, task, ctx);
    case 'dateCompare': {
      const value = node.field === 'due' ? (task.due?.date ?? null) : task.deadline;
      if (value === null) return false;
      const bound = ctx.parseDate(node.phrase);
      if (bound === null) return false;
      return node.op === 'before' ? value < bound : value > bound;
    }
    case 'nextDays': {
      if (!task.due) return false;
      const offset = diffDays(ctx.today, task.due.date);
      return offset >= 0 && offset < node.days;
    }
    case 'search': {
      const needle = node.text.toLowerCase();
      return (
        task.title.toLowerCase().includes(needle) || task.description.toLowerCase().includes(needle)
      );
    }
  }
}

/** Wraps a date parser so each distinct phrase is parsed once. */
function memoizeParseDate(parse: FilterContext['parseDate']): FilterContext['parseDate'] {
  const cache = new Map<string, ISODate | null>();
  return (phrase) => {
    const hit = cache.get(phrase);
    if (hit !== undefined) return hit;
    const value = parse(phrase);
    cache.set(phrase, value);
    return value;
  };
}

/**
 * One result list per comma-separated list in `query`. Completed tasks are excluded and input
 * order is preserved. Throws `FilterSyntaxError` on an invalid query.
 */
export function applyFilter(query: string, tasks: Task[], ctx: FilterContext): Task[][] {
  const nodes = parseFilter(query);
  const memoCtx: FilterContext = { ...ctx, parseDate: memoizeParseDate(ctx.parseDate) };
  const open = tasks.filter((task) => !task.completed);
  return nodes.map((node) => open.filter((task) => matchTask(node, task, memoCtx)));
}
