/**
 * Generic, immutable undo/redo history.
 *
 * - `past` is oldest first; its last entry is what `undo` restores.
 * - `future` is nearest first; its first entry is what `redo` reapplies.
 * - Every entry's `label` names the change that moved *away* from `state` (on `past`) or that
 *   produces `state` (on `future`), so the label travels with the change between the two stacks.
 *
 * Every function returns a new history (or the same one for a no-op) and never mutates its input.
 */

export interface HistoryEntry<T> {
  state: T;
  label: string;
}

export interface History<T> {
  past: HistoryEntry<T>[];
  present: T;
  future: HistoryEntry<T>[];
  /** Maximum number of undo steps kept (oldest dropped first). */
  limit: number;
}

export const DEFAULT_HISTORY_LIMIT = 100;

export function createHistory<T>(initial: T, limit: number = DEFAULT_HISTORY_LIMIT): History<T> {
  if (!Number.isInteger(limit) || limit < 0) {
    throw new RangeError(`History limit must be a non-negative integer, got ${limit}`);
  }
  return { past: [], present: initial, future: [], limit };
}

/** Records `next` as the new present; `label` describes the change that produced it. */
export function commit<T>(h: History<T>, next: T, label: string): History<T> {
  if (Object.is(next, h.present)) return h;
  const past = [...h.past, { state: h.present, label }];
  return {
    past: past.length > h.limit ? past.slice(past.length - h.limit) : past,
    present: next,
    future: [],
    limit: h.limit,
  };
}

export function undo<T>(h: History<T>): History<T> {
  const last = h.past[h.past.length - 1];
  if (last === undefined) return h;
  return {
    past: h.past.slice(0, -1),
    present: last.state,
    future: [{ state: h.present, label: last.label }, ...h.future],
    limit: h.limit,
  };
}

export function redo<T>(h: History<T>): History<T> {
  const [next, ...rest] = h.future;
  if (next === undefined) return h;
  return {
    past: [...h.past, { state: h.present, label: next.label }],
    present: next.state,
    future: rest,
    limit: h.limit,
  };
}

export function canUndo<T>(h: History<T>): boolean {
  return h.past.length > 0;
}

export function canRedo<T>(h: History<T>): boolean {
  return h.future.length > 0;
}

/** Label of the change `undo` would revert, or null. */
export function undoLabel<T>(h: History<T>): string | null {
  return h.past[h.past.length - 1]?.label ?? null;
}

/** Label of the change `redo` would reapply, or null. */
export function redoLabel<T>(h: History<T>): string | null {
  return h.future[0]?.label ?? null;
}
