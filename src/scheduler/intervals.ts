/** Half-open intervals [start, end) on a number line (epoch minutes in the scheduler). */
export interface Interval {
  start: number;
  end: number;
}

export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

export function expand(a: Interval, by: number): Interval {
  return { start: a.start - by, end: a.end + by };
}

/** Sorted, non-overlapping union (touching intervals merge). */
export function merge(list: Interval[]): Interval[] {
  const sorted = list
    .filter((x) => x.end > x.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Interval[] = [];
  for (const x of sorted) {
    const last = out[out.length - 1];
    if (last && x.start <= last.end) last.end = Math.max(last.end, x.end);
    else out.push({ ...x });
  }
  return out;
}

/** `base` minus every interval in `remove`. */
export function subtract(base: Interval[], remove: Interval[]): Interval[] {
  const rm = merge(remove);
  const out: Interval[] = [];
  for (const b of merge(base)) {
    let cur = b.start;
    for (const r of rm) {
      if (r.end <= cur || r.start >= b.end) continue;
      if (r.start > cur) out.push({ start: cur, end: r.start });
      cur = Math.max(cur, r.end);
      if (cur >= b.end) break;
    }
    if (cur < b.end) out.push({ start: cur, end: b.end });
  }
  return out;
}

export function intersect(a: Interval[], b: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const x of merge(a))
    for (const y of merge(b)) {
      const s = Math.max(x.start, y.start);
      const e = Math.min(x.end, y.end);
      if (e > s) out.push({ start: s, end: e });
    }
  return merge(out);
}

export function totalLength(list: Interval[]): number {
  return list.reduce((s, x) => s + (x.end - x.start), 0);
}
