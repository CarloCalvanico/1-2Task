import { useEffect } from 'react';
import { useApp } from '../hooks';

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  const undo = useApp((s) => s.undo);
  const depth = useApp((s) => s.history.past.length);
  useEffect(() => {
    if (!toasts.length) return;
    const timers = toasts.map((t) =>
      setTimeout(
        () => dismiss(t.id),
        t.kind === 'error' ? 8000 : t.kind === 'reminder' ? 15000 : 5000,
      ),
    );
    return () => timers.forEach(clearTimeout);
  }, [toasts, dismiss]);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>
          <span style={{ flex: 1, minWidth: 0 }}>{t.message}</span>
          {t.kind === 'undo' && t.depth === depth && (
            <button
              className="btn small"
              onClick={() => {
                undo();
                dismiss(t.id);
              }}
            >
              Undo
            </button>
          )}
          <button className="btn small" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
