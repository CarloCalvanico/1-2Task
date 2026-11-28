/** Runs the scheduler over a workspace and (unless preview-first is on) applies the result. */
import type { Workspace } from '../domain/models';
import { setBlocks } from '../domain/actions';
import { plan } from './plan';
import type { BusyInterval, PlanResult } from './types';

export function replanWorkspace(
  ws: Workspace,
  busy: BusyInterval[],
  now: Date,
  opts: { forceApply?: boolean } = {},
): { ws: Workspace; result: PlanResult } {
  const result = plan({
    tasks: Object.values(ws.tasks),
    projects: ws.projects,
    labels: ws.labels,
    busy,
    existingBlocks: Object.values(ws.blocks),
    habits: Object.values(ws.habits),
    settings: ws.settings.scheduler,
    now,
  });
  const noChange =
    result.diff.create.length === 0 &&
    result.diff.move.length === 0 &&
    result.diff.delete.length === 0;
  if (noChange) return { ws, result };
  if (ws.settings.scheduler.previewFirst && !opts.forceApply) return { ws, result };
  return { ws: setBlocks(ws, result.blocks), result };
}
