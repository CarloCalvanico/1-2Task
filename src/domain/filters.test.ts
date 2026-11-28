import { describe, expect, it, vi } from 'vitest';
import { createProject, createSection, createTask } from './factory';
import {
  applyFilter,
  FilterSyntaxError,
  matchTask,
  parseFilter,
  validateFilter,
  type FilterContext,
  type FilterNode,
} from './filters';
import type { ISODate, Project, Section, Task } from './models';

const NOW = '2026-11-28T15:00:00.000Z';
const TODAY = '2026-11-28';

// Project tree: Work > Client Work > Acme; plus Inbox and Personal.
const projectList: Project[] = [
  createProject({ id: 'inbox', name: 'Inbox', isInbox: true }),
  createProject({ id: 'work', name: 'Work' }),
  createProject({ id: 'client', name: 'Client Work', parentId: 'work' }),
  createProject({ id: 'acme', name: 'Acme', parentId: 'client' }),
  createProject({ id: 'personal', name: 'Personal' }),
];
const projects: Record<string, Project> = Object.fromEntries(projectList.map((p) => [p.id, p]));

const sectionList: Section[] = [
  createSection({ id: 'next', projectId: 'work', name: 'Next Up' }),
  createSection({ id: 'later', projectId: 'work', name: 'Later' }),
];
const sections: Record<string, Section> = Object.fromEntries(sectionList.map((s) => [s.id, s]));

function task(fields: Partial<Task> & Pick<Task, 'id'>): Task {
  return createTask({ title: fields.id, projectId: 'inbox', ...fields }, NOW);
}

const tasks: Task[] = [
  task({
    id: 't1',
    title: 'Write report',
    projectId: 'work',
    sectionId: 'next',
    priority: 1,
    labels: ['Urgent'],
    due: { date: TODAY, time: '09:00' },
  }),
  task({
    id: 't2',
    title: 'Call client',
    projectId: 'client',
    priority: 2,
    labels: ['phone'],
    due: { date: TODAY },
  }),
  task({
    id: 't3',
    title: 'Acme invoice',
    description: 'Send the PDF to accounting',
    projectId: 'acme',
    sectionId: 'later',
    priority: 3,
    due: { date: '2026-11-29' },
    deadline: '2026-12-05',
  }),
  task({ id: 't4', title: 'Groceries', projectId: 'personal' }),
  task({
    id: 't5',
    title: 'Water plants',
    due: {
      date: '2026-11-20',
      recurrence: { freq: 'week', interval: 1, fromCompletion: false },
      string: 'every fri',
    },
  }),
  task({
    id: 't6',
    title: 'Subtask of report',
    projectId: 'work',
    parentId: 't1',
    due: { date: '2026-12-01', time: '14:00' },
  }),
  task({
    id: 't7',
    title: 'Done report',
    projectId: 'work',
    priority: 1,
    due: { date: TODAY },
    completed: true,
    completedAt: NOW,
  }),
  task({ id: 't8', title: 'Later today', due: { date: TODAY, time: '15:00' } }),
];

const blocks = new Set(['t1', 't3', 't7']);

const PHRASES: Record<string, ISODate> = {
  tomorrow: '2026-11-29',
  'dec 1': '2026-12-01',
  'next mon': '2026-11-30',
  'jan 3': '2027-01-03',
};

function makeCtx(overrides: Partial<FilterContext> = {}): FilterContext {
  return {
    today: TODAY,
    nowMinutes: 10 * 60,
    projects,
    sections,
    hasBlock: (id) => blocks.has(id),
    parseDate: (phrase) => PHRASES[phrase.toLowerCase()] ?? null,
    ...overrides,
  };
}

const ctx = makeCtx();

/** Ids per comma list. */
function run(query: string, input: Task[] = tasks, c: FilterContext = ctx): string[][] {
  return applyFilter(query, input, c).map((list) => list.map((t) => t.id));
}

/** Ids of the single list. */
function ids(query: string): string[] {
  const lists = run(query);
  expect(lists).toHaveLength(1);
  return lists[0] ?? [];
}

function syntaxError(query: string): FilterSyntaxError {
  try {
    parseFilter(query);
  } catch (e) {
    if (e instanceof FilterSyntaxError) return e;
    throw e;
  }
  throw new Error(`expected a syntax error for ${JSON.stringify(query)}`);
}

function single(query: string): FilterNode {
  const nodes = parseFilter(query);
  expect(nodes).toHaveLength(1);
  const [node] = nodes;
  if (!node) throw new Error('no node');
  return node;
}

describe('parseFilter: structure', () => {
  it('parses a single term', () => {
    expect(parseFilter('p1')).toEqual([{ kind: 'priority', priority: 1 }]);
  });

  it('gives & precedence over |', () => {
    const expected: FilterNode = {
      kind: 'or',
      children: [
        { kind: 'priority', priority: 1 },
        {
          kind: 'and',
          children: [
            { kind: 'priority', priority: 2 },
            { kind: 'keyword', keyword: 'today' },
          ],
        },
      ],
    };
    expect(single('p1 | p2 & today')).toEqual(expected);
    expect(parseFilter('p1 | p2 & today')).toEqual(parseFilter('p1 | (p2 & today)'));
    expect(parseFilter('p1 | p2 & today')).not.toEqual(parseFilter('(p1 | p2) & today'));
  });

  it('binds ! tighter than &', () => {
    expect(single('!p1 & today')).toEqual({
      kind: 'and',
      children: [
        { kind: 'not', child: { kind: 'priority', priority: 1 } },
        { kind: 'keyword', keyword: 'today' },
      ],
    });
  });

  it('flattens chains of the same operator', () => {
    expect(single('p1 | p2 | p3')).toEqual({
      kind: 'or',
      children: [
        { kind: 'priority', priority: 1 },
        { kind: 'priority', priority: 2 },
        { kind: 'priority', priority: 3 },
      ],
    });
  });

  it('returns one AST per comma-separated list', () => {
    expect(parseFilter('today, overdue , p1 & @x')).toHaveLength(3);
  });

  it('is case-insensitive and whitespace-tolerant for keywords', () => {
    expect(parseFilter('  P1|TODAY  ')).toEqual(parseFilter('p1 | today'));
    expect(parseFilter('No   Date&NO TIME')).toEqual(parseFilter('no date & no time'));
    expect(parseFilter('DUE BEFORE :tomorrow')).toEqual(parseFilter('due before: tomorrow'));
    expect(parseFilter('Next  3  Days')).toEqual(parseFilter('next 3 days'));
    expect(parseFilter('(  p1  )')).toEqual(parseFilter('p1'));
  });

  it('parses location names with spaces, trimmed, up to an operator', () => {
    expect(single('#Client Work & p2')).toEqual({
      kind: 'and',
      children: [
        { kind: 'project', name: 'Client Work', includeSubprojects: false },
        { kind: 'priority', priority: 2 },
      ],
    });
    expect(single('(##Client Work)')).toEqual({
      kind: 'project',
      name: 'Client Work',
      includeSubprojects: true,
    });
    expect(single('/Next Up|@Big Label')).toEqual({
      kind: 'or',
      children: [
        { kind: 'section', name: 'Next Up' },
        { kind: 'label', name: 'Big Label' },
      ],
    });
  });

  it('parses date comparisons, next N days and search', () => {
    expect(single('deadline after: jan 3')).toEqual({
      kind: 'dateCompare',
      field: 'deadline',
      op: 'after',
      phrase: 'jan 3',
    });
    expect(single('next 7 days')).toEqual({ kind: 'nextDays', days: 7 });
    expect(single('next 1 day')).toEqual({ kind: 'nextDays', days: 1 });
    expect(single('search:  Write Report ')).toEqual({ kind: 'search', text: 'Write Report' });
  });
});

describe('parseFilter: syntax errors', () => {
  it.each([
    ['foo', 0],
    ['p1 & bogus', 5],
    ['p5', 0],
    ['p1x', 0],
    ['todayx', 0],
    ['no', 0],
    ['today tomorrow', 6],
    ['today !p1', 6],
    ['(p1 | p2', 8],
    ['p1)', 2],
    ['p1 &', 4],
    ['& p1', 0],
    ['!', 1],
    ['', 0],
    ['   ', 3],
    ['today,,p1', 6],
    ['today,', 6],
    ['()', 1],
    ['#', 1],
    ['# & p1', 1],
    ['p1 | ##', 7],
    ['@)', 1],
    ['/ ,p1', 1],
    ['search:', 7],
    ['due before:  ', 11],
    ['next 0 days', 5],
    ['next x days', 0],
  ])('%j fails at position %i', (query, position) => {
    const err = syntaxError(query);
    expect(err.position).toBe(position);
    expect(err.message.length).toBeGreaterThan(0);
  });

  it('names the unknown word in the message', () => {
    const err = syntaxError('p1 & bogus | p2');
    expect(err.message).toContain('bogus');
  });

  it('is an Error subclass with its own name', () => {
    const err = syntaxError('???');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(FilterSyntaxError);
    expect(err.name).toBe('FilterSyntaxError');
  });

  it('accepts nesting up to 100 levels', () => {
    expect(single(`${'('.repeat(100)}p1${')'.repeat(100)}`)).toEqual(single('p1'));
    expect(matchTask(single(`${'!'.repeat(100)}p1`), tasks[0] as Task, ctx)).toBe(true);
  });

  it('rejects deeper nesting with a syntax error instead of overflowing the stack', () => {
    expect(syntaxError(`${'('.repeat(101)}p1${')'.repeat(101)}`).position).toBe(100);
    expect(syntaxError(`p1 & ${'!'.repeat(101)}p1`).position).toBe(105);
    expect(syntaxError('(!'.repeat(60)).position).toBe(100);
    expect(validateFilter('('.repeat(100_000)).ok).toBe(false);
  });
});

describe('validateFilter', () => {
  it('accepts a valid query', () => {
    expect(validateFilter('(today | overdue) & #Work, no date')).toEqual({ ok: true });
  });

  it('reports the message and position of the first error', () => {
    const result = validateFilter('today & blah');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.position).toBe(8);
    expect(result.message).toContain('blah');
  });

  it('accepts unparseable date phrases (it cannot know them)', () => {
    expect(validateFilter('due before: someday')).toEqual({ ok: true });
  });
});

describe('applyFilter: location', () => {
  it('#Name matches the project by exact, case-insensitive name', () => {
    expect(ids('#Work')).toEqual(['t1', 't6']);
    expect(ids('#work')).toEqual(['t1', 't6']);
    expect(ids('#Client Work')).toEqual(['t2']);
    expect(ids('#client work & p2')).toEqual(['t2']);
    expect(ids('#Wor')).toEqual([]);
    expect(ids('#Nope')).toEqual([]);
  });

  it('##Name matches the project and all its descendants', () => {
    expect(ids('##Work')).toEqual(['t1', 't2', 't3', 't6']);
    expect(ids('##client work')).toEqual(['t2', 't3']);
    expect(ids('##Acme')).toEqual(['t3']);
    expect(ids('##Personal')).toEqual(['t4']);
  });

  it('/Name matches the section by name', () => {
    expect(ids('/Next Up')).toEqual(['t1']);
    expect(ids('/later')).toEqual(['t3']);
    expect(ids('/Nope')).toEqual([]);
  });

  it('@label matches a label case-insensitively', () => {
    expect(ids('@urgent')).toEqual(['t1']);
    expect(ids('@PHONE')).toEqual(['t2']);
    expect(ids('@none')).toEqual([]);
  });

  it('does not match when the project or section is unknown', () => {
    const orphan = task({ id: 'o', projectId: 'missing', sectionId: 'gone' });
    expect(matchTask(single('#Work'), orphan, ctx)).toBe(false);
    expect(matchTask(single('##Work'), orphan, ctx)).toBe(false);
    expect(matchTask(single('/Later'), orphan, ctx)).toBe(false);
  });

  it('terminates on a cyclic project tree', () => {
    const cyclic: Record<string, Project> = {
      a: createProject({ id: 'a', name: 'A', parentId: 'b' }),
      b: createProject({ id: 'b', name: 'B', parentId: 'a' }),
    };
    const t = task({ id: 'c', projectId: 'a' });
    const c = makeCtx({ projects: cyclic });
    expect(matchTask(single('##B'), t, c)).toBe(true);
    expect(matchTask(single('##Z'), t, c)).toBe(false);
  });
});

describe('applyFilter: priority and dates', () => {
  it('p1..p4 match the priority', () => {
    expect(ids('p1')).toEqual(['t1']);
    expect(ids('P2')).toEqual(['t2']);
    expect(ids('p3')).toEqual(['t3']);
    expect(ids('p4')).toEqual(['t4', 't5', 't6', 't8']);
  });

  it('today and tomorrow match the due date', () => {
    expect(ids('today')).toEqual(['t1', 't2', 't8']);
    expect(ids('Tomorrow')).toEqual(['t3']);
  });

  it('overdue covers past dates and earlier times today', () => {
    expect(ids('overdue')).toEqual(['t1', 't5']);
  });

  it('overdue is strict at the current minute and ignores untimed tasks due today', () => {
    const atNow = task({ id: 'n', due: { date: TODAY, time: '10:00' } });
    const justBefore = task({ id: 'b', due: { date: TODAY, time: '09:59' } });
    const node = single('overdue');
    expect(matchTask(node, atNow, ctx)).toBe(false);
    expect(matchTask(node, justBefore, ctx)).toBe(true);
    expect(matchTask(node, atNow, makeCtx({ nowMinutes: 601 }))).toBe(true);
  });

  it('missing-field keywords', () => {
    expect(ids('no date')).toEqual(['t4']);
    expect(ids('no time')).toEqual(['t2', 't3', 't4', 't5']);
    expect(ids('no deadline')).toEqual(['t1', 't2', 't4', 't5', 't6', 't8']);
    expect(ids('no labels')).toEqual(['t3', 't4', 't5', 't6', 't8']);
  });

  it('recurring and subtask', () => {
    expect(ids('recurring')).toEqual(['t5']);
    expect(ids('subtask')).toEqual(['t6']);
  });

  it('due before / due after compare against the parsed phrase, exclusive', () => {
    expect(ids('due before: tomorrow')).toEqual(['t1', 't2', 't5', 't8']);
    expect(ids('due after: tomorrow')).toEqual(['t6']);
    expect(ids('due before: Dec 1')).toEqual(['t1', 't2', 't3', 't5', 't8']);
    expect(ids('due after:dec 1')).toEqual([]);
  });

  it('deadline before / deadline after compare the deadline', () => {
    expect(ids('deadline before: jan 3')).toEqual(['t3']);
    expect(ids('deadline after: jan 3')).toEqual([]);
    expect(ids('deadline after: next mon')).toEqual(['t3']);
    expect(ids('deadline before: next mon')).toEqual([]);
  });

  it('a phrase the date parser rejects matches nothing', () => {
    expect(ids('due before: someday')).toEqual([]);
    expect(ids('!due before: someday')).toEqual(['t1', 't2', 't3', 't4', 't5', 't6', 't8']);
  });

  it('passes the trimmed phrase to the parser and stops it at an operator', () => {
    const parseDate = vi.fn((p: string) => PHRASES[p] ?? null);
    expect(run('due before:  tomorrow  & p2', tasks, makeCtx({ parseDate }))).toEqual([['t2']]);
    expect(parseDate).toHaveBeenCalledWith('tomorrow');
  });

  it('parses each distinct phrase once per applyFilter call', () => {
    const parseDate = vi.fn((p: string) => PHRASES[p] ?? null);
    run(
      'due before: tomorrow | due after: tomorrow, deadline before: jan 3',
      tasks,
      makeCtx({ parseDate }),
    );
    expect(parseDate).toHaveBeenCalledTimes(2);
  });

  it('next N days covers today through today + N - 1', () => {
    expect(ids('next 1 day')).toEqual(['t1', 't2', 't8']);
    expect(ids('next 3 days')).toEqual(['t1', 't2', 't3', 't8']);
    expect(ids('next 4 days')).toEqual(['t1', 't2', 't3', 't6', 't8']);
  });
});

describe('applyFilter: text and calendar state', () => {
  it('search matches title or description, case-insensitively', () => {
    expect(ids('search: report')).toEqual(['t1', 't6']);
    expect(ids('search: pdf')).toEqual(['t3']);
    expect(ids('SEARCH: write REPORT')).toEqual(['t1']);
    expect(ids('search: zzz')).toEqual([]);
  });

  it('scheduled and unscheduled use the calendar blocks', () => {
    expect(ids('scheduled')).toEqual(['t1', 't3']);
    expect(ids('unscheduled')).toEqual(['t2', 't4', 't5', 't6', 't8']);
  });

  it('unscheduled only matches open tasks', () => {
    const done = task({ id: 'd', completed: true });
    expect(matchTask(single('unscheduled'), done, ctx)).toBe(false);
    expect(matchTask(single('unscheduled'), { ...done, completed: false }, ctx)).toBe(true);
  });
});

describe('applyFilter: operators', () => {
  it('| is OR', () => {
    expect(ids('p1 | p2')).toEqual(['t1', 't2']);
  });

  it('& is AND', () => {
    expect(ids('today & @phone')).toEqual(['t2']);
    expect(ids('today & no time & p4')).toEqual([]);
  });

  it('! is NOT', () => {
    expect(ids('!no date & p4')).toEqual(['t5', 't6', 't8']);
    expect(ids('!!p1')).toEqual(['t1']);
    expect(ids('!(p1 | p4)')).toEqual(['t2', 't3']);
  });

  it('& binds tighter than |, and parentheses override it', () => {
    expect(ids('p1 | p2 & tomorrow')).toEqual(['t1']);
    expect(ids('(p1 | p2) & tomorrow')).toEqual([]);
    expect(ids('p2 & today | p3')).toEqual(['t2', 't3']);
    expect(ids('p2 & (today | p3)')).toEqual(['t2']);
  });

  it('nests parentheses', () => {
    expect(ids('((##Work & !(p1 | subtask)) | no date) & !recurring')).toEqual(['t2', 't3', 't4']);
  });

  it('comma separates independent lists', () => {
    expect(run('today, no date, #Nope')).toEqual([['t1', 't2', 't8'], ['t4'], []]);
  });

  it('matchTask evaluates a node directly', () => {
    const [t1, t2] = tasks as [Task, Task];
    const node = single('p1 & overdue');
    expect(matchTask(node, t1, ctx)).toBe(true);
    expect(matchTask(node, t2, ctx)).toBe(false);
  });
});

describe('applyFilter: result shape', () => {
  it('excludes completed tasks even when they match', () => {
    const t7 = tasks.find((t) => t.id === 't7') as Task;
    expect(matchTask(single('#Work & p1'), t7, ctx)).toBe(true);
    expect(ids('#Work & p1')).toEqual(['t1']);
    expect(ids('scheduled')).not.toContain('t7');
  });

  it('preserves input order', () => {
    expect(run('today', [...tasks].reverse())).toEqual([['t8', 't2', 't1']]);
  });

  it('throws FilterSyntaxError on an invalid query', () => {
    expect(() => applyFilter('today &', tasks, ctx)).toThrow(FilterSyntaxError);
  });

  it('does not mutate the input array', () => {
    const input = [...tasks];
    applyFilter('p1', input, ctx);
    expect(input).toEqual(tasks);
  });
});
