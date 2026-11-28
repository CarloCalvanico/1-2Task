/**
 * The app store (zustand, vanilla so it can be tested without React).
 *
 * - Every user change goes through `dispatch(label, fn)`: it commits to the undo history, re-plans
 *   synchronously, persists (debounced) and asks for a sync (debounced).
 * - Automatic changes (re-planning, sync pulls, reminder bookkeeping) `amend` the present state, so
 *   they never create undo steps.
 * - A sync pass runs from a base snapshot; if the user kept editing meanwhile, the result is merged
 *   three-way at entity level (mergeWorkspaces), then re-planned.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Block, ID, ISODate, Task, Workspace } from '../../domain/models';
import { defaultWorkspace } from '../../domain/factory';
import * as A from '../../domain/actions';
import type { ActionCtx, QuickAddDefaults } from '../../domain/actions';
import {
  canRedo,
  canUndo,
  commit,
  createHistory,
  redo,
  redoLabel,
  undo,
  undoLabel,
  type History,
} from '../../domain/undo';
import { mergeWorkspaces } from '../../domain/merge';
import { dueReminders, markFired } from '../../domain/reminders';
import { todayIn } from '../../domain/time';
import { replanWorkspace } from '../../scheduler/replan';
import type { BusyInterval, PlanResult } from '../../scheduler/types';
import {
  backoffMs,
  emptySyncState,
  runSync,
  type SyncState,
  type SyncStatus,
} from '../../sync/engine';
import { busyFromEvents } from '../../sync/reconcile';
import type { BusyApi, CalendarApi } from '../../sync/types';
import type { WorkspaceStorage } from '../../platform/storage/types';
import type { AiApi } from '../../platform/ai/ai';
import { NoneAi } from '../../platform/ai/ai';

export interface Services {
  storage: WorkspaceStorage;
  calendar: CalendarApi | null;
  busy: BusyApi | null;
  ai: AiApi;
  now: () => Date;
  /** Shows a system notification; returns false when not permitted/available. */
  notify?: (title: string, body: string) => boolean;
  /** Shown when data is kept only locally (e.g. artifact without the db capability). */
  banner?: string | null;
  calendarLabel?: string;
  /** Interactive calendar connection (web: Google sign-in). Resolves true when connected. */
  connect?: () => Promise<boolean>;
  /** Offers a file to the viewer; resolves false when the page can't (then the UI shows copyable text). */
  download?: (filename: string, text: string, mime: string) => Promise<boolean>;
  /** Mode the app runs in. */
  mode?: 'artifact' | 'web';
}

export type ViewRef =
  | { kind: 'inbox' }
  | { kind: 'today' }
  | { kind: 'upcoming' }
  | { kind: 'project'; id: ID }
  | { kind: 'label'; name: string }
  | { kind: 'filter'; id: ID }
  | { kind: 'browse' }
  | { kind: 'search' }
  | { kind: 'calendar' }
  | { kind: 'stats' }
  | { kind: 'options' }
  | { kind: 'completed' };

export interface Toast {
  id: string;
  message: string;
  kind: 'info' | 'undo' | 'error' | 'reminder';
  at: number;
}

export type SyncUiStatus = 'idle' | 'syncing' | SyncStatus;

export interface AppState {
  ready: boolean;
  history: History<Workspace>;
  sync: SyncState;
  syncStatus: SyncUiStatus;
  syncError: string | null;
  plan: PlanResult | null;
  /** A staged plan waiting for the user (preview-first mode). */
  staged: PlanResult | null;
  banner: string | null;
  calendarLabel: string;
  toasts: Toast[];
  view: ViewRef;
  detailId: ID | null;
  quickAdd: { open: boolean; defaults: QuickAddDefaults };
  palette: boolean;
  shortcuts: boolean;
  selection: ID[];
  focusId: ID | null;
  layouts: Record<string, 'list' | 'board'>;
  calendarMode: 'day' | 'week';
  calendarDate: ISODate | null;
  searchQuery: string;
  aiAvailable: boolean;
  /** Busy time from the last sync (Google owner calendars + Outlook), for the calendar view. */
  busy: BusyInterval[];
  calendarConnected: boolean;
  mode: 'artifact' | 'web';
}

export interface AppActions {
  init(): Promise<void>;
  ws(): Workspace;
  ctx(): ActionCtx;
  dispatch(
    label: string,
    fn: (ws: Workspace, ctx: ActionCtx) => Workspace,
    opts?: { toast?: boolean },
  ): void;
  amend(fn: (ws: Workspace) => Workspace): void;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  replan(): void;
  applyStaged(): void;
  discardStaged(): void;
  syncNow(): Promise<void>;
  requestSync(delayMs?: number): void;
  tick(): void;
  start(): () => void;
  flush(): Promise<void>;
  setView(v: ViewRef): void;
  openDetail(id: ID | null): void;
  openQuickAdd(defaults?: QuickAddDefaults): void;
  closeQuickAdd(): void;
  setPalette(open: boolean): void;
  setShortcuts(open: boolean): void;
  setFocus(id: ID | null): void;
  toggleSelect(id: ID): void;
  clearSelection(): void;
  setLayout(projectId: ID, layout: 'list' | 'board'): void;
  setCalendar(mode: 'day' | 'week', date: ISODate | null): void;
  setSearch(q: string): void;
  toast(message: string, kind?: Toast['kind']): void;
  dismissToast(id: string): void;
  moveBlockByUser(blockId: ID, start: string, end: string): void;
  scheduleTaskAt(taskId: ID, start: string, end: string): void;
  ai(): AiApi;
  connectCalendar(): Promise<boolean>;
  download(filename: string, text: string, mime?: string): Promise<boolean>;
}

export type AppStore = StoreApi<AppState & AppActions>;

const SAVE_DEBOUNCE_MS = 400;
const SYNC_DEBOUNCE_MS = 1500;
const TOAST_MAX = 2;
let toastSeq = 0;

function changedBlockIds(before: Record<ID, Block>, after: Record<ID, Block>): ID[] {
  const out: ID[] = [];
  for (const [id, b] of Object.entries(after)) {
    const p = before[id];
    if (!p || p.start !== b.start || p.end !== b.end) out.push(id);
  }
  return out;
}

export function createAppStore(services: Services): AppStore {
  const ai = services.ai ?? new NoneAi();
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let savePromise: Promise<void> = Promise.resolve();
  let syncing: Promise<void> | null = null;
  let syncAgain = false;
  let busyCache: BusyInterval[] = [];

  const store = createStore<AppState & AppActions>()((set, get) => {
    const nowIso = () => services.now().toISOString();

    const scheduleSave = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        void persist();
      }, SAVE_DEBOUNCE_MS);
    };

    const persist = () => {
      const { history, sync } = get();
      savePromise = savePromise
        .then(() => services.storage.save({ ws: history.present, sync }))
        .catch(() =>
          get().toast("Couldn't save your changes. They're kept in this tab for now.", 'error'),
        );
      return savePromise;
    };

    /** Re-plan the present (never an undo step); marks moved blocks for conflict resolution. */
    const replanPresent = (ws: Workspace): Workspace => {
      const r = replanWorkspace(ws, busyCache, services.now());
      const preview = ws.settings.scheduler.previewFirst;
      const hasDiff =
        r.result.diff.create.length + r.result.diff.move.length + r.result.diff.delete.length > 0;
      set({ plan: r.result, staged: preview && hasDiff ? r.result : null });
      if (r.ws !== ws) {
        const at = nowIso();
        const sync = get().sync;
        const localChangedAt = { ...sync.localChangedAt };
        for (const id of changedBlockIds(ws.blocks, r.ws.blocks)) localChangedAt[id] = at;
        set({ sync: { ...sync, localChangedAt } });
      }
      return r.ws;
    };

    const setPresent = (ws: Workspace) => {
      const h = get().history;
      if (ws === h.present) return;
      set({ history: { ...h, present: ws } });
    };

    return {
      ready: false,
      history: createHistory(defaultWorkspace(new Date(0).toISOString())),
      sync: emptySyncState(),
      syncStatus: 'idle',
      syncError: null,
      plan: null,
      staged: null,
      banner: services.banner ?? null,
      calendarLabel:
        services.calendarLabel ?? (services.calendar ? 'Google Calendar' : 'Not connected'),
      toasts: [],
      view: { kind: 'today' },
      detailId: null,
      quickAdd: { open: false, defaults: {} },
      palette: false,
      shortcuts: false,
      selection: [],
      focusId: null,
      layouts: {},
      calendarMode: 'week',
      calendarDate: null,
      searchQuery: '',
      aiAvailable: ai.available,
      busy: [],
      calendarConnected: !!services.calendar && services.mode !== 'web',
      mode: services.mode ?? 'web',

      async init() {
        let loaded = null;
        try {
          loaded = await services.storage.load();
        } catch {
          set({ banner: "Couldn't load your saved tasks; starting fresh in this tab." });
        }
        const ws = loaded?.ws ?? defaultWorkspace(nowIso());
        set({ history: createHistory(ws), sync: { ...emptySyncState(), ...(loaded?.sync ?? {}) } });
        busyCache = busyFromEvents(
          Object.values(get().sync.snapshot),
          get().sync.links,
          get().sync.imported,
        );
        set({ busy: busyCache });
        setPresent(replanPresent(get().history.present));
        set({ ready: true });
        if (!loaded) scheduleSave();
      },

      ws: () => get().history.present,
      ctx: () => ({ now: nowIso() }),

      dispatch(label, fn, opts = {}) {
        const h = get().history;
        const next = fn(h.present, { now: nowIso() });
        if (next === h.present) return;
        const planned = replanPresent(next);
        set({ history: commit(h, planned, label) });
        if (opts.toast !== false) get().toast(label, 'undo');
        scheduleSave();
        get().requestSync();
      },

      amend(fn) {
        const h = get().history;
        const next = fn(h.present);
        if (next === h.present) return;
        setPresent(next);
        scheduleSave();
      },

      undo() {
        const h = get().history;
        if (!canUndo(h)) return;
        const label = undoLabel(h);
        const u = undo(h);
        set({ history: { ...u, present: replanPresent(u.present) } });
        get().toast(`Undid: ${label}`, 'info');
        scheduleSave();
        get().requestSync();
      },

      redo() {
        const h = get().history;
        if (!canRedo(h)) return;
        const label = redoLabel(h);
        const r = redo(h);
        set({ history: { ...r, present: replanPresent(r.present) } });
        get().toast(`Redid: ${label}`, 'info');
        scheduleSave();
        get().requestSync();
      },

      canUndo: () => canUndo(get().history),
      canRedo: () => canRedo(get().history),

      replan() {
        setPresent(replanPresent(get().history.present));
        scheduleSave();
      },

      applyStaged() {
        const h = get().history;
        const r = replanWorkspace(h.present, busyCache, services.now(), { forceApply: true });
        set({
          history: commit(h, r.ws, 'Applied the schedule changes'),
          staged: null,
          plan: r.result,
        });
        get().toast('Applied the schedule changes', 'undo');
        scheduleSave();
        get().requestSync(0);
      },

      discardStaged() {
        set({ staged: null });
      },

      requestSync(delayMs = SYNC_DEBOUNCE_MS) {
        if (!services.calendar && !services.busy) return;
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
          syncTimer = null;
          void get().syncNow();
        }, delayMs);
      },

      async syncNow() {
        if (syncing) {
          syncAgain = true;
          return syncing;
        }
        syncing = (async () => {
          set({ syncStatus: 'syncing' });
          const base = get().history.present;
          try {
            const out = await runSync(base, get().sync, {
              calendar: services.calendar,
              busy: services.busy,
              now: services.now,
              plan: (ws, busy, now) => {
                busyCache = busy;
                set({ busy });
                return replanWorkspace(ws, busy, now);
              },
            });
            const latest = get().history.present;
            const merged =
              latest === base ? out.ws : replanPresent(mergeWorkspaces(base, latest, out.ws));
            // Keep change stamps the user made while the sync ran.
            const localChangedAt = { ...out.state.localChangedAt, ...get().sync.localChangedAt };
            set({
              sync: { ...out.state, localChangedAt },
              syncStatus: out.status,
              syncError: out.errors[0] ?? null,
              plan: out.plan ?? get().plan,
            });
            setPresent(merged);
            if (merged.settings.scheduler.previewFirst && out.plan) {
              const d = out.plan.diff;
              set({ staged: d.create.length + d.move.length + d.delete.length ? out.plan : null });
            }
            scheduleSave();
          } catch (e) {
            set({ syncStatus: 'offline', syncError: e instanceof Error ? e.message : String(e) });
          } finally {
            syncing = null;
          }
          if (syncAgain) {
            syncAgain = false;
            get().requestSync(0);
          }
        })();
        return syncing;
      },

      /** Periodic work: reminders, missed blocks (re-plan). */
      tick() {
        const ws = get().history.present;
        const tz = ws.settings.scheduler.timeZone;
        const due = dueReminders(Object.values(ws.tasks), services.now(), tz, 2);
        if (due.length) {
          let next = ws;
          for (const r of due) {
            const shown = services.notify?.('Reminder', r.title) ?? false;
            if (!shown) get().toast(`Reminder: ${r.title}`, 'reminder');
            const t = next.tasks[r.taskId];
            if (t) next = { ...next, tasks: { ...next.tasks, [t.id]: markFired(t, r.reminderId) } };
          }
          get().amend(() => next);
        }
        get().replan();
      },

      start() {
        const intervals: ReturnType<typeof setInterval>[] = [];
        intervals.push(setInterval(() => get().tick(), 30_000));
        let pollTimer: ReturnType<typeof setTimeout> | null = null;
        const poll = () => {
          const ws = get().history.present;
          const failures = get().sync.failures;
          const delay = Math.max(ws.settings.sync.pollMinutes * 60_000, backoffMs(failures));
          pollTimer = setTimeout(async () => {
            if (typeof document === 'undefined' || document.visibilityState === 'visible')
              await get().syncNow();
            poll();
          }, delay);
        };
        const onVisible = () => {
          if (document.visibilityState === 'visible') {
            get().tick();
            get().requestSync(0);
          }
        };
        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', onVisible);
          window.addEventListener('focus', onVisible);
        }
        get().requestSync(0);
        poll();
        return () => {
          intervals.forEach(clearInterval);
          if (pollTimer) clearTimeout(pollTimer);
          if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', onVisible);
          }
        };
      },

      async flush() {
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
          await persist();
        }
        await savePromise;
        if (syncing) await syncing;
      },

      setView(view) {
        set({ view, selection: [], focusId: null });
      },
      openDetail(detailId) {
        set({ detailId });
      },
      openQuickAdd(defaults = {}) {
        set({ quickAdd: { open: true, defaults } });
      },
      closeQuickAdd() {
        set({ quickAdd: { open: false, defaults: {} } });
      },
      setPalette(palette) {
        set({ palette });
      },
      setShortcuts(shortcuts) {
        set({ shortcuts });
      },
      setFocus(focusId) {
        set({ focusId });
      },
      toggleSelect(id) {
        const s = get().selection;
        set({ selection: s.includes(id) ? s.filter((x) => x !== id) : [...s, id] });
      },
      clearSelection() {
        set({ selection: [] });
      },
      setLayout(projectId, layout) {
        set({ layouts: { ...get().layouts, [projectId]: layout } });
      },
      setCalendar(calendarMode, calendarDate) {
        set({ calendarMode, calendarDate });
      },
      setSearch(searchQuery) {
        set({ searchQuery });
      },

      toast(message, kind = 'info') {
        const t: Toast = { id: `toast-${++toastSeq}`, message, kind, at: Date.now() };
        set({ toasts: [...get().toasts, t].slice(-TOAST_MAX) });
      },
      dismissToast(id) {
        set({ toasts: get().toasts.filter((t) => t.id !== id) });
      },

      moveBlockByUser(blockId, start, end) {
        const b = get().history.present.blocks[blockId];
        if (!b) return;
        const task = get().history.present.tasks[b.taskId];
        get().dispatch(`Moved "${task?.title ?? 'block'}"`, (ws) =>
          A.moveBlock(ws, blockId, start, end),
        );
        const sync = get().sync;
        set({ sync: { ...sync, localChangedAt: { ...sync.localChangedAt, [blockId]: nowIso() } } });
      },

      scheduleTaskAt(taskId, start, end) {
        const task: Task | undefined = get().history.present.tasks[taskId];
        if (!task) return;
        const id = `m-${taskId}-${Math.floor(Date.parse(start) / 60000).toString(36)}`;
        get().dispatch(`Scheduled "${task.title}"`, (ws, ctx) =>
          A.upsertBlock(A.setAutoSchedule(ws, taskId, true, ctx), {
            id,
            taskId,
            start,
            end,
            pinned: false,
            locked: true,
            source: 'manual',
            busy: true,
          }),
        );
      },

      ai: () => ai,

      async connectCalendar() {
        if (!services.connect) return get().calendarConnected;
        try {
          const ok = await services.connect();
          set({ calendarConnected: ok });
          if (ok) {
            get().toast('Connected to Google Calendar', 'info');
            get().requestSync(0);
          }
          return ok;
        } catch (e) {
          get().toast(`Couldn't connect: ${e instanceof Error ? e.message : String(e)}`, 'error');
          return false;
        }
      },

      async download(filename, text, mime = 'application/json') {
        if (!services.download) return false;
        try {
          return await services.download(filename, text, mime);
        } catch {
          return false;
        }
      },
    };
  });

  return store;
}

/** Local "today" for the store's workspace. */
export function storeToday(store: AppStore, now: Date): ISODate {
  return todayIn(store.getState().history.present.settings.scheduler.timeZone, now);
}
