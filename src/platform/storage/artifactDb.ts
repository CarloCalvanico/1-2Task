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
import { webTabLock, type TabLock } from './lease';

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
    private readonly tabLock: TabLock = webTabLock,
  ) {}

  private base(): string {
    return `data/users/${encodeSegment(this.userId)}`;
  }

  async load(): Promise<Persisted | null> {
    const main = await this.db.doc(`${this.base()}/main`).get();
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
      const target = ws[c] as Record<string, unknown>;
      for (const d of snap.docs) {
        const data = d.data();
        if (data) target[decodeSegment(d.id)] = data;
      }
    }
    const syncSnap = await this.db.doc(`${this.base()}/sync`).get();
    const stored = (syncSnap.exists ? syncSnap.data() : null) as Partial<SyncState> | null;
    const sync: SyncState = { ...emptySyncState(), ...(stored ?? {}) };
    for (const m of SYNC_MAPS) {
      // Older saves kept these maps inside the sync doc; per-entry documents win over them.
      const map: Record<string, unknown> = { ...((stored?.[m.key] as object) ?? {}) };
      const snap = await this.db.collection(`${this.base()}/sync/${m.coll}`).get();
      for (const d of snap.docs) {
        const data = d.data();
        if (data) map[decodeSegment(d.id)] = m.unwrap(data);
      }
      (sync as unknown as Record<MapKey, unknown>)[m.key] = map;
    }
    const loaded: Persisted = { ws, sync };
    this.saved = JSON.parse(JSON.stringify(loaded)) as Persisted;
    return loaded;
  }

  /**
   * One device syncs at a time: a short lease on `data/users/<uid>/lease`, plus a Web Lock so only
   * one tab of this browser competes for it ("Duplicate tab" shares the holder id).
   */
  async acquireLease(holder: string, ttlMs: number): Promise<boolean | null> {
    if ((await this.tabLock('1-2task:artifact-sync')) === false) return false;
    const ref = this.db.doc(`${this.base()}/lease`);
    if (!ref.acquire) return true; // older runtime without leases: behave as before
    try {
      return (await ref.acquire({ holder, ttlMs })).acquired;
    } catch {
      return null; // unknown: the caller keeps its current role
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
    for (const c of COLLECTIONS as readonly Coll[]) {
      const before = (prev?.ws[c] ?? {}) as Record<string, unknown>;
      const after = next.ws[c] as Record<string, unknown>;
      const { set, del } = diffCollections(before, after);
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
    this.saved = JSON.parse(JSON.stringify({ ws: next.ws, sync: savedSync })) as Persisted;
  }
}
