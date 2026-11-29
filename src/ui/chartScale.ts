/**
 * Pure geometry for the small count charts in the Productivity view: a whole-number y-scale that
 * always reaches the data and the goal, tick labels that stay clear of the goal label, capped
 * columns centred in equal bands, and column paths with a rounded top and a square base.
 */

export interface CountScale {
  /** Top of the y-domain: a whole multiple of `step`, at least 1. */
  max: number;
  step: number;
  /** 0, step, 2 * step, ... max. */
  ticks: number[];
}

export interface Band {
  x: number;
  width: number;
  center: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const fmt = (v: number): string => String(Math.round(v * 100) / 100);

/** Smallest step of 1, 2 or 5 times a power of ten that is at least `raw`; never below 1. */
export function niceStep(raw: number): number {
  if (!(raw > 1)) return 1;
  let mag = 1;
  while (mag * 10 < raw) mag *= 10;
  for (const m of [1, 2, 5]) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}

/**
 * A y-scale for non-negative counts. The domain reaches the largest value and the goal (a goal
 * below 1 is off), and its top is the last tick, so no label names a value above the plot.
 */
export function countScale(values: number[], goal = 0, targetTicks = 4): CountScale {
  let top = Math.max(1, goal >= 1 ? goal : 0);
  for (const v of values) if (v > top) top = v;
  const step = niceStep(top / targetTicks);
  const max = Math.ceil(top / step) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= max; t += step) ticks.push(t);
  return { max, step, ticks };
}

/** Distance from the top of a plot `height` px tall to value `v`, clamped to the plot. */
export function yOf(v: number, max: number, height: number): number {
  return height - (clamp(v, 0, max) / max) * height;
}

/**
 * The ticks to label next to the goal label: every tick closer than `minGapPx` to the goal is
 * dropped so the two never overlap. With the goal off (or off the scale) every tick stays.
 */
export function labelledTicks(
  scale: CountScale,
  height: number,
  goal: number,
  minGapPx = 14,
): number[] {
  if (goal < 1 || goal > scale.max) return scale.ticks;
  const gy = yOf(goal, scale.max, height);
  return scale.ticks.filter((t) => Math.abs(yOf(t, scale.max, height) - gy) >= minGapPx);
}

/** `n` columns centred in equal bands across `width`; each at most `maxBar` px and 60% of its band. */
export function bands(n: number, width: number, maxBar = 24): Band[] {
  if (n <= 0) return [];
  const band = width / n;
  const w = Math.min(maxBar, (band * 3) / 5);
  return Array.from({ length: n }, (_, i) => ({
    x: i * band + (band - w) / 2,
    width: w,
    center: i * band + band / 2,
  }));
}

/** SVG path for a column from `baseline` up to `top`: rounded top corners, square base. */
export function columnPath(
  x: number,
  width: number,
  top: number,
  baseline: number,
  radius = 4,
): string {
  const h = baseline - top;
  if (h <= 0 || width <= 0) return '';
  const r = fmt(Math.min(radius, width / 2, h));
  const rn = Number(r);
  return (
    `M${fmt(x)} ${fmt(baseline)}V${fmt(top + rn)}` +
    `a${r} ${r} 0 0 1 ${r}-${r}H${fmt(x + width - rn)}` +
    `a${r} ${r} 0 0 1 ${r} ${r}V${fmt(baseline)}Z`
  );
}

/** Share of `goal` that `value` reaches, clamped to 0..1; 0 when the goal is off (below 1). */
export function goalProgress(value: number, goal: number): number {
  if (goal < 1) return 0;
  return clamp(value / goal, 0, 1);
}
