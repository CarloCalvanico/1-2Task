import type { Persisted, WorkspaceStorage } from './types';

export class MemoryStorage implements WorkspaceStorage {
  readonly kind = 'memory' as const;
  private data: string | null = null;

  async load(): Promise<Persisted | null> {
    return this.data ? (JSON.parse(this.data) as Persisted) : null;
  }

  async save(next: Persisted): Promise<void> {
    this.data = JSON.stringify(next);
  }
}
