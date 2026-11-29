/**
 * In-memory fake of the artifact `db` capability for tests: path grammar, set/get/delete, collection
 * listing, and the cooperative `acquire` lease (with an injectable clock).
 */
import type { DbCollectionRef, DbDocRef, DbLike } from '../claudeRuntime';

export function fakeDb(clock: () => number = () => Date.now()) {
  const docs = new Map<string, Record<string, unknown>>();
  const writes: string[] = [];
  const leases = new Map<string, { holder: string; until: number }>();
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
        data: () => (docs.has(path) ? JSON.parse(JSON.stringify(docs.get(path))) : undefined),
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
      acquire: async ({ holder, ttlMs }) => {
        const now = clock();
        const cur = leases.get(path);
        if (cur && cur.until > now && cur.holder !== holder)
          return { acquired: false, expiresAt: new Date(cur.until).toISOString() };
        const until = now + Math.min(600_000, Math.max(1000, ttlMs || 30_000));
        leases.set(path, { holder, until });
        return { acquired: true, expiresAt: new Date(until).toISOString() };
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
            data: () => JSON.parse(JSON.stringify(v)),
            metadata: { fromCache: false, hasPendingWrites: false },
          })),
        metadata: { fromCache: false, hasPendingWrites: false },
      }),
      onSnapshot: () => () => {},
    };
  };
  const db: DbLike = { doc: docRef, collection: colRef };
  return { db, docs, writes, leases };
}
