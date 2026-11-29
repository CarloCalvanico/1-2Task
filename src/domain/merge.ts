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
  bothChanged: (ours: T | undefined, theirs: T | undefined) => T | undefined = (o) => o,
): Record<string, T> {
  if (theirs === base) return ours;
  if (ours === base) return theirs;
  const out: Record<string, T> = {};
  const keys = new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)]);
  for (const k of keys) {
    const b = Object.hasOwn(base, k) ? base[k] : undefined;
    const o = Object.hasOwn(ours, k) ? ours[k] : undefined;
    const t = Object.hasOwn(theirs, k) ? theirs[k] : undefined;
    // "Changed" by value: a re-plan rebuilds objects without changing them.
    const oursChanged = o !== b && !sameValue(o, b);
    const theirsChanged = t !== b && !sameValue(t, b);
    const value = !oursChanged ? t : !theirsChanged ? o : bothChanged(o, t);
    if (value !== undefined) out[k] = value;
  }
  return out;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Both sides changed a calendar block: an explicit user move (a locked block, from a drag in the
 * app or in Google) wins over a re-plan; otherwise ours. The re-plan that follows recomputes the
 * auto-placed blocks anyway.
 */
function preferLockedBlock<T>(o: T | undefined, t: T | undefined): T | undefined {
  const locked = (x: T | undefined) => !!(x as { locked?: boolean } | undefined)?.locked;
  if (locked(t) && !locked(o)) return t;
  return o;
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
      c === 'blocks' ? preferLockedBlock : undefined,
    );
  }
  out.settings =
    ours.settings !== base.settings && !sameValue(ours.settings, base.settings)
      ? ours.settings
      : theirs.settings;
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
 * The undo rule, applied to one unit (a field, a block, a settings value): put `before` back only
 * if the unit still holds what the change wrote (`after`). If something changed it since (a sync
 * pull, a drag in Google), the newer value stays. This never mixes old and new halves of a unit.
 */
function revertUnit(present: unknown, before: unknown, after: unknown): unknown {
  if (before === after || same(before, after)) return present;
  return same(present, after) ? before : present;
}

/** Settings and other nested plain values: recurse, with `revertUnit` at the leaves. */
function revertValue(present: unknown, before: unknown, after: unknown): unknown {
  if (before === after) return present;
  if (isPlain(before) && isPlain(after) && isPlain(present)) {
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
  return revertUnit(present, before, after);
}

/**
 * Records (tasks, projects, …): undo creations and deletions; for edits, each top-level field is
 * one unit (so `due` with its date and time moves as a whole).
 */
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
    if (!isPlain(p) || !isPlain(b) || !isPlain(a)) continue; // deleted since: keep it deleted
    let rec: Plain | null = null;
    for (const f of new Set([...Object.keys(b), ...Object.keys(a)])) {
      if (f === 'updatedAt') continue;
      const pf = own(p, f);
      const v = revertUnit(pf, own(b, f), own(a, f));
      if (v === pf) continue;
      rec ??= { ...p };
      if (v === undefined) delete rec[f];
      else rec[f] = v;
    }
    if (rec) put(k, now && 'updatedAt' in p ? { ...(rec as Plain), updatedAt: now } : rec);
  }
  return out ?? present;
}

/** Fields the scheduler rewrites on its own; they don't count as "changed since". */
const PLANNER_FIELDS = ['busy', 'missedCount'];
function sameBlock(x: unknown, y: unknown): boolean {
  if (!isPlain(x) || !isPlain(y)) return same(x, y);
  const strip = (o: Plain) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !PLANNER_FIELDS.includes(k)));
  return same(strip(x), strip(y));
}

/**
 * Calendar blocks are units: a block the change created is removed, one it deleted comes back,
 * and an edited one is put back only if it hasn't changed since (start and end never mix).
 */
function revertBlocks(present: Plain, before: Plain, after: Plain): Plain {
  let out: Plain | null = null;
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const b = own(before, k);
    const a = own(after, k);
    if (b === a || sameBlock(b, a)) continue;
    const p = own(present, k);
    let v: unknown = p;
    if (b === undefined) v = undefined;
    else if (a === undefined) v = p ?? b;
    else if (p !== undefined && sameBlock(p, a)) v = b;
    if (v === p) continue;
    out ??= { ...present };
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out ?? present;
}

/**
 * Undo one change (`before → after`) on top of `present`, keeping what changed since. Redo is
 * `revertChange(present, after, before)`. `now` stamps the `updatedAt` of reverted records (a
 * revert is a new local edit). Blocks of tasks that no longer exist are dropped.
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
    const records = isPlain(pv) && isPlain(bv) && isPlain(av);
    if (k === 'blocks' && records) v = revertBlocks(pv, bv, av);
    else if ((COLLECTIONS as readonly string[]).includes(k) && records)
      v = revertRecords(pv, bv, av, now);
    else v = revertValue(pv, bv, av);
    if (v === pv) continue;
    out ??= { ...p };
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  const ws = (out ?? p) as unknown as Workspace;
  const orphans = Object.values(ws.blocks).filter((x) => !x.habitId && !ws.tasks[x.taskId]);
  if (!orphans.length) return ws;
  const blocks = { ...ws.blocks };
  for (const o of orphans) delete blocks[o.id];
  return { ...ws, blocks };
}
