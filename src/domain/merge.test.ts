import { describe, expect, it } from 'vitest';
import { mergeWorkspaces, revertChange } from './merge';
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

describe('revertChange (undo one change, keep later automatic changes)', () => {
  it('reverts only the fields the change touched, keeping a later rename of the same task', () => {
    const before = base();
    const after = A.updateTask(before, 't2', { parentId: 't1' }, ctx); // the user's change
    const present = A.updateTask(after, 't2', { title: 'two (renamed by sync)' }, ctx);
    const out = revertChange(present, before, after);
    expect(out.tasks.t2?.parentId).toBeNull();
    expect(out.tasks.t2?.title).toBe('two (renamed by sync)');
  });

  it('removes what the change created and restores what it deleted', () => {
    const before = base();
    const created = A.addTask(before, { title: 'three' }, { now: NOW, idGen: () => 't3' }).ws;
    expect(revertChange(created, before, created).tasks.t3).toBeUndefined();
    const deleted = A.deleteTask(before, 't1');
    expect(revertChange(deleted, before, deleted).tasks.t1?.title).toBe('one');
  });

  it('keeps a record that an automatic change deleted afterwards', () => {
    const before = base();
    const after = A.updateTask(before, 't1', { title: 'edited' }, ctx);
    const present = A.deleteTask(after, 't1');
    expect(revertChange(present, before, after).tasks.t1).toBeUndefined();
  });

  it('reverts both fields of a move together, and nested settings field by field', () => {
    const before = base();
    const after = A.updateSettings(before, { theme: 'dark' });
    const present = A.updateSettings(after, { scheduler: { bufferMin: 5 } });
    const out = revertChange(present, before, after);
    expect(out.settings.theme).toBe(before.settings.theme);
    expect(out.settings.scheduler.bufferMin).toBe(5);
  });

  it('returns the present unchanged when the change was a no-op, and redo is the mirror', () => {
    const before = base();
    expect(revertChange(before, before, before)).toBe(before);
    const after = A.updateTask(before, 't1', { priority: 1 }, ctx);
    const undone = revertChange(after, before, after);
    expect(undone.tasks.t1?.priority).toBe(before.tasks.t1?.priority);
    expect(revertChange(undone, after, before).tasks.t1?.priority).toBe(1);
  });
});

describe('revertChange: blocks are restored whole', () => {
  const blk = (start: string, end: string, extra = {}) => ({
    id: 'b1',
    taskId: 't1',
    start,
    end,
    pinned: false,
    locked: false,
    source: 'auto' as const,
    ...extra,
  });

  it('keeps a block that changed again after the step (never mixes start and end)', () => {
    const b0 = base();
    const before = {
      ...b0,
      blocks: { b1: blk('2026-11-30T19:00:00.000Z', '2026-11-30T19:30:00.000Z') },
    };
    const after = {
      ...before,
      blocks: { b1: blk('2026-11-30T19:00:00.000Z', '2026-11-30T20:00:00.000Z') },
    };
    const present = {
      ...after,
      blocks: { b1: blk('2026-12-01T00:00:00.000Z', '2026-12-01T01:00:00.000Z', { locked: true }) },
    };
    const out = revertChange(present, before, after);
    expect(out.blocks.b1).toEqual(present.blocks.b1);
  });

  it('restores the whole block when nothing changed it since', () => {
    const b0 = base();
    const before = {
      ...b0,
      blocks: { b1: blk('2026-11-30T19:00:00.000Z', '2026-11-30T19:30:00.000Z') },
    };
    const after = {
      ...before,
      blocks: { b1: blk('2026-11-30T21:00:00.000Z', '2026-11-30T21:30:00.000Z', { locked: true }) },
    };
    expect(revertChange(after, before, after).blocks.b1).toEqual(before.blocks.b1);
  });

  it('stamps reverted records with the undo time, and leaves untouched ones alone', () => {
    const before = base();
    const after = A.updateTask(before, 't1', { priority: 1 }, { now: '2026-11-29T00:00:00.000Z' });
    const out = revertChange(after, before, after, '2026-11-30T00:00:00.000Z');
    expect(out.tasks.t1?.updatedAt).toBe('2026-11-30T00:00:00.000Z');
    expect(out.tasks.t2).toBe(before.tasks.t2);
  });
});

describe('mergeWorkspaces: values and blocks', () => {
  const blk = (start: string, extra = {}) => ({
    id: 'b1',
    taskId: 't1',
    start,
    end: '2026-11-30T23:00:00.000Z',
    pinned: false,
    locked: false,
    source: 'auto' as const,
    ...extra,
  });
  it('treats an equal copy as unchanged, so the other side wins', () => {
    const base0 = base();
    const b = { ...base0, blocks: { b1: blk('2026-11-30T19:00:00.000Z') } };
    const ours = { ...b, blocks: { b1: { ...b.blocks.b1 } } }; // re-plan made a new object
    const theirs = { ...b, blocks: { b1: blk('2026-11-30T22:00:00.000Z', { locked: true }) } };
    expect(mergeWorkspaces(b, ours, theirs).blocks.b1).toEqual(theirs.blocks.b1);
  });

  it('when both changed a block, the locked one (a user move) wins over a re-plan', () => {
    const base0 = base();
    const b = { ...base0, blocks: { b1: blk('2026-11-30T19:00:00.000Z') } };
    const replanned = { ...b, blocks: { b1: blk('2026-11-30T20:00:00.000Z') } };
    const dragged = { ...b, blocks: { b1: blk('2026-11-30T22:00:00.000Z', { locked: true }) } };
    expect(mergeWorkspaces(b, replanned, dragged).blocks.b1!.locked).toBe(true);
    expect(mergeWorkspaces(b, dragged, replanned).blocks.b1!.locked).toBe(true);
  });
});
