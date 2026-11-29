import { describe, expect, it, vi } from 'vitest';
import { createAppStore, type Services } from './appStore';
import { MemoryStorage } from '../../platform/storage/memory';
import { MockCalendar } from '../../platform/calendar/mock';
import { NoneAi } from '../../platform/ai/ai';
import * as A from '../../domain/actions';
import { parseMarker } from '../../sync/marker';
import { ArtifactDbStorage } from '../../platform/storage/artifactDb';
import { fakeDb } from '../../platform/storage/fakeDb.testutil';
import type { WorkspaceStorage } from '../../platform/storage/types';

const START = '2026-11-30T13:00:00.000Z'; // Monday 08:00 New York

function make(over: Partial<Services> = {}) {
  let clock = START;
  const storage = new MemoryStorage();
  const services: Services = {
    storage,
    calendar: null,
    busy: null,
    ai: new NoneAi(),
    now: () => new Date(clock),
    ...over,
  };
  const store = createAppStore(services);
  return { store, storage, setNow: (iso: string) => (clock = iso), services };
}

const addTask = (store: ReturnType<typeof make>['store'], title: string, fields = {}) =>
  store
    .getState()
    .dispatch(
      `Added "${title}"`,
      (ws, ctx) => A.addTask(ws, { title, due: { date: '2026-11-30' }, ...fields }, ctx).ws,
    );

describe('app store', () => {
  it('initialises a default workspace and persists it', async () => {
    const { store, storage } = make();
    await store.getState().init();
    expect(store.getState().ready).toBe(true);
    expect(
      Object.values(store.getState().ws().projects)
        .map((p) => p.name)
        .sort(),
    ).toEqual(['Inbox', 'Personal']);
    await store.getState().flush();
    expect((await storage.load())?.ws.projects.inbox).toBeDefined();
  });

  it('dispatch commits an undo step, re-plans, toasts, and undo/redo restore', async () => {
    const { store } = make();
    await store.getState().init();
    addTask(store, 'Write report');
    const s = store.getState();
    expect(Object.values(s.ws().tasks)).toHaveLength(1);
    expect(Object.values(s.ws().blocks)).toHaveLength(1); // re-planned
    expect(s.canUndo()).toBe(true);
    expect(s.toasts.at(-1)).toMatchObject({ kind: 'undo', message: 'Added "Write report"' });
    s.undo();
    expect(Object.values(store.getState().ws().tasks)).toHaveLength(0);
    expect(Object.values(store.getState().ws().blocks)).toHaveLength(0);
    store.getState().redo();
    expect(Object.values(store.getState().ws().tasks)).toHaveLength(1);
  });

  it('amend changes the present without an undo step', async () => {
    const { store } = make();
    await store.getState().init();
    store.getState().amend((ws) => A.updateSettings(ws, { theme: 'dark' }));
    expect(store.getState().ws().settings.theme).toBe('dark');
    expect(store.getState().canUndo()).toBe(false);
  });

  it('stages schedule changes in preview-first mode until applied', async () => {
    const { store } = make();
    await store.getState().init();
    store.getState().amend((ws) => A.updateSettings(ws, { scheduler: { previewFirst: true } }));
    addTask(store, 'Plan');
    expect(Object.values(store.getState().ws().blocks)).toHaveLength(0);
    expect(store.getState().staged?.diff.create).toHaveLength(1);
    store.getState().applyStaged();
    expect(Object.values(store.getState().ws().blocks)).toHaveLength(1);
    expect(store.getState().staged).toBeNull();
  });

  it('syncs with the calendar and keeps edits made while a sync was running', async () => {
    const cal = new MockCalendar('America/New_York', () => START);
    const { store } = make({ calendar: cal });
    await store.getState().init();
    addTask(store, 'First');
    // Slow down the first listEvents so we can edit mid-sync.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const orig = cal.listEvents.bind(cal);
    let first = true;
    cal.listEvents = async (...args) => {
      if (first) {
        first = false;
        await gate;
      }
      return orig(...args);
    };
    const p = store.getState().syncNow();
    addTask(store, 'Second'); // edit during sync
    release();
    await p;
    const titles = Object.values(store.getState().ws().tasks)
      .map((t) => t.title)
      .sort();
    expect(titles).toEqual(['First', 'Second']);
    expect(store.getState().syncStatus).toBe('ok');
    expect([...cal.events.values()].filter((e) => parseMarker(e.description))).toHaveLength(1);
    await store.getState().syncNow();
    expect([...cal.events.values()].filter((e) => parseMarker(e.description))).toHaveLength(2);
  });

  it('fires due reminders as toasts when notifications are unavailable, once', async () => {
    const { store, setNow } = make({ notify: () => false });
    await store.getState().init();
    store.getState().dispatch(
      'Added',
      (ws, ctx) =>
        A.addTask(
          ws,
          {
            title: 'Dentist',
            due: { date: '2026-11-30', time: '10:00' },
            reminders: [{ id: 'r1', minutesBefore: 30 }],
          },
          ctx,
        ).ws,
    );
    setNow('2026-11-30T14:30:30.000Z'); // 09:30:30 local
    store.getState().tick();
    expect(store.getState().toasts.at(-1)).toMatchObject({
      kind: 'reminder',
      message: 'Reminder: Dentist',
    });
    const count = store.getState().toasts.length;
    store.getState().tick();
    expect(store.getState().toasts.length).toBe(count);
  });

  it('locks a block the user moves and stamps it for conflict resolution', async () => {
    const { store } = make();
    await store.getState().init();
    addTask(store, 'Move me');
    const b = Object.values(store.getState().ws().blocks)[0]!;
    store.getState().moveBlockByUser(b.id, '2026-11-30T20:00:00.000Z', '2026-11-30T20:30:00.000Z');
    expect(store.getState().ws().blocks[b.id]).toMatchObject({
      locked: true,
      start: '2026-11-30T20:00:00.000Z',
    });
    expect(store.getState().sync.localChangedAt[b.id]).toBe(START);
  });

  it('schedules an unscheduled task where the user drops it', async () => {
    const { store } = make();
    await store.getState().init();
    store
      .getState()
      .dispatch(
        'Added',
        (ws, ctx) => A.addTask(ws, { title: 'Someday', autoSchedule: false }, ctx).ws,
      );
    const id = Object.keys(store.getState().ws().tasks)[0]!;
    store.getState().scheduleTaskAt(id, '2026-12-01T15:00:00.000Z', '2026-12-01T15:30:00.000Z');
    const blocks = Object.values(store.getState().ws().blocks).filter((x) => x.taskId === id);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ locked: true, source: 'manual' });
  });

  it('keeps UI state: views, panels, selection, toasts', async () => {
    const { store } = make();
    await store.getState().init();
    const s = store.getState();
    s.setView({ kind: 'inbox' });
    s.openQuickAdd({ projectId: 'personal' });
    s.toggleSelect('a');
    s.toggleSelect('b');
    s.toggleSelect('a');
    s.setPalette(true);
    s.setShortcuts(true);
    s.setLayout('inbox', 'board');
    s.setCalendar('day', '2026-12-01');
    s.setSearch('milk');
    s.openDetail('x');
    s.setFocus('y');
    for (let i = 0; i < 6; i++) s.toast(`t${i}`);
    const st = store.getState();
    expect(st.view).toEqual({ kind: 'inbox' });
    expect(st.quickAdd).toEqual({ open: true, defaults: { projectId: 'personal' } });
    expect(st.selection).toEqual(['b']);
    expect(st.layouts.inbox).toBe('board');
    expect(st.calendarMode).toBe('day');
    expect(st.toasts).toHaveLength(2);
    st.dismissToast(st.toasts[0]!.id);
    st.closeQuickAdd();
    st.clearSelection();
    expect(store.getState().toasts).toHaveLength(1);
    expect(store.getState().quickAdd.open).toBe(false);
    expect(store.getState().selection).toEqual([]);
  });
});

describe('app store: review regressions', () => {
  it('never overwrites saved data when the first load fails', async () => {
    let saves = 0;
    const storage = {
      kind: 'memory' as const,
      load: async () => Promise.reject({ code: 'unavailable' }),
      save: async () => void saves++,
    };
    const { store } = make({ storage });
    await store.getState().init();
    addTask(store, 'x');
    await store.getState().flush();
    expect(saves).toBe(0);
    expect(store.getState().banner).toMatch(/won't be saved/);
  });

  it('retries a failed load once', async () => {
    let calls = 0;
    const mem = new MemoryStorage();
    const storage = {
      kind: 'memory' as const,
      load: async () => (++calls === 1 ? Promise.reject({ code: 'unavailable' }) : mem.load()),
      save: (p: Parameters<MemoryStorage['save']>[0]) => mem.save(p),
    };
    const { store } = make({ storage });
    await store.getState().init();
    expect(calls).toBe(2);
    expect(store.getState().banner).toBeNull();
  });

  it('undo reverts only the user change and keeps automatic changes made since', async () => {
    const { store } = make();
    await store.getState().init();
    addTask(store, 'Mine');
    // An automatic change (e.g. a sync import) lands after the user's change.
    store
      .getState()
      .amend((ws) => A.addTask(ws, { title: 'Imported' }, { now: START, idGen: () => 'imp' }).ws);
    store.getState().undo();
    const titles = Object.values(store.getState().ws().tasks).map((t) => t.title);
    expect(titles).toEqual(['Imported']);
    store.getState().redo();
    expect(
      Object.values(store.getState().ws().tasks)
        .map((t) => t.title)
        .sort(),
    ).toEqual(['Imported', 'Mine']);
  });

  it('tags undo toasts with their depth', async () => {
    const { store } = make();
    await store.getState().init();
    addTask(store, 'A');
    addTask(store, 'B');
    const [a, b] = store.getState().toasts;
    expect(a?.depth).toBe(1);
    expect(b?.depth).toBe(2);
  });

  it('does not sync in web mode before the user connects', async () => {
    const cal = new MockCalendar('America/New_York', () => START);
    const { store } = make({ calendar: cal, mode: 'web' });
    await store.getState().init();
    store.getState().requestSync(0);
    await new Promise((r) => setTimeout(r, 10));
    expect(cal.calls).toEqual([]);
  });

  it('keeps a dismissed preview dismissed until the plan changes', async () => {
    const { store } = make();
    await store.getState().init();
    store.getState().amend((ws) => A.updateSettings(ws, { scheduler: { previewFirst: true } }));
    addTask(store, 'Plan');
    expect(store.getState().staged).not.toBeNull();
    store.getState().discardStaged();
    store.getState().tick();
    expect(store.getState().staged).toBeNull();
    addTask(store, 'Another');
    expect(store.getState().staged).not.toBeNull();
  });

  it('schedules several AI-proposed blocks as one undo step', async () => {
    const { store } = make();
    await store.getState().init();
    store
      .getState()
      .dispatch('a', (ws, ctx) => A.addTask(ws, { title: 'A', autoSchedule: false }, ctx).ws);
    store
      .getState()
      .dispatch('b', (ws, ctx) => A.addTask(ws, { title: 'B', autoSchedule: false }, ctx).ws);
    const [a, b] = Object.keys(store.getState().ws().tasks);
    const depth = store.getState().history.past.length;
    store.getState().scheduleMany(
      [
        { taskId: a!, start: '2026-11-30T15:00:00.000Z', end: '2026-11-30T15:30:00.000Z' },
        { taskId: b!, start: '2026-11-30T16:00:00.000Z', end: '2026-11-30T16:30:00.000Z' },
      ],
      'Applied the plan',
    );
    expect(store.getState().history.past.length).toBe(depth + 1);
    expect(
      Object.values(store.getState().ws().blocks).filter((x) => x.source === 'manual'),
    ).toHaveLength(2);
  });

  it('remembers per-project layout and calendar mode for this viewer', async () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    });
    try {
      const first = make();
      await first.store.getState().init();
      first.store.getState().setLayout('personal', 'board');
      first.store.getState().setCalendar('day', null);
      const second = make();
      expect(second.store.getState().layouts).toEqual({ personal: 'board' });
      expect(second.store.getState().calendarMode).toBe('day');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not touch the calendar from a tab whose saves are blocked', async () => {
    const cal = new MockCalendar('America/New_York', () => START);
    const storage = {
      kind: 'memory' as const,
      load: async () => Promise.reject({ code: 'unavailable' }),
      save: async () => undefined,
    };
    const { store } = make({ calendar: cal, storage });
    await store.getState().init();
    addTask(store, 'x');
    await store.getState().syncNow();
    expect(cal.calls).toEqual([]);
  });

  it('never syncs in web mode before Connect, even when called directly (poll path)', async () => {
    const cal = new MockCalendar('America/New_York', () => START);
    const { store } = make({ calendar: cal, mode: 'web' });
    await store.getState().init();
    await store.getState().syncNow();
    expect(cal.calls).toEqual([]);
  });

  it('a sync does not bring back a preview the user dismissed', async () => {
    const cal = new MockCalendar('America/New_York', () => START);
    const { store } = make({ calendar: cal });
    await store.getState().init();
    store.getState().amend((ws) => A.updateSettings(ws, { scheduler: { previewFirst: true } }));
    addTask(store, 'Plan');
    store.getState().discardStaged();
    await store.getState().syncNow();
    expect(store.getState().staged).toBeNull();
  });

  it('undo reverts the fields it changed even when an automatic change edited the same task', async () => {
    const { store } = make();
    await store.getState().init();
    addTask(store, 'Mine');
    const id = Object.keys(store.getState().ws().tasks)[0]!;
    store.getState().dispatch('P1', (ws, ctx) => A.updateTask(ws, id, { priority: 1 }, ctx));
    store
      .getState()
      .amend((ws) => A.updateTask(ws, id, { title: 'Renamed by sync' }, { now: START }));
    store.getState().undo();
    const t = store.getState().ws().tasks[id]!;
    expect(t.priority).toBe(4);
    expect(t.title).toBe('Renamed by sync');
    store.getState().redo();
    expect(store.getState().ws().tasks[id]!.priority).toBe(1);
  });

  it('applying an empty preview adds no undo step', async () => {
    const { store } = make();
    await store.getState().init();
    addTask(store, 'A');
    const depth = store.getState().history.past.length;
    store.getState().applyStaged();
    expect(store.getState().history.past.length).toBe(depth);
  });

  it('only the newest undo toast can undo, also past the history limit', async () => {
    const { store } = make();
    await store.getState().init();
    for (let i = 0; i < 105; i++)
      store
        .getState()
        .dispatch(`p${i}`, (ws) => A.updateSettings(ws, { scheduler: { bufferMin: i % 30 } }));
    const toasts = store.getState().toasts;
    const [older, newest] = toasts.slice(-2);
    expect(newest!.depth).toBe(store.getState().undoTop);
    expect(older!.depth).not.toBe(store.getState().undoTop);
    store.getState().undo();
    expect(store.getState().undoTop).toBe(older!.depth);
  });

  it('drops change stamps the sync engine pruned', async () => {
    const cal = new MockCalendar('America/New_York', () => START);
    const { store } = make({ calendar: cal });
    await store.getState().init();
    store.setState({
      sync: { ...store.getState().sync, localChangedAt: { ghost: '2020-01-01T00:00:00.000Z' } },
    });
    await store.getState().syncNow();
    expect(store.getState().sync.localChangedAt.ghost).toBeUndefined();
  });

  it('undo never reverts scheduler moves or a block the user moved in Google since', async () => {
    const { store } = make();
    await store.getState().init();
    addTask(store, 'A', { durationMin: 30 });
    const id = Object.keys(store.getState().ws().tasks)[0]!;
    store
      .getState()
      .dispatch('60 min', (ws, ctx) => A.updateTask(ws, id, { durationMin: 60 }, ctx));
    const [b] = Object.values(store.getState().ws().blocks).filter((x) => x.taskId === id);
    // A sync pull: the user dragged the event in Google; the block is now locked there.
    store.getState().amend((ws) => ({
      ...ws,
      blocks: {
        ...ws.blocks,
        [b!.id]: {
          ...b!,
          start: '2026-12-01T00:00:00.000Z',
          end: '2026-12-01T01:00:00.000Z',
          locked: true,
        },
      },
    }));
    store.getState().undo();
    expect(store.getState().ws().tasks[id]!.durationMin).toBe(30);
    for (const x of Object.values(store.getState().ws().blocks))
      expect(Date.parse(x.end)).toBeGreaterThan(Date.parse(x.start));
    expect(store.getState().ws().blocks[b!.id]).toMatchObject({
      start: '2026-12-01T00:00:00.000Z',
      locked: true,
    });
  });

  describe('undo with automatic changes in between (round 3)', () => {
    const defenceOn = (store: ReturnType<typeof make>['store']) =>
      store
        .getState()
        .amend((ws) => A.updateSettings(ws, { scheduler: { freeBusyDefence: true } }));

    it('free→busy defence on: undo of "schedule at" removes the manual block', async () => {
      const { store } = make();
      await store.getState().init();
      defenceOn(store);
      store.getState().dispatch('a', (ws, ctx) => A.addTask(ws, { title: 'Someday' }, ctx).ws);
      const id = Object.keys(store.getState().ws().tasks)[0]!;
      store.getState().scheduleTaskAt(id, '2026-12-01T15:00:00.000Z', '2026-12-01T15:30:00.000Z');
      store.getState().undo();
      const manual = Object.values(store.getState().ws().blocks).filter(
        (b) => b.source === 'manual',
      );
      expect(manual).toEqual([]);
      expect(store.getState().ws().tasks[id]!.autoSchedule).not.toBe(false);
    });

    it('free→busy defence on: undo of a resize puts the block back', async () => {
      const { store } = make();
      await store.getState().init();
      defenceOn(store);
      addTask(store, 'Resize me', { durationMin: 30 });
      const b = Object.values(store.getState().ws().blocks)[0]!;
      const end = new Date(Date.parse(b.start) + 60 * 60000).toISOString();
      store.getState().moveBlockByUser(b.id, b.start, end);
      store.getState().undo();
      const after = store.getState().ws().blocks[b.id]!;
      expect(after.locked).toBe(false);
      expect(Date.parse(after.end) - Date.parse(after.start)).toBe(30 * 60000);
    });

    it('undo/redo twice keeps a rename that a sync made in between', async () => {
      const { store } = make();
      await store.getState().init();
      addTask(store, 'A');
      const id = Object.keys(store.getState().ws().tasks)[0]!;
      store.getState().dispatch('P1', (ws, ctx) => A.updateTask(ws, id, { priority: 1 }, ctx));
      store.getState().amend((ws) => A.updateTask(ws, id, { title: 'B' }, { now: START }));
      const s = store.getState();
      s.undo();
      store.getState().redo();
      store.getState().undo();
      store.getState().redo();
      expect(store.getState().ws().tasks[id]).toMatchObject({ title: 'B', priority: 1 });
    });

    it('keeps the date and the block together when Google moved the block after the user did', async () => {
      const { store } = make();
      await store.getState().init();
      addTask(store, 'Meeting prep', {
        due: { date: '2026-11-30', time: '15:00' },
        durationMin: 30,
      });
      const b = Object.values(store.getState().ws().blocks)[0]!;
      store
        .getState()
        .moveBlockByUser(b.id, '2026-12-01T20:00:00.000Z', '2026-12-01T20:30:00.000Z');
      // Sync pull: the event was dragged in Google to Wednesday 09:00 New York.
      store
        .getState()
        .amend((ws) =>
          A.moveBlock(ws, b.id, '2026-12-02T14:00:00.000Z', '2026-12-02T14:30:00.000Z'),
        );
      store.getState().undo();
      const task = Object.values(store.getState().ws().tasks)[0]!;
      expect(store.getState().ws().blocks[b.id]!.start).toBe('2026-12-02T14:00:00.000Z');
      expect(task.due).toMatchObject({ date: '2026-12-02', time: '09:00' });
    });

    it('stamps blocks that undo puts back, so the next sync pushes them', async () => {
      const { store, setNow } = make();
      await store.getState().init();
      addTask(store, 'Move me');
      const b = Object.values(store.getState().ws().blocks)[0]!;
      store
        .getState()
        .moveBlockByUser(b.id, '2026-11-30T20:00:00.000Z', '2026-11-30T20:30:00.000Z');
      setNow('2026-11-30T13:05:00.000Z');
      store.getState().undo();
      expect(store.getState().sync.localChangedAt[b.id]).toBe('2026-11-30T13:05:00.000Z');
    });

    it('preview-first: undoing the task removes its applied block too', async () => {
      const { store } = make();
      await store.getState().init();
      store.getState().amend((ws) => A.updateSettings(ws, { scheduler: { previewFirst: true } }));
      addTask(store, 'Plan');
      store.getState().applyStaged();
      const b = Object.values(store.getState().ws().blocks)[0]!;
      store
        .getState()
        .amend((ws) =>
          A.moveBlock(ws, b.id, '2026-11-30T21:00:00.000Z', '2026-11-30T21:30:00.000Z'),
        );
      store.getState().undo();
      store.getState().undo();
      expect(Object.values(store.getState().ws().tasks)).toHaveLength(0);
      expect(Object.values(store.getState().ws().blocks)).toHaveLength(0);
    });
  });

  it('shows the calendar as disconnected when the web sign-in has expired', async () => {
    const cal = new MockCalendar('America/New_York', () => START);
    let valid = true;
    const { store } = make({
      calendar: cal,
      mode: 'web',
      connect: async () => true,
      connectionValid: () => valid,
    });
    await store.getState().init();
    await store.getState().connectCalendar();
    expect(store.getState().calendarConnected).toBe(true);
    valid = false;
    await store.getState().syncNow();
    expect(store.getState().calendarConnected).toBe(false);
    expect(store.getState().syncError).toMatch(/Connect/);
  });
});

describe('app store: two devices or tabs at once', () => {
  it('artifact: only one device syncs; the other saves its edits; no duplicate events', async () => {
    let dbNow = Date.parse(START);
    const { db } = fakeDb(() => dbNow);
    const cal = new MockCalendar('America/New_York', () => START);
    const devA = make({
      calendar: cal,
      storage: new ArtifactDbStorage(db, 'u1'),
      mode: 'artifact',
    });
    await devA.store.getState().init();
    addTask(devA.store, 'From desktop');
    await devA.store.getState().syncNow(); // A takes the lease and creates its event
    await devA.store.getState().flush();
    const devB = make({
      calendar: cal,
      storage: new ArtifactDbStorage(db, 'u1'),
      mode: 'artifact',
    });
    await devB.store.getState().init();
    cal.calls = [];
    await devB.store.getState().syncNow(); // lease busy: B doesn't touch the calendar
    expect(cal.calls).toEqual([]);
    addTask(devB.store, 'From phone');
    await devB.store.getState().flush();
    await devA.store.getState().syncNow(); // A picks up B's task and creates its event
    const marked = () => [...cal.events.values()].filter((e) => parseMarker(e.description));
    expect(
      marked()
        .map((e) => e.summary)
        .sort(),
    ).toEqual(['From desktop', 'From phone']);
    await devA.store.getState().flush();
    // A goes away; once its lease expires, B syncs: nothing is created twice.
    dbNow += 20 * 60_000;
    await devB.store.getState().syncNow();
    await devB.store.getState().syncNow();
    expect(marked()).toHaveLength(2);
  });

  it('web: a second tab of the same browser becomes read-only instead of overwriting the first', async () => {
    const shared = new MemoryStorage();
    let holder: string | null = null;
    const leased = (): WorkspaceStorage => ({
      kind: 'indexeddb',
      wholeDocument: true,
      load: () => shared.load(),
      save: (p) => shared.save(p),
      acquireLease: async (h) => {
        holder ??= h;
        return holder === h;
      },
    });
    const tabA = make({ storage: leased(), mode: 'web' });
    await tabA.store.getState().init();
    const tabB = make({ storage: leased(), mode: 'web' });
    await tabB.store.getState().init();
    expect(tabA.store.getState().banner).toBeNull();
    expect(tabB.store.getState().banner).toMatch(/open in another tab/);
    addTask(tabA.store, 'Kept');
    await tabA.store.getState().flush();
    addTask(tabB.store, 'Not saved');
    await tabB.store.getState().flush();
    const saved = await shared.load();
    expect(Object.values(saved!.ws.tasks).map((t) => t.title)).toEqual(['Kept']);
  });

  it('a device whose lease calls always fail never syncs (it follows until a definite yes)', async () => {
    const { db } = fakeDb();
    const cal = new MockCalendar('America/New_York', () => START);
    const inner = new ArtifactDbStorage(db, 'u1');
    const c = make({
      calendar: cal,
      mode: 'artifact',
      storage: {
        kind: 'artifact-db',
        load: (o) => inner.load(o),
        save: (p, o) => inner.save(p, o),
        acquireLease: async () => Promise.reject(new Error('network')),
      },
    });
    await c.store.getState().init();
    addTask(c.store, 'Offline device');
    await c.store.getState().syncNow();
    expect(cal.calls).toEqual([]);
  });

  describe('takeover edge cases (review probes)', () => {
    const marked = (cal: MockCalendar) =>
      [...cal.events.values()]
        .filter((e) => parseMarker(e.description))
        .map((e) => e.summary)
        .sort();
    const twoDevices = async () => {
      let dbNow = Date.parse(START);
      const fake = fakeDb(() => dbNow);
      const cal = new MockCalendar('America/New_York', () => START);
      const mk = (storage?: WorkspaceStorage) =>
        make({
          calendar: cal,
          storage: storage ?? new ArtifactDbStorage(fake.db, 'u1'),
          mode: 'artifact',
        });
      const a = mk();
      await a.store.getState().init();
      addTask(a.store, 'A1');
      await a.store.getState().syncNow();
      await a.store.getState().flush();
      return { cal, fake, mk, a, advance: (ms: number) => (dbNow += ms) };
    };

    it('a follower that takes over in tick and saves never drops links the leader made', async () => {
      const { cal, mk, a, advance } = await twoDevices();
      const b = mk();
      await b.store.getState().init();
      await b.store.getState().syncNow(); // follower refresh
      addTask(a.store, 'A2');
      await a.store.getState().syncNow(); // A links A2 after B's last refresh
      await a.store.getState().flush();
      addTask(b.store, 'B1'); // B edits (its copy now differs)
      await b.store.getState().flush();
      advance(5 * 60_000); // A is gone
      b.store.getState().tick();
      b.store.getState().tick(); // renews on every other tick
      await new Promise((r) => setTimeout(r, 0));
      await b.store.getState().flush();
      await b.store.getState().syncNow();
      await b.store.getState().syncNow();
      expect(marked(cal)).toEqual(['A1', 'A2', 'B1']);
    });

    it('one failed lease renewal keeps the role and loses nothing', async () => {
      const { cal, fake, mk } = await twoDevices();
      // A second device whose lease call fails once.
      let fail = true;
      const inner = new ArtifactDbStorage(fake.db, 'u1');
      const flaky: WorkspaceStorage = {
        kind: 'artifact-db',
        load: () => inner.load(),
        save: (p, o) => inner.save(p, o),
        acquireLease: async (h, t) => {
          if (fail) {
            fail = false;
            throw new Error('network');
          }
          return inner.acquireLease(h, t);
        },
      };
      const c = mk(flaky);
      await c.store.getState().init(); // lease error at init: keeps the default role
      await c.store.getState().syncNow();
      await c.store.getState().syncNow();
      expect(marked(cal)).toEqual(['A1']);
    });

    it('never runs a pass when the takeover refresh cannot read storage', async () => {
      const { cal, fake, mk, a, advance } = await twoDevices();
      let failLoad = false;
      const inner = new ArtifactDbStorage(fake.db, 'u1');
      const b = mk({
        kind: 'artifact-db',
        load: () => (failLoad ? Promise.reject(new Error('read failed')) : inner.load()),
        save: (p, o) => inner.save(p, o),
        acquireLease: (h, t) => inner.acquireLease(h, t),
      });
      await b.store.getState().init();
      addTask(a.store, 'A2');
      await a.store.getState().syncNow();
      await a.store.getState().flush();
      advance(5 * 60_000);
      failLoad = true;
      cal.calls = [];
      await b.store.getState().syncNow();
      expect(cal.calls).toEqual([]);
      expect(b.store.getState().syncError).toMatch(/Couldn't read the saved data/);
      failLoad = false;
      await b.store.getState().syncNow();
      expect(marked(cal)).toEqual(['A1', 'A2']);
    });
  });

  describe('takeover edge cases (final review probes)', () => {
    const marked = (cal: MockCalendar) =>
      [...cal.events.values()].filter((e) => parseMarker(e.description));

    it('a device that freezes mid-pass after creating an event is adopted, not duplicated', async () => {
      let dbNow = Date.parse(START);
      const fake = fakeDb(() => dbNow);
      const cal = new MockCalendar('America/New_York', () => START);
      const a = make({
        calendar: cal,
        storage: new ArtifactDbStorage(fake.db, 'u1'),
        mode: 'artifact',
      });
      await a.store.getState().init();
      addTask(a.store, 'T1');
      await a.store.getState().flush(); // the task and its block are saved
      const create = cal.createEvent.bind(cal);
      cal.createEvent = async (w) => {
        await create(w);
        return new Promise(() => {}); // A's tab freezes before the pass ends
      };
      void a.store.getState().syncNow();
      await new Promise((r) => setTimeout(r, 20));
      cal.createEvent = create;
      expect(marked(cal)).toHaveLength(1);
      dbNow += 5 * 60_000; // A's lease lapses
      const b = make({
        calendar: cal,
        storage: new ArtifactDbStorage(fake.db, 'u1'),
        mode: 'artifact',
      });
      await b.store.getState().init();
      await b.store.getState().syncNow();
      await b.store.getState().syncNow();
      expect(marked(cal)).toHaveLength(1);
    });

    it("a follower's re-plan never reverts a block the user dragged in Google", async () => {
      const fake = fakeDb(() => Date.parse(START));
      const cal = new MockCalendar('America/New_York', () => START);
      const a = make({
        calendar: cal,
        storage: new ArtifactDbStorage(fake.db, 'u1'),
        mode: 'artifact',
      });
      await a.store.getState().init();
      addTask(a.store, 'T1');
      await a.store.getState().syncNow();
      await a.store.getState().flush();
      const b = make({
        calendar: cal,
        storage: new ArtifactDbStorage(fake.db, 'u1'),
        mode: 'artifact',
      });
      await b.store.getState().init();
      // The user drags T1's event in Google; A pulls it (the block becomes locked there).
      const ev = marked(cal)[0]!;
      const dragged = { start: '2026-11-30T21:00:00.000Z', end: '2026-11-30T21:30:00.000Z' };
      cal.userEdit(ev.id, dragged);
      await a.store.getState().syncNow();
      await a.store.getState().flush();
      // B (follower, older view) edits and re-plans; a sync runs before B's debounced save.
      addTask(b.store, 'T2');
      await b.store.getState().syncNow();
      await b.store.getState().flush();
      await a.store.getState().syncNow();
      await a.store.getState().flush();
      const after = cal.events.get(ev.id)!;
      expect(Date.parse(after.start!.dateTime!)).toBe(Date.parse(dragged.start));
    });
  });

  describe('takeover edge cases (round 4 probes)', () => {
    const marked = (cal: MockCalendar) =>
      [...cal.events.values()].filter((e) => parseMarker(e.description));

    it('a save during the pass keeps the stored create attempt (no duplicate after a freeze)', async () => {
      let dbNow = Date.parse(START);
      const fake = fakeDb(() => dbNow);
      const cal = new MockCalendar('America/New_York', () => START);
      const a = make({
        calendar: cal,
        storage: new ArtifactDbStorage(fake.db, 'u1'),
        mode: 'artifact',
      });
      await a.store.getState().init();
      addTask(a.store, 'T1');
      await a.store.getState().flush();
      const create = cal.createEvent.bind(cal);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      cal.createEvent = async (w) => {
        await gate; // the pass waits here while a save runs
        await create(w);
        return new Promise(() => {}); // then A freezes
      };
      void a.store.getState().syncNow();
      await new Promise((r) => setTimeout(r, 30));
      a.store.getState().tick(); // re-plan + save during the pass
      await new Promise((r) => setTimeout(r, 500)); // the debounced save runs
      release();
      await new Promise((r) => setTimeout(r, 30));
      cal.createEvent = create;
      expect(marked(cal)).toHaveLength(1);
      dbNow += 5 * 60_000;
      const b = make({
        calendar: cal,
        storage: new ArtifactDbStorage(fake.db, 'u1'),
        mode: 'artifact',
      });
      await b.store.getState().init();
      await b.store.getState().syncNow();
      await b.store.getState().syncNow();
      expect(marked(cal)).toHaveLength(1);
    });

    it('preview-first: blocks a follower applies reach the calendar through the leader', async () => {
      const fake = fakeDb(() => Date.parse(START));
      const cal = new MockCalendar('America/New_York', () => START);
      const a = make({
        calendar: cal,
        storage: new ArtifactDbStorage(fake.db, 'u1'),
        mode: 'artifact',
      });
      await a.store.getState().init();
      a.store.getState().amend((ws) => A.updateSettings(ws, { scheduler: { previewFirst: true } }));
      await a.store.getState().syncNow();
      await a.store.getState().flush();
      const b = make({
        calendar: cal,
        storage: new ArtifactDbStorage(fake.db, 'u1'),
        mode: 'artifact',
      });
      await b.store.getState().init();
      addTask(b.store, 'Preview task');
      b.store.getState().applyStaged();
      await b.store.getState().flush();
      await a.store.getState().syncNow();
      expect(marked(cal).map((e) => e.summary)).toEqual(['Preview task']);
    });
  });
});
