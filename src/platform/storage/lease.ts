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
