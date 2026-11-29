import type { Workspace } from '../../domain/models';
import type { SyncState } from '../../sync/engine';

export interface Persisted {
  ws: Workspace;
  sync: SyncState;
}

export interface SaveOptions {
  /** false: leave the stored sync state alone (another tab or device is the one syncing). */
  sync?: boolean;
  /**
   * false: don't write auto-placed blocks (a follower's re-plan works from an older view; only
   * blocks the user placed — locked, pinned or manual — are saved).
   */
  autoBlocks?: boolean;
}

/** Where the workspace lives: artifact db, IndexedDB, localStorage or memory. */
export interface WorkspaceStorage {
  readonly kind: 'artifact-db' | 'indexeddb' | 'local' | 'memory';
  /**
   * true when every save replaces the whole stored state (IndexedDB, localStorage): two writers
   * would overwrite each other, so only the lease holder may save.
   */
  readonly wholeDocument?: boolean;
  /** `fresh`: refuse a cached or partial read (the store needs one before a sync pass). */
  load(opts?: { fresh?: boolean }): Promise<Persisted | null>;
  /** Saves the new state; implementations write only what changed since the last save. */
  save(next: Persisted, opts?: SaveOptions): Promise<void>;
  /**
   * Cooperative single-syncer lease shared by every tab and device of this user: resolves true
   * when `holder` holds it for the next `ttlMs` (granted or renewed), false when someone else
   * does, null when unknown (an error: the caller keeps its current role).
   */
  acquireLease?(holder: string, ttlMs: number): Promise<boolean | null>;
  /** Stores one pending create right away (before the calendar call), so a takeover can adopt it. */
  writePendingCreate?(blockId: string, at: string): Promise<void>;
  /** Best effort, on page exit: let the next tab or device take over right away. */
  releaseLease?(holder: string): Promise<void>;
}
