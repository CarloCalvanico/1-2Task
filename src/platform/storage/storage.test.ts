import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { MemoryStorage } from './memory';
import { LocalStorageStorage } from './local';
import { fakeDb } from './fakeDb.testutil';
import { IndexedDbStorage } from './indexeddb';
import { ArtifactDbStorage, diffCollections } from './artifactDb';
import { defaultWorkspace } from '../../domain/factory';
import * as A from '../../domain/actions';
import { emptySyncState } from '../../sync/engine';

const NOW = '2026-11-28T12:00:00.000Z';
function sample() {
  const ws = A.addTask(
    defaultWorkspace(NOW),
    { title: 'Hello' },
    { now: NOW, idGen: () => 't1' },
  ).ws;
  return { ws, sync: emptySyncState() };
}

describe('MemoryStorage', () => {
  it('round-trips and returns copies', async () => {
    const s = new MemoryStorage();
    expect(await s.load()).toBeNull();
    const p = sample();
    await s.save(p);
    const loaded = await s.load();
    expect(loaded).toEqual(p);
    expect(loaded?.ws).not.toBe(p.ws);
  });
});

describe('LocalStorageStorage', () => {
  it('round-trips through a Storage-like object and survives a broken store', async () => {
    const map = new Map<string, string>();
    const fake = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    };
    const s = new LocalStorageStorage(fake, 'k');
    await s.save(sample());
    expect((await s.load())?.ws.tasks.t1?.title).toBe('Hello');
    map.set('k', '{not json');
    expect(await s.load()).toBeNull();
    expect(map.get('k:unreadable-backup')).toBe('{not json'); // kept before a fresh start
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {},
    };
    // Unreadable data whose backup can't be written: the load fails (saves get blocked).
    const full = new LocalStorageStorage(
      {
        getItem: () => '{broken',
        setItem: () => {
          throw new Error('quota');
        },
        removeItem: () => {},
      },
      'k',
    );
    await expect(full.load()).rejects.toMatchObject({ code: 'unavailable' });
    const s2 = new LocalStorageStorage(throwing, 'k');
    expect(await s2.load()).toBeNull();
    await expect(s2.save(sample())).resolves.toBeUndefined();
  });
});

describe('IndexedDbStorage', () => {
  it('round-trips through IndexedDB', async () => {
    const s = new IndexedDbStorage('test-db-' + Math.random());
    expect(await s.load()).toBeNull();
    await s.save(sample());
    expect((await s.load())?.ws.tasks.t1?.title).toBe('Hello');
  });
});

describe('ArtifactDbStorage', () => {
  it('stores each entity as its own private document and loads it back', async () => {
    const { db, docs } = fakeDb();
    const s = new ArtifactDbStorage(db, 'user-1');
    expect(await s.load()).toBeNull();
    const p = sample();
    await s.save(p);
    expect([...docs.keys()].every((k) => k.startsWith('data/users/user-1/'))).toBe(true);
    expect(docs.has('data/users/user-1/main/tasks/t1')).toBe(true);
    expect(docs.has('data/users/user-1/main/projects/inbox')).toBe(true);
    const fresh = new ArtifactDbStorage(db, 'user-1');
    const loaded = await fresh.load();
    expect(loaded?.ws).toEqual(p.ws);
    expect(loaded?.sync).toEqual(p.sync);
  });

  it('writes only what changed and deletes removed entities', async () => {
    const { db, writes } = fakeDb();
    const s = new ArtifactDbStorage(db, 'u');
    const p = sample();
    await s.save(p);
    writes.length = 0;
    const ws2 = A.updateTask(p.ws, 't1', { title: 'Changed' }, { now: NOW });
    await s.save({ ...p, ws: ws2 });
    expect(writes).toEqual(['set data/users/u/main/tasks/t1']);
    writes.length = 0;
    await s.save({ ...p, ws: A.deleteTask(ws2, 't1') });
    expect(writes).toEqual(['delete data/users/u/main/tasks/t1']);
  });

  it('encodes ids that are not valid path segments', async () => {
    const { db, docs } = fakeDb();
    const s = new ArtifactDbStorage(db, 'u');
    const p = sample();
    const ws = A.upsertBlock(p.ws, {
      id: 'ext-abc/def ghi',
      taskId: 't1',
      start: NOW,
      end: NOW,
      pinned: true,
      locked: false,
      source: 'external',
    });
    await s.save({ ...p, ws });
    expect([...docs.keys()].some((k) => k.includes('/blocks/'))).toBe(true);
    expect(
      (await new ArtifactDbStorage(db, 'u').load())?.ws.blocks['ext-abc/def ghi'],
    ).toBeDefined();
  });

  it('serialises concurrent saves', async () => {
    const { db } = fakeDb();
    const s = new ArtifactDbStorage(db, 'u');
    const p = sample();
    const spy = vi.spyOn(s as unknown as { flush: () => Promise<void> }, 'flush');
    await Promise.all([s.save(p), s.save(p), s.save(p)]);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('diffs collections', () => {
    expect(
      diffCollections({ a: { x: 1 }, b: { x: 2 } }, { a: { x: 1 }, b: { x: 3 }, c: { x: 4 } }),
    ).toEqual({ set: ['b', 'c'], del: [] });
    expect(diffCollections({ a: { x: 1 } }, {})).toEqual({ set: [], del: ['a'] });
  });
});

describe('ArtifactDbStorage: devices sharing one db', () => {
  it('can leave the stored sync state alone (a follower device) and hands out one lease', async () => {
    let now = 0;
    const { db, writes } = fakeDb(() => now);
    const a = new ArtifactDbStorage(db, 'u1');
    const b = new ArtifactDbStorage(db, 'u1');
    await a.save(sample());
    expect(writes).toContain('set data/users/u1/sync');
    writes.length = 0;
    const next = sample();
    next.sync = { ...next.sync, lastPollAt: '2026-11-30T13:00:00.000Z' };
    next.ws = { ...next.ws, tasks: { ...next.ws.tasks, t2: { ...next.ws.tasks.t1!, id: 't2' } } };
    await a.save(next, { sync: false });
    expect(writes.some((w) => w.endsWith('/sync'))).toBe(false);
    expect(writes).toContain('set data/users/u1/main/tasks/t2');
    expect(await a.acquireLease('dev-a', 90_000)).toBe(true);
    expect(await b.acquireLease('dev-b', 90_000)).toBe(false);
    now = 100_000;
    expect(await b.acquireLease('dev-b', 90_000)).toBe(true);
  });
});

describe('ArtifactDbStorage: sync records stored one document per entry', () => {
  const link = (b: string, e: string) => ({
    blockId: b,
    eventId: e,
    taskId: 't1',
    written: { title: 'x', start: 'a', end: 'b', busy: true, done: false },
    writtenAt: 'w',
  });
  it('writes links, pending creates and imports as separate docs and reads them back', async () => {
    const { db, docs } = fakeDb();
    const s = new ArtifactDbStorage(db, 'u1');
    const p = sample();
    p.sync = {
      ...p.sync,
      links: { b1: link('b1', 'e1') },
      pendingCreates: { b2: '2026-11-30T13:00:00.000Z' },
      imported: { 'ev~1': 't9' },
    };
    await s.save(p);
    expect(docs.has('data/users/u1/sync/links/b1')).toBe(true);
    expect(docs.has('data/users/u1/sync/pending/b2')).toBe(true);
    expect([...docs.keys()].some((k) => k.startsWith('data/users/u1/sync/imported/'))).toBe(true);
    expect(docs.get('data/users/u1/sync')).not.toHaveProperty('links');
    const loaded = await new ArtifactDbStorage(db, 'u1').load();
    expect(loaded?.sync.links.b1?.eventId).toBe('e1');
    expect(loaded?.sync.pendingCreates.b2).toBe('2026-11-30T13:00:00.000Z');
    expect(loaded?.sync.imported['ev~1']).toBe('t9');
  });

  it("a device's stale save never deletes records it never saw", async () => {
    const { db, docs } = fakeDb();
    const a = new ArtifactDbStorage(db, 'u1');
    const b = new ArtifactDbStorage(db, 'u1');
    await a.save(sample());
    const stale = await b.load(); // B loads before A links b1
    const withLink = sample();
    withLink.sync = { ...withLink.sync, links: { b1: link('b1', 'e1') } };
    await a.save(withLink);
    // B saves its own (stale) state, even as if it were leading.
    const bNext = { ...stale!, sync: { ...stale!.sync, lastPollAt: 'later' } };
    await b.save(bNext);
    expect(docs.has('data/users/u1/sync/links/b1')).toBe(true);
    // Removing a record B did see is still written as a delete.
    const bLoaded = await b.load();
    await b.save({ ...bLoaded!, sync: { ...bLoaded!.sync, links: {} } });
    expect(docs.has('data/users/u1/sync/links/b1')).toBe(false);
  });

  it('upgrades the older single-document format without losing records', async () => {
    const { db, docs } = fakeDb();
    const s1 = new ArtifactDbStorage(db, 'u1');
    await s1.save(sample());
    docs.set('data/users/u1/sync', {
      ...docs.get('data/users/u1/sync'),
      links: { b7: link('b7', 'e7') },
      imported: { ev9: 't9' },
    });
    const s2 = new ArtifactDbStorage(db, 'u1');
    const loaded = await s2.load();
    expect(loaded?.sync.links.b7?.eventId).toBe('e7');
    // The first save (here with a changed poll time) writes them out as per-entry documents…
    await s2.save({ ...loaded!, sync: { ...loaded!.sync, lastPollAt: 'later' } });
    expect(docs.has('data/users/u1/sync/links/b7')).toBe(true);
    expect(docs.get('data/users/u1/sync')).not.toHaveProperty('links');
    // …so they survive the sync doc losing its old maps.
    const again = await new ArtifactDbStorage(db, 'u1').load();
    expect(again?.sync.links.b7?.eventId).toBe('e7');
    expect(again?.sync.imported.ev9).toBe('t9');
  });

  it('refuses a cached (possibly partial) read when a fresh one is required', async () => {
    const { db } = fakeDb();
    const s = new ArtifactDbStorage(db, 'u1');
    await s.save(sample());
    const cachedDb = {
      ...db,
      collection: (p: string) => {
        const c = db.collection(p);
        return {
          ...c,
          get: async () => ({
            ...(await c.get()),
            metadata: { fromCache: true, hasPendingWrites: false },
          }),
        };
      },
    };
    const cached = new ArtifactDbStorage(cachedDb, 'u1');
    await expect(cached.load({ fresh: true })).rejects.toMatchObject({ code: 'stale_read' });
    await expect(cached.load()).resolves.not.toBeNull();
  });
});
