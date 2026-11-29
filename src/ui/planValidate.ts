/** Keeps only AI-proposed blocks that are safe to lock in: future, free, non-overlapping, task-length. */
export interface ProposedBlock {
  taskId: string;
  start: string;
  end: string;
}

export function validatePlan(
  blocks: ProposedBlock[],
  ctx: { now: string; busy: { start: string; end: string }[]; durations: Record<string, number> },
): ProposedBlock[] {
  const nowMs = Date.parse(ctx.now);
  const taken: [number, number][] = ctx.busy.map((b) => [Date.parse(b.start), Date.parse(b.end)]);
  const out: ProposedBlock[] = [];
  const seen = new Set<string>();
  for (const b of blocks) {
    const dur = ctx.durations[b.taskId];
    if (dur === undefined || seen.has(b.taskId)) continue;
    const s = Date.parse(b.start);
    let e = Date.parse(b.end);
    if (!(e > s) || s < nowMs) continue;
    e = Math.min(e, s + dur * 60_000);
    if (taken.some(([ts, te]) => s < te && ts < e)) continue;
    taken.push([s, e]);
    seen.add(b.taskId);
    out.push({
      taskId: b.taskId,
      start: new Date(s).toISOString(),
      end: new Date(e).toISOString(),
    });
  }
  return out;
}
