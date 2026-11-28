import type { AppMode } from '../platform/mode';

export function App({ mode }: { mode: AppMode }) {
  return (
    <main>
      <h1>1-2Task</h1>
      <p>Mode: {mode}</p>
    </main>
  );
}
