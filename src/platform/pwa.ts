/** Offline support for the hosted web build (never in the claude.ai artifact). */
export interface SwEnv {
  target: 'web' | 'artifact';
  prod: boolean;
  hasServiceWorker: boolean;
  protocol: string;
}

export function shouldRegisterServiceWorker(env: SwEnv): boolean {
  return (
    env.target === 'web' &&
    env.prod &&
    env.hasServiceWorker &&
    (env.protocol === 'https:' || env.protocol === 'http:')
  );
}

export async function registerServiceWorker(sw: {
  register(url: string, opts: { scope: string }): Promise<unknown>;
}): Promise<boolean> {
  try {
    await sw.register('/sw.js', { scope: '/' });
    return true;
  } catch {
    return false; // private mode, blocked, or unsupported: the app still works online
  }
}
