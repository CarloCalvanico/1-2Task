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
import { mergeWorkspaces, revertChange } from '../../domain/merge';
import { dueReminders, markFired } from '../../domain/reminders';
import { todayIn } from '../../domain/time';
import { replanWorkspace } from '../../scheduler/replan';
import type { BusyInterval, PlanResult } from '../../scheduler/types';
import type { DownloadFn, DownloadResult } from '../../platform/download';
import {
  backoffMs,
  emptySyncState,
  mergeSyncThreeWay,
  retryAllowed,
  runSync,
  type SyncState,
  type SyncStatus,
} from '../../sync/engine';
import { busyFromEvents } from '../../sync/reconcile';
import type { BusyApi, CalendarApi } from '../../sync/types';
import type { Persisted, WorkspaceStorage } from '../../platform/storage/types';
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
  download?: DownloadFn;
  /** Web: whether the Google sign-in is still valid (false once the token expired). */
  connectionValid?: () => boolean;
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
  /** For undo toasts: the step's sequence number; Undo shows only while it is `undoTop`. */
  depth?: number;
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
  /** Single-key shortcuts (Q, E, 1–4 …) can be turned off (WCAG 2.1.4). */
  shortcutsEnabled: boolean;
  /** Sequence number of the newest step that Undo would revert (0 = none); undo toasts carry theirs. */
  undoTop: number;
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
  toast(message: string, kind?: Toast['kind'], depth?: number): void;
  dismissToast(id: string): void;
  moveBlockByUser(blockId: ID, start: string, end: string): void;
  scheduleTaskAt(taskId: ID, start: string, end: string): void;
  ai(): AiApi;
  connectCalendar(): Promise<boolean>;
  download(filename: string, text: string, mime?: string): Promise<DownloadResult>;
  scheduleMany(blocks: { taskId: ID; start: string; end: string }[], label: string): void;
  setShortcutsEnabled(on: boolean): void;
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

function diffSignature(r: PlanResult): string {
  const d = r.diff;
  return JSON.stringify([
    d.create.map((b) => `${b.id}@${b.start}`),
    d.move.map((m) => `${m.after.id}@${m.after.start}`),
    d.delete.map((b) => b.id),
  ]);
}

function readPref(key: string, fallback: string): string {
  try {
    return typeof localStorage !== 'undefined' ? (localStorage.getItem(key) ?? fallback) : fallback;
  } catch {
    return fallback;
  }
}

/** Per-viewer UI conveniences (layouts, calendar mode, shortcuts); never workspace data. */
function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked or unavailable: the preference just isn't remembered */
  }
}

function readLayouts(): Record<string, 'list' | 'board'> {
  try {
    const raw: unknown = JSON.parse(readPref('1-2task:layouts', '{}'));
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(
      Object.entries(raw).filter(([, v]) => v === 'list' || v === 'board'),
    ) as Record<string, 'list' | 'board'>;
  } catch {
    return {};
  }
}

export function createAppStore(services: Services): AppStore {
  const ai = services.ai ?? new NoneAi();
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let savePromise: Promise<void> = Promise.resolve();
  let syncing: Promise<void> | null = null;
  let syncAgain = false;
  let busyCache: BusyInterval[] = [];
  /**
   * One entry per undoable step, aligned with history.past: the state the user's change started
   * from, the state it produced (before the re-plan), and a sequence number that only goes up.
   * Undo/redo revert exactly this pair on top of the present, so automatic changes made since
   * (sync pulls, imports, re-plans) are kept.
   */
  type Step = { before: Workspace; after: Workspace; seq: number };
  let steps: Step[] = [];
  /** Undone steps, aligned with history.future. */
  let redoSteps: Step[] = [];
  let seqCounter = 0;
  /** Saving is blocked when the saved state couldn't be read (never overwrite it with defaults). */
  let saveBlocked = false;
  let dismissedSig: string | null = null;
  /**
   * Several tabs or devices: one holds the storage lease (the leader) and syncs the calendar.
   * Others follow: on the artifact db (saved entity by entity) they keep saving their edits but
   * never the sync state; on a whole-document store (IndexedDB) a second tab is read-only.
   */
  // One id per page load: every tab (a duplicated one too) competes on its own. On page exit the
  // lease is shortened (best effort), so a reload takes over right away.
  const holderId = `h-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
  const leased = !!services.storage.acquireLease;
  /** With a lease-capable storage, a device follows until it gets a definite "yes". */
  let isLeader = !leased;
  /** The lease is only trusted until shortly before it expires (a hidden tab stops renewing). */
  let leaseValidUntil = leased ? 0 : Number.POSITIVE_INFINITY;
  /** Set when this device just took over: it adopts the stored records before its first pass. */
  let becameLeader = false;
  let readOnlyTab = false;
  /** State as last loaded from or saved to storage (base for merging others' changes). */
  let lastStored: Persisted | null = null;
  /** Lease calls run one at a time (one write at a time per db document). */
  let roleChain: Promise<void> = Promise.resolve();
  let tickCount = 0;

  const store = createStore<AppState & AppActions>()((set, get) => {
    const nowIso = () => services.now().toISOString();

    const scheduleSave = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        void persist();
      }, SAVE_DEBOUNCE_MS);
    };

    /** Leading right now: holds an unexpired lease and has adopted the stored records. */
    const leadingNow = () => isLeader && !becameLeader && Date.now() < leaseValidUntil;

    const persist = () => {
      if (saveBlocked || readOnlyTab) return savePromise;
      savePromise = savePromise
        .then(async () => {
          // Read the state when this save runs, not when it was queued: a create attempt recorded
          // in between must be in it (or the diff would delete the stored record).
          if (saveBlocked || readOnlyTab) return;
          const { history, sync } = get();
          const ws = history.present;
          // Per-entry records are always saved as diffs; the rest of the sync state only by the
          // leader. A follower doesn't save its re-plan of auto-placed blocks (the leader owns
          // them) — except with preview-first on, where only Apply (a user step) changes blocks.
          const opts =
            !services.storage.acquireLease || leadingNow()
              ? {}
              : { sync: false, autoBlocks: ws.settings.scheduler.previewFirst };
          await services.storage.save({ ws, sync }, opts);
          lastStored = { ws, sync };
        })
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
      set({ plan: r.result, staged: preview && hasDiff ? stageable(r.result) : null });
      if (r.ws !== ws) {
        const at = nowIso();
        const sync = get().sync;
        const localChangedAt = { ...sync.localChangedAt };
        for (const id of changedBlockIds(ws.blocks, r.ws.blocks)) localChangedAt[id] = at;
        set({ sync: { ...sync, localChangedAt } });
      }
      return r.ws;
    };

    /** The preview to show, unless the user dismissed this exact set of changes. */
    const stageable = (p: PlanResult): PlanResult | null =>
      diffSignature(p) !== dismissedSig ? p : null;

    /** Record a new undoable step (after `commit`) and return its sequence number. */
    const pushStep = (
      committed: History<Workspace>,
      before: Workspace,
      after: Workspace,
    ): number => {
      const seq = ++seqCounter;
      steps.push({ before, after, seq });
      while (steps.length > committed.past.length) steps.shift();
      redoSteps = [];
      set({ history: committed, undoTop: seq });
      return seq;
    };

    /** Present after an undo/redo: re-planned, with the blocks it put back stamped for sync. */
    const applyRevert = (from: Workspace, reverted: Workspace): Workspace => {
      const at = nowIso();
      const ids = changedBlockIds(from.blocks, reverted.blocks);
      if (ids.length) {
        const sync = get().sync;
        const localChangedAt = { ...sync.localChangedAt };
        for (const id of ids) localChangedAt[id] = at;
        set({ sync: { ...sync, localChangedAt } });
      }
      return replanPresent(reverted);
    };

    /**
     * Calendar work is allowed only when (a) this tab can save (otherwise links to events it
     * creates would be lost) and (b) on the web, the user has connected Google from a click.
     */
    const canSync = (): boolean => {
      if (!services.calendar && !services.busy) return false;
      if (saveBlocked || readOnlyTab) return false;
      return !(services.mode === 'web' && !get().calendarConnected);
    };

    const OTHER_TAB =
      '1-2Task is open in another tab. Changes here are not saved: use that tab, or close it and reload this one.';

    /** Takes or renews the lease; switches between leader and follower. A lease error keeps the role. */
    const updateRole = () =>
      (roleChain = roleChain
        .then(async () => {
          const st = services.storage;
          if (!st.acquireLease) return;
          // Short leases, renewed every minute and every pass: a closed or hidden tab hands over
          // within about two minutes.
          const ttl = st.wholeDocument ? 90_000 : 120_000;
          const asked = Date.now();
          const got = await st.acquireLease(holderId, ttl).catch(() => null);
          if (got === null) return; // unknown (network, quota): keep the current role
          // A takeover (adopt the stored state first): newly leading, or leading again after the
          // lease had lapsed (another device may have led in between).
          if (got && (!isLeader || asked >= leaseValidUntil)) becameLeader = true;
          isLeader = got;
          leaseValidUntil = got ? asked + ttl - 10_000 : 0;
          if (st.wholeDocument) becameLeader = false; // one writer per browser: nothing to adopt
          if (!st.wholeDocument) return;
          if (!got && !readOnlyTab) {
            readOnlyTab = true;
            set({ banner: OTHER_TAB });
          } else if (got && readOnlyTab) {
            // The other tab went away: start again from what it saved (this tab's edits weren't saved).
            readOnlyTab = false;
            becameLeader = false;
            const stored = await st.load().catch(() => null);
            if (stored) {
              steps = [];
              redoSteps = [];
              lastStored = stored;
              set({
                history: createHistory(stored.ws),
                sync: { ...emptySyncState(), ...stored.sync },
                undoTop: 0,
              });
              setPresent(replanPresent(get().history.present));
            }
            set({ banner: null });
          }
        })
        // One failure must not stop later role updates (the chain would stay rejected).
        .catch(() => {}));

    /** Busy time known without a pass: the stored busy intervals and linked/imported events. */
    const rebuildBusy = () => {
      const sync = get().sync;
      busyCache = [
        ...busyFromEvents(Object.values(sync.snapshot), sync.links, sync.imported),
        ...(sync.busy ?? []),
      ];
      set({ busy: busyCache });
    };

    /**
     * Before every pass (and on followers' polls): fold in what other devices stored since this one
     * last loaded or saved — a three-way merge of the workspace (entity level) and of the sync
     * records (entry level). Resolves false when storage couldn't be read: then no pass may run on
     * this device's older copy.
     */
    const refreshFromStorage = async (): Promise<boolean> => {
      if (services.storage.wholeDocument || !services.storage.acquireLease) return true;
      let stored: Persisted | null;
      try {
        await savePromise; // our own save first, so the read and the merge base agree
        stored = await services.storage.load({ fresh: true });
      } catch {
        return false;
      }
      if (!stored) {
        becameLeader = false; // nothing stored yet: nothing to adopt
        return true;
      }
      const present = get().history.present;
      const base = lastStored ?? { ws: present, sync: get().sync };
      const merged = mergeWorkspaces(base.ws, present, stored.ws);
      const sync = mergeSyncThreeWay(base.sync, get().sync, stored.sync, {
        adoptScalars: !isLeader || becameLeader,
      });
      lastStored = stored;
      becameLeader = false;
      set({ sync });
      rebuildBusy();
      setPresent(replanPresent(merged));
      scheduleSave();
      return true;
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
      layouts: readLayouts(),
      calendarMode: readPref('1-2task:calendarMode', 'week') === 'day' ? 'day' : 'week',
      calendarDate: null,
      searchQuery: '',
      aiAvailable: ai.available,
      busy: [],
      calendarConnected: !!services.calendar && services.mode !== 'web',
      shortcutsEnabled: readPref('1-2task:shortcuts', '1') !== '0',
      undoTop: 0,
      mode: services.mode ?? 'web',

      async init() {
        let loaded = null;
        let failed = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            loaded = await services.storage.load();
            failed = false;
            break;
          } catch {
            failed = true;
            // One retry after a short randomized delay (transient store errors).
            if (attempt === 0) await new Promise((r) => setTimeout(r, 300 + Math.random() * 500));
          }
        }
        if (failed) {
          saveBlocked = true;
          set({
            banner:
              "Couldn't load your saved tasks. Changes in this tab won't be saved until you reload the page.",
          });
        }
        const ws = loaded?.ws ?? defaultWorkspace(nowIso());
        set({ history: createHistory(ws), sync: { ...emptySyncState(), ...(loaded?.sync ?? {}) } });
        steps = [];
        redoSteps = [];
        dismissedSig = null;
        set({ undoTop: 0 });
        // Busy time known before the first pass: linked/imported events plus the busy time the
        // last good pass saw (meetings), so the first plan doesn't land on them.
        busyCache = [
          ...busyFromEvents(
            Object.values(get().sync.snapshot),
            get().sync.links,
            get().sync.imported,
          ),
          ...(get().sync.busy ?? []),
        ];
        set({ busy: busyCache });
        lastStored = loaded ?? null;
        await updateRole();
        if (leased && typeof window !== 'undefined')
          window.addEventListener('pagehide', () => {
            // Hand over at once only when nothing is in flight; otherwise the lease just expires.
            if (isLeader && !syncing && !saveTimer) void services.storage.releaseLease?.(holderId);
          });
        setPresent(replanPresent(get().history.present));
        set({ ready: true });
        if (!loaded && !failed) scheduleSave();
      },

      ws: () => get().history.present,
      ctx: () => ({ now: nowIso() }),

      dispatch(label, fn, opts = {}) {
        const h = get().history;
        const next = fn(h.present, { now: nowIso() });
        if (next === h.present) return;
        const planned = replanPresent(next);
        const committed = commit(h, planned, label);
        if (committed === h) return;
        // Undo reverts the user's change (h.present → next), not what the scheduler did after
        // it: the re-plan that follows an undo recomputes the blocks anyway.
        const seq = pushStep(committed, h.present, next);
        if (opts.toast !== false) get().toast(label, 'undo', seq);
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
        const step = steps.pop();
        const u = undo(h);
        const reverted = step
          ? revertChange(h.present, step.before, step.after, nowIso())
          : u.present;
        if (step) redoSteps.unshift(step);
        set({
          history: { ...u, present: applyRevert(h.present, reverted) },
          undoTop: steps[steps.length - 1]?.seq ?? 0,
        });
        get().toast(`Undid: ${label}`, 'info');
        scheduleSave();
        get().requestSync();
      },

      redo() {
        const h = get().history;
        if (!canRedo(h)) return;
        const label = redoLabel(h);
        const step = redoSteps.shift();
        const r = redo(h);
        const reapplied = step
          ? revertChange(h.present, step.after, step.before, nowIso())
          : r.present;
        if (step) steps.push(step);
        set({
          history: { ...r, present: applyRevert(h.present, reapplied) },
          undoTop: step?.seq ?? get().undoTop,
        });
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
        const committed = r.ws === h.present ? h : commit(h, r.ws, 'Applied the schedule changes');
        if (committed === h) {
          set({ staged: null, plan: r.result });
          return;
        }
        const seq = pushStep(committed, h.present, r.ws);
        set({ staged: null, plan: r.result });
        get().toast('Applied the schedule changes', 'undo', seq);
        scheduleSave();
        get().requestSync(0);
      },

      discardStaged() {
        const staged = get().staged;
        if (staged) dismissedSig = diffSignature(staged);
        set({ staged: null });
      },

      requestSync(delayMs = SYNC_DEBOUNCE_MS) {
        if (!canSync()) return;
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
          syncTimer = null;
          void get().syncNow();
        }, delayMs);
      },

      async syncNow() {
        if (!canSync()) {
          if (saveBlocked && (services.calendar || services.busy))
            set({
              syncStatus: 'offline',
              syncError: "Sync is paused because this tab can't save. Reload the page.",
            });
          return;
        }
        if (syncing) {
          syncAgain = true;
          return syncing;
        }
        syncing = (async () => {
          if (services.storage.acquireLease) {
            await updateRole();
            if (!(await refreshFromStorage())) {
              // Never run a pass on an old copy: links another device made could be missing.
              set({ syncError: "Couldn't read the saved data. Trying again shortly." });
              syncing = null;
              return;
            }
            if (!leadingNow()) {
              // Another tab or device holds the lease and syncs; this one follows its records.
              set({ syncStatus: get().sync.lastSyncedAt ? 'ok' : get().syncStatus });
              syncing = null;
              return;
            }
          }
          set({ syncStatus: 'syncing' });
          const base = get().history.present;
          const startedAt = nowIso();
          try {
            const out = await runSync(base, get().sync, {
              calendar: services.calendar,
              busy: services.busy,
              // With several devices: store each create attempt before calling the calendar, and
              // stop writing as soon as the lease is no longer ours.
              beforeCreate:
                leased && services.storage.writePendingCreate
                  ? async (id, at) => {
                      // Also in the store's state, so a save during the pass keeps the record.
                      const sync = get().sync;
                      set({
                        sync: { ...sync, pendingCreates: { ...sync.pendingCreates, [id]: at } },
                      });
                      await services.storage.writePendingCreate!(id, at);
                    }
                  : undefined,
              canWrite: leased ? () => leadingNow() : undefined,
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
            // Keep change stamps the user made while the sync ran (only those; pruned ones stay pruned).
            const localChangedAt = { ...out.state.localChangedAt };
            for (const [k, v] of Object.entries(get().sync.localChangedAt))
              if (v >= startedAt) localChangedAt[k] = v;
            set({
              sync: { ...out.state, localChangedAt },
              syncStatus: out.status,
              syncError: out.errors[0] ?? null,
              plan: out.plan ?? get().plan,
            });
            setPresent(merged);
            if (services.connectionValid && !services.connectionValid())
              set({
                calendarConnected: false,
                syncError: 'Google sign-in expired. Click Connect in Settings to keep syncing.',
              });
            if (merged.settings.scheduler.previewFirst && out.plan) {
              const d = out.plan.diff;
              set({
                staged:
                  d.create.length + d.move.length + d.delete.length ? stageable(out.plan) : null,
              });
            }
            // With several devices, save the pass's records right away (not after the debounce),
            // so a device that takes over sees them.
            if (leased) {
              if (saveTimer) clearTimeout(saveTimer);
              saveTimer = null;
              await persist();
            } else scheduleSave();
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
        // Renew the lease every other tick (half its lifetime). On the artifact db only a visible
        // tab renews, so the device in use takes over from one left in the background.
        tickCount += 1;
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (
          services.storage.acquireLease &&
          tickCount % 2 === 0 &&
          (services.storage.wholeDocument || !hidden)
        )
          void updateRole();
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
            if (retryAllowed(get().sync, services.now().getTime())) get().requestSync(0);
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
        const layouts = { ...get().layouts, [projectId]: layout };
        set({ layouts });
        writePref('1-2task:layouts', JSON.stringify(layouts));
      },
      setCalendar(calendarMode, calendarDate) {
        set({ calendarMode, calendarDate });
        writePref('1-2task:calendarMode', calendarMode);
      },
      setSearch(searchQuery) {
        set({ searchQuery });
      },

      toast(message, kind = 'info', depth?: number) {
        const t: Toast = {
          id: `toast-${++toastSeq}`,
          message,
          kind,
          at: Date.now(),
          ...(depth !== undefined ? { depth } : {}),
        };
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

      scheduleMany(blocks, label) {
        if (!blocks.length) return;
        get().dispatch(label, (ws, ctx) =>
          blocks.reduce((acc, b) => {
            if (!acc.tasks[b.taskId]) return acc;
            const id = `m-${b.taskId}-${Math.floor(Date.parse(b.start) / 60000).toString(36)}`;
            return A.upsertBlock(A.setAutoSchedule(acc, b.taskId, true, ctx), {
              id,
              taskId: b.taskId,
              start: b.start,
              end: b.end,
              pinned: false,
              locked: true,
              source: 'manual',
              busy: true,
            });
          }, ws),
        );
      },

      setShortcutsEnabled(on) {
        set({ shortcutsEnabled: on });
        writePref('1-2task:shortcuts', on ? '1' : '0');
      },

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
        if (!services.download) return 'unavailable';
        try {
          return await services.download(filename, text, mime);
        } catch {
          return 'unavailable';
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
