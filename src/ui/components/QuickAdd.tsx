/** Quick Add (Q): natural-language entry with live token highlighting and an optional AI fallback. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useDialogFocus } from '../useDialogFocus';
import { parseQuickAdd, type QuickAddResult } from '../../domain/quickadd';
import * as A from '../../domain/actions';
import { useApp, useToday } from '../hooks';
import { formatDue, formatDuration } from '../format';
import type { AiQuickAdd } from '../../platform/ai/ai';
import { Icon } from '../icons';

const LOW_CONFIDENCE = 0.7;

function Highlight({ text, result }: { text: string; result: QuickAddResult }) {
  const parts: ReactNode[] = [];
  let pos = 0;
  for (const t of [...result.tokens].sort((a, b) => a.start - b.start)) {
    if (t.start < pos) continue;
    if (t.start > pos) parts.push(text.slice(pos, t.start));
    parts.push(
      <mark
        key={t.start}
        className={`qa-tok ${t.unknown ? 'unknown' : ''}`}
        style={{ color: 'transparent' }}
      >
        {text.slice(t.start, t.end)}
      </mark>,
    );
    pos = t.end;
  }
  parts.push(text.slice(pos) + '​');
  return (
    <div className="qa-mirror" aria-hidden="true">
      {parts}
    </div>
  );
}

export function QuickAdd() {
  const open = useApp((s) => s.quickAdd.open);
  const defaults = useApp((s) => s.quickAdd.defaults);
  const close = useApp((s) => s.closeQuickAdd);
  const dispatch = useApp((s) => s.dispatch);
  const ws = useApp((s) => s.history.present);
  const ai = useApp((s) => s.ai)();
  const { today, nowMinutes } = useToday();
  const [text, setText] = useState('');
  const [aiResult, setAiResult] = useState<AiQuickAdd | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setText('');
      setAiResult(null);
      setAiError(null);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const result = useMemo(
    () =>
      parseQuickAdd(text, {
        today,
        nowMinutes,
        projects: Object.values(ws.projects),
        sections: Object.values(ws.sections),
        labels: Object.values(ws.labels),
      }),
    [text, today, nowMinutes, ws.projects, ws.sections, ws.labels],
  );

  useDialogFocus(dialogRef, open);
  if (!open) return null;

  const submit = (fromAi?: AiQuickAdd) => {
    if (!text.trim() && !fromAi) return;
    const qa: QuickAddResult = fromAi
      ? {
          ...result,
          title: fromAi.title,
          ...(fromAi.due ? { due: fromAi.due } : {}),
          ...(fromAi.priority ? { priority: fromAi.priority } : {}),
          labels: [...new Set([...result.labels, ...(fromAi.labels ?? [])])],
          ...(fromAi.durationMin ? { durationMin: fromAi.durationMin } : {}),
        }
      : result;
    dispatch(
      `Added "${qa.title || 'Untitled task'}"`,
      (w, ctx) => A.addTaskFromQuickAdd(w, qa, defaults, ctx).ws,
    );
    setText('');
    setAiResult(null);
    inputRef.current?.focus();
  };

  const askClaude = async () => {
    setAiBusy(true);
    setAiError(null);
    try {
      setAiResult(await ai.quickAdd(text, today));
    } catch (e) {
      const code = (e as { code?: string })?.code;
      setAiError(
        code === 'rate_limited'
          ? 'Claude is busy. Try again in a minute.'
          : "Claude couldn't read this one.",
      );
    } finally {
      setAiBusy(false);
    }
  };

  const project = result.projectId
    ? ws.projects[result.projectId]
    : defaults.projectId
      ? ws.projects[defaults.projectId]
      : undefined;
  const lowConfidence = text.trim().length > 0 && result.confidence < LOW_CONFIDENCE;

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={dialogRef}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qa-title"
      >
        <h2 id="qa-title">Add task</h2>
        <div className="qa-field">
          <Highlight text={text} result={result} />
          <textarea
            ref={inputRef}
            id="quick-add-input"
            className="qa-input"
            rows={1}
            value={text}
            placeholder="e.g. Write report tomorrow 3pm #Work p2 @deep 1h"
            aria-label="New task: name, date, #project, @label, priority"
            aria-describedby="qa-hint"
            onChange={(e) => {
              setText(e.target.value.replace(/\n/g, ' '));
              setAiResult(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                close();
              }
            }}
          />
        </div>
        <div className="qa-preview" aria-live="polite">
          {result.title && <span className="chip">{result.title}</span>}
          <span className="chip">
            {project
              ? `# ${project.name}`
              : result.projectName
                ? `# ${result.projectName} (new)`
                : '# Inbox'}
          </span>
          {result.sectionName && (
            <span className="chip">
              / {result.sectionName}
              {result.sectionId ? '' : ' (new)'}
            </span>
          )}
          {result.due === null && <span className="chip">No date</span>}
          {result.due && (
            <span className="chip accent">
              {result.due.recurrence ? `↻ ${result.due.string}` : formatDue(result.due, today)}
            </span>
          )}
          {result.priority && result.priority < 4 && (
            <span className="chip">P{result.priority}</span>
          )}
          {result.labels.map((l) => (
            <span key={l} className="chip">
              @{l}
            </span>
          ))}
          {result.durationMin != null && (
            <span className="chip">{formatDuration(result.durationMin)}</span>
          )}
          {result.deadline && (
            <span className="chip warn">
              Deadline {formatDue({ date: result.deadline }, today)}
            </span>
          )}
          {result.reminderMinutes?.map((m) => (
            <span key={m} className="chip">
              Remind {formatDuration(m)} before
            </span>
          ))}
        </div>
        {lowConfidence && (
          <div className="row" style={{ fontSize: 13 }}>
            <span className="muted">
              {result.issues[0] ?? 'Some words look like a date I couldn’t read.'}
            </span>
            {ai.available && (
              <button className="btn small" onClick={askClaude} disabled={aiBusy || ai.coolingDown}>
                <Icon name="sparkles" size={14} />{' '}
                {aiBusy ? 'Asking Claude…' : 'Ask Claude to read it'}
              </button>
            )}
          </div>
        )}
        {aiError && (
          <div className="muted" role="alert">
            {aiError}
          </div>
        )}
        {aiResult && (
          <div className="panel" style={{ padding: 10 }}>
            <div className="row" style={{ gap: 6 }}>
              <strong style={{ fontSize: 13 }}>Claude read it as</strong>
              <span className="chip">{aiResult.title}</span>
              {aiResult.due && (
                <span className="chip accent">{formatDue(aiResult.due, today)}</span>
              )}
              {aiResult.priority && <span className="chip">P{aiResult.priority}</span>}
              {aiResult.labels?.map((l) => (
                <span key={l} className="chip">
                  @{l}
                </span>
              ))}
              {aiResult.durationMin && (
                <span className="chip">{formatDuration(aiResult.durationMin)}</span>
              )}
            </div>
            <div className="row">
              <button className="btn primary small" onClick={() => submit(aiResult)}>
                Use this
              </button>
              <button className="btn small" onClick={() => setAiResult(null)}>
                Keep mine
              </button>
            </div>
          </div>
        )}
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span id="qa-hint" className="faint" style={{ fontSize: 12 }}>
            # project · / section · @ or % label · p1–p4 · {'{deadline}'} · !30m reminder · 45m
          </span>
          <div className="row">
            <button className="btn" onClick={close}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => submit()} disabled={!text.trim()}>
              Add task
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
