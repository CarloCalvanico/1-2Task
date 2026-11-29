/**
 * Board layout for a project (§2.1): sections as columns, cards are the top-level open tasks.
 * Cards move by dragging (Pointer Events: mouse and touch) or from the keyboard (the "Move to
 * section" select, or Alt+Left/Right on a focused card), announced in a live region.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as RKeyboardEvent,
  type MouseEvent as RMouseEvent,
  type PointerEvent as RPointerEvent,
} from 'react';
import type { ID, Section, Task } from '../../domain/models';
import * as A from '../../domain/actions';
import * as V from '../../domain/views';
import { useApp, useAppStore, useToday } from '../hooks';
import { dueTone, formatDue, PRIORITY_LABEL } from '../format';
import { Icon } from '../icons';
import {
  adjacentColumn,
  columnAtX,
  dropIndex,
  edgeScrollStep,
  isSamePlace,
  siblingIndex,
  targetSiblingIds,
} from '../boardDrop';
import './BoardView.css';

const NO_SECTION = 'none';
const DRAG_THRESHOLD_PX = 6;
/** How long after a drag the click that follows it is swallowed (so a drop doesn't open details). */
const CLICK_SUPPRESS_MS = 400;

interface Column {
  key: string;
  sectionId: ID | null;
  section: Section | null;
  name: string;
  cards: Task[];
}

interface DragState {
  id: ID;
  fromCol: number;
  fromIndex: number;
  overCol: number;
  slot: number;
}

interface Pending {
  id: ID;
  pointerId: number;
  x: number;
  y: number;
  el: HTMLElement;
  fromCol: number;
  fromIndex: number;
}

interface Live {
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  width: number;
  /** Nearest vertically scrolling ancestor; null means the page itself. */
  scroller: HTMLElement | null;
}

function findByAttr(
  root: ParentNode | null | undefined,
  attr: string,
  value: string,
): HTMLElement | null {
  if (!root) return null;
  for (const el of root.querySelectorAll<HTMLElement>(`[${attr}]`))
    if (el.getAttribute(attr) === value) return el;
  return null;
}

function verticalScroller(from: HTMLElement): HTMLElement | null {
  for (let p = from.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function BoardView({ projectId }: { projectId: string }) {
  const store = useAppStore();
  const ws = useApp((s) => s.history.present);
  const dispatch = useApp((s) => s.dispatch);
  const openDetail = useApp((s) => s.openDetail);
  const openQuickAdd = useApp((s) => s.openQuickAdd);
  const setFocus = useApp((s) => s.setFocus);
  const focusId = useApp((s) => s.focusId);
  const selection = useApp((s) => s.selection);
  const { today, nowMinutes } = useToday();
  const uid = useId();
  const hintId = `${uid}-hint`;

  const columns = useMemo<Column[]>(
    () =>
      V.projectView(ws, projectId).map((g) => ({
        key: g.section ? `s:${g.section.id}` : NO_SECTION,
        sectionId: g.section?.id ?? null,
        section: g.section,
        name: g.section?.name ?? 'No section',
        cards: g.nodes.map((n) => n.task),
      })),
    [ws, projectId],
  );

  const boardRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const pending = useRef<Pending | null>(null);
  const live = useRef<Live | null>(null);
  const raf = useRef<number | null>(null);
  const suppressUntil = useRef(0);
  const [announcement, setAnnouncement] = useState({ text: '', n: 0 });
  const [newSection, setNewSection] = useState('');
  const pendingFocus = useRef<{ find: () => HTMLElement | null; tries: number } | null>(null);

  const announce = useCallback(
    (text: string) => setAnnouncement((a) => ({ text, n: a.n + 1 })),
    [],
  );
  const focusLater = useCallback((find: () => HTMLElement | null) => {
    pendingFocus.current = { find, tries: 0 };
  }, []);

  // Cards remount when they change column, so focus is put back after the re-render.
  useLayoutEffect(() => {
    const p = pendingFocus.current;
    if (!p) return;
    const el = p.find();
    if (el) {
      el.focus();
      pendingFocus.current = null;
    } else if (++p.tries > 3) pendingFocus.current = null;
  });

  const columnEl = (key: string) => findByAttr(boardRef.current, 'data-col-key', key);
  const focusCard = (taskId: ID, colKey: string, part: string) =>
    focusLater(() =>
      findByAttr(findByAttr(columnEl(colKey), 'data-card-id', taskId), 'data-part', part),
    );
  const focusAddButton = (colKey: string) =>
    focusLater(() => findByAttr(columnEl(colKey), 'data-part', 'add'));

  /** Moves a card into column `toCol`, at visual `slot` among its cards (end when omitted). */
  const moveTo = (taskId: ID, toCol: number, slot?: number) => {
    const w = store.getState().history.present;
    const task = w.tasks[taskId];
    const col = columns[toCol];
    if (!task || !col) return;
    const visible = col.cards.filter((c) => c.id !== taskId).map((c) => c.id);
    const index =
      slot === undefined
        ? undefined
        : siblingIndex(
            targetSiblingIds(Object.values(w.tasks), projectId, col.sectionId, taskId),
            visible,
            slot,
          );
    dispatch(`Moved "${task.title}"`, (x, ctx) =>
      A.moveTask(x, taskId, { sectionId: col.sectionId, parentId: null, index }, ctx),
    );
    announce(`Moved "${task.title}" to ${col.name}.`);
  };

  const keyboardMove = (task: Task, toCol: number, part: string) => {
    const col = columns[toCol];
    if (!col) return;
    focusCard(task.id, col.key, part);
    moveTo(task.id, toCol);
  };

  const complete = (task: Task, colIndex: number) => {
    const col = columns[colIndex];
    if (col) {
      const i = col.cards.findIndex((c) => c.id === task.id);
      const next = col.cards[i + 1] ?? col.cards[i - 1];
      if (next) focusCard(next.id, col.key, 'check');
      else focusAddButton(col.key);
    }
    dispatch(`Completed "${task.title}"`, (w, ctx) => A.completeTask(w, task.id, ctx));
  };

  const open = (task: Task) => {
    setFocus(task.id);
    openDetail(task.id);
  };

  // ---- pointer drag ----
  const placeGhost = useCallback(() => {
    const g = ghostRef.current;
    const l = live.current;
    if (!g || !l) return;
    g.style.width = `${l.width}px`;
    g.style.transform = `translate(${l.x - l.offsetX}px, ${l.y - l.offsetY}px)`;
  }, []);

  /** Recomputes the column and slot under the pointer. */
  const retarget = useCallback(() => {
    const d = dragRef.current;
    const l = live.current;
    const board = boardRef.current;
    if (!d || !l || !board) return;
    const cols = [...board.querySelectorAll<HTMLElement>('[data-col-index]')];
    const hit = columnAtX(
      cols.map((c) => c.getBoundingClientRect()),
      l.x,
    );
    const overCol = hit >= 0 ? hit : d.overCol;
    const colEl = cols[overCol];
    if (!colEl) return;
    const mids = [...colEl.querySelectorAll<HTMLElement>('[data-card-id]')]
      .filter((el) => el.dataset.cardId !== d.id)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return r.top + r.height / 2;
      });
    const slot = dropIndex(mids, l.y);
    if (overCol !== d.overCol || slot !== d.slot) {
      const next = { ...d, overCol, slot };
      dragRef.current = next;
      setDrag(next);
    }
  }, []);

  const stopAutoScroll = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
  }, []);

  /** While dragging, scrolls the board sideways (and the page up/down) near their edges. */
  const startAutoScroll = useCallback(() => {
    if (typeof requestAnimationFrame !== 'function') return;
    const step = () => {
      const l = live.current;
      const board = boardRef.current;
      if (!l || !board) {
        raf.current = null;
        return;
      }
      let moved = false;
      if (board.scrollWidth > board.clientWidth) {
        const r = board.getBoundingClientRect();
        const dx = edgeScrollStep(l.x, r.left, r.right);
        if (dx) {
          const before = board.scrollLeft;
          board.scrollLeft += dx;
          moved = board.scrollLeft !== before;
        }
      }
      if (l.scroller) {
        const r = l.scroller.getBoundingClientRect();
        const dy = edgeScrollStep(l.y, r.top, r.bottom);
        if (dy) {
          const before = l.scroller.scrollTop;
          l.scroller.scrollTop += dy;
          moved = moved || l.scroller.scrollTop !== before;
        }
      } else {
        const dy = edgeScrollStep(l.y, 0, window.innerHeight);
        if (dy) {
          const before = window.scrollY;
          window.scrollBy(0, dy);
          moved = moved || window.scrollY !== before;
        }
      }
      if (moved) retarget();
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, [retarget]);

  /** Ends the drag (if any) and returns where it was going. */
  const endDrag = useCallback((): DragState | null => {
    const d = dragRef.current;
    const p = pending.current;
    pending.current = null;
    stopAutoScroll();
    if (!d) return null;
    try {
      p?.el.releasePointerCapture(p.pointerId);
    } catch {
      /* already released */
    }
    dragRef.current = null;
    live.current = null;
    setDrag(null);
    suppressUntil.current = performance.now() + CLICK_SUPPRESS_MS;
    return d;
  }, [stopAutoScroll]);

  const startDrag = (p: Pending) => {
    try {
      p.el.setPointerCapture(p.pointerId);
    } catch {
      /* not supported, or the pointer is already gone */
    }
    const r = p.el.getBoundingClientRect();
    live.current = {
      x: p.x,
      y: p.y,
      offsetX: p.x - r.left,
      offsetY: p.y - r.top,
      width: r.width,
      scroller: boardRef.current ? verticalScroller(boardRef.current) : null,
    };
    const d: DragState = {
      id: p.id,
      fromCol: p.fromCol,
      fromIndex: p.fromIndex,
      overCol: p.fromCol,
      slot: p.fromIndex,
    };
    dragRef.current = d;
    setDrag(d);
    startAutoScroll();
  };

  const onPointerDown = (
    e: RPointerEvent<HTMLElement>,
    taskId: ID,
    fromCol: number,
    fromIndex: number,
  ) => {
    if (dragRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-no-drag]')) return;
    pending.current = {
      id: taskId,
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      el: e.currentTarget,
      fromCol,
      fromIndex,
    };
  };

  const onPointerMove = (e: RPointerEvent<HTMLElement>) => {
    const p = pending.current;
    if (!p || p.pointerId !== e.pointerId) return;
    if (!dragRef.current) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_THRESHOLD_PX) return;
      startDrag(p);
    }
    e.preventDefault();
    const l = live.current;
    if (!l) return;
    l.x = e.clientX;
    l.y = e.clientY;
    placeGhost();
    retarget();
  };

  const onPointerUp = (e: RPointerEvent<HTMLElement>) => {
    const p = pending.current;
    if (!p || p.pointerId !== e.pointerId) return;
    if (!dragRef.current) {
      pending.current = null;
      return;
    }
    const l = live.current;
    if (l) {
      l.x = e.clientX;
      l.y = e.clientY;
      retarget();
    }
    const d = endDrag();
    if (d && !isSamePlace(d.fromCol, d.fromIndex, d.overCol, d.slot))
      moveTo(d.id, d.overCol, d.slot);
  };

  const cancelDrag = useCallback(() => {
    if (endDrag()) announce('Move cancelled.');
  }, [endDrag, announce]);

  const dragging = drag !== null;
  useLayoutEffect(() => {
    if (dragging) placeGhost();
  }, [dragging, placeGhost]);

  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancelDrag();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dragging, cancelDrag]);

  // A sync or undo can remove the dragged task mid-drag.
  useEffect(() => {
    if (drag && !ws.tasks[drag.id]) cancelDrag();
  }, [drag, ws, cancelDrag]);

  useEffect(() => stopAutoScroll, [stopAutoScroll]);

  // ---- sections ----
  const addSection = (e: FormEvent) => {
    e.preventDefault();
    const name = newSection.trim();
    if (!name) return;
    dispatch(`Added section "${name}"`, (w, ctx) => A.addSection(w, { name, projectId }, ctx).ws);
    setNewSection('');
  };

  const project = ws.projects[projectId];
  if (!project) {
    return (
      <div className="empty">
        <strong>Project not found</strong>
        <span>It may have been deleted.</span>
      </div>
    );
  }

  const dragTask = drag ? ws.tasks[drag.id] : undefined;
  const noop = drag ? isSamePlace(drag.fromCol, drag.fromIndex, drag.overCol, drag.slot) : true;

  return (
    <div
      className="board-view"
      onKeyDown={(e: RKeyboardEvent) => {
        // The global Enter shortcut opens the focused task; on the board, Enter must press the button.
        if (e.key === 'Enter' && (e.target as HTMLElement).closest('button')) e.stopPropagation();
      }}
    >
      <p id={hintId} className="sr-only">
        Alt+Left and Alt+Right move a card to the previous or next section.
      </p>
      <div className="sr-only" role="status" aria-live="polite">
        {announcement.text}
        {announcement.n % 2 ? ' ' : ''}
      </div>
      <div
        ref={boardRef}
        className={`board${dragging ? ' is-dragging' : ''}`}
        aria-label={`${project.name} board`}
        role="region"
      >
        {columns.map((col, ci) => {
          const headingId = `${uid}-col-${ci}`;
          const over = drag?.overCol === ci;
          const others = drag ? col.cards.filter((c) => c.id !== drag.id) : col.cards;
          return (
            <section
              key={col.key}
              className={`column board-col${over ? ' drop' : ''}`}
              aria-labelledby={headingId}
              data-col-index={ci}
              data-col-key={col.key}
            >
              <ColumnHeader
                col={col}
                headingId={headingId}
                onDeleted={() => {
                  const prev = columns[ci - 1];
                  if (prev) focusAddButton(prev.key);
                }}
              />
              {col.cards.length > 0 ? (
                <ul
                  className={`board-cards${over && !noop && drag?.slot === others.length ? ' drop-end' : ''}`}
                >
                  {col.cards.map((task, i) => {
                    const slotIdx = others.indexOf(task);
                    return (
                      <BoardCard
                        key={task.id}
                        task={task}
                        columns={columns}
                        colIndex={ci}
                        today={today}
                        nowMinutes={nowMinutes}
                        hintId={hintId}
                        progress={V.subtaskProgress(ws, task.id)}
                        dragging={drag?.id === task.id}
                        dropBefore={over && !noop && slotIdx >= 0 && drag?.slot === slotIdx}
                        focused={focusId === task.id}
                        selected={selection.includes(task.id)}
                        onPointerDown={(e) => onPointerDown(e, task.id, ci, i)}
                        onPointerMove={onPointerMove}
                        onPointerUp={onPointerUp}
                        onPointerCancel={cancelDrag}
                        clickSuppressed={() => performance.now() < suppressUntil.current}
                        onComplete={() => complete(task, ci)}
                        onOpen={() => open(task)}
                        onMove={(to, part) => keyboardMove(task, to, part)}
                        onEdge={(dir) =>
                          announce(
                            `"${task.title}" is already in the ${dir < 0 ? 'first' : 'last'} column.`,
                          )
                        }
                      />
                    );
                  })}
                </ul>
              ) : (
                <p className="board-empty">No tasks</p>
              )}
              <button
                type="button"
                className="add-row board-add"
                data-part="add"
                aria-label={`Add task to ${col.name}`}
                onClick={() => openQuickAdd({ projectId, sectionId: col.sectionId })}
              >
                <Icon name="plus" size={18} /> Add task
              </button>
            </section>
          );
        })}
        <form className="column board-add-section" onSubmit={addSection}>
          <label className="field">
            <span>New section</span>
            <input
              className="input"
              value={newSection}
              placeholder="Section name"
              onChange={(e) => setNewSection(e.target.value)}
            />
          </label>
          <button type="submit" className="btn primary">
            <Icon name="plus" size={16} /> Add section
          </button>
        </form>
      </div>
      {drag && dragTask && (
        <div ref={ghostRef} className="board-ghost" aria-hidden="true">
          <span className={`check p${dragTask.priority}`} />
          <span className="board-ghost-title">{dragTask.title || 'Untitled task'}</span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function ColumnHeader({
  col,
  headingId,
  onDeleted,
}: {
  col: Column;
  headingId: string;
  onDeleted: () => void;
}) {
  const dispatch = useApp((s) => s.dispatch);
  const doomed = useApp((s) => {
    const id = col.section?.id;
    if (!id) return 0;
    let n = 0;
    for (const t of Object.values(s.history.present.tasks)) if (t.sectionId === id) n++;
    return n;
  });
  const [mode, setMode] = useState<'idle' | 'menu' | 'rename' | 'confirm'>('idle');
  const [name, setName] = useState('');
  const menuBtn = useRef<HTMLButtonElement>(null);
  const cancelBtn = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const uid = useId();
  const section = col.section;

  useEffect(() => {
    if (mode === 'confirm') cancelBtn.current?.focus();
    if (mode === 'idle' && returnFocus.current) {
      returnFocus.current = false;
      menuBtn.current?.focus();
    }
  }, [mode]);

  const close = () => {
    returnFocus.current = true;
    setMode('idle');
  };
  const escToClose = (e: RKeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!section) return;
    const next = name.trim();
    if (!next) return;
    if (next !== section.name)
      dispatch(`Renamed section to "${next}"`, (w) =>
        A.updateSection(w, section.id, { name: next }),
      );
    close();
  };

  if (mode === 'rename' && section) {
    return (
      <form className="board-rename" onSubmit={save} onKeyDown={escToClose}>
        <h2 id={headingId} className="sr-only">
          {col.name}
        </h2>
        <label className="sr-only" htmlFor={`${uid}-name`}>
          Section name
        </label>
        <input
          id={`${uid}-name`}
          className="input"
          value={name}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="btn primary">
          Save
        </button>
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
      </form>
    );
  }

  return (
    <>
      <div className="board-col-head">
        <h2 id={headingId} className="board-col-title">
          {col.name}
        </h2>
        <span className="board-count">
          {col.cards.length}
          <span className="sr-only"> {col.cards.length === 1 ? 'task' : 'tasks'}</span>
        </span>
        {section && (
          <button
            ref={menuBtn}
            type="button"
            className="icon-btn"
            aria-label={`Section actions for ${col.name}`}
            aria-expanded={mode === 'menu'}
            aria-controls={mode === 'menu' ? `${uid}-menu` : undefined}
            onClick={() => setMode(mode === 'menu' ? 'idle' : 'menu')}
          >
            <Icon name="more" />
          </button>
        )}
      </div>
      {section && mode === 'menu' && (
        <div
          id={`${uid}-menu`}
          className="board-col-actions"
          role="group"
          aria-label={`Actions for ${col.name}`}
          onKeyDown={escToClose}
        >
          <button
            type="button"
            className="btn"
            onClick={() => {
              setName(section.name);
              setMode('rename');
            }}
          >
            Rename
          </button>
          <button type="button" className="btn danger" onClick={() => setMode('confirm')}>
            <Icon name="trash" size={16} /> Delete section
          </button>
        </div>
      )}
      {section && mode === 'confirm' && (
        <div
          className="board-confirm"
          role="group"
          aria-labelledby={`${uid}-confirm`}
          onKeyDown={escToClose}
        >
          <p id={`${uid}-confirm`}>
            Delete section “{section.name}”?{' '}
            {doomed > 0
              ? `This also deletes the ${plural(doomed, 'task')} in it (open and completed, with their subtasks).`
              : 'It has no tasks.'}{' '}
            You can undo this.
          </p>
          <button
            type="button"
            className="btn danger"
            onClick={() => {
              setMode('idle');
              dispatch(`Deleted section "${section.name}"`, (w) => A.deleteSection(w, section.id));
              onDeleted();
            }}
          >
            {doomed > 0 ? `Delete section and ${plural(doomed, 'task')}` : 'Delete section'}
          </button>
          <button ref={cancelBtn} type="button" className="btn" onClick={close}>
            Cancel
          </button>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------

interface CardProps {
  task: Task;
  columns: readonly Column[];
  colIndex: number;
  today: string;
  nowMinutes: number;
  hintId: string;
  progress: { done: number; total: number };
  dragging: boolean;
  dropBefore: boolean;
  focused: boolean;
  selected: boolean;
  onPointerDown: (e: RPointerEvent<HTMLElement>) => void;
  onPointerMove: (e: RPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: RPointerEvent<HTMLElement>) => void;
  onPointerCancel: () => void;
  clickSuppressed: () => boolean;
  onComplete: () => void;
  onOpen: () => void;
  onMove: (toCol: number, part: string) => void;
  onEdge: (dir: -1 | 1) => void;
}

function BoardCard(props: CardProps) {
  const { task, columns, colIndex, today, nowMinutes, progress } = props;
  const title = task.title || 'Untitled task';
  const tone = dueTone(task, today, nowMinutes);
  const current = columns[colIndex];

  const onKeyDown = (e: RKeyboardEvent<HTMLElement>) => {
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    e.stopPropagation();
    const dir = e.key === 'ArrowLeft' ? -1 : 1;
    const to = adjacentColumn(columns.length, colIndex, dir);
    const part =
      (e.target as HTMLElement).closest<HTMLElement>('[data-part]')?.dataset.part ?? 'title';
    if (to === null) props.onEdge(dir);
    else props.onMove(to, part);
  };

  const onClickCapture = (e: RMouseEvent) => {
    if (!props.clickSuppressed()) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const className = [
    'card',
    'board-card',
    props.dragging && 'dragging',
    props.dropBefore && 'drop-before',
    props.focused && 'focused',
    props.selected && 'selected',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <li
      className={className}
      data-card-id={task.id}
      data-task-id={task.id}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onPointerCancel={props.onPointerCancel}
      onClickCapture={onClickCapture}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button, select, label, input, a')) return;
        props.onOpen();
      }}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        className={`check p${task.priority}`}
        role="checkbox"
        aria-checked="false"
        aria-label={`Complete ${title}`}
        data-no-drag=""
        data-part="check"
        onClick={props.onComplete}
      >
        <Icon name="check" size={13} />
      </button>
      <div className="board-card-body">
        <button
          type="button"
          className="board-card-title"
          data-part="title"
          aria-describedby={props.hintId}
          onClick={props.onOpen}
        >
          {title}
        </button>
        <div className="board-card-meta">
          {task.priority < 4 && <span className="sr-only">{PRIORITY_LABEL[task.priority]}</span>}
          {task.due && (
            <span
              className={`chip${tone === 'overdue' ? ' danger' : tone === 'today' ? ' ok' : ''}`}
            >
              <Icon name={task.due.recurrence ? 'repeat' : 'today'} size={12} />
              <span className="sr-only">Due </span>
              {formatDue(task.due, today)}
              {tone === 'overdue' && <span className="sr-only"> (overdue)</span>}
            </span>
          )}
          {progress.total > 0 && (
            <span className="board-progress">
              <span aria-hidden="true">
                {progress.done}/{progress.total}
              </span>
              <span className="sr-only">
                {progress.done} of {progress.total} subtasks done
              </span>
            </span>
          )}
          {task.labels.map((l) => (
            <span key={l} className="chip">
              @{l}
            </span>
          ))}
          <label className="board-move" data-no-drag="">
            <span className="sr-only">Move {title} to section</span>
            <select
              className="board-move-select"
              data-part="move"
              value={current?.key ?? NO_SECTION}
              onChange={(e) => {
                const to = columns.findIndex((c) => c.key === e.target.value);
                if (to >= 0 && to !== colIndex) props.onMove(to, 'move');
              }}
            >
              {columns.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
    </li>
  );
}
