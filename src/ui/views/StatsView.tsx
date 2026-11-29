/** Productivity (spec §2.1 Stats): completions per day and week, goals, streaks, vacation mode. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ISODate, Task, Weekday } from '../../domain/models';
import * as A from '../../domain/actions';
import type { SettingsPatch } from '../../domain/actions';
import { computeStats, type Stats } from '../../domain/stats';
import { completedTasks } from '../../domain/views';
import { formatHHMM, instantToZoned, weekdayOf } from '../../domain/time';
import { useApp, useToday } from '../hooks';
import { formatDate, formatTime12 } from '../format';
import { Icon } from '../icons';
import { bands, columnPath, countScale, goalProgress, labelledTicks, yOf } from '../chartScale';
import './StatsView.css';

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const WD_FULL = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;
const MO = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;
const WEEKDAYS: Weekday[] = [0, 1, 2, 3, 4, 5, 6];
const GOAL_MAX = 999;
const GOAL_ERROR = `Use a whole number from 0 to ${GOAL_MAX}. 0 turns the goal off.`;

const monthDay = (date: ISODate): string =>
  `${MO[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}`;
const plainDate = (date: ISODate): string => `${WD[weekdayOf(date)]} ${monthDay(date)}`;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function StatsView() {
  const ws = useApp((s) => s.history.present);
  const { today, now, tz } = useToday();
  const stats = computeStats(Object.values(ws.tasks), ws.settings, now);
  const recent = completedTasks(ws, 10);
  const empty = stats.totalCompleted === 0;

  return (
    <div className="stats">
      {ws.settings.vacationMode && (
        <p className="stats-note">
          <Icon name="flag" size={16} /> Vacation mode is on: your streaks are paused.
        </p>
      )}
      {empty ? (
        <div className="panel">
          <div className="empty">
            <Icon name="stats" size={28} />
            <strong>No completed tasks yet</strong>
            <span>
              Completing tasks fills these charts with your daily and weekly progress and starts
              your streaks.
            </span>
          </div>
        </div>
      ) : (
        <>
          <Tiles stats={stats} />
          <div className="stats-charts">
            <CountChart
              title="Last 7 days"
              caption="Completed per day, last 7 days"
              colLabel="Day"
              goal={stats.dailyGoal}
              goalText={`Goal ${stats.dailyGoal} a day`}
              summary={summarize(
                'Completed per day, last 7 days',
                stats.last7Days.map((d) => ({ value: d.count, phrase: `on ${plainDate(d.date)}` })),
                stats.dailyGoal,
                (n) => `on ${plural(n, 'day', 'days')}`,
              )}
              bars={stats.last7Days.map((d, i, all) => ({
                key: d.date,
                short: i === all.length - 1 ? 'Today' : WD[weekdayOf(d.date)],
                long: i === all.length - 1 ? `${plainDate(d.date)} (today)` : plainDate(d.date),
                value: d.count,
                current: i === all.length - 1,
              }))}
            />
            <CountChart
              title="Last 4 weeks"
              caption="Completed per week, last 4 weeks"
              colLabel="Week"
              goal={stats.weeklyGoal}
              goalText={`Goal ${stats.weeklyGoal} a week`}
              summary={summarize(
                'Completed per week, last 4 weeks',
                stats.last4Weeks.map((w) => ({
                  value: w.count,
                  phrase: `in the week of ${monthDay(w.weekStart)}`,
                })),
                stats.weeklyGoal,
                (n) => `in ${plural(n, 'week', 'weeks')}`,
              )}
              bars={stats.last4Weeks.map((w, i, all) => ({
                key: w.weekStart,
                short: i === all.length - 1 ? 'This week' : monthDay(w.weekStart),
                long:
                  i === all.length - 1
                    ? `Week of ${monthDay(w.weekStart)} (this week)`
                    : `Week of ${monthDay(w.weekStart)}`,
                value: w.count,
                current: i === all.length - 1,
              }))}
            />
          </div>
        </>
      )}
      <GoalsForm />
      {recent.length > 0 && <Recent tasks={recent} today={today} tz={tz} />}
    </div>
  );
}

/** One sentence for the chart's accessible name: total, best period, and how often the goal was met. */
function summarize(
  lead: string,
  points: { value: number; phrase: string }[],
  goal: number,
  metIn: (n: number) => string,
): string {
  const total = points.reduce((sum, p) => sum + p.value, 0);
  let best: { value: number; phrase: string } | null = null;
  for (const p of points) if (p.value > 0 && (!best || p.value > best.value)) best = p;
  const met = points.filter((p) => p.value >= goal).length;
  return (
    `${lead}: ${total} completed` +
    (best ? `, most ${best.phrase} (${best.value})` : '') +
    (goal >= 1 ? `; goal of ${goal} met ${metIn(met)}` : '') +
    '.'
  );
}

// ---------------------------------------------------------------------------------------------
// Tiles
// ---------------------------------------------------------------------------------------------

function Tiles({ stats }: { stats: Stats }) {
  return (
    <div className="tiles stats-tiles">
      <GoalTile
        label="Today"
        value={stats.today}
        goal={stats.dailyGoal}
        met={stats.dailyGoalMet}
        ring
      />
      <GoalTile
        label="This week"
        value={stats.thisWeek}
        goal={stats.weeklyGoal}
        met={stats.weeklyGoalMet}
      />
      <StreakTile
        label="Daily streak"
        current={stats.currentDailyStreak}
        longest={stats.longestDailyStreak}
        unit={['day', 'days']}
        off={stats.dailyGoal < 1}
        offText="Set a daily goal to track it"
      />
      <StreakTile
        label="Weekly streak"
        current={stats.currentWeeklyStreak}
        longest={stats.longestWeeklyStreak}
        unit={['week', 'weeks']}
        off={stats.weeklyGoal < 1}
        offText="Set a weekly goal to track it"
      />
      <Tile label="Total completed">
        <div className="stats-figure">
          <span className="big">{stats.totalCompleted}</span>
        </div>
        <span className="muted">All time</span>
      </Tile>
    </div>
  );
}

function Tile({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="tile stats-tile" role="group" aria-labelledby={id}>
      <span id={id} className="label-text">
        {label}
      </span>
      {children}
    </div>
  );
}

function GoalTile({
  label,
  value,
  goal,
  met,
  ring = false,
}: {
  label: string;
  value: number;
  goal: number;
  met: boolean;
  ring?: boolean;
}) {
  const on = goal >= 1;
  const ratio = goalProgress(value, goal);
  return (
    <Tile label={label}>
      <div className="stats-figure">
        <span className="big">{value}</span>
        {on && <span className="stats-of">{`/ ${goal}`}</span>}
        {on && ring && <ProgressRing ratio={ratio} />}
      </div>
      {on && !ring && (
        <div className="stats-meter" aria-hidden="true">
          <div className="stats-meter-fill" style={{ width: `${ratio * 100}%` }} />
        </div>
      )}
      {!on ? (
        <span className="faint">No goal set</span>
      ) : met ? (
        <span className="chip ok stats-met">
          <Icon name="check" size={12} /> Goal met
        </span>
      ) : (
        <span className="muted">{`${goal - value} to go`}</span>
      )}
    </Tile>
  );
}

function ProgressRing({ ratio }: { ratio: number }) {
  const r = 17;
  const c = 2 * Math.PI * r;
  return (
    <svg
      className="stats-ring"
      width="44"
      height="44"
      viewBox="0 0 44 44"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="22" cy="22" r={r} fill="none" stroke="var(--accent-weak)" strokeWidth="5" />
      {ratio > 0 && (
        <circle
          cx="22"
          cy="22"
          r={r}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={`${(c * ratio).toFixed(2)} ${c.toFixed(2)}`}
          transform="rotate(-90 22 22)"
        />
      )}
    </svg>
  );
}

function StreakTile({
  label,
  current,
  longest,
  unit,
  off,
  offText,
}: {
  label: string;
  current: number;
  longest: number;
  unit: [string, string];
  off: boolean;
  offText: string;
}) {
  return (
    <Tile label={label}>
      <div className="stats-figure">
        <span className="big">{current}</span>
        <span className="stats-of">{current === 1 ? unit[0] : unit[1]}</span>
      </div>
      <span className="muted">
        {off ? offText : `Longest ${plural(longest, unit[0], unit[1])}`}
      </span>
    </Tile>
  );
}

// ---------------------------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------------------------

interface ChartBar {
  key: string;
  /** Axis label. */
  short: string;
  /** Table and tooltip label. */
  long: string;
  value: number;
  /** The period in progress (today or this week). */
  current: boolean;
}

const CHART_H = 172;
const MARGIN = { top: 20, right: 4, bottom: 26 };

/** Width of the element, in CSS px, kept current with a ResizeObserver when there is one. */
function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? 0);
      if (w > 0) setWidth(Math.max(200, w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function CountChart({
  title,
  caption,
  colLabel,
  summary,
  bars,
  goal,
  goalText,
}: {
  title: string;
  caption: string;
  colLabel: string;
  summary: string;
  bars: ChartBar[];
  goal: number;
  goalText: string;
}) {
  const headingId = useId();
  const [bodyRef, width] = useWidth<HTMLDivElement>(320);
  const scale = countScale(
    bars.map((b) => b.value),
    goal,
  );
  const left = Math.max(24, 10 + 7 * String(scale.max).length);
  const plotW = width - left - MARGIN.right;
  const plotH = CHART_H - MARGIN.top - MARGIN.bottom;
  const baseline = MARGIN.top + plotH;
  const y = (v: number) => MARGIN.top + yOf(v, scale.max, plotH);
  const goalOn = goal >= 1;
  const ticks = labelledTicks(scale, plotH, goalOn ? goal : 0, 18);
  const cols = bands(bars.length, plotW);
  const band = bars.length ? plotW / bars.length : 0;

  return (
    <section className="panel stats-chart" aria-labelledby={headingId}>
      <div className="stats-chart-head">
        <h2 id={headingId}>{title}</h2>
        {goalOn && (
          <span className="stats-goal-key">
            <svg width="18" height="6" viewBox="0 0 18 6" aria-hidden="true" focusable="false">
              <line
                x1="0"
                y1="3"
                x2="18"
                y2="3"
                stroke="var(--muted)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
            </svg>
            {goalText}
          </span>
        )}
      </div>
      <div ref={bodyRef} className="stats-chart-body">
        <svg
          role="img"
          aria-label={summary}
          viewBox={`0 0 ${width} ${CHART_H}`}
          className="stats-svg"
        >
          {ticks.map((t) => (
            <g key={`tick-${t}`}>
              {t > 0 && (
                <line
                  x1={left}
                  x2={width - MARGIN.right}
                  y1={y(t)}
                  y2={y(t)}
                  stroke="var(--line)"
                  strokeWidth="1"
                />
              )}
              <text x={left - 6} y={y(t) + 4} textAnchor="end" fill="var(--muted)">
                {t}
              </text>
            </g>
          ))}
          <line
            x1={left}
            x2={width - MARGIN.right}
            y1={baseline}
            y2={baseline}
            stroke="var(--line)"
            strokeWidth="1"
          />
          {goalOn && (
            <g>
              <line
                x1={left}
                x2={width - MARGIN.right}
                y1={y(goal)}
                y2={y(goal)}
                stroke="var(--muted)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
              <text
                x={left - 6}
                y={y(goal) + 4}
                textAnchor="end"
                fill="var(--ink)"
                fontWeight="600"
              >
                {goal}
              </text>
            </g>
          )}
          {bars.map((b, i) => {
            const col = cols[i]!;
            const top = y(b.value);
            const cx = left + col.center;
            return (
              <g key={b.key} className="stats-col">
                <path
                  className="stats-bar"
                  d={columnPath(left + col.x, col.width, top, baseline)}
                  fill="var(--accent)"
                />
                {b.current && b.value > 0 && (
                  <text
                    x={cx}
                    y={top - 5}
                    textAnchor="middle"
                    fill="var(--ink)"
                    fontWeight="600"
                    stroke="var(--surface)"
                    strokeWidth="3"
                    paintOrder="stroke"
                  >
                    {b.value}
                  </text>
                )}
                <text
                  x={cx}
                  y={CHART_H - 8}
                  textAnchor="middle"
                  fill={b.current ? 'var(--ink)' : 'var(--muted)'}
                  fontWeight={b.current ? '600' : undefined}
                >
                  {b.short}
                </text>
                <rect
                  x={left + i * band}
                  y={MARGIN.top}
                  width={band}
                  height={plotH}
                  fill="transparent"
                >
                  <title>{`${b.long}: ${b.value} completed`}</title>
                </rect>
              </g>
            );
          })}
        </svg>
      </div>
      <table className="sr-only">
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{colLabel}</th>
            <th scope="col">Completed</th>
            {goalOn && <th scope="col">Goal met</th>}
          </tr>
        </thead>
        <tbody>
          {bars.map((b) => (
            <tr key={b.key}>
              <th scope="row">{b.long}</th>
              <td>{b.value}</td>
              {goalOn && <td>{b.value >= goal ? 'Yes' : b.current ? 'Not yet' : 'No'}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Goals form
// ---------------------------------------------------------------------------------------------

type GoalField = 'dailyGoal' | 'weeklyGoal';

function GoalsForm() {
  const settings = useApp((s) => s.history.present.settings);
  const dispatch = useApp((s) => s.dispatch);
  const [daily, setDaily] = useState(String(settings.dailyGoal));
  const [weekly, setWeekly] = useState(String(settings.weeklyGoal));
  const [error, setError] = useState<string | null>(null);
  const ids = {
    daily: useId(),
    weekly: useId(),
    error: useId(),
    vacation: useId(),
    vacationHint: useId(),
    daysHint: useId(),
  };

  // Undo, redo and sync can change the goals underneath the inputs.
  useEffect(() => setDaily(String(settings.dailyGoal)), [settings.dailyGoal]);
  useEffect(() => setWeekly(String(settings.weeklyGoal)), [settings.weeklyGoal]);

  const save = (patch: SettingsPatch) =>
    dispatch('Updated your goals', (w) => A.updateSettings(w, patch));

  const commit = (fields: GoalField[]) => {
    const patch: SettingsPatch = {};
    let bad = false;
    for (const field of fields) {
      const text = field === 'dailyGoal' ? daily : weekly;
      const setText = field === 'dailyGoal' ? setDaily : setWeekly;
      const n = Number(text);
      if (text.trim() === '' || !Number.isInteger(n) || n < 0 || n > GOAL_MAX) {
        bad = true;
        setText(String(settings[field]));
        continue;
      }
      setText(String(n));
      if (n !== settings[field]) patch[field] = n;
    }
    setError(bad ? GOAL_ERROR : null);
    if (Object.keys(patch).length) save(patch);
  };

  const toggleDay = (d: Weekday) => {
    const off = settings.daysOff;
    const next = off.includes(d) ? off.filter((x) => x !== d) : [...off, d];
    save({ daysOff: [...next].sort((a, b) => a - b) });
  };

  return (
    <section className="panel" aria-labelledby="stats-goals-h">
      <h2 id="stats-goals-h">Goals</h2>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          commit(['dailyGoal', 'weeklyGoal']);
        }}
      >
        <div className="stats-goal-fields">
          {(
            [
              ['dailyGoal', ids.daily, 'Daily goal', daily, setDaily, 'tasks a day'],
              ['weeklyGoal', ids.weekly, 'Weekly goal', weekly, setWeekly, 'tasks a week'],
            ] as const
          ).map(([field, id, label, value, setValue, unit]) => (
            <div className="field" key={field}>
              <label className="label-text" htmlFor={id}>
                {label}
              </label>
              <div className="stats-goal-input">
                <input
                  id={id}
                  className="input num"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={GOAL_MAX}
                  step={1}
                  value={value}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? ids.error : undefined}
                  onChange={(e) => setValue(e.target.value)}
                  onBlur={() => commit([field])}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commit([field]);
                    }
                  }}
                />
                <span className="muted">{unit}</span>
              </div>
            </div>
          ))}
        </div>
        <p id={ids.error} className="stats-error" aria-live="polite">
          {error}
        </p>

        <div className="stats-switch">
          <span className="stats-switch-text">
            <span id={ids.vacation} className="stats-switch-title">
              Vacation mode
            </span>
            <span id={ids.vacationHint} className="muted">
              Keeps your streaks while you're away: days on vacation neither break nor extend them.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="stats-switch-input"
            checked={settings.vacationMode}
            aria-labelledby={ids.vacation}
            aria-describedby={ids.vacationHint}
            onChange={(e) => save({ vacationMode: e.target.checked })}
          />
        </div>

        <fieldset className="stats-days" aria-describedby={ids.daysHint}>
          <legend className="label-text">Days off</legend>
          <p id={ids.daysHint} className="muted">
            Days off neither break nor extend your daily streak.
          </p>
          <div className="stats-day-list">
            {WEEKDAYS.map((d) => (
              <label key={d} className="stats-day">
                <input
                  type="checkbox"
                  className="stats-day-input"
                  checked={settings.daysOff.includes(d)}
                  onChange={() => toggleDay(d)}
                />
                <span className="stats-day-face" aria-hidden="true">
                  {WD[d]}
                </span>
                <span className="sr-only">{WD_FULL[d]}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Recently completed
// ---------------------------------------------------------------------------------------------

function Recent({ tasks, today, tz }: { tasks: Task[]; today: ISODate; tz: string }) {
  const openDetail = useApp((s) => s.openDetail);
  const setView = useApp((s) => s.setView);
  return (
    <section className="panel" aria-labelledby="stats-recent-h">
      <div className="stats-chart-head">
        <h2 id="stats-recent-h">Recently completed</h2>
        <button
          type="button"
          className="btn ghost stats-link"
          onClick={() => setView({ kind: 'completed' })}
        >
          See all
        </button>
      </div>
      <ul className="stats-recent" aria-labelledby="stats-recent-h">
        {tasks.map((t) => {
          const z = t.completedAt ? instantToZoned(t.completedAt, tz) : null;
          return (
            <li key={t.id} className="stats-recent-item">
              <Icon name="done" size={18} className="stats-done-icon" />
              <button type="button" className="stats-recent-title" onClick={() => openDetail(t.id)}>
                {t.title}
              </button>
              {z && t.completedAt && (
                <time className="num muted stats-recent-time" dateTime={t.completedAt}>
                  {`${formatDate(z.date, today)} · ${formatTime12(formatHHMM(z.minutes))}`}
                </time>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
