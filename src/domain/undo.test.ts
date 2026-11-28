import { describe, expect, it } from 'vitest';
import {
  canRedo,
  canUndo,
  commit,
  createHistory,
  redo,
  redoLabel,
  undo,
  undoLabel,
  type History,
} from './undo';

interface Doc {
  n: number;
}

const doc = (n: number): Doc => ({ n });

/** Freezes a history and everything reachable from it, so any mutation throws in strict mode. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** Commits doc(1)..doc(count) with labels "set 1".."set count". */
function commitMany(h: History<Doc>, count: number): History<Doc> {
  let out = h;
  for (let i = 1; i <= count; i += 1) out = commit(out, doc(i), `set ${i}`);
  return out;
}

describe('createHistory', () => {
  it('starts with the initial state, nothing to undo or redo, and limit 100', () => {
    const initial = doc(0);
    const h = createHistory(initial);
    expect(h.present).toBe(initial);
    expect(h.past).toEqual([]);
    expect(h.future).toEqual([]);
    expect(h.limit).toBe(100);
    expect(canUndo(h)).toBe(false);
    expect(canRedo(h)).toBe(false);
    expect(undoLabel(h)).toBeNull();
    expect(redoLabel(h)).toBeNull();
  });

  it('accepts a custom limit, including 0', () => {
    expect(createHistory(doc(0), 5).limit).toBe(5);
    expect(createHistory(doc(0), 0).limit).toBe(0);
  });

  it('rejects a negative or fractional limit', () => {
    expect(() => createHistory(doc(0), -1)).toThrow(RangeError);
    expect(() => createHistory(doc(0), 1.5)).toThrow(RangeError);
    expect(() => createHistory(doc(0), Number.NaN)).toThrow(RangeError);
  });
});

describe('commit', () => {
  it('pushes the present onto the past with the label of the change and sets the new present', () => {
    const a = doc(0);
    const b = doc(1);
    const h = commit(createHistory(a), b, 'rename task');
    expect(h.present).toBe(b);
    expect(h.past).toEqual([{ state: a, label: 'rename task' }]);
    expect(h.past[0]?.state).toBe(a);
    expect(h.future).toEqual([]);
    expect(canUndo(h)).toBe(true);
    expect(undoLabel(h)).toBe('rename task');
  });

  it('returns the same history when the next state is the present (same reference)', () => {
    const a = doc(0);
    const h = createHistory(a);
    expect(commit(h, a, 'noop')).toBe(h);
  });

  it('commits a structurally equal but different object', () => {
    const h = commit(createHistory(doc(0)), doc(0), 'copy');
    expect(h.past).toHaveLength(1);
  });

  it('clears the redo stack', () => {
    const undone = undo(commitMany(createHistory(doc(0)), 2));
    expect(canRedo(undone)).toBe(true);
    const h = commit(undone, doc(9), 'branch');
    expect(canRedo(h)).toBe(false);
    expect(h.future).toEqual([]);
    expect(redoLabel(h)).toBeNull();
    expect(undoLabel(h)).toBe('branch');
  });

  it('drops the oldest entries beyond the limit', () => {
    const h = commitMany(createHistory(doc(0), 2), 3);
    expect(h.past.map((e) => e.state.n)).toEqual([1, 2]);
    expect(h.past.map((e) => e.label)).toEqual(['set 2', 'set 3']);
    expect(h.present.n).toBe(3);
    const back = undo(undo(h));
    expect(back.present.n).toBe(1);
    expect(canUndo(back)).toBe(false);
    expect(undo(back)).toBe(back);
  });

  it('keeps no past with limit 0 but still moves the present', () => {
    const h = commitMany(createHistory(doc(0), 0), 2);
    expect(h.present.n).toBe(2);
    expect(h.past).toEqual([]);
    expect(canUndo(h)).toBe(false);
  });

  it('keeps the limit across commit, undo and redo', () => {
    const h = commitMany(createHistory(doc(0), 7), 2);
    expect(h.limit).toBe(7);
    expect(undo(h).limit).toBe(7);
    expect(redo(undo(h)).limit).toBe(7);
  });
});

describe('undo and redo', () => {
  it('undo restores the previous state and makes the change redoable with the same label', () => {
    const a = doc(0);
    const b = doc(1);
    const h = undo(commit(createHistory(a), b, 'complete task'));
    expect(h.present).toBe(a);
    expect(h.past).toEqual([]);
    expect(h.future).toEqual([{ state: b, label: 'complete task' }]);
    expect(canUndo(h)).toBe(false);
    expect(canRedo(h)).toBe(true);
    expect(undoLabel(h)).toBeNull();
    expect(redoLabel(h)).toBe('complete task');
  });

  it('redo reapplies the change', () => {
    const a = doc(0);
    const b = doc(1);
    const committed = commit(createHistory(a), b, 'complete task');
    const h = redo(undo(committed));
    expect(h.present).toBe(b);
    expect(h).toEqual(committed);
    expect(redoLabel(h)).toBeNull();
    expect(undoLabel(h)).toBe('complete task');
  });

  it('walks a commit/undo/redo sequence in order with the right labels', () => {
    let h = commitMany(createHistory(doc(0)), 3);
    expect([h.present.n, undoLabel(h), redoLabel(h)]).toEqual([3, 'set 3', null]);
    h = undo(h);
    expect([h.present.n, undoLabel(h), redoLabel(h)]).toEqual([2, 'set 2', 'set 3']);
    h = undo(h);
    expect([h.present.n, undoLabel(h), redoLabel(h)]).toEqual([1, 'set 1', 'set 2']);
    h = undo(h);
    expect([h.present.n, undoLabel(h), redoLabel(h)]).toEqual([0, null, 'set 1']);
    h = redo(h);
    expect([h.present.n, undoLabel(h), redoLabel(h)]).toEqual([1, 'set 1', 'set 2']);
    h = redo(h);
    h = redo(h);
    expect([h.present.n, undoLabel(h), redoLabel(h)]).toEqual([3, 'set 3', null]);
  });

  it('undo is a no-op (same object) when there is nothing to undo', () => {
    const h = createHistory(doc(0));
    expect(undo(h)).toBe(h);
  });

  it('redo is a no-op (same object) when there is nothing to redo', () => {
    const h = commitMany(createHistory(doc(0)), 1);
    expect(redo(h)).toBe(h);
  });
});

describe('immutability', () => {
  it('never mutates the input history', () => {
    const h0 = deepFreeze(commitMany(createHistory(doc(0), 2), 2));
    const snapshot = JSON.stringify(h0);
    const h1 = deepFreeze(commit(h0, doc(5), 'five'));
    const h2 = deepFreeze(undo(h1));
    const h3 = deepFreeze(undo(h2));
    const h4 = deepFreeze(redo(h3));
    expect(JSON.stringify(h0)).toBe(snapshot);
    expect(h1).not.toBe(h0);
    expect(h4.present.n).toBe(2);
    expect(h4.future.map((e) => e.state.n)).toEqual([5]);
  });
});
