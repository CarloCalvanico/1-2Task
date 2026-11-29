/** Settings → Import & export: JSON backup out/in, Todoist CSV in. */
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import type { Workspace } from '../../../domain/models';
import {
  ImportError,
  exportJSON,
  importJSON,
  importTodoistCSV,
  type TodoistImportResult,
} from '../../../domain/importExport';
import { todayIn } from '../../../domain/time';
import { useApp, useAppStore } from '../../hooks';
import { backupFilename, dueFromPhrase } from '../../optionsForm';
import { Panel } from './fields';

function readText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error ?? new Error('read failed'));
    r.readAsText(file);
  });
}

function errorText(e: unknown): string {
  if (e instanceof ImportError) return e.message;
  return `Couldn't read the file: ${e instanceof Error ? e.message : String(e)}`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function DataPanel() {
  return (
    <Panel id="data" title="Import & export">
      <ExportBackup />
      <ImportBackup />
      <ImportTodoist />
    </Panel>
  );
}

function ExportBackup() {
  const store = useAppStore();
  const download = useApp((s) => s.download);
  const id = useId();
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  const [saving, setSaving] = useState(false);
  const onExport = async () => {
    if (saving) return;
    const st = store.getState();
    const ws = st.ws();
    const now = st.ctx().now;
    const json = exportJSON(ws, now);
    setNote(null);
    setSaving(true);
    const result = await download(
      backupFilename(now, ws.settings.scheduler.timeZone),
      json,
    ).finally(() => setSaving(false));
    if (result === 'saved') {
      setText(null);
      setNote('Backup downloaded.');
    } else if (result === 'declined') {
      setText(null);
      setNote('Export cancelled. Nothing was saved.');
    } else if (result === 'busy') {
      setNote('A save prompt is already open. Finish it, then try again.');
    } else {
      setText(json);
      setNote(
        "This page can't download files here. Copy the backup below and save it as a .json file.",
      );
    }
  };

  const selectAll = () => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.select();
    setNote('Selected: press Ctrl+C (⌘C on a Mac) to copy.');
  };

  const onCopy = () => {
    if (text === null) return;
    try {
      const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
      if (!clip || typeof clip.writeText !== 'function') return selectAll();
      clip.writeText(text).then(() => setNote('Copied to the clipboard.'), selectAll);
    } catch {
      selectAll();
    }
  };

  return (
    <div className="opt-block">
      <div className="row">
        <button type="button" className="btn" onClick={() => void onExport()} disabled={saving}>
          Export backup (JSON)
        </button>
        <span className="opt-hint">
          Everything: tasks, projects, labels, filters, habits, settings.
        </span>
      </div>
      {note && (
        <p className="opt-text" role="status">
          {note}
        </p>
      )}
      {text !== null && (
        <div className="field">
          <label htmlFor={id} className="label-text">
            Backup JSON
          </label>
          <textarea
            id={id}
            ref={ref}
            className="textarea opt-mono"
            readOnly
            rows={8}
            value={text}
            onFocus={(e) => e.currentTarget.select()}
          />
          <div className="row">
            <button type="button" className="btn primary" onClick={onCopy}>
              Copy
            </button>
            <button type="button" className="btn" onClick={() => (setText(null), setNote(null))}>
              Hide
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ImportBackup() {
  const store = useAppStore();
  const dispatch = useApp((s) => s.dispatch);
  const taskCount = useApp((s) => Object.keys(s.history.present.tasks).length);
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, setPending] = useState<{ ws: Workspace; name: string } | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pending) confirmRef.current?.focus();
  }, [pending]);

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setError(null);
    setNote(null);
    setPending(null);
    try {
      const text = await readText(file);
      setPending({ ws: importJSON(text, store.getState().ctx().now), name: file.name });
    } catch (err) {
      setError(errorText(err));
    } finally {
      try {
        input.value = '';
      } catch {
        /* some browsers refuse; harmless */
      }
    }
  };

  const confirm = () => {
    if (!pending) return;
    const imported = pending.ws;
    dispatch('Imported a backup', () => imported);
    setPending(null);
    setNote(`Backup imported: ${plural(Object.keys(imported.tasks).length, 'task')}.`);
  };

  const incoming = pending ? Object.keys(pending.ws.tasks).length : 0;
  const projects = pending
    ? Object.values(pending.ws.projects).filter((p) => !p.isInbox).length
    : 0;

  return (
    <div className="opt-block">
      <div className="row opt-file">
        <input
          id={id}
          type="file"
          className="sr-only"
          accept=".json,application/json"
          aria-describedby={error ? `${id}-err` : undefined}
          onChange={(e) => void onFile(e)}
        />
        <label htmlFor={id} className="btn">
          Import backup (JSON)
        </label>
      </div>
      {error && (
        <p id={`${id}-err`} className="opt-error" role="alert">
          {error}
        </p>
      )}
      {note && (
        <p className="opt-text" role="status">
          {note}
        </p>
      )}
      {pending && (
        <div
          ref={confirmRef}
          className="opt-confirm"
          role="group"
          aria-labelledby={`${id}-confirm`}
          tabIndex={-1}
        >
          <p id={`${id}-confirm`} className="opt-text">
            <strong>Replace your current tasks?</strong> “{pending.name}” has{' '}
            {plural(incoming, 'task')} in {plural(projects, 'project')} (plus the Inbox). Importing
            it replaces your current {plural(taskCount, 'task')}, projects, labels and settings. You
            can undo right after.
          </p>
          <div className="row">
            <button type="button" className="btn primary" onClick={confirm}>
              Replace current tasks
            </button>
            <button type="button" className="btn" onClick={() => setPending(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ImportTodoist() {
  const store = useAppStore();
  const dispatch = useApp((s) => s.dispatch);
  const id = useId();
  const [projectName, setProjectName] = useState('Todoist import');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<(TodoistImportResult & { project: string }) | null>(null);

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setError(null);
    setResult(null);
    try {
      const text = await readText(file);
      const st = store.getState();
      const ws = st.ws();
      const now = st.ctx().now;
      const today = todayIn(ws.settings.scheduler.timeZone, now);
      const project = projectName.trim() || 'Todoist import';
      const r = importTodoistCSV(text, {
        workspace: ws,
        projectName: project,
        now,
        parseDue: (t) => dueFromPhrase(t, today),
      });
      dispatch(`Imported ${plural(r.created.tasks, 'task')} from Todoist`, () => r.workspace);
      setResult({ ...r, project });
    } catch (err) {
      setError(errorText(err));
    } finally {
      try {
        input.value = '';
      } catch {
        /* harmless */
      }
    }
  };

  return (
    <div className="opt-block">
      <span className="label-text">Import from Todoist (CSV)</span>
      <span className="opt-hint">
        Use Todoist's “Export as a template” CSV. Tasks go into the project below (created if it
        doesn't exist).
      </span>
      <div className="row opt-file">
        <label className="field" style={{ flex: '1 1 180px' }}>
          <span>Project</span>
          <input
            className="input"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
          />
        </label>
        <input
          id={id}
          type="file"
          className="sr-only"
          accept=".csv,text/csv"
          aria-describedby={error ? `${id}-err` : undefined}
          onChange={(e) => void onFile(e)}
        />
        <label htmlFor={id} className="btn opt-file-btn">
          Choose CSV file
        </label>
      </div>
      {error && (
        <p id={`${id}-err`} className="opt-error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="opt-text" role="status">
          <p className="opt-text">
            Added {plural(result.created.tasks, 'task')},{' '}
            {plural(result.created.sections, 'section')} and{' '}
            {plural(result.created.comments, 'comment')} to “{result.project}”.
          </p>
          {result.warnings.length > 0 && (
            <>
              <p className="opt-text">{plural(result.warnings.length, 'row')} needed attention:</p>
              <ul className="opt-warnings">
                {result.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
