/** One task row: checkbox, title, meta chips; tap opens details; swipe right completes, left schedules. */
import { useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { Block, Task } from '../../domain/models';
import { Icon } from '../icons';
import { useApp, useToday } from '../hooks';
import { dueTone, formatDue, formatDuration, formatTime12, repeatText, colorOf } from '../format';
import { instantToZoned, formatHHMM } from '../../domain/time';
import * as A from '../../domain/actions';
import { subtaskProgress, blocksForTask } from '../../domain/views';

const SWIPE_PX = 80;

export function TaskItem({
  task,
  depth = 0,
  hasChildren = false,
  showProject = false,
  focused = false,
}: {
  task: Task;
  depth?: number;
  hasChildren?: boolean;
  showProject?: boolean;
  focused?: boolean;
}) {
  const dispatch = useApp((s) => s.dispatch);
  const openDetail = useApp((s) => s.openDetail);
  const setFocus = useApp((s) => s.setFocus);
  const selected = useApp((s) => s.selection.includes(task.id));
  const ws = useApp((s) => s.history.present);
  const plan = useApp((s) => s.plan);
  const { today, nowMinutes, tz } = useToday();
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);

  const project = ws.projects[task.projectId];
  const progress = hasChildren ? subtaskProgress(ws, task.id) : null;
  const nextBlock: Block | undefined = blocksForTask(ws, task.id).find(
    (b) => Date.parse(b.end) > Date.now(),
  );
  const unfit = plan?.unfit.find((u) => u.taskId === task.id);
  const atRisk = plan?.atRisk.some((a) => a.taskId === task.id);
  const tone = dueTone(task, today, nowMinutes);

  const complete = () =>
    dispatch(task.completed ? `Reopened "${task.title}"` : `Completed "${task.title}"`, (w, ctx) =>
      task.completed ? A.uncompleteTask(w, task.id, ctx) : A.completeTask(w, task.id, ctx),
    );

  const onPointerDown = (e: RPointerEvent) => {
    if (e.pointerType === 'mouse') return;
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  const onPointerMove = (e: RPointerEvent) => {
    if (!start.current || start.current.id !== e.pointerId) return;
    const ddx = e.clientX - start.current.x;
    const ddy = e.clientY - start.current.y;
    if (Math.abs(ddy) > Math.abs(ddx) && Math.abs(dx) < 8) return;
    setDx(Math.max(-120, Math.min(120, ddx)));
  };
  const onPointerUp = () => {
    if (dx >= SWIPE_PX) complete();
    else if (dx <= -SWIPE_PX) {
      dispatch(`Scheduled "${task.title}" for today`, (w, ctx) =>
        A.updateTask(
          w,
          task.id,
          { due: { ...(task.due ?? {}), date: today }, autoSchedule: true },
          ctx,
        ),
      );
    }
    start.current = null;
    setDx(0);
  };

  const blockLabel = nextBlock
    ? (() => {
        const z = instantToZoned(nextBlock.start, tz);
        const day = z.date === today ? '' : `${formatDue({ date: z.date }, today)} `;
        return `${day}${formatTime12(formatHHMM(z.minutes))}`;
      })()
    : null;

  return (
    <li
      className={`task ${focused ? 'focused' : ''} ${selected ? 'selected' : ''} ${task.completed ? 'completed' : ''}`}
      style={{ paddingLeft: 6 + depth * 28, transform: dx ? `translateX(${dx}px)` : undefined }}
      data-task-id={task.id}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {dx > 0 && <div className="swipe-hint complete">Complete</div>}
      {dx < 0 && <div className="swipe-hint schedule">Today</div>}
      {hasChildren && (
        <button
          className="collapse-btn"
          aria-label={task.collapsed ? 'Expand subtasks' : 'Collapse subtasks'}
          aria-expanded={!task.collapsed}
          onClick={() =>
            dispatch(
              task.collapsed ? 'Expanded subtasks' : 'Collapsed subtasks',
              (w, ctx) => A.updateTask(w, task.id, { collapsed: !task.collapsed }, ctx),
              { toast: false },
            )
          }
        >
          <Icon name={task.collapsed ? 'chevronRight' : 'chevronDown'} size={16} />
        </button>
      )}
      <button
        className={`check p${task.priority} ${task.completed ? 'done' : ''}`}
        role="checkbox"
        aria-checked={task.completed}
        aria-label={`${task.completed ? 'Reopen' : 'Complete'} ${task.title}`}
        onClick={complete}
      >
        <Icon name="check" size={13} />
      </button>
      <button
        type="button"
        className="task-body task-body-btn"
        onClick={() => {
          setFocus(task.id);
          openDetail(task.id);
        }}
      >
        <span className="task-title">{task.title || 'Untitled task'}</span>
        <span className="task-meta">
          {task.due && (
            <span className={tone}>
              <Icon name={task.due.recurrence ? 'repeat' : 'today'} size={12} />{' '}
              {formatDue(task.due, today)}
            </span>
          )}
          {task.deadline && (
            <span className={task.deadline < today ? 'overdue' : ''}>
              Deadline {formatDue({ date: task.deadline }, today)}
            </span>
          )}
          {task.durationMin != null && <span>{formatDuration(task.durationMin)}</span>}
          {blockLabel && (
            <span className="block-time" title="Scheduled on your calendar">
              <Icon name="calendar" size={12} /> {blockLabel}
            </span>
          )}
          {unfit && !task.completed && <span className="chip danger">Couldn't fit</span>}
          {atRisk && !task.completed && <span className="chip danger">Deadline at risk</span>}
          {progress && progress.total > 0 && (
            <span>
              {progress.done}/{progress.total}
            </span>
          )}
          {task.comments.length > 0 && (
            <span>
              <Icon name="comment" size={12} /> {task.comments.length}
            </span>
          )}
          {task.labels.map((l) => (
            <span key={l} className="chip">
              @{l}
            </span>
          ))}
          {showProject && project && (
            <span>
              <span
                className="dot"
                style={{
                  display: 'inline-block',
                  width: 8,
                  height: 8,
                  background: colorOf(project.color),
                }}
              />{' '}
              {project.name}
            </span>
          )}
          {repeatText(task.due) && <span className="sr-only">Repeats {repeatText(task.due)}</span>}
        </span>
      </button>
      {!task.autoSchedule && !task.completed && (
        // One tap puts the task back on the calendar (spec §4.3).
        <button
          type="button"
          className="chip warn chip-btn"
          aria-label={`Off calendar: put "${task.title}" back on the calendar`}
          title="Put it back on the calendar"
          onClick={() =>
            dispatch(`Put "${task.title}" back on the calendar`, (w, ctx) =>
              A.updateTask(w, task.id, { autoSchedule: true }, ctx),
            )
          }
        >
          <Icon name="calendar" size={12} /> Off calendar · Schedule
        </button>
      )}
    </li>
  );
}
