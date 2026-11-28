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
