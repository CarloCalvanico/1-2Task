/**
 * Three-way merge of workspaces at entity level. Used when a sync pass (started from `base`)
 * finishes after the user kept editing (`ours`): their changes to entities we didn't touch are
 * taken; for anything we changed, ours wins (the next sync reconciles it with the calendar).
 * All updates are immutable, so "changed" means "not the same object".
 */
import type { Workspace } from './models';

const COLLECTIONS = [
  'tasks',
  'projects',
  'sections',
  'labels',
  'filters',
  'blocks',
  'habits',
] as const;

function mergeRecord<T>(
  base: Record<string, T>,
  ours: Record<string, T>,
  theirs: Record<string, T>,
): Record<string, T> {
  if (theirs === base) return ours;
  if (ours === base) return theirs;
  const out: Record<string, T> = {};
  const keys = new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)]);
  for (const k of keys) {
    const b = Object.hasOwn(base, k) ? base[k] : undefined;
    const o = Object.hasOwn(ours, k) ? ours[k] : undefined;
    const t = Object.hasOwn(theirs, k) ? theirs[k] : undefined;
    const value = o !== b ? o : t; // ours changed (incl. deleted/added) → ours; else theirs
    if (value !== undefined) out[k] = value;
  }
  return out;
}

export function mergeWorkspaces(base: Workspace, ours: Workspace, theirs: Workspace): Workspace {
  if (theirs === base) return ours;
  if (ours === base) return theirs;
  const out: Workspace = { ...ours };
  for (const c of COLLECTIONS) {
    (out as unknown as Record<string, unknown>)[c] = mergeRecord(
      base[c] as Record<string, unknown>,
      ours[c] as Record<string, unknown>,
      theirs[c] as Record<string, unknown>,
    );
  }
  out.settings = ours.settings !== base.settings ? ours.settings : theirs.settings;
  return out;
}

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Three-way revert: what `present` looks like if the change `before → after` had not happened.
 * Walks plain objects (collections, records, settings) and puts back `before` only where the
 * change made a difference, so later edits to other records or other fields survive. A record
 * the change edited but something deleted later stays deleted. Arrays and scalars are leaves.
 */
function revertValue(present: unknown, before: unknown, after: unknown): unknown {
  if (before === after || same(before, after)) return present;
  if (isPlain(before) && isPlain(after)) {
    if (!isPlain(present)) return present; // removed since: keep it removed
    let out: Plain | null = null;
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const k of keys) {
      const b = Object.hasOwn(before, k) ? before[k] : undefined;
      const a = Object.hasOwn(after, k) ? after[k] : undefined;
      const p = Object.hasOwn(present, k) ? present[k] : undefined;
      const v = revertValue(p, b, a);
      if (v === p) continue;
      out ??= { ...present };
      if (v === undefined) delete out[k];
      else out[k] = v;
    }
    return out ?? present;
  }
  return before;
}

/** Undo one change (`before → after`) on top of `present`. Redo is `revertChange(p, after, before)`. */
export function revertChange(present: Workspace, before: Workspace, after: Workspace): Workspace {
  return revertValue(present, before, after) as Workspace;
}
