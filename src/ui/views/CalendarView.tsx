/**
 * Calendar day/week view (spec §2.1): task blocks and busy time on a 06:00–23:00 grid in the
 * settings time zone. Drag a task block to move it (across days in week mode) or its bottom edge
 * to resize; drag an unscheduled task from the side panel onto a slot. Keyboard: arrow keys move a
 * focused block; "Find a time" lets the scheduler place a task.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as RKeyboardEvent,
  type PointerEvent as RPointerEvent,
} from 'react';
import type { Block, ID, ISODate, Task } from '../../domain/models';
import * as A from '../../domain/actions';
import { unscheduledTasks } from '../../domain/views';
import { addDays, instantToZoned, zonedToInstant } from '../../domain/time';
import type { AppStore } from '../store/appStore';
import { useApp, useAppStore, useMediaQuery, useToday } from '../hooks';
import { formatDate, formatDuration } from '../format';
import { Icon } from '../icons';
import * as L from '../calendarLayout';
import './CalendarView.css';

const PHONE_QUERY = '(max-width: 760px)';
const DRAG_THRESHOLD_PX = 4;
const UNSCHEDULED_MAX = 50;
const AUTOSCROLL_EDGE_PX = 40;
const AUTOSCROLL_STEP_PX = 16;
const MIN_ITEM_PX = 14;
const HOURS = Array.from({ length: (L.DAY_END_MIN - L.DAY_START_MIN) / 60 }, (_, i) => 6 + i);

/** Stores whose calendar mode was already defaulted (phone → day) or picked by the user. */
const modeSettled = new WeakSet<AppStore>();

interface BusyItem {
  kind: 'busy';
  key: string;
  start: number;
  end: number;
  full: L.WallRange;
}

interface BlockItem {
  kind: 'block';
  key: string;
  start: number;
  end: number;
  block: Block;
  task: Task | undefined;
  title: string;
  range: L.WallRange;
  blocker: string | null;
}

type Item = BusyItem | BlockItem;

interface Preview {
  date: ISODate;
  start: number;
  end: number;
}

interface DragBase {
  pointerId: number;
  x0: number;
  y0: number;
  moved: boolean;
  preview: Preview | null;
}

type Drag =
  | (DragBase & { kind: 'move' | 'resize'; item: BlockItem; grab: number })
  | (DragBase & { kind: 'new'; task: Task; duration: number });

function capture(el: Element, pointerId: number) {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    /* unsupported, or the pointer is already gone */
  }
}

function itemStyle(start: number, end: number, lane: L.Lane): CSSProperties {
  return {
    top: L.topPx(start),
    height: Math.max(L.minutesToPx(end - start), MIN_ITEM_PX),
    left: `calc(${(lane.lane / lane.lanes) * 100}% + 2px)`,
    width: `calc(${100 / lane.lanes}% - 4px)`,
    right: 'auto',
  };
}

export function CalendarView() {
  const store = useAppStore();
  const ws = useApp((s) => s.history.present);
  const busy = useApp((s) => s.busy);
  const plan = useApp((s) => s.plan);
  const mode = useApp((s) => s.calendarMode);
  const date = useApp((s) => s.calendarDate);
  const setCalendar = useApp((s) => s.setCalendar);
  const moveBlockByUser = useApp((s) => s.moveBlockByUser);
  const scheduleTaskAt = useApp((s) => s.scheduleTaskAt);
  const openDetail = useApp((s) => s.openDetail);
  const dispatch = useApp((s) => s.dispatch);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const { today, nowMinutes, now, tz } = useToday();

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const colRefs = useRef<(HTMLDivElement | null)[]>([]);
  const dragRef = useRef<Drag | null>(null);
  const suppressClick = useRef<string | null>(null);
  const pendingFocus = useRef<ID | null>(null);
  const initialScroll = useRef<number | null>(null);
  const [ghost, setGhost] = useState<(Preview & { title: string }) | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');

  // Default: week on wide screens, day on phones; the user's own pick wins afterwards.
  useLayoutEffect(() => {
    if (modeSettled.has(store)) return;
    modeSettled.add(store);
    const s = store.getState();
    if (isPhone && s.calendarMode === 'week') s.setCalendar('day', s.calendarDate);
  }, [store, isPhone]);

  const anchor = date ?? today;
  const days = useMemo(() => L.visibleDays(mode, anchor), [mode, anchor]);

  const columns = useMemo(() => {
    const first = days[0]!;
    const rangeStart = zonedToInstant(first, 0, tz).getTime();
    const rangeEnd = zonedToInstant(addDays(days[days.length - 1]!, 1), 0, tz).getTime();
    const inRange = (s: string, e: string) =>
      Date.parse(s) < rangeEnd && Date.parse(e) > rangeStart;
    const busyHere = busy.map((b, i) => ({ b, i })).filter(({ b }) => inRange(b.start, b.end));
    const blocksHere = Object.values(ws.blocks).filter((b) => inRange(b.start, b.end));
    return days.map((day) => {
      const items: Item[] = [];
      for (const { b, i } of busyHere) {
        const seg = L.daySegment(b.start, b.end, day, tz);
        if (seg)
          items.push({
            kind: 'busy',
            key: `busy:${i}:${b.id ?? ''}`,
            ...seg,
            full: L.wallRange(b.start, b.end, tz),
          });
      }
      for (const b of blocksHere) {
        const seg = L.daySegment(b.start, b.end, day, tz);
        if (!seg) continue;
        const task = b.habitId ? undefined : ws.tasks[b.taskId];
        const title = b.habitId
          ? (ws.habits[b.habitId]?.title ?? 'Habit')
          : (task?.title ?? 'Block');
        items.push({
          kind: 'block',
          key: `blk:${b.id}`,
          ...seg,
          block: b,
          task,
          title,
          range: L.wallRange(b.start, b.end, tz),
          blocker: L.blockMoveBlocker(b, task),
        });
      }
      const lanes = L.layoutLanes(
        items.map((it) => ({ id: it.key, start: it.start, end: it.end })),
      );
      return { day, items, lanes };
    });
  }, [days, busy, ws.blocks, ws.tasks, ws.habits, tz]);

  const nowIso = now.toISOString();
  const unscheduled = useMemo(() => unscheduledTasks(ws, nowIso), [ws, nowIso]);
  const unfit = (plan?.unfit ?? []).filter(
    (u) => ws.tasks[u.taskId] && !ws.tasks[u.taskId]!.completed,
  );
  const atRisk = (plan?.atRisk ?? []).filter(
    (a) => ws.tasks[a.taskId] && !ws.tasks[a.taskId]!.completed,
  );
  const defaultDuration = ws.settings.scheduler.defaultDurationMin;
  const isEmpty = columns.every((c) => c.items.length === 0);
  const nowVisible = nowMinutes >= L.DAY_START_MIN && nowMinutes <= L.DAY_END_MIN;

  // Open on the morning (or an hour before now when today is visible).
  if (initialScroll.current === null) {
    initialScroll.current = Math.max(
      0,
      L.topPx(days.includes(today) && nowVisible ? nowMinutes - 60 : 8 * 60),
    );
  }
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = initialScroll.current ?? 0;
  }, []);

  // Keep keyboard focus on a block after it moved (it may have changed column).
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    pendingFocus.current = null;
    const el = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>('[data-block-id]') ?? [],
    ).find((x) => x.dataset.blockId === id);
    if (el && document.activeElement !== el) el.focus();
  });

  const announce = (text: string) => setAnnouncement(text);

  const go = (dir: -1 | 1) => setCalendar(mode, L.shiftAnchor(mode, anchor, dir));
  const pickMode = (m: L.CalendarMode, day: ISODate | null = date) => {
    modeSettled.add(store);
    setCalendar(m, day);
  };

  // ---- pointer drag ------------------------------------------------------------------------------

  /** Column and wall-clock minute under the pointer. `lockCol` fixes the column (resize, day mode). */
  const pointerSlot = (
    p: { clientX: number; clientY: number },
    opts: { lockCol?: number; strict?: boolean } = {},
  ): { col: number; min: number } | null => {
    const rects = days.map((_, i) => colRefs.current[i]?.getBoundingClientRect() ?? null);
    const col =
      opts.lockCol ??
      L.columnIndexAt(
        p.clientX,
        rects.map((r) => (r ? { left: r.left, right: r.right } : { left: 0, right: 0 })),
      );
    const rect = col >= 0 ? rects[col] : null;
    if (!rect) return null;
    if (opts.strict) {
      const view = scrollRef.current?.getBoundingClientRect();
      const top = Math.max(rect.top, view?.top ?? rect.top);
      const bottom = Math.min(rect.bottom, view?.bottom ?? rect.bottom);
      if (p.clientY < top || p.clientY > bottom) return null;
    }
    return { col, min: L.wallMinuteAt(p.clientY - rect.top) };
  };

  /** Scrolls the grid while the pointer is inside it, near its top or bottom edge. */
  const autoScroll = (clientX: number, clientY: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.height <= 0 || clientX < r.left || clientX > r.right) return;
    if (clientY < r.top || clientY > r.bottom) return;
    if (clientY < r.top + AUTOSCROLL_EDGE_PX) el.scrollTop -= AUTOSCROLL_STEP_PX;
    else if (clientY > r.bottom - AUTOSCROLL_EDGE_PX) el.scrollTop += AUTOSCROLL_STEP_PX;
  };

  const endDrag = () => {
    dragRef.current = null;
    setGhost(null);
    setDragKey(null);
  };

  const onBlockPointerDown = (e: RPointerEvent<HTMLElement>, item: BlockItem, col: number) => {
    suppressClick.current = null;
    if (e.button !== 0 || item.blocker || days[col] !== item.range.date) return;
    const slot = pointerSlot(e, { lockCol: col });
    if (!slot) return;
    const resize = !!(e.target as Element).closest('.resize');
    dragRef.current = {
      kind: resize ? 'resize' : 'move',
      pointerId: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      moved: false,
      preview: null,
      item,
      grab: slot.min - item.range.start,
    };
    capture(e.currentTarget, e.pointerId);
  };

  const onTaskPointerDown = (e: RPointerEvent<HTMLElement>, task: Task) => {
    const target = e.target as Element;
    if (e.button !== 0 || target.closest('button')) return;
    // On touch screens only the grip drags, so the list still scrolls.
    if (e.pointerType === 'touch' && !target.closest('.cal-grip')) return;
    dragRef.current = {
      kind: 'new',
      pointerId: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      moved: false,
      preview: null,
      task,
      duration: task.durationMin ?? defaultDuration,
    };
    capture(e.currentTarget, e.pointerId);
  };

  const onDragMove = (e: RPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < DRAG_THRESHOLD_PX) return;
      d.moved = true;
      setDragKey(d.kind === 'new' ? `task:${d.task.id}` : d.item.key);
    }
    autoScroll(e.clientX, e.clientY);
    let preview = d.preview;
    if (d.kind === 'new') {
      const slot = pointerSlot(e, { strict: true });
      preview = slot ? { date: days[slot.col]!, ...L.placeRange(slot.min, d.duration) } : null;
    } else if (d.kind === 'resize') {
      const slot = pointerSlot(e, { lockCol: days.indexOf(d.item.range.date) });
      if (slot)
        preview = { date: d.item.range.date, ...L.resizeRange(d.item.range.start, slot.min) };
    } else {
      const slot = pointerSlot(e, mode === 'week' ? {} : { lockCol: 0 });
      const duration = d.item.range.end - d.item.range.start;
      if (slot) preview = { date: days[slot.col]!, ...L.moveRange(slot.min, d.grab, duration) };
    }
    d.preview = preview;
    setGhost(
      preview ? { ...preview, title: d.kind === 'new' ? d.task.title : d.item.title } : null,
    );
  };

  const onDragEnd = (e: RPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    endDrag();
    if (!d.moved) return; // a plain click
    if (d.kind !== 'new') suppressClick.current = d.item.key;
    const p = d.preview;
    if (!p) return;
    const iso = L.rangeToIso(p, tz);
    if (d.kind === 'new') {
      scheduleTaskAt(d.task.id, iso.start, iso.end);
      announce(`Scheduled "${d.task.title}" for ${L.describeRange(p)}.`);
      return;
    }
    const b = d.item.block;
    if (Date.parse(iso.start) === Date.parse(b.start) && Date.parse(iso.end) === Date.parse(b.end))
      return;
    moveBlockByUser(b.id, iso.start, iso.end);
    announce(
      `${d.kind === 'resize' ? 'Resized' : 'Moved'} "${d.item.title}" to ${L.describeRange(p)}.`,
    );
  };

  const onDragCancel = (e: RPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (d && d.pointerId === e.pointerId) endDrag();
  };

  const dragHandlers = {
    onPointerMove: onDragMove,
    onPointerUp: onDragEnd,
    onPointerCancel: onDragCancel,
    onLostPointerCapture: onDragCancel,
  };

  // ---- clicks and keys -----------------------------------------------------------------------------

  const onBlockClick = (item: BlockItem) => {
    if (suppressClick.current === item.key) {
      suppressClick.current = null;
      return;
    }
    if (item.task) openDetail(item.task.id);
  };

  const onBlockKeyDown = (e: RKeyboardEvent<HTMLElement>, item: BlockItem) => {
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && mode !== 'week') return;
    e.preventDefault();
    if (item.blocker) return announce(item.blocker);
    const next = L.nudgeRange(item.range, e.key, mode);
    if (!next) return announce(`"${item.title}" can't move further that way.`);
    const iso = L.rangeToIso(next, tz);
    pendingFocus.current = item.block.id;
    moveBlockByUser(item.block.id, iso.start, iso.end);
    if (!days.includes(next.date)) setCalendar(mode, next.date);
    announce(`Moved "${item.title}" to ${L.describeRange(next)}.`);
  };

  const findTime = (t: Task) => {
    const durationMin = t.durationMin ?? defaultDuration;
    dispatch(`Auto-scheduled "${t.title}"`, (w, ctx) =>
      A.updateTask(w, t.id, { autoSchedule: true, durationMin }, ctx),
    );
    const s = store.getState();
    const nowMs = Date.now();
    const next = Object.values(s.history.present.blocks)
      .filter((b) => b.taskId === t.id && Date.parse(b.end) > nowMs)
      .sort((a, b) => a.start.localeCompare(b.start))[0];
    if (next) {
      announce(
        `Scheduled "${t.title}" for ${L.describeRange(L.wallRange(next.start, next.end, tz))}.`,
      );
      return;
    }
    const u = s.plan?.unfit.find((x) => x.taskId === t.id);
    if (u) announce(`Couldn't fit "${t.title}": ${u.detail}`);
    else if (s.staged) announce(`"${t.title}" is in the schedule preview.`);
    else announce(`Asked the scheduler to find a time for "${t.title}".`);
  };

  // ---- render --------------------------------------------------------------------------------------

  const unit = mode === 'week' ? 'week' : 'day';

  const renderBlock = (it: BlockItem, lane: L.Lane, col: number, day: ISODate) => {
    const b = it.block;
    const done = !!it.task?.completed;
    const free = b.busy === false;
    const short = it.end - it.start <= 30;
    const time = `${L.timeText(it.range.start)}–${L.timeText(it.range.end)}`;
    const cls = [
      'cal-ev block',
      free && 'free',
      b.pinned && 'pinned',
      b.locked && 'locked',
      done && 'done',
      b.habitId && 'habit',
      it.blocker ? 'static' : 'movable',
      short && 'short',
      dragKey === it.key && 'dragging',
    ]
      .filter(Boolean)
      .join(' ');
    const body = (
      <>
        <span className="cal-ev-time">{time}</span>
        <span className="cal-ev-title">
          {b.locked && <Icon name="lock" size={11} className="cal-ev-icon" />}
          <span className="cal-ev-name">{it.title}</span>
        </span>
        {free && <span className="cal-ev-tag">FREE</span>}
      </>
    );
    const style = itemStyle(it.start, it.end, lane);
    if (b.habitId) {
      return (
        <div key={it.key} className={cls} style={style}>
          {body}
        </div>
      );
    }
    const label = [
      it.title,
      time,
      L.dayNames(day).long,
      b.locked && 'locked',
      b.pinned && 'pinned',
      free && 'shown as free',
      done && 'completed',
      b.source === 'external' && 'calendar event',
    ]
      .filter(Boolean)
      .join(', ');
    return (
      <button
        key={it.key}
        type="button"
        className={cls}
        style={style}
        data-block-id={b.id}
        aria-label={label}
        aria-describedby={it.blocker ? undefined : 'cal-kbd-help'}
        onClick={() => onBlockClick(it)}
        onKeyDown={(e) => onBlockKeyDown(e, it)}
        onPointerDown={(e) => onBlockPointerDown(e, it, col)}
        {...dragHandlers}
      >
        {body}
        {!it.blocker && <span className="resize" aria-hidden="true" />}
      </button>
    );
  };

  return (
    <div className="cal-view" ref={rootRef}>
      <div className="cal-wrap">
        <div className="cal-main">
          <div className="cal-toolbar">
            <div className="cal-nav">
              <button className="icon-btn" aria-label={`Previous ${unit}`} onClick={() => go(-1)}>
                <Icon name="chevronLeft" />
              </button>
              <button className="btn" onClick={() => setCalendar(mode, null)}>
                Today
              </button>
              <button className="icon-btn" aria-label={`Next ${unit}`} onClick={() => go(1)}>
                <Icon name="chevronRight" />
              </button>
            </div>
            <h2 className="cal-range" aria-live="polite">
              {L.rangeLabel(days)}
            </h2>
            <div className="cal-modes" role="group" aria-label="Calendar range">
              {(['day', 'week'] as const).map((m) => (
                <button
                  key={m}
                  className={`btn small${mode === m ? ' primary' : ''}`}
                  aria-pressed={mode === m}
                  onClick={() => pickMode(m)}
                >
                  {m === 'day' ? 'Day' : 'Week'}
                </button>
              ))}
            </div>
          </div>
          {isEmpty && (
            <p className="cal-empty muted">
              Nothing scheduled this {unit}. Blocks appear once tasks have dates or durations.
            </p>
          )}
          <p id="cal-kbd-help" className="sr-only">
            Arrow Up or Down moves the block by 15 minutes
            {mode === 'week' ? ', Left or Right by a day' : ''}. Enter opens the task.
          </p>
          <div className="cal-scroll" ref={scrollRef}>
            <div className={`cal ${mode}`} style={{ '--days': days.length } as CSSProperties}>
              <div className="cal-head cal-corner">
                <span className="sr-only">Time</span>
              </div>
              {days.map((day) => {
                const n = L.dayNames(day);
                const isToday = day === today;
                const text = (
                  <>
                    <span className="cal-head-wd">{n.short}</span>{' '}
                    <span className="cal-head-day num">{n.day}</span>
                  </>
                );
                return (
                  <div
                    key={day}
                    className={`cal-head${isToday ? ' today' : ''}`}
                    aria-current={isToday ? 'date' : undefined}
                  >
                    {mode === 'week' ? (
                      <button
                        type="button"
                        className="cal-head-btn"
                        aria-label={`Show ${n.long}`}
                        onClick={() => pickMode('day', day)}
                      >
                        {text}
                      </button>
                    ) : (
                      text
                    )}
                  </div>
                );
              })}
              <div className="cal-hours" style={{ height: L.GRID_HEIGHT_PX }} aria-hidden="true">
                {HOURS.map((h) => (
                  <span
                    key={h}
                    className={`cal-hour${h === HOURS[0] ? ' first' : ''}`}
                    style={{ top: L.topPx(h * 60) }}
                  >
                    {L.timeText(h * 60)}
                  </span>
                ))}
              </div>
              {columns.map(({ day, items, lanes }, col) => (
                <div
                  key={day}
                  ref={(el) => {
                    colRefs.current[col] = el;
                  }}
                  className={`cal-day${day === today ? ' is-today' : ''}`}
                  role="group"
                  aria-label={L.dayNames(day).long}
                  data-date={day}
                  style={{ height: L.GRID_HEIGHT_PX }}
                >
                  {items.map((it) => {
                    const lane = lanes.get(it.key) ?? { lane: 0, lanes: 1 };
                    if (it.kind === 'block') return renderBlock(it, lane, col, day);
                    return (
                      <div
                        key={it.key}
                        className="cal-ev busy"
                        style={itemStyle(it.start, it.end, lane)}
                      >
                        <span className="cal-ev-title">Busy</span>
                        <span className="cal-ev-time">
                          {L.timeText(it.full.start)}–{L.timeText(it.full.end)}
                        </span>
                      </div>
                    );
                  })}
                  {ghost && ghost.date === day && (
                    <div
                      className="cal-ev block cal-ghost"
                      style={itemStyle(ghost.start, ghost.end, { lane: 0, lanes: 1 })}
                      aria-hidden="true"
                    >
                      <span className="cal-ev-time">
                        {L.timeText(ghost.start)}–{L.timeText(ghost.end)}
                      </span>
                      <span className="cal-ev-title">{ghost.title}</span>
                    </div>
                  )}
                  {day === today && nowVisible && (
                    <div
                      className="cal-now"
                      style={{ top: L.topPx(nowMinutes) }}
                      aria-hidden="true"
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        <aside className="side-panel cal-side" aria-label="Scheduling">
          <section className="cal-side-section" aria-labelledby="cal-unscheduled-h">
            <h2 id="cal-unscheduled-h" className="cal-side-title">
              Unscheduled <span className="faint num">{unscheduled.length}</span>
            </h2>
            {unscheduled.length === 0 ? (
              <p className="cal-side-hint muted">Every open task has a time.</p>
            ) : (
              <>
                <p className="cal-side-hint muted">
                  Drag a task onto the calendar, or use Find a time.
                </p>
                <ul className="cal-side-list">
                  {unscheduled.slice(0, UNSCHEDULED_MAX).map((t) => (
                    <li
                      key={t.id}
                      className={`cal-task${dragKey === `task:${t.id}` ? ' dragging' : ''}`}
                      onPointerDown={(e) => onTaskPointerDown(e, t)}
                      {...dragHandlers}
                    >
                      <span className="cal-grip" aria-hidden="true">
                        <Icon name="menu" size={16} />
                      </span>
                      <div className="cal-task-body">
                        <span className="cal-task-title">{t.title}</span>
                        <span className="cal-task-meta">
                          <span className="chip">
                            {formatDuration(t.durationMin ?? defaultDuration)}
                          </span>
                          {t.due && <span className="chip">{formatDate(t.due.date, today)}</span>}
                          {t.deadline && (
                            <span className="chip warn">
                              Deadline {formatDate(t.deadline, today)}
                            </span>
                          )}
                        </span>
                      </div>
                      <div className="cal-task-actions">
                        <button
                          type="button"
                          className="btn small"
                          aria-label={`Find a time for ${t.title}`}
                          onClick={() => findTime(t)}
                        >
                          Find a time
                        </button>
                        <button
                          type="button"
                          className="btn small ghost"
                          aria-label={`Open ${t.title}`}
                          onClick={() => openDetail(t.id)}
                        >
                          Open
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                {unscheduled.length > UNSCHEDULED_MAX && (
                  <p className="cal-side-hint faint">
                    Showing {UNSCHEDULED_MAX} of {unscheduled.length}.
                  </p>
                )}
              </>
            )}
          </section>

          {unfit.length > 0 && (
            <section className="cal-side-section" aria-labelledby="cal-unfit-h">
              <h2 id="cal-unfit-h" className="cal-side-title">
                Couldn’t fit <span className="faint num">{unfit.length}</span>
              </h2>
              <ul className="cal-side-list">
                {unfit.map((u) => (
                  <li key={u.taskId} className="cal-problem">
                    <button type="button" className="cal-link" onClick={() => openDetail(u.taskId)}>
                      {ws.tasks[u.taskId]!.title}
                    </button>
                    <span className="muted">{u.detail}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {atRisk.length > 0 && (
            <section className="cal-side-section" aria-labelledby="cal-risk-h">
              <h2 id="cal-risk-h" className="cal-side-title">
                Deadline at risk <span className="faint num">{atRisk.length}</span>
              </h2>
              <ul className="cal-side-list">
                {atRisk.map((r) => {
                  const end = r.plannedEnd ? instantToZoned(r.plannedEnd, tz) : null;
                  return (
                    <li key={r.taskId} className="cal-problem">
                      <button
                        type="button"
                        className="cal-link"
                        onClick={() => openDetail(r.taskId)}
                      >
                        {ws.tasks[r.taskId]!.title}
                      </button>
                      <span className="muted">
                        Deadline {formatDate(r.deadline, today)}
                        {end
                          ? `; planned to finish ${formatDate(end.date, today)} ${L.timeText(end.minutes)}`
                          : '; not planned yet'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </aside>
      </div>
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
    </div>
  );
}
