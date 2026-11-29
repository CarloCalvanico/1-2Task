/** IndexedDB storage for the hosted web app (no server, no accounts). */
import { openDB, type IDBPDatabase } from 'idb';
import type { Persisted, WorkspaceStorage } from './types';
import { localLease, releaseLocalLease, webTabLock, type TabLock } from './lease';
import { safeLocalStorage } from './local';

const STORE = 'state';
const KEY = 'workspace';

export class IndexedDbStorage implements WorkspaceStorage {
  readonly kind = 'indexeddb' as const;
  readonly wholeDocument = true;
  private dbp: Promise<IDBPDatabase> | null = null;

  constructor(
    private readonly name = '1-2task',
    private readonly tabLock: TabLock = webTabLock,
  ) {}

  private db(): Promise<IDBPDatabase> {
    this.dbp ??= openDB(this.name, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      },
    });
    return this.dbp;
  }

  async load(): Promise<Persisted | null> {
    const v = (await (await this.db()).get(STORE, KEY)) as Persisted | undefined;
    return v ?? null;
  }

  /** One tab per browser saves and syncs (a lease in localStorage, shared by this app's tabs). */
  async acquireLease(holder: string, ttlMs: number): Promise<boolean> {
    const lock = await this.tabLock(`${this.name}:tab`);
    return lock ?? localLease(safeLocalStorage(), `${this.name}:lease`, holder, ttlMs, Date.now());
  }

  async releaseLease(holder: string): Promise<void> {
    releaseLocalLease(safeLocalStorage(), `${this.name}:lease`, holder);
  }

  async save(next: Persisted): Promise<void> {
    // Structured clone keeps it simple; JSON round-trip strips any non-plain values.
    await (await this.db()).put(STORE, JSON.parse(JSON.stringify(next)) as Persisted, KEY);
  }
}
