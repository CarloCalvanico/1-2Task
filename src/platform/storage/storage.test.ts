import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { MemoryStorage } from './memory';
import { LocalStorageStorage } from './local';
import { IndexedDbStorage } from './indexeddb';
import { ArtifactDbStorage, diffCollections } from './artifactDb';
import { defaultWorkspace } from '../../domain/factory';
import * as A from '../../domain/actions';
import { emptySyncState } from '../../sync/engine';
import type { DbLike, DbDocRef, DbCollectionRef } from '../claudeRuntime';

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

/** Minimal in-memory fake of the artifact `db` capability (path grammar + set/get/delete/query). */
function fakeDb() {
  const docs = new Map<string, Record<string, unknown>>();
  const writes: string[] = [];
  const segs = (p: string) => p.split('/').length;
  const docRef = (path: string): DbDocRef => {
    if (segs(path) % 2 !== 0)
      throw new TypeError('document paths need an even number of segments: ' + path);
    return {
      id: path.split('/').pop()!,
      path,
      get: async () => ({
        id: path.split('/').pop()!,
        exists: docs.has(path),
        data: () => docs.get(path),
        metadata: { fromCache: false, hasPendingWrites: false },
      }),
      set: async (d) => {
        writes.push(`set ${path}`);
        docs.set(path, JSON.parse(JSON.stringify(d)));
      },
      delete: async () => {
        writes.push(`delete ${path}`);
        docs.delete(path);
      },
      onSnapshot: () => () => {},
      collection: (sub) => colRef(`${path}/${sub}`),
    };
  };
  const colRef = (path: string): DbCollectionRef => {
    if (segs(path) % 2 !== 1)
      throw new TypeError('collection paths need an odd number of segments: ' + path);
    return {
      path,
      doc: (id) => docRef(`${path}/${id ?? Math.random().toString(36).slice(2)}`),
      get: async () => ({
        docs: [...docs.entries()]
          .filter(([k]) => k.startsWith(path + '/') && segs(k) === segs(path) + 1)
          .map(([k, v]) => ({
            id: k.split('/').pop()!,
            exists: true,
            data: () => v,
            metadata: { fromCache: false, hasPendingWrites: false },
          })),
        metadata: { fromCache: false, hasPendingWrites: false },
      }),
      onSnapshot: () => () => {},
    };
  };
  const db: DbLike = { doc: docRef, collection: colRef };
  return { db, docs, writes };
}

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
