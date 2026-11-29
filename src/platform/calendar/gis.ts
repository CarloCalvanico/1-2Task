/**
 * Google Identity Services token client for the hosted web app. Loads
 * https://accounts.google.com/gsi/client only when VITE_GOOGLE_CLIENT_ID is set and the user asks
 * to connect. Tokens live in memory only (never persisted) and are refreshed on demand.
 */
export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
].join(' ');

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
}

interface TokenClient {
  requestAccessToken(opts?: { prompt?: string }): void;
}

interface GoogleGlobal {
  accounts: {
    oauth2: {
      initTokenClient(cfg: {
        client_id: string;
        scope: string;
        callback: (r: TokenResponse) => void;
        error_callback?: (e: { type?: string; message?: string }) => void;
      }): TokenClient;
      revoke(token: string, done?: () => void): void;
      hasGrantedAllScopes?(r: TokenResponse, ...scopes: string[]): boolean;
    };
  };
}

let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if ((window as unknown as { google?: GoogleGlobal }).google?.accounts?.oauth2)
    return Promise.resolve();
  scriptPromise ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error('Could not load Google sign-in'));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export class GisAuth {
  private client: TokenClient | null = null;
  private token: string | null = null;
  private expiresAt = 0;
  private waiters: { resolve: (t: string) => void; reject: (e: Error) => void }[] = [];
  /** Set when the user unticked a permission: the next connect shows the consent screen again. */
  private needConsent = false;

  constructor(private readonly clientId: string) {}

  get connected(): boolean {
    return !!this.token;
  }

  private async ensureClient(): Promise<TokenClient> {
    if (this.client) return this.client;
    await loadScript();
    const g = (window as unknown as { google: GoogleGlobal }).google;
    this.client = g.accounts.oauth2.initTokenClient({
      client_id: this.clientId,
      scope: GOOGLE_SCOPES,
      callback: (r) => {
        const waiters = this.waiters.splice(0);
        if (r.error || !r.access_token) {
          for (const w of waiters) w.reject(new Error(r.error ?? 'No access token'));
          return;
        }
        // Both calendar permissions are needed (writes and reads); a partial grant would only
        // fail later with 403s, so refuse it now.
        const all = g.accounts.oauth2.hasGrantedAllScopes?.(r, ...GOOGLE_SCOPES.split(' ')) ?? true;
        if (!all) {
          this.needConsent = true;
          for (const w of waiters)
            w.reject(new Error('Please allow both calendar permissions, then connect again.'));
          return;
        }
        this.needConsent = false;
        this.token = r.access_token;
        this.expiresAt = Date.now() + (r.expires_in ?? 3600) * 1000 - 60_000;
        for (const w of waiters) w.resolve(r.access_token);
      },
      error_callback: (e) => {
        for (const w of this.waiters.splice(0))
          w.reject(new Error(e.message ?? e.type ?? 'Sign-in cancelled'));
      },
    });
    return this.client;
  }

  /** Interactive connect (must run from a click). */
  async connect(): Promise<string> {
    const client = await this.ensureClient();
    return new Promise<string>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      // '' = Google shows the consent screen only when access hasn't been granted yet.
      client.requestAccessToken({ prompt: this.needConsent ? 'consent' : '' });
    });
  }

  /**
   * A valid token. When it has expired, this does NOT open Google's pop-up (it would run from a
   * timer, be blocked, and never return): it rejects with `reauth_required`, and the app asks the
   * user to click Connect again.
   */
  async getToken(): Promise<string> {
    if (this.token && Date.now() < this.expiresAt) return this.token;
    this.token = null;
    throw Object.assign(new Error('Google sign-in expired. Click Connect to keep syncing.'), {
      code: 'reauth_required',
    });
  }

  disconnect(): void {
    const g = (window as unknown as { google?: GoogleGlobal }).google;
    if (this.token && g) g.accounts.oauth2.revoke(this.token);
    this.token = null;
    this.expiresAt = 0;
  }
}
