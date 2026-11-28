/** Pure helpers for the board's drag and drop (pointer geometry and mapping drops to moveTask). */
import type { ID, Task } from '../domain/models';

export interface Span {
  left: number;
  right: number;
}

/**
 * The slot a dragged card would drop into: the number of card midpoints strictly above the pointer.
 * `midYs` are the midpoints of the column's other cards, top to bottom.
 */
export function dropIndex(midYs: readonly number[], y: number): number {
  let n = 0;
  for (const m of midYs) if (m < y) n++;
  return n;
}

/** Index of the column whose horizontal span contains `x`, or -1 (in a gap or outside). */
export function columnAtX(spans: readonly Span[], x: number): number {
  return spans.findIndex((s) => x >= s.left && x <= s.right);
}

/**
 * Turns a visual slot among the column's visible cards into the `index` moveTask expects, which
 * counts every sibling (completed tasks too). Visible cards that are not siblings (e.g. a task whose
 * section was deleted, shown under "No section") are skipped. `undefined` means "at the end".
 */
export function siblingIndex(
  siblingIds: readonly ID[],
  visibleIds: readonly ID[],
  slot: number,
): number | undefined {
  for (let i = slot; i < visibleIds.length; i++) {
    const at = siblingIds.indexOf(visibleIds[i]!);
    if (at >= 0) return at;
  }
  for (let i = Math.min(slot, visibleIds.length) - 1; i >= 0; i--) {
    const at = siblingIds.indexOf(visibleIds[i]!);
    if (at >= 0) return at + 1;
  }
  return undefined;
}

/** The column one step left (-1) or right (1), or null when already at that edge. */
export function adjacentColumn(count: number, current: number, dir: -1 | 1): number | null {
  const next = current + dir;
  return next >= 0 && next < count ? next : null;
}

/**
 * Whether dropping into (`toCol`, `slot`) leaves the card where it is. `fromIndex` is the card's
 * index in its own column; `slot` counts the column's cards without the dragged one.
 */
export function isSamePlace(
  fromCol: number,
  fromIndex: number,
  toCol: number,
  slot: number,
): boolean {
  return fromCol === toCol && fromIndex === slot;
}

/**
 * Auto-scroll step while dragging near an edge of a scroll container spanning [start, end]:
 * negative towards `start`, positive towards `end`, growing as the pointer nears the edge.
 */
export function edgeScrollStep(
  pos: number,
  start: number,
  end: number,
  zone = 48,
  maxStep = 20,
): number {
  const toStart = pos - start;
  const toEnd = end - pos;
  const step = (dist: number) => Math.min(maxStep, Math.ceil((maxStep * (zone - dist)) / zone));
  if (toStart < zone && toStart <= toEnd) return -step(toStart);
  if (toEnd < zone) return step(toEnd);
  return 0;
}

/**
 * The top-level siblings moveTask will order the card among in the target section (same filter
 * and order as the domain: project + section + no parent, completed tasks included).
 */
export function targetSiblingIds(
  tasks: readonly Task[],
  projectId: ID,
  sectionId: ID | null,
  excludeId: ID,
): ID[] {
  return tasks
    .filter(
      (t) =>
        t.id !== excludeId &&
        t.projectId === projectId &&
        t.sectionId === sectionId &&
        t.parentId === null,
    )
    .sort((a, b) => a.order - b.order)
    .map((t) => t.id);
}
