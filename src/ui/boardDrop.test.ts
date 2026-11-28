import { describe, expect, it } from 'vitest';
import {
  adjacentColumn,
  columnAtX,
  dropIndex,
  edgeScrollStep,
  isSamePlace,
  siblingIndex,
  targetSiblingIds,
} from './boardDrop';
import * as A from '../domain/actions';
import { defaultWorkspace } from '../domain/factory';
import type { Workspace } from '../domain/models';

describe('dropIndex', () => {
  it('counts the card midpoints above the pointer', () => {
    const mids = [125, 185, 245];
    expect(dropIndex(mids, 50)).toBe(0);
    expect(dropIndex(mids, 124)).toBe(0);
    expect(dropIndex(mids, 126)).toBe(1);
    expect(dropIndex(mids, 200)).toBe(2);
    expect(dropIndex(mids, 999)).toBe(3);
  });

  it('returns 0 for an empty column', () => {
    expect(dropIndex([], 300)).toBe(0);
  });

  it('treats a pointer exactly on a midpoint as above it', () => {
    expect(dropIndex([100], 100)).toBe(0);
  });
});

describe('columnAtX', () => {
  const spans = [
    { left: 0, right: 280 },
    { left: 292, right: 572 },
    { left: 584, right: 864 },
  ];
  it('finds the column under the pointer', () => {
    expect(columnAtX(spans, 10)).toBe(0);
    expect(columnAtX(spans, 300)).toBe(1);
    expect(columnAtX(spans, 864)).toBe(2);
  });
  it('returns -1 in a gap or outside every column', () => {
    expect(columnAtX(spans, 286)).toBe(-1);
    expect(columnAtX(spans, -5)).toBe(-1);
    expect(columnAtX(spans, 2000)).toBe(-1);
    expect(columnAtX([], 10)).toBe(-1);
  });
});

describe('siblingIndex', () => {
  it('inserts before the visible card at the slot', () => {
    expect(siblingIndex(['a', 'b', 'c'], ['a', 'b', 'c'], 0)).toBe(0);
    expect(siblingIndex(['a', 'b', 'c'], ['a', 'b', 'c'], 2)).toBe(2);
  });

  it('skips hidden siblings such as completed tasks', () => {
    // a, (done1), b, (done2), c — dropping between b and c lands right before c.
    const sibs = ['a', 'done1', 'b', 'done2', 'c'];
    expect(siblingIndex(sibs, ['a', 'b', 'c'], 1)).toBe(2);
    expect(siblingIndex(sibs, ['a', 'b', 'c'], 2)).toBe(4);
  });

  it('places a drop after the last visible card right after it', () => {
    expect(siblingIndex(['a', 'b', 'done'], ['a', 'b'], 2)).toBe(2);
  });

  it('ignores visible cards that are not siblings (e.g. dangling section)', () => {
    // "x" is shown in the column but is not a sibling for moveTask.
    expect(siblingIndex(['a', 'b'], ['x', 'a', 'b'], 0)).toBe(0);
    expect(siblingIndex(['a', 'b'], ['a', 'x', 'b'], 1)).toBe(1);
    expect(siblingIndex(['a', 'b'], ['a', 'b', 'x'], 3)).toBe(2);
  });

  it('returns undefined (the end) when there is nothing to anchor to', () => {
    expect(siblingIndex([], [], 0)).toBeUndefined();
    expect(siblingIndex(['done'], [], 0)).toBeUndefined();
  });
});

describe('adjacentColumn', () => {
  it('moves one column left or right', () => {
    expect(adjacentColumn(3, 1, -1)).toBe(0);
    expect(adjacentColumn(3, 1, 1)).toBe(2);
  });
  it('returns null at the edges', () => {
    expect(adjacentColumn(3, 0, -1)).toBeNull();
    expect(adjacentColumn(3, 2, 1)).toBeNull();
    expect(adjacentColumn(1, 0, 1)).toBeNull();
  });
});

describe('isSamePlace', () => {
  it('is true only for the slot the card already occupies in its own column', () => {
    expect(isSamePlace(1, 2, 1, 2)).toBe(true);
    expect(isSamePlace(1, 2, 1, 3)).toBe(false);
    expect(isSamePlace(1, 2, 1, 1)).toBe(false);
    expect(isSamePlace(1, 2, 0, 2)).toBe(false);
  });
});

describe('edgeScrollStep', () => {
  it('is zero away from the edges', () => {
    expect(edgeScrollStep(500, 0, 1000)).toBe(0);
  });
  it('scrolls towards the near edge, faster the closer the pointer gets', () => {
    const near = edgeScrollStep(990, 0, 1000);
    const nearer = edgeScrollStep(999, 0, 1000);
    expect(near).toBeGreaterThan(0);
    expect(nearer).toBeGreaterThan(near);
    expect(edgeScrollStep(5, 0, 1000)).toBeLessThan(0);
  });
  it('caps the step, also when the pointer is outside the container', () => {
    expect(edgeScrollStep(5000, 0, 1000, 48, 20)).toBe(20);
    expect(edgeScrollStep(-5000, 0, 1000, 48, 20)).toBe(-20);
  });
  it('picks the closer edge in a container narrower than two zones', () => {
    expect(edgeScrollStep(10, 0, 60)).toBeLessThan(0);
    expect(edgeScrollStep(50, 0, 60)).toBeGreaterThan(0);
  });
});

describe('targetSiblingIds + moveTask', () => {
  const ctx = { now: '2026-11-30T13:00:00.000Z' };
  function setup() {
    let ws: Workspace = defaultWorkspace(ctx.now);
    const p = A.addProject(ws, { name: 'Work' }, ctx);
    ws = p.ws;
    const s = A.addSection(ws, { name: 'Doing', projectId: p.project.id }, ctx);
    ws = s.ws;
    const add = (
      title: string,
      sectionId: string | null,
      extra: Partial<Parameters<typeof A.addTask>[1]> = {},
    ) => {
      const r = A.addTask(ws, { title, projectId: p.project.id, sectionId, ...extra }, ctx);
      ws = r.ws;
      return r.task.id;
    };
    const a = add('A', s.section.id);
    const done = add('Done', s.section.id);
    const b = add('B', s.section.id);
    const sub = add('Sub', s.section.id, { parentId: b });
    const loose = add('Loose', null);
    ws = A.completeTask(ws, done, ctx);
    return {
      ws: () => ws,
      projectId: p.project.id,
      sectionId: s.section.id,
      a,
      done,
      b,
      sub,
      loose,
    };
  }

  it('lists top-level siblings (open and completed) in order, without the dragged task', () => {
    const t = setup();
    const ids = targetSiblingIds(Object.values(t.ws().tasks), t.projectId, t.sectionId, t.loose);
    expect(ids).toEqual([t.a, t.done, t.b]);
    expect(targetSiblingIds(Object.values(t.ws().tasks), t.projectId, t.sectionId, t.a)).toEqual([
      t.done,
      t.b,
    ]);
    expect(targetSiblingIds(Object.values(t.ws().tasks), t.projectId, null, t.a)).toEqual([
      t.loose,
    ]);
  });

  it('maps a visual slot to a moveTask index that lands the card where it was dropped', () => {
    const t = setup();
    const ws = t.ws();
    // Visible cards in "Doing" are A and B (Done is completed, Sub is a subtask). Drop Loose between them.
    const sibs = targetSiblingIds(Object.values(ws.tasks), t.projectId, t.sectionId, t.loose);
    const index = siblingIndex(sibs, [t.a, t.b], 1);
    const next = A.moveTask(ws, t.loose, { sectionId: t.sectionId, parentId: null, index }, ctx);
    const visible = Object.values(next.tasks)
      .filter((x) => x.sectionId === t.sectionId && !x.parentId && !x.completed)
      .sort((x, y) => x.order - y.order)
      .map((x) => x.id);
    expect(visible).toEqual([t.a, t.loose, t.b]);
    expect(next.tasks[t.sub]?.parentId).toBe(t.b);
  });
});
