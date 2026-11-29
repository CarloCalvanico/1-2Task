/**
 * A cooperative lease in browser storage, so only one tab of the same browser syncs and saves a
 * whole-document store at a time. Not a lock against misbehaving code: every tab of this app
 * uses it. When storage is unavailable or the record is unreadable, the lease is granted (the app
 * then behaves as before).
 */
import type { StorageLike } from './local';

export function localLease(
  store: StorageLike | null,
  key: string,
  holder: string,
  ttlMs: number,
  nowMs: number,
): boolean {
  if (!store) return true;
  try {
    const raw = store.getItem(key);
    let cur: { holder?: unknown; until?: unknown } | null = null;
    try {
      cur = raw ? (JSON.parse(raw) as { holder?: unknown; until?: unknown }) : null;
    } catch {
      cur = null;
    }
    const busy =
      !!cur && cur.holder !== holder && typeof cur.until === 'number' && cur.until > nowMs;
    if (busy) return false;
    store.setItem(key, JSON.stringify({ holder, until: nowMs + ttlMs }));
    return true;
  } catch {
    return true;
  }
}

/** Locks this realm (tab) holds until it goes away, by name. */
const heldLocks = new Set<string>();

export type TabLock = (name: string) => Promise<boolean | null>;

/**
 * One tab per browser via the Web Locks API: the first tab to ask holds the lock until it closes or
 * reloads (the browser releases it); others get false. Atomic across tabs, unlike storage, and a
 * "Duplicate tab" doesn't share it. Resolves null where the API is missing (callers fall back).
 */
export const webTabLock: TabLock = async (name) => {
  const locks =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { locks?: LockManager }).locks
      : undefined;
  if (!locks?.request) return null;
  if (heldLocks.has(name)) return true;
  return new Promise<boolean | null>((resolve) => {
    locks
      .request(name, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        heldLocks.add(name);
        resolve(true);
        return new Promise<void>(() => {}); // held for the life of this tab
      })
      .catch(() => resolve(null)); // e.g. not allowed in this frame: unknown, use the fallback
  });
};

/** Drops our record from a storage lease (best effort, on page exit). */
export function releaseLocalLease(store: StorageLike | null, key: string, holder: string): void {
  try {
    const raw = store?.getItem(key);
    if (raw && (JSON.parse(raw) as { holder?: unknown }).holder === holder) store?.removeItem(key);
  } catch {
    /* best effort */
  }
}
