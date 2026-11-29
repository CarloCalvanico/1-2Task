import { describe, expect, it } from 'vitest';
import { localLease } from './lease';

function mem() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe('localLease (one syncing tab per browser)', () => {
  it('grants a free lease, refuses another holder until it expires, and renews for the holder', () => {
    const s = mem();
    expect(localLease(s, 'k', 'tab-a', 90_000, 1_000)).toBe(true);
    expect(localLease(s, 'k', 'tab-b', 90_000, 2_000)).toBe(false);
    expect(localLease(s, 'k', 'tab-a', 90_000, 60_000)).toBe(true); // renew
    expect(localLease(s, 'k', 'tab-b', 90_000, 100_000)).toBe(false); // renewed until 150 000
    expect(localLease(s, 'k', 'tab-b', 90_000, 151_000)).toBe(true); // expired: taken over
  });

  it('grants the lease when storage is unavailable or the record is unreadable', () => {
    expect(localLease(null, 'k', 'tab-a', 90_000, 0)).toBe(true);
    const s = mem();
    s.setItem('k', '{broken');
    expect(localLease(s, 'k', 'tab-b', 90_000, 0)).toBe(true);
  });
});

describe('webTabLock (Web Locks: one tab per browser)', () => {
  it('grants the first request, refuses while held elsewhere, and is null without the API', async () => {
    const { webTabLock } = await import('./lease');
    const nav = globalThis.navigator as unknown as { locks?: unknown };
    const original = nav.locks;
    let heldByOther = false;
    const fakeLocks = {
      request: (
        _name: string,
        _opts: unknown,
        cb: (lock: object | null) => Promise<void> | undefined,
      ) => {
        void cb(heldByOther ? null : {});
        return Promise.resolve();
      },
    };
    try {
      Object.defineProperty(nav, 'locks', { value: undefined, configurable: true });
      expect(await webTabLock('t-none')).toBeNull();
      Object.defineProperty(nav, 'locks', { value: fakeLocks, configurable: true });
      heldByOther = true;
      expect(await webTabLock('t-a')).toBe(false);
      heldByOther = false;
      expect(await webTabLock('t-a')).toBe(true);
      heldByOther = true; // once this tab holds it, it keeps it
      expect(await webTabLock('t-a')).toBe(true);
      // A rejected request (e.g. not allowed in this frame) is unknown, not "someone else has it".
      Object.defineProperty(nav, 'locks', {
        value: { request: () => Promise.reject(new Error('SecurityError')) },
        configurable: true,
      });
      expect(await webTabLock('t-b')).toBeNull();
    } finally {
      Object.defineProperty(nav, 'locks', { value: original, configurable: true });
    }
  });
});
