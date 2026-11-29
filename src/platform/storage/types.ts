import type { Workspace } from '../../domain/models';
import type { SyncState } from '../../sync/engine';

export interface Persisted {
  ws: Workspace;
  sync: SyncState;
}

/** Where the workspace lives: artifact db, IndexedDB, localStorage or memory. */
export interface WorkspaceStorage {
  readonly kind: 'artifact-db' | 'indexeddb' | 'local' | 'memory';
  load(): Promise<Persisted | null>;
  /** Saves the new state; implementations write only what changed since the last save. */
  save(next: Persisted): Promise<void>;
}
