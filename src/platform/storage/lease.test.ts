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
