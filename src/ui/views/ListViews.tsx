/** List-style views: Today, Inbox, Upcoming, project, label, filter, search, completed, browse. */
import { useMemo, useState, type ReactNode } from 'react';
import type { ID } from '../../domain/models';
import * as V from '../../domain/views';
import * as A from '../../domain/actions';
import type { QuickAddDefaults } from '../../domain/actions';
import { validateFilter } from '../../domain/filters';
import { useApp, useToday } from '../hooks';
import { formatLongDate, formatTime12, colorOf, PROJECT_COLORS } from '../format';
import { formatHHMM, instantToZoned } from '../../domain/time';
import { Icon } from '../icons';
import { TaskListFlat, TaskTree } from '../components/TaskList';

function AddRow({
  label = 'Add task',
  defaults = {},
}: {
  label?: string;
  defaults?: QuickAddDefaults;
}) {
  const openQuickAdd = useApp((s) => s.openQuickAdd);
  return (
    <button className="add-row" onClick={() => openQuickAdd(defaults)}>
      <Icon name="plus" size={18} /> {label}
    </button>
  );
}

function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      <span>{children}</span>
    </div>
  );
}

export function TodayView() {
  const ws = useApp((s) => s.history.present);
  const { today, nowMinutes, tz } = useToday();
  const { overdue, today: due } = V.todayView(ws, { today, nowMinutes, timeZone: tz });
  const reschedule = useApp((s) => s.dispatch);
  return (
    <>
      {overdue.length > 0 && (
        <section aria-labelledby="overdue-h">
          <div className="group-title">
            <span id="overdue-h">Overdue</span>
            <span className="faint">{overdue.length}</span>
            <span style={{ flex: 1 }} />
            <button
              className="btn ghost small"
              onClick={() =>
                reschedule(`Moved ${overdue.length} overdue tasks to today`, (w, ctx) =>
                  overdue.reduce(
                    (acc, t) => A.updateTask(acc, t.id, { due: { ...t.due!, date: today } }, ctx),
                    w,
                  ),
                )
              }
            >
              Reschedule to today
            </button>
          </div>
          <TaskListFlat tasks={overdue} />
        </section>
      )}
      <section aria-labelledby="today-h">
        <div className="group-title">
          <span id="today-h">{formatLongDate(today, today)}</span>
          <span className="faint">{due.length}</span>
        </div>
        {due.length ? (
          <TaskListFlat tasks={due} />
        ) : (
          <Empty title="Nothing due today">Add a task with Q, or type “today” in Quick Add.</Empty>
        )}
        <AddRow defaults={{ due: { date: today } }} />
      </section>
      <AgendaToday />
    </>
  );
}

/** Today's calendar blocks under the list, so the plan is visible without opening the calendar. */
function AgendaToday() {
  const ws = useApp((s) => s.history.present);
  const { today, tz } = useToday();
  const blocks = Object.values(ws.blocks)
    .filter((b) => instantToZoned(b.start, tz).date === today)
    .sort((a, b) => a.start.localeCompare(b.start));
  if (!blocks.length) return null;
  return (
    <section aria-labelledby="plan-h">
      <div className="group-title">
        <span id="plan-h">Today's plan</span>
        <span className="faint">{blocks.length} blocks</span>
      </div>
      <ul className="task-list">
        {blocks.map((b) => {
          const s = instantToZoned(b.start, tz);
          const e = instantToZoned(b.end, tz);
          const title = b.habitId ? ws.habits[b.habitId]?.title : ws.tasks[b.taskId]?.title;
          return (
            <li key={b.id} className="task" style={{ alignItems: 'center' }}>
              <span className="num muted" style={{ width: 130, flex: 'none' }}>
                {formatTime12(formatHHMM(s.minutes))}–{formatTime12(formatHHMM(e.minutes))}
              </span>
              <span className="task-title">{title ?? 'Block'}</span>
              {b.locked && <Icon name="lock" size={13} aria-label="Locked" />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function InboxView() {
  const ws = useApp((s) => s.history.present);
  const inbox = Object.values(ws.projects).find((p) => p.isInbox);
  if (!inbox) return null;
  return <ProjectBody projectId={inbox.id} />;
}

export function ProjectView({ id }: { id: ID }) {
  const exists = useApp((s) => !!s.history.present.projects[id]);
  if (!exists) return <Empty title="This project no longer exists" />;
  return <ProjectBody projectId={id} />;
}

function ProjectBody({ projectId }: { projectId: ID }) {
  const ws = useApp((s) => s.history.present);
  const dispatch = useApp((s) => s.dispatch);
  const [newSection, setNewSection] = useState('');
  const groups = V.projectView(ws, projectId);
  const empty = groups.every((g) => g.nodes.length === 0);
  return (
    <>
      {groups.map((g) => (
        <section key={g.section?.id ?? 'none'} aria-label={g.section?.name ?? 'Tasks'}>
          {g.section && (
            <div className="group-title">
              <span>{g.section.name}</span>
              <span className="faint">{g.nodes.length}</span>
            </div>
          )}
          {g.nodes.length > 0 && <TaskTree nodes={g.nodes} />}
          {!g.section && empty && <Empty title="No tasks here yet">Press Q to add one.</Empty>}
          <AddRow defaults={{ projectId, sectionId: g.section?.id ?? null }} />
        </section>
      ))}
      <form
        className="row"
        style={{ marginTop: 16 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!newSection.trim()) return;
          dispatch(
            `Added section "${newSection.trim()}"`,
            (w, ctx) => A.addSection(w, { name: newSection.trim(), projectId }, ctx).ws,
          );
          setNewSection('');
        }}
      >
        <label className="sr-only" htmlFor="new-section">
          New section
        </label>
        <input
          id="new-section"
          className="input"
          style={{ maxWidth: 260 }}
          value={newSection}
          placeholder="Add a section"
          onChange={(e) => setNewSection(e.target.value)}
        />
        <button className="btn" type="submit">
          Add section
        </button>
      </form>
    </>
  );
}

export function UpcomingView() {
  const ws = useApp((s) => s.history.present);
  const { today, nowMinutes, tz } = useToday();
  const days = V.upcomingView(ws, { today, nowMinutes, timeZone: tz }, 7);
  return (
    <>
      {days.map((d) => (
        <section key={d.date} aria-label={formatLongDate(d.date, today)}>
          <div className="group-title">
            <span>{formatLongDate(d.date, today)}</span>
            <span className="faint">
              {d.tasks.length} tasks · {d.blocks.length} blocks
            </span>
          </div>
          {d.tasks.length > 0 && <TaskListFlat tasks={d.tasks} />}
          {d.blocks.length > 0 && (
            <ul className="task-list" aria-label="Scheduled blocks">
              {d.blocks.map((b) => {
                const s = instantToZoned(b.start, tz);
                const e = instantToZoned(b.end, tz);
                const title = b.habitId ? ws.habits[b.habitId]?.title : ws.tasks[b.taskId]?.title;
                return (
                  <li key={b.id} className="task" style={{ alignItems: 'center', minHeight: 36 }}>
                    <Icon name="calendar" size={14} />
                    <span className="num muted" style={{ width: 130, flex: 'none' }}>
                      {formatTime12(formatHHMM(s.minutes))}–{formatTime12(formatHHMM(e.minutes))}
                    </span>
                    <span className="task-title">{title ?? 'Block'}</span>
                  </li>
                );
              })}
            </ul>
          )}
          <AddRow defaults={{ due: { date: d.date } }} />
        </section>
      ))}
    </>
  );
}

export function LabelView({ name }: { name: string }) {
  const ws = useApp((s) => s.history.present);
  const tasks = V.labelView(ws, name);
  return (
    <>
      {tasks.length ? (
        <TaskListFlat tasks={tasks} />
      ) : (
        <Empty title={`No open tasks labelled @${name}`} />
      )}
      <AddRow defaults={{ labels: [name] }} />
    </>
  );
}

export function FilterView({ id }: { id: ID }) {
  const ws = useApp((s) => s.history.present);
  const { today, nowMinutes, tz } = useToday();
  const filter = ws.filters[id];
  if (!filter) return <Empty title="This filter no longer exists" />;
  const check = validateFilter(filter.query);
  if (!check.ok) return <Empty title="This filter has a typo">{check.message}</Empty>;
  const lists = V.filterView(ws, filter.query, { today, nowMinutes, timeZone: tz });
  const parts = filter.query.split(',');
  return (
    <>
      <p className="muted" style={{ margin: '4px 0 0' }}>
        <code>{filter.query}</code>
      </p>
      {lists.map((l, i) => (
        <section key={i}>
          {lists.length > 1 && (
            <div className="group-title">
              <span>{parts[i]?.trim()}</span>
              <span className="faint">{l.length}</span>
            </div>
          )}
          {l.length ? <TaskListFlat tasks={l} /> : <Empty title="No matching tasks" />}
        </section>
      ))}
    </>
  );
}

export function SearchView() {
  const ws = useApp((s) => s.history.present);
  const q = useApp((s) => s.searchQuery);
  const setSearch = useApp((s) => s.setSearch);
  const results = useMemo(() => V.searchTasks(ws, q), [ws, q]);
  return (
    <>
      <label className="sr-only" htmlFor="search-input">
        Search tasks
      </label>
      <input
        id="search-input"
        className="input"
        autoFocus
        value={q}
        placeholder="Search titles, notes and comments"
        onChange={(e) => setSearch(e.target.value)}
      />
      {q.trim() &&
        (results.length ? (
          <TaskListFlat tasks={results} />
        ) : (
          <Empty title="No matches">Try fewer words.</Empty>
        ))}
    </>
  );
}

export function CompletedView() {
  const ws = useApp((s) => s.history.present);
  const tasks = V.completedTasks(ws, 200);
  return tasks.length ? <TaskListFlat tasks={tasks} /> : <Empty title="Nothing completed yet" />;
}

export function BrowseView() {
  const ws = useApp((s) => s.history.present);
  const dispatch = useApp((s) => s.dispatch);
  const setView = useApp((s) => s.setView);
  const [projectName, setProjectName] = useState('');
  const [projectColor, setProjectColor] = useState('blue');
  const [labelName, setLabelName] = useState('');
  const [filterName, setFilterName] = useState('');
  const [filterQuery, setFilterQuery] = useState('');
  const check = filterQuery.trim() ? validateFilter(filterQuery) : null;
  const projects = Object.values(ws.projects).sort(
    (a, b) => Number(b.isInbox) - Number(a.isInbox) || a.order - b.order,
  );
  return (
    <div className="stack" style={{ gap: 20 }}>
      <section className="panel" aria-labelledby="projects-h">
        <h2 id="projects-h">Projects</h2>
        <ul className="task-list">
          {projects.map((p) => (
            <li key={p.id} className="task" style={{ alignItems: 'center' }}>
              <span className="dot" style={{ background: colorOf(p.color) }} />
              <button
                className="task-body"
                style={{ border: 0, background: 'none', textAlign: 'left', padding: 0 }}
                onClick={() => setView({ kind: 'project', id: p.id })}
              >
                <span className="task-title">
                  {p.name} {p.archived && <span className="chip">archived</span>}
                </span>
                <span className="task-meta">
                  {ws.settings.scheduler.timeMaps.find((m) => m.id === p.timeMapId)?.name ?? 'Work'}{' '}
                  hours
                </span>
              </button>
              {!p.isInbox && (
                <>
                  <button
                    className="btn ghost small"
                    aria-pressed={p.favorite}
                    aria-label={`Favourite ${p.name}`}
                    onClick={() =>
                      dispatch(
                        p.favorite ? 'Removed from favourites' : 'Added to favourites',
                        (w) => A.updateProject(w, p.id, { favorite: !p.favorite }),
                      )
                    }
                  >
                    {p.favorite ? '★' : '☆'}
                  </button>
                  <button
                    className="btn ghost small"
                    onClick={() =>
                      dispatch(
                        p.archived ? `Unarchived "${p.name}"` : `Archived "${p.name}"`,
                        (w) => A.updateProject(w, p.id, { archived: !p.archived }),
                      )
                    }
                  >
                    {p.archived ? 'Unarchive' : 'Archive'}
                  </button>
                </>
              )}
              <select
                className="select"
                style={{ width: 'auto' }}
                aria-label={`Hours for ${p.name}`}
                value={p.timeMapId}
                onChange={(e) =>
                  dispatch(`Changed the hours for "${p.name}"`, (w) =>
                    A.updateProject(w, p.id, { timeMapId: e.target.value }),
                  )
                }
              >
                {ws.settings.scheduler.timeMaps
                  .filter(
                    (m) =>
                      ws.settings.scheduler.customTimeMapsEnabled ||
                      m.id === 'work' ||
                      m.id === 'personal',
                  )
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
              </select>
            </li>
          ))}
        </ul>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!projectName.trim()) return;
            dispatch(
              `Added project "${projectName.trim()}"`,
              (w, ctx) =>
                A.addProject(w, { name: projectName.trim(), color: projectColor }, ctx).ws,
            );
            setProjectName('');
          }}
        >
          <label className="sr-only" htmlFor="new-project">
            New project name
          </label>
          <input
            id="new-project"
            className="input"
            style={{ flex: 1, minWidth: 160 }}
            value={projectName}
            placeholder="New project"
            onChange={(e) => setProjectName(e.target.value)}
          />
          <label className="sr-only" htmlFor="new-project-color">
            Colour
          </label>
          <select
            id="new-project-color"
            className="select"
            style={{ width: 'auto' }}
            value={projectColor}
            onChange={(e) => setProjectColor(e.target.value)}
          >
            {Object.keys(PROJECT_COLORS).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button className="btn" type="submit">
            Add project
          </button>
        </form>
      </section>

      <section className="panel" aria-labelledby="labels-h">
        <h2 id="labels-h">Labels</h2>
        <div className="row">
          {Object.values(ws.labels).map((l) => (
            <span key={l.id} className="chip">
              <button
                className="btn ghost small"
                onClick={() => setView({ kind: 'label', name: l.name })}
              >
                @{l.name}
              </button>
              <button
                className="btn ghost small"
                aria-label={`Delete label ${l.name}`}
                onClick={() =>
                  dispatch(`Deleted label "${l.name}"`, (w, ctx) => A.deleteLabel(w, l.id, ctx))
                }
              >
                ✕
              </button>
            </span>
          ))}
          {!Object.keys(ws.labels).length && (
            <span className="muted">
              Labels you use in Quick Add (@label or %label) show up here.
            </span>
          )}
        </div>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            const name = labelName.trim().replace(/^[@%]/, '');
            if (!name) return;
            dispatch(`Added label "${name}"`, (w, ctx) => A.addLabel(w, { name }, ctx).ws);
            setLabelName('');
          }}
        >
          <label className="sr-only" htmlFor="new-label">
            New label
          </label>
          <input
            id="new-label"
            className="input"
            style={{ flex: 1 }}
            value={labelName}
            placeholder="New label"
            onChange={(e) => setLabelName(e.target.value)}
          />
          <button className="btn" type="submit">
            Add label
          </button>
        </form>
      </section>

      <section className="panel" aria-labelledby="filters-h">
        <h2 id="filters-h">Filters</h2>
        <ul className="task-list">
          {Object.values(ws.filters)
            .sort((a, b) => a.order - b.order)
            .map((f) => (
              <li key={f.id} className="task" style={{ alignItems: 'center' }}>
                <button
                  className="task-body"
                  style={{ border: 0, background: 'none', textAlign: 'left', padding: 0 }}
                  onClick={() => setView({ kind: 'filter', id: f.id })}
                >
                  <span className="task-title">{f.name}</span>
                  <span className="task-meta">
                    <code>{f.query}</code>
                  </span>
                </button>
                <button
                  className="btn ghost small"
                  onClick={() =>
                    dispatch(`Deleted filter "${f.name}"`, (w) => A.deleteFilter(w, f.id))
                  }
                >
                  Delete
                </button>
              </li>
            ))}
        </ul>
        <form
          className="stack"
          style={{ gap: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!filterName.trim() || !filterQuery.trim() || (check && !check.ok)) return;
            dispatch(
              `Added filter "${filterName.trim()}"`,
              (w, ctx) =>
                A.addFilter(w, { name: filterName.trim(), query: filterQuery.trim() }, ctx).ws,
            );
            setFilterName('');
            setFilterQuery('');
          }}
        >
          <div className="row">
            <label className="sr-only" htmlFor="new-filter-name">
              Filter name
            </label>
            <input
              id="new-filter-name"
              className="input"
              style={{ flex: 1, minWidth: 140 }}
              value={filterName}
              placeholder="Name (e.g. Urgent this week)"
              onChange={(e) => setFilterName(e.target.value)}
            />
            <label className="sr-only" htmlFor="new-filter-query">
              Filter query
            </label>
            <input
              id="new-filter-query"
              className="input"
              style={{ flex: 2, minWidth: 200 }}
              value={filterQuery}
              placeholder="(p1 | p2) & next 7 days"
              aria-invalid={!!check && !check.ok}
              onChange={(e) => setFilterQuery(e.target.value)}
            />
            <button className="btn" type="submit" disabled={!!check && !check.ok}>
              Add filter
            </button>
          </div>
          {check && !check.ok && (
            <span className="faint" style={{ fontSize: 12 }} role="alert">
              {check.message}
            </span>
          )}
          <span className="faint" style={{ fontSize: 12 }}>
            Operators | & ! ( ) and commas for separate lists. Try #Project, ##Project, /Section,
            @label, p1, today, overdue, no date, recurring, subtask, due before: friday, next 7
            days, search: word, scheduled, unscheduled.
          </span>
        </form>
      </section>
    </div>
  );
}
