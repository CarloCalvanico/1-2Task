/** "Plan my day": asks Claude for a staged proposal the user applies (artifact only). */
import { useRef, useState } from 'react';
import { useDialogFocus } from '../useDialogFocus';
import { useApp, useToday } from '../hooks';
import { Icon } from '../icons';
import { formatTime12 } from '../format';
import { formatHHMM, instantToZoned, parseHHMM, zonedToInstant } from '../../domain/time';
import { busyFromEvents } from '../../sync/reconcile';
import type { AiDayPlan } from '../../platform/ai/ai';
import { validatePlan } from '../planValidate';

export function PlanMyDay() {
  const ai = useApp((s) => s.ai)();
  const ws = useApp((s) => s.history.present);
  const sync = useApp((s) => s.sync);
  const scheduleMany = useApp((s) => s.scheduleMany);
  const toast = useApp((s) => s.toast);
  const busyNow = useApp((s) => s.busy);
  const storeCtx = useApp((s) => s.ctx);
  const { today, tz } = useToday();
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<(AiDayPlan & { date: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, !!(plan || error));
  if (!ai.available) return null;

  const ask = async () => {
    setBusy(true);
    setError(null);
    try {
      const tasks = Object.values(ws.tasks)
        .filter((t) => !t.completed && (!t.due || t.due.date <= today) && !t.due?.time)
        .sort((a, b) => a.priority - b.priority)
        .slice(0, 25)
        .map((t) => ({
          id: t.id,
          title: t.title,
          durationMin: t.durationMin ?? ws.settings.scheduler.defaultDurationMin,
          priority: t.priority,
          deadline: t.deadline,
        }));
      const busyToday = busyFromEvents(Object.values(sync.snapshot), sync.links, sync.imported)
        .map((b) => ({ s: instantToZoned(b.start, tz), e: instantToZoned(b.end, tz) }))
        .filter((x) => x.s.date === today)
        .map((x) => ({
          start: formatHHMM(x.s.minutes),
          end: formatHHMM(x.e.date === today ? x.e.minutes : 1439),
        }));
      const date = today; // the day asked about, even if midnight passes before Apply
      setPlan({ ...(await ai.planMyDay({ date, tasks, busy: busyToday })), date });
    } catch (e) {
      const code = (e as { code?: string })?.code;
      setError(
        code === 'rate_limited'
          ? 'Claude is busy. Try again in a minute.'
          : "Claude couldn't plan today.",
      );
    } finally {
      setBusy(false);
    }
  };

  const apply = () => {
    if (!plan) return;
    const proposed = plan.blocks.map((b) => ({
      taskId: b.taskId,
      start: zonedToInstant(plan.date, parseHHMM(b.start), tz).toISOString(),
      end: zonedToInstant(plan.date, parseHHMM(b.end), tz).toISOString(),
    }));
    const planned = new Set(proposed.map((b) => b.taskId));
    // Blocks the scheduler won't move (pinned, locked, manual, habits, done history) also count as taken.
    const fixed = Object.values(ws.blocks)
      .filter(
        (b) =>
          !planned.has(b.taskId) &&
          (b.pinned || b.locked || b.source !== 'auto' || b.habitId || b.doneAt),
      )
      .map((b) => ({ start: b.start, end: b.end }));
    const durations = Object.fromEntries(
      Object.values(ws.tasks).map((t) => [
        t.id,
        t.durationMin ?? ws.settings.scheduler.defaultDurationMin,
      ]),
    );
    const safe = validatePlan(proposed, {
      now: storeCtx().now,
      busy: [...busyNow, ...fixed],
      durations,
    });
    if (!safe.length && proposed.length) {
      toast(
        "None of Claude's blocks still fit (they were in the past or overlapped other plans)",
        'info',
      );
      setPlan(null);
      return;
    }
    scheduleMany(safe, `Applied Claude's plan (${safe.length} blocks)`);
    if (safe.length < proposed.length)
      toast(
        `Skipped ${proposed.length - safe.length} blocks that were in the past or overlapped other plans`,
        'info',
      );
    setPlan(null);
  };

  return (
    <>
      <button
        className="btn small"
        onClick={ask}
        disabled={busy || ai.coolingDown}
        aria-label="Plan my day"
        aria-busy={busy}
      >
        <Icon name="sparkles" size={14} />{' '}
        <span className="btn-label">{busy ? 'Planning…' : 'Plan my day'}</span>
      </button>
      {(plan || error) && (
        <div
          className="overlay"
          onMouseDown={(e) => e.target === e.currentTarget && (setPlan(null), setError(null))}
        >
          <div
            ref={dialogRef}
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="plan-h2"
          >
            <h2 id="plan-h2">Proposed plan for today</h2>
            {error && <p role="alert">{error}</p>}
            {plan && (
              <>
                {plan.note && (
                  <p className="muted" style={{ margin: 0 }}>
                    {plan.note}
                  </p>
                )}
                {plan.blocks.length ? (
                  <ul className="task-list">
                    {plan.blocks.map((b) => (
                      <li
                        key={`${b.taskId}-${b.start}`}
                        className="task"
                        style={{ alignItems: 'center' }}
                      >
                        <span className="num muted" style={{ width: 140, flex: 'none' }}>
                          {formatTime12(b.start)}–{formatTime12(b.end)}
                        </span>
                        <span className="task-title">{ws.tasks[b.taskId]?.title}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">Claude didn't propose any blocks.</p>
                )}
                <p className="faint" style={{ margin: 0, fontSize: 12 }}>
                  Applying locks these blocks in place; the scheduler plans around them.
                </p>
              </>
            )}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => (setPlan(null), setError(null))}>
                Close
              </button>
              {plan && plan.blocks.length > 0 && (
                <button className="btn primary" onClick={apply}>
                  Apply plan
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
