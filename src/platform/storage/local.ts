/**
 * localStorage fallback (artifact without `db`). Browser storage can be missing or throw in
 * private windows and previews, so every access is guarded and failures are silent.
 */
import type { Persisted, WorkspaceStorage } from './types';
import { localLease, releaseLocalLease, webTabLock, type TabLock } from './lease';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class LocalStorageStorage implements WorkspaceStorage {
  readonly kind = 'local' as const;
  readonly wholeDocument = true;

  constructor(
    private readonly store: StorageLike | null,
    private readonly key = '1-2task:v1',
    private readonly tabLock: TabLock = webTabLock,
  ) {}

  async load(): Promise<Persisted | null> {
    let raw: string | null | undefined;
    try {
      raw = this.store?.getItem(this.key);
    } catch {
      return null; // storage blocked: nothing to lose, run in memory
    }
    if (!raw) return null;
    let parsed: Persisted | null;
    try {
      parsed = JSON.parse(raw) as Persisted;
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === 'object' && parsed.ws) return parsed;
    // Unreadable data: keep a copy before the app starts fresh and saves over the main key. If
    // the copy can't be written, fail the load so the app blocks saves instead of losing it.
    try {
      this.store?.setItem(`${this.key}:unreadable-backup`, raw);
    } catch {
      throw { code: 'unavailable', message: 'Could not back up unreadable saved data.' };
    }
    return null;
  }

  /** One tab per browser saves and syncs (a lease next to the data). */
  async acquireLease(holder: string, ttlMs: number): Promise<boolean> {
    const lock = await this.tabLock(`${this.key}:tab`);
    return lock ?? localLease(this.store, `${this.key}:lease`, holder, ttlMs, Date.now());
  }

  async releaseLease(holder: string): Promise<void> {
    releaseLocalLease(this.store, `${this.key}:lease`, holder);
  }

  async save(next: Persisted): Promise<void> {
    try {
      this.store?.setItem(this.key, JSON.stringify(next));
    } catch {
      /* quota or blocked storage: the app keeps working in memory */
    }
  }
}

export function safeLocalStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}
