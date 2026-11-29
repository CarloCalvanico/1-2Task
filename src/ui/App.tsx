/** App shell: navigation, routing (hash), panels, theme. */
import { useEffect, useState } from 'react';
import type { AppStore, ViewRef } from './store/appStore';
import { StoreContext, useApp, useAppStore, useToday } from './hooks';
import { useShortcuts, defaultsForView } from './shortcuts';
import { Icon, type IconName } from './icons';
import { colorOf, formatTime12 } from './format';
import * as V from '../domain/views';
import {
  TodayView,
  InboxView,
  UpcomingView,
  ProjectView,
  LabelView,
  FilterView,
  SearchView,
  CompletedView,
  BrowseView,
} from './views/ListViews';
import { CalendarView } from './views/CalendarView';
import { BoardView } from './views/BoardView';
import { StatsView } from './views/StatsView';
import { OptionsView } from './views/OptionsView';
import { QuickAdd } from './components/QuickAdd';
import { TaskDetail } from './components/TaskDetail';
import { Toasts } from './components/Toasts';
import { CommandPalette, ShortcutSheet } from './components/Palette';
import { PlanMyDay } from './components/PlanMyDay';
import { formatHHMM, instantToZoned } from '../domain/time';

// ---- hash routing (plain #name only; "settings" is reserved by claude.ai, so it's #options) ----
export function viewToHash(v: ViewRef, labelId?: (name: string) => string | undefined): string {
  switch (v.kind) {
    case 'project':
      return `project-${v.id}`;
    case 'filter':
      return `filter-${v.id}`;
    case 'label': {
      const id = labelId?.(v.name);
      return id ? `label-${id}` : 'browse';
    }
    default:
      return v.kind;
  }
}

export function hashToView(
  hash: string,
  labelName?: (id: string) => string | undefined,
): ViewRef | null {
  const h = hash.replace(/^#/, '');
  if (!h) return null;
  const simple = [
    'inbox',
    'today',
    'upcoming',
    'browse',
    'search',
    'calendar',
    'stats',
    'options',
    'completed',
  ] as const;
  if ((simple as readonly string[]).includes(h)) return { kind: h as (typeof simple)[number] };
  if (h.startsWith('project-')) return { kind: 'project', id: h.slice(8) };
  if (h.startsWith('filter-')) return { kind: 'filter', id: h.slice(7) };
  if (h.startsWith('label-')) {
    const name = labelName?.(h.slice(6));
    return name ? { kind: 'label', name } : null;
  }
  return null;
}

function useHashRouting(store: AppStore) {
  useEffect(() => {
    const labelName = (id: string) => store.getState().history.present.labels[id]?.name;
    const labelId = (name: string) =>
      Object.values(store.getState().history.present.labels).find(
        (l) => l.name.toLowerCase() === name.toLowerCase(),
      )?.id;
    const fromHash = () => {
      try {
        const v = hashToView(window.location.hash, labelName);
        if (v) store.getState().setView(v);
      } catch {
        /* ignore */
      }
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    const unsub = store.subscribe((s, prev) => {
      if (s.view === prev.view) return;
      const h = viewToHash(s.view, labelId);
      try {
        if (window.location.hash.slice(1) !== h) history.replaceState(null, '', `#${h}`);
      } catch {
        /* sandboxed frames may refuse */
      }
    });
    return () => {
      window.removeEventListener('hashchange', fromHash);
      unsub();
    };
  }, [store]);
}

function useTheme() {
  const theme = useApp((s) => s.history.present.settings.theme);
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'system') {
      if (root.dataset.appTheme) {
        delete root.dataset.theme;
        delete root.dataset.appTheme;
      }
    } else {
      root.dataset.theme = theme;
      root.dataset.appTheme = '1';
    }
  }, [theme]);
}

function viewTitle(v: ViewRef, ws: ReturnType<AppStore['getState']>['history']['present']): string {
  switch (v.kind) {
    case 'inbox':
      return 'Inbox';
    case 'today':
      return 'Today';
    case 'upcoming':
      return 'Upcoming';
    case 'project':
      return ws.projects[v.id]?.name ?? 'Project';
    case 'label':
      return `@${v.name}`;
    case 'filter':
      return ws.filters[v.id]?.name ?? 'Filter';
    case 'browse':
      return 'Filters & labels';
    case 'search':
      return 'Search';
    case 'calendar':
      return 'Calendar';
    case 'stats':
      return 'Productivity';
    case 'options':
      return 'Settings';
    case 'completed':
      return 'Completed';
  }
}

const same = (a: ViewRef, b: ViewRef) => JSON.stringify(a) === JSON.stringify(b);

function NavItem({
  view,
  icon,
  label,
  count,
  color,
}: {
  view: ViewRef;
  icon?: IconName;
  label: string;
  count?: number;
  color?: string;
}) {
  const current = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  return (
    <button
      className="nav-item"
      aria-current={same(current, view) ? 'page' : undefined}
      onClick={() => setView(view)}
    >
      {icon ? <Icon name={icon} /> : <span className="dot" style={{ background: color }} />}
      <span
        style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
      >
        {label}
      </span>
      {count ? <span className="count num">{count}</span> : null}
    </button>
  );
}

function Sidebar({ open, onNavigate }: { open: boolean; onNavigate: () => void }) {
  const ws = useApp((s) => s.history.present);
  const { today, nowMinutes, tz } = useToday();
  const t = V.todayView(ws, { today, nowMinutes, timeZone: tz });
  const inbox = Object.values(ws.projects).find((p) => p.isInbox);
  const inboxCount = inbox
    ? V.openTasks(ws).filter((x) => x.projectId === inbox.id && !x.parentId).length
    : 0;
  const projects = Object.values(ws.projects)
    .filter((p) => !p.isInbox && !p.archived)
    .sort((a, b) => a.order - b.order);
  const favorites = [
    ...projects
      .filter((p) => p.favorite)
      .map((p) => ({
        key: p.id,
        view: { kind: 'project', id: p.id } as ViewRef,
        label: p.name,
        color: colorOf(p.color),
      })),
    ...Object.values(ws.filters)
      .filter((f) => f.favorite)
      .map((f) => ({
        key: f.id,
        view: { kind: 'filter', id: f.id } as ViewRef,
        label: f.name,
        color: colorOf(f.color),
      })),
  ];
  return (
    <nav
      className={`sidebar ${open ? 'open' : ''}`}
      aria-label="Main"
      onClick={(e) => (e.target as HTMLElement).closest('.nav-item') && onNavigate()}
    >
      <div className="brand">
        <span className="brand-mark">1·2</span> 1-2Task
      </div>
      <NavItem view={{ kind: 'inbox' }} icon="inbox" label="Inbox" count={inboxCount} />
      <NavItem
        view={{ kind: 'today' }}
        icon="today"
        label="Today"
        count={t.today.length + t.overdue.length}
      />
      <NavItem view={{ kind: 'upcoming' }} icon="upcoming" label="Upcoming" />
      <NavItem view={{ kind: 'calendar' }} icon="calendar" label="Calendar" />
      <NavItem view={{ kind: 'browse' }} icon="browse" label="Filters & labels" />
      <NavItem view={{ kind: 'search' }} icon="search" label="Search" />
      {favorites.length > 0 && <div className="nav-section">Favourites</div>}
      {favorites.map((f) => (
        <NavItem key={`fav-${f.key}`} view={f.view} label={f.label} color={f.color} />
      ))}
      <div className="nav-section">Projects</div>
      {projects.map((p) => (
        <NavItem
          key={p.id}
          view={{ kind: 'project', id: p.id }}
          label={p.name}
          color={colorOf(p.color)}
          count={V.openTasks(ws).filter((x) => x.projectId === p.id && !x.parentId).length}
        />
      ))}
      <div className="nav-section">More</div>
      <NavItem view={{ kind: 'stats' }} icon="stats" label="Productivity" />
      <NavItem view={{ kind: 'completed' }} icon="done" label="Completed" />
      <NavItem view={{ kind: 'options' }} icon="gear" label="Settings" />
    </nav>
  );
}

function SyncBadge() {
  const status = useApp((s) => s.syncStatus);
  const last = useApp((s) => s.sync.lastSyncedAt);
  const label = useApp((s) => s.calendarLabel);
  const error = useApp((s) => s.syncError);
  const syncNow = useApp((s) => s.syncNow);
  const tz = useApp((s) => s.history.present.settings.scheduler.timeZone);
  const lastText = last ? formatTime12(formatHHMM(instantToZoned(last, tz).minutes)) : 'never';
  const connected = useApp((s) => s.calendarConnected);
  const setView = useApp((s) => s.setView);
  const text = !connected
    ? 'Calendar not connected'
    : status === 'syncing'
      ? 'Syncing…'
      : status === 'offline'
        ? 'Offline'
        : status === 'partial'
          ? 'Partly synced'
          : status === 'off'
            ? 'Local only'
            : last
              ? `Synced ${lastText}`
              : 'Not synced yet';
  const tone =
    status === 'offline' || status === 'partial'
      ? 'warn'
      : status === 'off' || status === 'idle'
        ? ''
        : 'ok';
  return (
    <button
      className={`chip ${tone}`}
      style={{ border: 0, cursor: 'pointer' }}
      title={`${label}${error ? ` — ${error}` : ''}. Last synced ${lastText}.`}
      onClick={() => (connected ? void syncNow() : setView({ kind: 'options' }))}
      aria-label={`Calendar sync: ${text}. ${connected ? 'Sync now' : 'Open settings'}`}
    >
      <Icon name="sync" size={12} /> <span className="sync-text">{text}</span>
    </button>
  );
}

function StagedBanner() {
  const staged = useApp((s) => s.staged);
  const apply = useApp((s) => s.applyStaged);
  const discard = useApp((s) => s.discardStaged);
  if (!staged) return null;
  const d = staged.diff;
  return (
    <div className="banner" role="status">
      <span>
        Schedule preview: {d.create.length} new, {d.move.length} moved, {d.delete.length} removed
        blocks.
      </span>{' '}
      <button className="btn small primary" onClick={apply}>
        Apply
      </button>{' '}
      <button className="btn small" onClick={discard}>
        Not now
      </button>
    </div>
  );
}

function Main() {
  const view = useApp((s) => s.view);
  const ws = useApp((s) => s.history.present);
  const layout = useApp((s) =>
    s.view.kind === 'project' ? (s.layouts[s.view.id] ?? 'list') : 'list',
  );
  const setLayout = useApp((s) => s.setLayout);
  const banner = useApp((s) => s.banner);
  const canUndo = useApp((s) => s.history.past.length > 0);
  const undo = useApp((s) => s.undo);
  const [navOpen, setNavOpen] = useState(false);
  const detailOpen = useApp((s) => !!s.detailId && !!s.history.present.tasks[s.detailId]);
  const store = useAppStore();
  const openQuickAdd = useApp((s) => s.openQuickAdd);
  const setView = useApp((s) => s.setView);

  let body;
  switch (view.kind) {
    case 'today':
      body = <TodayView />;
      break;
    case 'inbox':
      body = <InboxView />;
      break;
    case 'upcoming':
      body = <UpcomingView />;
      break;
    case 'project':
      body = layout === 'board' ? <BoardView projectId={view.id} /> : <ProjectView id={view.id} />;
      break;
    case 'label':
      body = <LabelView name={view.name} />;
      break;
    case 'filter':
      body = <FilterView id={view.id} />;
      break;
    case 'browse':
      body = <BrowseView />;
      break;
    case 'search':
      body = <SearchView />;
      break;
    case 'calendar':
      body = <CalendarView />;
      break;
    case 'stats':
      body = <StatsView />;
      break;
    case 'options':
      body = <OptionsView />;
      break;
    case 'completed':
      body = <CompletedView />;
      break;
  }
  const wide = view.kind === 'calendar' || (view.kind === 'project' && layout === 'board');

  return (
    <div className={`app ${detailOpen ? 'with-detail' : ''}`}>
      <Sidebar open={navOpen} onNavigate={() => setNavOpen(false)} />
      {navOpen && (
        <div
          className="overlay"
          style={{ zIndex: 44, padding: 0 }}
          onClick={() => setNavOpen(false)}
          aria-hidden="true"
        />
      )}
      <main className="main" aria-labelledby="view-title">
        {banner && (
          <div className="banner warn" role="status">
            {banner}
          </div>
        )}
        <StagedBanner />
        <header className="topbar">
          <button
            className="icon-btn mobile-only"
            aria-label="Open menu"
            onClick={() => setNavOpen(true)}
            style={{ marginLeft: -8 }}
          >
            <Icon name="menu" />
          </button>
          <h1 id="view-title">{viewTitle(view, ws)}</h1>
          <span className="spacer" />
          {view.kind === 'today' && <PlanMyDay />}
          {view.kind === 'project' && (
            <div className="row" role="group" aria-label="Layout" style={{ gap: 2 }}>
              <button
                className="icon-btn"
                aria-pressed={layout === 'list'}
                aria-label="List layout"
                onClick={() => setLayout(view.id, 'list')}
              >
                <Icon name="list" />
              </button>
              <button
                className="icon-btn"
                aria-pressed={layout === 'board'}
                aria-label="Board layout"
                onClick={() => setLayout(view.id, 'board')}
              >
                <Icon name="board" />
              </button>
            </div>
          )}
          <SyncBadge />
          <button className="icon-btn" aria-label="Undo" disabled={!canUndo} onClick={undo}>
            <Icon name="undo" />
          </button>
        </header>
        <div className="content" id="main-content">
          <div className="content-inner" style={wide ? { maxWidth: 'none' } : undefined}>
            {body}
          </div>
        </div>
      </main>
      <TaskDetail />
      <button
        className="fab"
        aria-label="Add task"
        onClick={() => openQuickAdd(defaultsForView(store))}
      >
        <Icon name="plus" size={26} />
      </button>
      <nav className="bottom-nav" aria-label="Sections">
        {(
          [
            ['inbox', 'inbox', 'Inbox'],
            ['today', 'today', 'Today'],
            ['upcoming', 'upcoming', 'Upcoming'],
            ['calendar', 'calendar', 'Calendar'],
            ['browse', 'browse', 'Browse'],
          ] as const
        ).map(([kind, icon, label]) => (
          <button
            key={kind}
            aria-current={view.kind === kind ? 'page' : undefined}
            onClick={() => setView({ kind })}
          >
            <Icon name={icon} size={22} />
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}

export function App({ store }: { store: AppStore }) {
  return (
    <StoreContext.Provider value={store}>
      <Shell store={store} />
    </StoreContext.Provider>
  );
}

function Shell({ store }: { store: AppStore }) {
  const ready = useApp((s) => s.ready);
  useShortcuts(store);
  useHashRouting(store);
  useTheme();
  if (!ready) {
    return (
      <div className="empty" style={{ height: '100%' }} role="status">
        <strong>1-2Task</strong>
        <span>Loading your tasks…</span>
      </div>
    );
  }
  return (
    <>
      <a className="sr-only" href="#main-content">
        Skip to tasks
      </a>
      <Main />
      <QuickAdd />
      <CommandPalette />
      <ShortcutSheet />
      <Toasts />
    </>
  );
}
