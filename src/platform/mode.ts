export type AppMode = 'artifact' | 'web';

/**
 * Artifact mode when the claude.ai runtime is present (`window.claude.use` is a function),
 * otherwise web mode. Takes the window-like object as an argument so it is testable.
 */
export function detectMode(win: unknown): AppMode {
  if (!win || typeof win !== 'object') return 'web';
  const claude = (win as { claude?: unknown }).claude;
  if (!claude || typeof claude !== 'object') return 'web';
  return typeof (claude as { use?: unknown }).use === 'function' ? 'artifact' : 'web';
}
