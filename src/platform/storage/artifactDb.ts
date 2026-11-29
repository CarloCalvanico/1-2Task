/**
 * Artifact `db` storage. Everything lives in the viewer's private subtree
 * `data/users/<userId>/` (private even from the artifact's owner):
 *   data/users/<uid>/main                 { version, settings }
 *   data/users/<uid>/main/<collection>/<id> one document per task, project, section, label,
 *                                         filter, block or habit
 *   data/users/<uid>/sync                 sync state (links, imported ids, snapshot, log)
 * Saves are diffed against the last saved state and serialised (one write at a time per document).
 */
import type { DbLike } from '../claudeRuntime';
import type { Workspace } from '../../domain/models';
import type { SyncState } from '../../sync/engine';
import { emptySyncState } from '../../sync/engine';
import type { Persisted, SaveOptions, WorkspaceStorage } from './types';

const COLLECTIONS = [
  'tasks',
  'projects',
  'sections',
  'labels',
  'filters',
  'blocks',
  'habits',
] as const;
type Coll = (typeof COLLECTIONS)[number];

/**
 * Sync records that must never be lost to a stale writer are stored one document per entry under
 * `data/users/<uid>/sync/<name>/<id>` and saved as diffs, like the workspace: a device that never
 * saw a record can't delete it. Values are wrapped in objects (db documents are objects).
 */
const SYNC_MAPS = [
  {
    key: 'links',
    coll: 'links',
    wrap: (v: unknown) => v,
    unwrap: (d: Record<string, unknown>) => d,
  },
  {
    key: 'pendingCreates',
    coll: 'pending',
    wrap: (v: unknown) => ({ at: v }),
    unwrap: (d: Record<string, unknown>) => d.at,
  },
  {
    key: 'imported',
    coll: 'imported',
    wrap: (v: unknown) => ({ taskId: v }),
    unwrap: (d: Record<string, unknown>) => d.taskId,
  },
] as const;
type MapKey = (typeof SYNC_MAPS)[number]['key'];

function scalarSync(sync: SyncState | null | undefined): Record<string, unknown> | null {
  if (!sync) return null;
  const { links: _l, pendingCreates: _p, imported: _i, ...rest } = sync;
  return rest;
}

/** Path segments allow letters, digits and `_ - . ~ : @ +`; anything else is %-encoded with `~xx`. */
export function encodeSegment(id: string): string {
  const enc = id.replace(
    /[^A-Za-z0-9_\-.:@+]/g,
    (c) => `~${c.charCodeAt(0).toString(16).padStart(2, '0')}`,
  );
  return enc === '.' || enc === '..' ? `~2e${enc.slice(1)}` : enc;
}

export function decodeSegment(seg: string): string {
  return seg.replace(/~([0-9a-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

export function diffCollections(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): { set: string[]; del: string[] } {
  const set: string[] = [];
  const del: string[] = [];
  for (const [k, v] of Object.entries(next)) {
    if (!(k in prev) || JSON.stringify(prev[k]) !== JSON.stringify(v)) set.push(k);
  }
  for (const k of Object.keys(prev)) if (!(k in next)) del.push(k);
  return { set, del };
}

export class ArtifactDbStorage implements WorkspaceStorage {
  readonly kind = 'artifact-db' as const;
  private saved: Persisted | null = null;
  private pending: Persisted | null = null;
  private pendingOpts: SaveOptions = {};
  private running: Promise<void> | null = null;

  constructor(
    private readonly db: DbLike,
    private readonly userId: string,
  ) {}

  private base(): string {
    return `data/users/${encodeSegment(this.userId)}`;
  }

  /**
   * Reads everything. Waits for a save in progress, so it never sees a half-written state of this
   * device. With `fresh`, a cached (possibly partial) read is refused (`stale_read`): a sync pass
   * must not run on it.
   */
  async load(opts: { fresh?: boolean } = {}): Promise<Persisted | null> {
    if (this.running) await this.running.catch(() => {});
    const check = (snap: { metadata?: { fromCache?: boolean } }) => {
      if (opts.fresh && snap.metadata?.fromCache)
        throw { code: 'stale_read', message: 'Saved data came from the offline cache.' };
    };
    const main = await this.db.doc(`${this.base()}/main`).get();
    check(main);
    if (!main.exists) return null;
    const head = main.data() as { version?: number; settings?: Workspace['settings'] } | undefined;
    const ws: Workspace = {
      version: 1,
      tasks: {},
      projects: {},
      sections: {},
      labels: {},
      filters: {},
      blocks: {},
      habits: {},
      settings: head?.settings as Workspace['settings'],
    };
    for (const c of COLLECTIONS) {
      const snap = await this.db.collection(`${this.base()}/main/${c}`).get();
      check(snap);
      const target = ws[c] as Record<string, unknown>;
      for (const d of snap.docs) {
        const data = d.data();
        if (data) target[decodeSegment(d.id)] = data;
      }
    }
    const syncSnap = await this.db.doc(`${this.base()}/sync`).get();
    check(syncSnap);
    const stored = (syncSnap.exists ? syncSnap.data() : null) as Partial<SyncState> | null;
    const sync: SyncState = { ...emptySyncState(), ...(stored ?? {}) };
    // What is really stored as per-entry documents (the base for the next diff). Entries that only
    // exist in an older in-document map are left out of it, so the next save writes them out.
    const savedSync: SyncState = { ...sync };
    // Read in the reverse of the write order (a save writes a link before deleting its pending
    // create): a reader racing a save then always sees at least one of the two.
    for (const m of [...SYNC_MAPS].reverse()) {
      const legacy: Record<string, unknown> = { ...((stored?.[m.key] as object) ?? {}) };
      const perEntry: Record<string, unknown> = {};
      const snap = await this.db.collection(`${this.base()}/sync/${m.coll}`).get();
      check(snap);
      for (const d of snap.docs) {
        const data = d.data();
        if (data) perEntry[decodeSegment(d.id)] = m.unwrap(data);
      }
      (sync as unknown as Record<MapKey, unknown>)[m.key] = { ...legacy, ...perEntry };
      (savedSync as unknown as Record<MapKey, unknown>)[m.key] = perEntry;
    }
    const loaded: Persisted = { ws, sync };
    this.saved = JSON.parse(JSON.stringify({ ws, sync: savedSync })) as Persisted;
    return loaded;
  }

  /**
   * One tab or device syncs at a time: a short lease on `data/users/<uid>/lease`. Each page load
   * has its own holder id, so tabs (a duplicated one too) compete like devices.
   */
  async acquireLease(holder: string, ttlMs: number): Promise<boolean | null> {
    const ref = this.db.doc(`${this.base()}/lease`);
    if (!ref.acquire) return true; // older runtime without leases: behave as before
    try {
      return (await ref.acquire({ holder, ttlMs })).acquired;
    } catch {
      return null; // unknown: the caller keeps its current role
    }
  }

  /** Writes one pending-create record now (before the calendar call), and remembers it as saved. */
  async writePendingCreate(blockId: string, at: string): Promise<void> {
    // After a running save, so its diff base and this record don't overwrite each other.
    if (this.running) await this.running.catch(() => {});
    await this.db.doc(`${this.base()}/sync/pending/${encodeSegment(blockId)}`).set({ at });
    if (this.saved?.sync)
      this.saved.sync.pendingCreates = { ...this.saved.sync.pendingCreates, [blockId]: at };
  }

  /** Shortens our own lease to the minimum (there is no release verb); ignored if not ours. */
  async releaseLease(holder: string): Promise<void> {
    try {
      await this.db.doc(`${this.base()}/lease`).acquire?.({ holder, ttlMs: 1000 });
    } catch {
      /* best effort */
    }
  }

  /** Queues a save; concurrent calls coalesce into the latest state. */
  save(next: Persisted, opts: SaveOptions = {}): Promise<void> {
    this.pending = next;
    this.pendingOpts = opts;
    if (!this.running) {
      this.running = (async () => {
        try {
          while (this.pending) await this.flush();
        } finally {
          this.running = null;
        }
      })();
    }
    return this.running;
  }

  private async flush(): Promise<void> {
    const next = this.pending;
    const opts = this.pendingOpts;
    this.pending = null;
    if (!next) return;
    const prev = this.saved;
    const base = this.base();
    const settingsChanged =
      !prev || JSON.stringify(prev.ws.settings) !== JSON.stringify(next.ws.settings);
    if (settingsChanged)
      await this.db.doc(`${base}/main`).set({ version: 1, settings: next.ws.settings });
    const userPlaced = (b: unknown) => {
      const x = b as { locked?: boolean; pinned?: boolean; source?: string } | undefined;
      return !!x && (!!x.locked || !!x.pinned || x.source !== 'auto');
    };
    let savedBlocks: Record<string, unknown> | null = null;
    for (const c of COLLECTIONS as readonly Coll[]) {
      const before = (prev?.ws[c] ?? {}) as Record<string, unknown>;
      const after = next.ws[c] as Record<string, unknown>;
      let { set, del } = diffCollections(before, after);
      if (c === 'blocks' && opts.autoBlocks === false) {
        set = set.filter((id) => userPlaced(after[id]));
        del = del.filter((id) => userPlaced(before[id]));
        savedBlocks = { ...before };
        for (const id of set) savedBlocks[id] = after[id];
        for (const id of del) delete savedBlocks[id];
      }
      for (const id of set)
        await this.db
          .doc(`${base}/main/${c}/${encodeSegment(id)}`)
          .set(after[id] as Record<string, unknown>);
      for (const id of del) await this.db.doc(`${base}/main/${c}/${encodeSegment(id)}`).delete();
    }
    // Per-entry sync records: always saved as diffs (safe from any device).
    for (const m of SYNC_MAPS) {
      const before = (prev?.sync?.[m.key] as Record<string, unknown> | undefined) ?? {};
      const after = (next.sync[m.key] as Record<string, unknown> | undefined) ?? {};
      const { set, del } = diffCollections(before, after);
      for (const id of set)
        await this.db
          .doc(`${base}/sync/${m.coll}/${encodeSegment(id)}`)
          .set(m.wrap(after[id]) as Record<string, unknown>);
      for (const id of del)
        await this.db.doc(`${base}/sync/${m.coll}/${encodeSegment(id)}`).delete();
    }
    // The rest of the sync state (snapshot, log, cursors): only the device that syncs writes it.
    const writeSync = opts.sync !== false;
    const nextScalar = scalarSync(next.sync)!;
    const prevScalar = scalarSync(prev?.sync);
    if (writeSync && (!prevScalar || JSON.stringify(prevScalar) !== JSON.stringify(nextScalar))) {
      await this.db.doc(`${base}/sync`).set(nextScalar);
    }
    // Remember what is really stored: the maps just written, and the scalar part only if written.
    const savedSync = writeSync
      ? next.sync
      : prev?.sync
        ? {
            ...prev.sync,
            links: next.sync.links,
            pendingCreates: next.sync.pendingCreates,
            imported: next.sync.imported,
          }
        : null;
    const savedWs = savedBlocks ? { ...next.ws, blocks: savedBlocks } : next.ws;
    this.saved = JSON.parse(JSON.stringify({ ws: savedWs, sync: savedSync })) as Persisted;
  }
}
