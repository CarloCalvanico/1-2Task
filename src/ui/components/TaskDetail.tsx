/** Task detail sheet: edit every field, see calendar blocks, subtasks, comments, AI helpers. */
import { useEffect, useRef, useState } from 'react';
import type { Priority, Task } from '../../domain/models';
import * as A from '../../domain/actions';
import { blocksForTask } from '../../domain/views';
import { parseDatePhrase } from '../../domain/dates/parseDate';
import { formatHHMM, instantToZoned } from '../../domain/time';
import { useApp, useToday } from '../hooks';
import { formatDue, formatDuration, formatTime12, repeatText } from '../format';
import { Icon } from '../icons';
import { Markdown } from './Markdown';

export function TaskDetail() {
  const id = useApp((s) => s.detailId);
  const task = useApp((s) => (s.detailId ? s.history.present.tasks[s.detailId] : undefined));
  const close = useApp((s) => s.openDetail);
  if (!id || !task) return null;
  return <DetailBody key={task.id} task={task} onClose={() => close(null)} />;
}

function DetailBody({ task, onClose }: { task: Task; onClose: () => void }) {
  const ws = useApp((s) => s.history.present);
  const dispatch = useApp((s) => s.dispatch);
  const openDetail = useApp((s) => s.openDetail);
  const plan = useApp((s) => s.plan);
  const ai = useApp((s) => s.ai)();
  const { today, nowMinutes, tz } = useToday();
  const [title, setTitle] = useState(task.title);
  const [notes, setNotes] = useState(task.description);
  const [editingNotes, setEditingNotes] = useState(false);
  const initialDue = task.due ? (task.due.string ?? formatDue(task.due, today)) : '';
  const [dueText, setDueText] = useState(initialDue);
  const [durationDraft, setDurationDraft] = useState<string>(
    task.durationMin != null ? String(task.durationMin) : '',
  );
  useEffect(
    () => setDurationDraft(task.durationMin != null ? String(task.durationMin) : ''),
    [task.durationMin],
  );
  // Follow the stored date (after a save or an undo) so blur never re-saves stale text.
  const dueKey = JSON.stringify(task.due ?? null);
  // `today` too: the text is relative ("Tomorrow"), so it must follow midnight.
  useEffect(() => setDueText(initialDue), [dueKey, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    // Move focus to the panel (not a text field: no keyboard pop-up on phones, one Escape closes);
    // give it back to the task row when it closes.
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    return () => {
      const row = document.querySelector<HTMLElement>(
        `[data-task-id="${CSS.escape(task.id)}"] .task-body`,
      );
      (row ?? previous)?.focus?.();
    };
  }, [task.id]);
  const [dueError, setDueError] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [subtask, setSubtask] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);

  useEffect(() => setTitle(task.title), [task.title]);
  useEffect(() => setNotes(task.description), [task.description]);

  const update = (label: string, patch: Partial<Task>) =>
    dispatch(label, (w, ctx) => A.updateTask(w, task.id, patch, ctx));
  const sections = Object.values(ws.sections).filter((s) => s.projectId === task.projectId);
  const subtasks = Object.values(ws.tasks)
    .filter((t) => t.parentId === task.id)
    .sort((a, b) => a.order - b.order);
  const blocks = blocksForTask(ws, task.id);
  const unfit = plan?.unfit.find((u) => u.taskId === task.id);
  const atRisk = plan?.atRisk.find((a) => a.taskId === task.id);
  const late = plan?.late.find((l) => l.taskId === task.id);

  const saveDue = () => {
    const t = dueText.trim();
    if (t === initialDue.trim()) {
      setDueError(null);
      return; // unchanged: don't re-parse the display text (it is relative to today)
    }
    if (!t) {
      if (task.due) update(`Removed the date from "${task.title}"`, { due: null });
      setDueError(null);
      return;
    }
    const m = parseDatePhrase(t, { today, nowMinutes });
    if (!m || (!m.date && !m.noDate)) {
      setDueError('Try “tomorrow 5pm”, “every mon” or “jan 3”.');
      return;
    }
    setDueError(null);
    if (m.noDate) return update(`Removed the date from "${task.title}"`, { due: null });
    const due = {
      date: m.date!,
      ...(m.time ? { time: m.time } : {}),
      ...(m.recurrence ? { recurrence: m.recurrence, string: m.text } : {}),
    };
    update(`Set "${task.title}" to ${formatDue(due, today)}`, { due, autoSchedule: true });
  };

  const runAi = async (kind: 'estimate' | 'breakdown') => {
    setAiBusy(kind);
    setAiNote(null);
    try {
      if (kind === 'estimate') {
        const minutes = await ai.estimateDuration(task);
        update(`Estimated "${task.title}" at ${formatDuration(minutes)}`, { durationMin: minutes });
      } else {
        const subs = await ai.breakIntoSubtasks(task);
        dispatch(`Added ${subs.length} subtasks to "${task.title}"`, (w, ctx) =>
          subs.reduce((acc, s) => A.addTask(acc, { title: s, parentId: task.id }, ctx).ws, w),
        );
      }
    } catch (e) {
      const code = (e as { code?: string })?.code;
      setAiNote(
        code === 'rate_limited'
          ? 'Claude is busy. Try again in a minute.'
          : "Claude couldn't help with this one.",
      );
    } finally {
      setAiBusy(null);
    }
  };

  return (
    <aside className="detail" aria-label="Task details" ref={panelRef} tabIndex={-1}>
      <div className="detail-head">
        <button
          className={`check p${task.priority} ${task.completed ? 'done' : ''}`}
          role="checkbox"
          aria-checked={task.completed}
          aria-label={task.completed ? 'Reopen task' : 'Complete task'}
          onClick={() =>
            dispatch(
              task.completed ? `Reopened "${task.title}"` : `Completed "${task.title}"`,
              (w, ctx) =>
                task.completed
                  ? A.uncompleteTask(w, task.id, ctx)
                  : A.completeTask(w, task.id, ctx),
            )
          }
        >
          <Icon name="check" size={13} />
        </button>
        <label className="sr-only" htmlFor="detail-title">
          Task name
        </label>
        <textarea
          id="detail-title"
          className="title-input"
          rows={1}
          value={title}
          onChange={(e) => setTitle(e.target.value.replace(/\n/g, ' '))}
          onBlur={() =>
            title.trim() &&
            title !== task.title &&
            update(`Renamed to "${title.trim()}"`, { title: title.trim() })
          }
          onKeyDown={(e) =>
            e.key === 'Enter' && (e.preventDefault(), (e.target as HTMLTextAreaElement).blur())
          }
        />
        <button className="icon-btn" aria-label="Close details" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>

      {(unfit || atRisk || late || !task.autoSchedule) && !task.completed && (
        <div className="stack" style={{ gap: 6 }}>
          {!task.autoSchedule && (
            <div className="row">
              <span className="chip warn">Off the calendar</span>
              <span className="muted" style={{ fontSize: 12 }}>
                You removed its block in your calendar.
              </span>
              <button
                className="btn small"
                onClick={() =>
                  update(`Put "${task.title}" back on the calendar`, { autoSchedule: true })
                }
              >
                Schedule again
              </button>
            </div>
          )}
          {unfit && (
            <div className="chip danger" style={{ whiteSpace: 'normal' }}>
              Couldn't fit: {unfit.detail}
            </div>
          )}
          {atRisk && (
            <div className="chip danger" style={{ whiteSpace: 'normal' }}>
              Deadline at risk: not enough free time before{' '}
              {formatDue({ date: atRisk.deadline }, today)}
            </div>
          )}
          {late && (
            <div className="chip warn" style={{ whiteSpace: 'normal' }}>
              No room on {formatDue({ date: late.dueDate }, today)}; planned for{' '}
              {formatDue({ date: late.placedDate }, today)}
            </div>
          )}
        </div>
      )}

      <dl className="props">
        <dt>
          <label htmlFor="detail-due">Date</label>
        </dt>
        <dd>
          <input
            id="detail-due"
            className="input"
            value={dueText}
            placeholder="Add a date (tomorrow 5pm, every mon)"
            onChange={(e) => setDueText(e.target.value)}
            onBlur={saveDue}
            onKeyDown={(e) => e.key === 'Enter' && saveDue()}
            aria-invalid={!!dueError}
            aria-describedby={dueError ? 'due-error' : undefined}
          />
          {dueError && (
            <div id="due-error" className="faint" style={{ fontSize: 12 }}>
              {dueError}
            </div>
          )}
          {repeatText(task.due) && (
            <div className="faint" style={{ fontSize: 12 }}>
              Repeats {repeatText(task.due)}
            </div>
          )}
        </dd>
        <dt>
          <label htmlFor="detail-deadline">Deadline</label>
        </dt>
        <dd>
          <input
            id="detail-deadline"
            type="date"
            className="input"
            value={task.deadline ?? ''}
            onChange={(e) =>
              update(
                e.target.value ? `Set a deadline for "${task.title}"` : `Removed the deadline`,
                { deadline: e.target.value || null },
              )
            }
          />
        </dd>
        <dt>
          <label htmlFor="detail-duration">Duration</label>
        </dt>
        <dd className="row">
          <input
            id="detail-duration"
            type="number"
            min={5}
            max={1440}
            step={5}
            className="input"
            style={{ width: 110 }}
            value={durationDraft}
            placeholder={`${ws.settings.scheduler.defaultDurationMin}`}
            onChange={(e) => setDurationDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            onBlur={() => {
              const v = durationDraft.trim()
                ? Math.max(5, Math.min(1440, Math.round(Number(durationDraft))))
                : null;
              if (v !== null && !Number.isFinite(v))
                return setDurationDraft(task.durationMin != null ? String(task.durationMin) : '');
              if (v !== task.durationMin)
                update(`Set the duration of "${task.title}"`, { durationMin: v });
              setDurationDraft(v != null ? String(v) : '');
            }}
          />
          <span className="muted">min</span>
          {ai.available && (
            <button
              className="btn small"
              onClick={() => runAi('estimate')}
              disabled={!!aiBusy || ai.coolingDown}
            >
              <Icon name="sparkles" size={14} />{' '}
              {aiBusy === 'estimate' ? 'Estimating…' : 'Estimate'}
            </button>
          )}
        </dd>
        <dt>
          <label htmlFor="detail-priority">Priority</label>
        </dt>
        <dd>
          <select
            id="detail-priority"
            className="select"
            value={task.priority}
            onChange={(e) =>
              update(`Set "${task.title}" to P${e.target.value}`, {
                priority: Number(e.target.value) as Priority,
              })
            }
          >
            <option value={1}>P1 · Urgent</option>
            <option value={2}>P2 · High</option>
            <option value={3}>P3 · Medium</option>
            <option value={4}>P4 · Normal</option>
          </select>
        </dd>
        <dt>
          <label htmlFor="detail-project">Project</label>
        </dt>
        <dd>
          <select
            id="detail-project"
            className="select"
            value={task.projectId}
            onChange={(e) =>
              dispatch(`Moved "${task.title}"`, (w, ctx) =>
                A.moveTask(w, task.id, { projectId: e.target.value, sectionId: null }, ctx),
              )
            }
          >
            {Object.values(ws.projects)
              .filter((p) => !p.archived || p.id === task.projectId)
              .sort((a, b) => Number(b.isInbox) - Number(a.isInbox) || a.order - b.order)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </dd>
        {sections.length > 0 && (
          <>
            <dt>
              <label htmlFor="detail-section">Section</label>
            </dt>
            <dd>
              <select
                id="detail-section"
                className="select"
                value={task.sectionId ?? ''}
                onChange={(e) =>
                  dispatch(`Moved "${task.title}"`, (w, ctx) =>
                    A.moveTask(w, task.id, { sectionId: e.target.value || null }, ctx),
                  )
                }
              >
                <option value="">No section</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </dd>
          </>
        )}
        <dt>
          <label htmlFor="detail-labels">Labels</label>
        </dt>
        <dd>
          <input
            id="detail-labels"
            key={task.labels.join(',')}
            className="input"
            defaultValue={task.labels.join(', ')}
            placeholder="errands, deep"
            onBlur={(e) => {
              const labels = [
                ...new Set(
                  e.target.value
                    .split(',')
                    .map((l) => l.trim().replace(/^[@%]/, ''))
                    .filter(Boolean),
                ),
              ];
              if (labels.join(',') !== task.labels.join(',')) {
                dispatch(`Updated the labels of "${task.title}"`, (w, ctx) => {
                  let next = w;
                  for (const name of labels)
                    if (
                      !Object.values(next.labels).some(
                        (l) => l.name.toLowerCase() === name.toLowerCase(),
                      )
                    )
                      next = A.addLabel(next, { name }, ctx).ws;
                  return A.updateTask(next, task.id, { labels }, ctx);
                });
              }
            }}
          />
        </dd>
        <dt>Reminders</dt>
        <dd className="row">
          {task.reminders.map((r) => (
            <span key={r.id} className="chip">
              {formatDuration(r.minutesBefore)} before
              <button
                className="btn ghost small"
                aria-label={`Remove the ${formatDuration(r.minutesBefore)} reminder`}
                onClick={() =>
                  update('Removed a reminder', {
                    reminders: task.reminders.filter((x) => x.id !== r.id),
                  })
                }
              >
                ✕
              </button>
            </span>
          ))}
          <select
            className="select"
            aria-label="Add a reminder"
            style={{ width: 'auto' }}
            value=""
            onChange={(e) =>
              e.target.value &&
              update('Added a reminder', {
                reminders: [
                  ...task.reminders,
                  {
                    id: `${task.id}-r${Date.now().toString(36)}`,
                    minutesBefore: Number(e.target.value),
                  },
                ],
              })
            }
          >
            <option value="">Add…</option>
            <option value="0">At the time</option>
            <option value="10">10 min before</option>
            <option value="30">30 min before</option>
            <option value="60">1 hour before</option>
            <option value="1440">1 day before</option>
          </select>
        </dd>
        <dt>Calendar</dt>
        <dd className="stack" style={{ gap: 4 }}>
          <label className="row" style={{ gap: 6 }}>
            <input
              type="checkbox"
              checked={task.autoSchedule}
              onChange={(e) =>
                dispatch(
                  e.target.checked
                    ? `Auto-scheduling "${task.title}"`
                    : `Took "${task.title}" off the calendar`,
                  (w, ctx) =>
                    e.target.checked
                      ? A.setAutoSchedule(w, task.id, true, ctx)
                      : A.unscheduleTask(w, task.id, ctx),
                )
              }
            />
            Find time on my calendar
          </label>
          {blocks.map((b) => {
            const s = instantToZoned(b.start, tz);
            const e = instantToZoned(b.end, tz);
            return (
              <span key={b.id} className="row" style={{ gap: 6, fontSize: 13 }}>
                <span className="num">
                  {formatDue({ date: s.date }, today)} {formatTime12(formatHHMM(s.minutes))}–
                  {formatTime12(formatHHMM(e.minutes))}
                </span>
                {b.locked && <Icon name="lock" size={13} aria-label="Locked" />}
                {b.pinned && <span className="chip">fixed time</span>}
                {b.source === 'external' && <span className="chip">from your calendar</span>}
                {b.busy === false && <span className="chip">free</span>}
                {(b.missedCount ?? 0) > 0 && (
                  <span className="chip warn">missed {b.missedCount}×</span>
                )}
              </span>
            );
          })}
        </dd>
      </dl>

      <section className="stack" style={{ gap: 6 }} aria-labelledby="notes-h">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h3 id="notes-h" className="label-text" style={{ margin: 0 }}>
            Notes
          </h3>
          <button className="btn ghost small" onClick={() => setEditingNotes((v) => !v)}>
            {editingNotes ? 'Preview' : 'Edit'}
          </button>
        </div>
        {editingNotes || !notes ? (
          <textarea
            id="detail-notes"
            aria-labelledby="notes-h"
            className="textarea"
            value={notes}
            placeholder="Notes (supports **bold**, _italic_, lists, links)"
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() =>
              notes !== task.description &&
              update(`Updated the notes of "${task.title}"`, { description: notes })
            }
          />
        ) : (
          <div onDoubleClick={() => setEditingNotes(true)}>
            <Markdown text={notes} />
          </div>
        )}
      </section>

      <section className="stack" style={{ gap: 6 }} aria-labelledby="subtasks-h">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h3 id="subtasks-h" className="label-text" style={{ margin: 0 }}>
            Subtasks
          </h3>
          {ai.available && (
            <button
              className="btn small"
              onClick={() => runAi('breakdown')}
              disabled={!!aiBusy || ai.coolingDown}
            >
              <Icon name="sparkles" size={14} />{' '}
              {aiBusy === 'breakdown' ? 'Thinking…' : 'Break into subtasks'}
            </button>
          )}
        </div>
        {aiNote && (
          <div className="muted" role="alert">
            {aiNote}
          </div>
        )}
        <ul className="task-list">
          {subtasks.map((s) => (
            <li key={s.id} className={`task ${s.completed ? 'completed' : ''}`}>
              <button
                className={`check p${s.priority} ${s.completed ? 'done' : ''}`}
                role="checkbox"
                aria-checked={s.completed}
                aria-label={`${s.completed ? 'Reopen' : 'Complete'} ${s.title}`}
                onClick={() =>
                  dispatch(
                    s.completed ? `Reopened "${s.title}"` : `Completed "${s.title}"`,
                    (w, ctx) =>
                      s.completed ? A.uncompleteTask(w, s.id, ctx) : A.completeTask(w, s.id, ctx),
                  )
                }
              >
                <Icon name="check" size={13} />
              </button>
              <button
                className="task-body"
                style={{ border: 0, background: 'none', textAlign: 'left', padding: 0 }}
                onClick={() => openDetail(s.id)}
              >
                <span className="task-title">{s.title}</span>
              </button>
            </li>
          ))}
        </ul>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!subtask.trim()) return;
            dispatch(
              `Added subtask "${subtask.trim()}"`,
              (w, ctx) => A.addTask(w, { title: subtask.trim(), parentId: task.id }, ctx).ws,
            );
            setSubtask('');
          }}
        >
          <label className="sr-only" htmlFor="detail-subtask">
            New subtask
          </label>
          <input
            id="detail-subtask"
            className="input"
            style={{ flex: 1 }}
            value={subtask}
            placeholder="Add a subtask"
            onChange={(e) => setSubtask(e.target.value)}
          />
          <button className="btn" type="submit">
            Add
          </button>
        </form>
      </section>

      <section className="stack" style={{ gap: 6 }} aria-labelledby="comments-h">
        <h3 id="comments-h" className="label-text" style={{ margin: 0 }}>
          Comments
        </h3>
        {task.comments.map((c) => (
          <div key={c.id} className="comment">
            <span className="faint" style={{ fontSize: 11 }}>
              {new Date(c.createdAt).toLocaleString()}
            </span>
            <Markdown text={c.text} />
            <button
              className="btn ghost small"
              style={{ justifySelf: 'start' }}
              onClick={() =>
                dispatch('Deleted a comment', (w, ctx) => A.deleteComment(w, task.id, c.id, ctx))
              }
            >
              Delete
            </button>
          </div>
        ))}
        <form
          className="stack"
          style={{ gap: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!comment.trim()) return;
            dispatch('Added a comment', (w, ctx) => A.addComment(w, task.id, comment.trim(), ctx));
            setComment('');
          }}
        >
          <label className="sr-only" htmlFor="detail-comment">
            Comment
          </label>
          <textarea
            id="detail-comment"
            className="textarea"
            style={{ minHeight: 60 }}
            value={comment}
            placeholder="Write a comment"
            onChange={(e) => setComment(e.target.value)}
          />
          <button className="btn" type="submit" style={{ justifySelf: 'start' }}>
            Comment
          </button>
        </form>
      </section>

      <div className="row" style={{ marginTop: 'auto' }}>
        {confirmDelete ? (
          <>
            <span className="muted">
              Delete this task{subtasks.length ? ` and ${subtasks.length} subtasks` : ''}?
            </span>
            <button
              className="btn danger"
              onClick={() => {
                dispatch(`Deleted "${task.title}"`, (w) => A.deleteTask(w, task.id));
                onClose();
              }}
            >
              Delete
            </button>
            <button className="btn" onClick={() => setConfirmDelete(false)}>
              Keep
            </button>
          </>
        ) : (
          <button className="btn ghost danger" onClick={() => setConfirmDelete(true)}>
            <Icon name="trash" size={16} /> Delete task
          </button>
        )}
      </div>
    </aside>
  );
}
