// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { GisAuth, GOOGLE_SCOPES } from './gis';

type Cfg = { client_id: string; scope: string; callback: (r: { access_token?: string }) => void };

function fakeGoogle(granted: boolean[] = []) {
  const prompts: (string | undefined)[] = [];
  let cfg: Cfg | null = null;
  (window as unknown as { google: unknown }).google = {
    accounts: {
      oauth2: {
        hasGrantedAllScopes: () => granted.shift() ?? true,
        initTokenClient: (c: Cfg) => {
          cfg = c;
          return {
            requestAccessToken: (o?: { prompt?: string }) => {
              prompts.push(o?.prompt);
              queueMicrotask(() => cfg!.callback({ access_token: 'tok' }));
            },
          };
        },
        revoke: () => {},
      },
    },
  };
  return { prompts, cfg: () => cfg };
}

afterEach(() => {
  delete (window as unknown as { google?: unknown }).google;
});

describe('GisAuth', () => {
  it('connects without forcing the consent screen (Google asks only when needed)', async () => {
    const g = fakeGoogle();
    const auth = new GisAuth('client-1');
    await expect(auth.connect()).resolves.toBe('tok');
    expect(g.prompts).toEqual(['']);
    expect(g.cfg()).toMatchObject({ client_id: 'client-1', scope: GOOGLE_SCOPES });
    expect(auth.connected).toBe(true);
    await expect(auth.getToken()).resolves.toBe('tok'); // cached, no second request
    expect(g.prompts).toHaveLength(1);
  });

  it('rejects a connect where a calendar permission was unticked, then asks for consent again', async () => {
    const g = fakeGoogle([false, true]);
    const auth = new GisAuth('client-1');
    await expect(auth.connect()).rejects.toThrow(/both calendar permissions/);
    expect(auth.connected).toBe(false);
    await expect(auth.connect()).resolves.toBe('tok');
    expect(g.prompts).toEqual(['', 'consent']);
  });
});
