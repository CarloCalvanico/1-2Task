/**
 * localStorage fallback (artifact without `db`). Browser storage can be missing or throw in
 * private windows and previews, so every access is guarded and failures are silent.
 */
import type { Persisted, WorkspaceStorage } from './types';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class LocalStorageStorage implements WorkspaceStorage {
  readonly kind = 'local' as const;

  constructor(
    private readonly store: StorageLike | null,
    private readonly key = '1-2task:v1',
  ) {}

  async load(): Promise<Persisted | null> {
    try {
      const raw = this.store?.getItem(this.key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Persisted;
      return parsed && typeof parsed === 'object' && parsed.ws ? parsed : null;
    } catch {
      return null;
    }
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
