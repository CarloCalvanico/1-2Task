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
    const sync = (syncSnap.exists ? syncSnap.data() : null) as SyncState | null;
    const loaded: Persisted = { ws, sync: { ...emptySyncState(), ...(sync ?? {}) } };
    this.saved = JSON.parse(JSON.stringify(loaded)) as Persisted;
    return loaded;
  }

  /** One device syncs at a time: a short lease on `data/users/<uid>/lease`. */
  async acquireLease(holder: string, ttlMs: number): Promise<boolean> {
    const ref = this.db.doc(`${this.base()}/lease`);
    if (!ref.acquire) return true; // older runtime without leases: behave as before
    try {
      return (await ref.acquire({ holder, ttlMs })).acquired;
    } catch {
      return false; // unknown: don't sync this round (the next poll retries)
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
    const writeSync = opts.sync !== false;
    if (writeSync && (!prev?.sync || JSON.stringify(prev.sync) !== JSON.stringify(next.sync))) {
      await this.db.doc(`${base}/sync`).set(next.sync as unknown as Record<string, unknown>);
    }
    // When the sync doc wasn't written, remember the one in the store (or none), so a later save
    // that may write it compares against what is really stored.
    this.saved = JSON.parse(
      JSON.stringify(writeSync ? next : { ws: next.ws, sync: prev?.sync ?? null }),
    ) as Persisted;
  }
}
