/**
 * The slice of the claude.ai artifact runtime (contract 0.2.99) this app uses. See
 * claude.d.ts / mcp.d.ts / db.d.ts / sample.d.ts / user.d.ts. Every capability may be null:
 * the app must work without any of them.
 */

import type { DownloadsLike } from './download';

export interface McpContentBlock {
  type: string;
  text?: string;
  [k: string]: unknown;
}

export interface McpCallResult {
  content: McpContentBlock[];
  structuredContent?: unknown;
  payload?: unknown;
}

export interface McpError {
  code: string;
  server?: string;
  message: string;
  retryable?: boolean;
  retryAfterMs?: number;
}

export interface McpLike {
  callTool(
    server: string,
    tool: string,
    input?: unknown,
    options?: { cache?: false | object },
  ): Promise<McpCallResult>;
  listTools(
    server?: string,
  ): Promise<{ servers: { server: string; authStatus: string; tools: { name: string }[] }[] }>;
}

export interface DbDocSnap {
  id: string;
  exists: boolean;
  data(): Record<string, unknown> | undefined;
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
}

export interface DbQuerySnap {
  docs: DbDocSnap[];
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
}

export interface DbDocRef {
  id: string;
  path: string;
  get(): Promise<DbDocSnap>;
  set(data: Record<string, unknown>): Promise<void>;
  delete(): Promise<void>;
  /** Cooperative lease (set-if-not-busy); busy resolves `{acquired: false}`. */
  acquire?(o: {
    holder: string;
    ttlMs?: number;
    data?: Record<string, unknown>;
  }): Promise<{ acquired: boolean; expiresAt?: string }>;
  onSnapshot(
    next: (s: DbDocSnap) => void,
    error?: (e: { code: string; message: string }) => void,
  ): () => void;
  collection(path: string): DbCollectionRef;
}

export interface DbCollectionRef {
  path: string;
  doc(id?: string): DbDocRef;
  get(): Promise<DbQuerySnap>;
  onSnapshot(
    next: (s: DbQuerySnap) => void,
    error?: (e: { code: string; message: string }) => void,
  ): () => void;
}

export interface DbLike {
  doc(path: string): DbDocRef;
  collection(path: string): DbCollectionRef;
}

export interface SampleLike {
  (
    input: string | { role: 'user' | 'assistant'; content: string }[],
    opts?: { modelTier?: string; signal?: AbortSignal },
  ): Promise<{ text: string; truncated: boolean }>;
  json<T = unknown>(
    input: string | { role: 'user' | 'assistant'; content: string }[],
    opts?: { modelTier?: string; signal?: AbortSignal },
  ): Promise<T>;
}

export interface UserLike {
  id(): Promise<string | null>;
  isOwner(): Promise<boolean>;
}

export interface CapabilityMap {
  db: DbLike;
  mcp: McpLike;
  sample: SampleLike;
  user: UserLike;
  downloads: DownloadsLike;
}

export interface ClaudeLike {
  use<K extends keyof CapabilityMap>(name: K): Promise<CapabilityMap[K] | null>;
}

export function getClaude(
  win: unknown = typeof window !== 'undefined' ? window : undefined,
): ClaudeLike | null {
  const c = (win as { claude?: { use?: unknown } } | undefined)?.claude;
  return c && typeof c.use === 'function' ? (c as ClaudeLike) : null;
}

/** `claude.use(name)` with a timeout; resolves null on absence, rejection or timeout. */
export async function loadCapability<K extends keyof CapabilityMap>(
  claude: ClaudeLike | null,
  name: K,
  timeoutMs = 10_000,
): Promise<CapabilityMap[K] | null> {
  if (!claude) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([claude.use(name).catch(() => null), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function isMcpError(e: unknown): e is McpError {
  return typeof e === 'object' && e !== null && typeof (e as { code?: unknown }).code === 'string';
}
