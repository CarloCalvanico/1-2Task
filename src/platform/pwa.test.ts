import { describe, expect, it, vi } from 'vitest';
import { registerServiceWorker, shouldRegisterServiceWorker } from './pwa';

describe('service worker registration', () => {
  it('registers only for the production web build in a browser that supports it, over http(s)', () => {
    const ok = { target: 'web', prod: true, hasServiceWorker: true, protocol: 'https:' } as const;
    expect(shouldRegisterServiceWorker(ok)).toBe(true);
    expect(shouldRegisterServiceWorker({ ...ok, protocol: 'http:' })).toBe(true);
    expect(shouldRegisterServiceWorker({ ...ok, target: 'artifact' })).toBe(false);
    expect(shouldRegisterServiceWorker({ ...ok, prod: false })).toBe(false);
    expect(shouldRegisterServiceWorker({ ...ok, hasServiceWorker: false })).toBe(false);
    expect(shouldRegisterServiceWorker({ ...ok, protocol: 'file:' })).toBe(false);
  });

  it('registers /sw.js and swallows failures (the app works without it)', async () => {
    const register = vi.fn().mockRejectedValue(new Error('blocked'));
    await expect(registerServiceWorker({ register })).resolves.toBe(false);
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    const ok = vi.fn().mockResolvedValue({});
    await expect(registerServiceWorker({ register: ok })).resolves.toBe(true);
  });
});
