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
const own = (o: Plain, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Field-level three-way revert of plain values: put back `before` only where `before → after`
 * made a difference. A value removed since stays removed. Arrays and scalars are leaves.
 */
function revertValue(present: unknown, before: unknown, after: unknown): unknown {
  if (before === after) return present;
  if (isPlain(before) && isPlain(after)) {
    if (!isPlain(present)) return present;
    let out: Plain | null = null;
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const p = own(present, k);
      const v = revertValue(p, own(before, k), own(after, k));
      if (v === p) continue;
      out ??= { ...present };
      if (v === undefined) delete out[k];
      else out[k] = v;
    }
    return out ?? present;
  }
  return same(before, after) ? present : before;
}

/** Records: undo creations and deletions; for edits, revert only the changed fields. */
function revertRecords(
  present: Plain,
  before: Plain,
  after: Plain,
  now: string | undefined,
): Plain {
  let out: Plain | null = null;
  const put = (k: string, v: unknown) => {
    out ??= { ...present };
    if (v === undefined) delete out[k];
    else out[k] = v;
  };
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const b = own(before, k);
    const a = own(after, k);
    const p = own(present, k);
    if (b === a) continue;
    if (b === undefined) {
      if (p !== undefined) put(k, undefined); // the change created it
      continue;
    }
    if (a === undefined) {
      if (p === undefined) put(k, b); // the change deleted it
      continue;
    }
    if (p === undefined || !isPlain(p) || !isPlain(b) || !isPlain(a)) continue; // deleted since
    const { updatedAt: _bu, ...bf } = b;
    const { updatedAt: _au, ...af } = a;
    const reverted = revertValue(p, bf, af) as Plain;
    if (reverted === p) continue;
    put(k, now && 'updatedAt' in p ? { ...reverted, updatedAt: now } : reverted);
  }
  return out ?? present;
}

/**
 * Calendar blocks are restored whole: if a block changed again after the step (a sync pull, a
 * drag in Google), the newer block stays as it is, so start and end are never mixed.
 */
function revertAtomic(present: Plain, before: Plain, after: Plain): Plain {
  let out: Plain | null = null;
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const b = own(before, k);
    const a = own(after, k);
    if (b === a || same(b, a)) continue;
    const p = own(present, k);
    if (!(p === a || same(p, a))) continue; // changed since: keep the newer one
    out ??= { ...present };
    if (b === undefined) delete out[k];
    else out[k] = b;
  }
  return out ?? present;
}

/**
 * Undo one change (`before → after`) on top of `present`, keeping everything that changed since in
 * other records or other fields. Redo is `revertChange(present, after, before)`. `now` stamps the
 * `updatedAt` of records it reverts (a revert is a new local edit).
 */
export function revertChange(
  present: Workspace,
  before: Workspace,
  after: Workspace,
  now?: string,
): Workspace {
  if (before === after) return present;
  const p = present as unknown as Plain;
  const b = before as unknown as Plain;
  const a = after as unknown as Plain;
  let out: Plain | null = null;
  for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
    const pv = own(p, k);
    const bv = own(b, k);
    const av = own(a, k);
    if (bv === av) continue;
    let v: unknown;
    if (k === 'blocks' && isPlain(pv) && isPlain(bv) && isPlain(av)) v = revertAtomic(pv, bv, av);
    else if (
      (COLLECTIONS as readonly string[]).includes(k) &&
      isPlain(pv) &&
      isPlain(bv) &&
      isPlain(av)
    )
      v = revertRecords(pv, bv, av, now);
    else v = revertValue(pv, bv, av);
    if (v === pv) continue;
    out ??= { ...p };
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return (out ?? p) as unknown as Workspace;
}
