import { describe, expect, it } from 'vitest';
import { mergeWorkspaces } from './merge';
import * as A from './actions';
import { defaultWorkspace } from './factory';

const NOW = '2026-11-28T12:00:00.000Z';
const ctx = { now: NOW };

function base() {
  let n = 0;
  const c = { now: NOW, idGen: () => `t${++n}` };
  let ws = defaultWorkspace(NOW);
  ws = A.addTask(ws, { title: 'one' }, c).ws;
  ws = A.addTask(ws, { title: 'two' }, c).ws;
  return ws;
}

describe('mergeWorkspaces (three-way, entity level)', () => {
  it('takes their changes to entities we did not touch, and ours to the ones we did', () => {
    const b = base();
    const ours = A.updateTask(b, 't1', { title: 'one (mine)' }, ctx);
    const theirs = A.updateTask(b, 't2', { title: 'two (sync)' }, ctx);
    const m = mergeWorkspaces(b, ours, theirs);
    expect(m.tasks.t1?.title).toBe('one (mine)');
    expect(m.tasks.t2?.title).toBe('two (sync)');
  });

  it('prefers ours when both changed the same entity', () => {
    const b = base();
    const ours = A.updateTask(b, 't1', { title: 'mine' }, ctx);
    const theirs = A.updateTask(b, 't1', { title: 'theirs' }, ctx);
    expect(mergeWorkspaces(b, ours, theirs).tasks.t1?.title).toBe('mine');
  });

  it('keeps additions from both sides and honours deletions', () => {
    const b = base();
    const ours = A.deleteTask(
      A.addTask(b, { title: 'mine' }, { now: NOW, idGen: () => 'm1' }).ws,
      't2',
    );
    const theirs = A.upsertBlock(
      A.addTask(b, { title: 'imported' }, { now: NOW, idGen: () => 's1' }).ws,
      {
        id: 'b1',
        taskId: 's1',
        start: NOW,
        end: NOW,
        pinned: true,
        locked: false,
        source: 'external',
      },
    );
    const m = mergeWorkspaces(b, ours, theirs);
    expect(Object.keys(m.tasks).sort()).toEqual(['m1', 's1', 't1']);
    expect(m.blocks.b1).toBeDefined();
  });

  it('does not resurrect what we deleted even if they changed it', () => {
    const b = base();
    const ours = A.deleteTask(b, 't1');
    const theirs = A.updateTask(b, 't1', { title: 'renamed in calendar' }, ctx);
    expect(mergeWorkspaces(b, ours, theirs).tasks.t1).toBeUndefined();
  });

  it('returns ours unchanged when they changed nothing, and theirs when we changed nothing', () => {
    const b = base();
    const ours = A.updateTask(b, 't1', { title: 'x' }, ctx);
    expect(mergeWorkspaces(b, ours, b)).toBe(ours);
    expect(mergeWorkspaces(b, b, ours)).toBe(ours);
  });

  it('merges settings the same way', () => {
    const b = base();
    const ours = A.updateSettings(b, { theme: 'dark' });
    expect(
      mergeWorkspaces(b, ours, A.updateTask(b, 't1', { title: 'y' }, ctx)).settings.theme,
    ).toBe('dark');
  });
});
