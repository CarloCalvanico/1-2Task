/** Command palette (Cmd/Ctrl+K) and keyboard shortcut sheet (?). */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useDialogFocus } from '../useDialogFocus';
import { useApp } from '../hooks';
import type { ViewRef } from '../store/appStore';
import * as A from '../../domain/actions';

interface Command {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

export function CommandPalette() {
  const open = useApp((s) => s.palette);
  const setPalette = useApp((s) => s.setPalette);
  const ws = useApp((s) => s.history.present);
  const setView = useApp((s) => s.setView);
  const openQuickAdd = useApp((s) => s.openQuickAdd);
  const openDetail = useApp((s) => s.openDetail);
  const syncNow = useApp((s) => s.syncNow);
  const undo = useApp((s) => s.undo);
  const redo = useApp((s) => s.redo);
  const setShortcuts = useApp((s) => s.setShortcuts);
  const amend = useApp((s) => s.amend);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setSel(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const commands = useMemo<Command[]>(() => {
    const go = (label: string, v: ViewRef, hint?: string): Command => ({
      id: `go-${label}`,
      label: `Go to ${label}`,
      hint,
      run: () => setView(v),
    });
    const list: Command[] = [
      { id: 'add', label: 'Add task', hint: 'Q', run: () => openQuickAdd() },
      go('Inbox', { kind: 'inbox' }, 'G I'),
      go('Today', { kind: 'today' }, 'G T'),
      go('Upcoming', { kind: 'upcoming' }, 'G U'),
      go('Calendar', { kind: 'calendar' }, 'G C'),
      go('Filters & labels', { kind: 'browse' }, 'G F'),
      go('Search', { kind: 'search' }, '/'),
      go('Productivity', { kind: 'stats' }),
      go('Completed', { kind: 'completed' }),
      go('Settings', { kind: 'options' }),
      { id: 'sync', label: 'Sync calendar now', run: () => void syncNow() },
      { id: 'undo', label: 'Undo', hint: 'Ctrl Z', run: undo },
      { id: 'redo', label: 'Redo', hint: 'Shift Ctrl Z', run: redo },
      { id: 'keys', label: 'Keyboard shortcuts', hint: '?', run: () => setShortcuts(true) },
      {
        id: 'theme',
        label: 'Switch theme (light / dark / system)',
        run: () =>
          amend((w) =>
            A.updateSettings(w, {
              theme:
                w.settings.theme === 'system'
                  ? 'dark'
                  : w.settings.theme === 'dark'
                    ? 'light'
                    : 'system',
            }),
          ),
      },
    ];
    for (const p of Object.values(ws.projects).filter((p) => !p.archived))
      list.push(go(p.name, p.isInbox ? { kind: 'inbox' } : { kind: 'project', id: p.id }));
    for (const l of Object.values(ws.labels))
      list.push(go(`@${l.name}`, { kind: 'label', name: l.name }));
    for (const f of Object.values(ws.filters)) list.push(go(f.name, { kind: 'filter', id: f.id }));
    for (const t of Object.values(ws.tasks)
      .filter((t) => !t.completed)
      .slice(0, 500))
      list.push({ id: `task-${t.id}`, label: t.title, hint: 'Task', run: () => openDetail(t.id) });
    return list;
  }, [ws, setView, openQuickAdd, openDetail, syncNow, undo, redo, setShortcuts, amend]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = needle
      ? commands.filter((c) => c.label.toLowerCase().includes(needle))
      : commands.filter((c) => !c.id.startsWith('task-'));
    return out.slice(0, 12);
  }, [commands, q]);

  useDialogFocus(dialogRef, open);
  if (!open) return null;
  const run = (c: Command | undefined) => {
    if (!c) return;
    setPalette(false);
    c.run();
  };
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && setPalette(false)}>
      <div
        ref={dialogRef}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command menu"
      >
        <label className="sr-only" htmlFor="palette-input">
          Type a command or search
        </label>
        <input
          ref={inputRef}
          id="palette-input"
          className="input"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={filtered[sel] ? `pal-${filtered[sel]!.id}` : undefined}
          value={q}
          placeholder="Type a command, a project or a task"
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(filtered.length - 1, s + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(filtered[sel]);
            } else if (e.key === 'Escape') {
              setPalette(false);
            }
          }}
        />
        <ul id="palette-list" className="palette-list" role="listbox">
          {filtered.map((c, i) => (
            <li key={c.id} role="presentation">
              <button
                id={`pal-${c.id}`}
                role="option"
                aria-selected={i === sel}
                onMouseEnter={() => setSel(i)}
                onClick={() => run(c)}
              >
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {c.label}
                </span>
                {c.hint && <span className="kbd">{c.hint}</span>}
              </button>
            </li>
          ))}
          {!filtered.length && (
            <li className="muted" style={{ padding: 8 }}>
              No matches
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}

export const SHORTCUTS: [string, string][] = [
  ['Q', 'Add a task'],
  ['/', 'Search'],
  ['Ctrl/⌘ K', 'Command menu'],
  ['G then I', 'Go to Inbox'],
  ['G then T', 'Go to Today'],
  ['G then U', 'Go to Upcoming'],
  ['G then F', 'Go to Filters & labels'],
  ['G then C', 'Go to Calendar'],
  ['J / K', 'Next / previous task'],
  ['Enter', 'Open task'],
  ['E', 'Complete task'],
  ['T', 'Set date'],
  ['1–4', 'Set priority'],
  ['L', 'Edit labels'],
  ['V', 'Move to project'],
  ['C', 'Comment'],
  ['X', 'Select task'],
  ['Ctrl ]', 'Indent (make subtask)'],
  ['Ctrl [', 'Outdent'],
  ['Ctrl/⌘ Z', 'Undo'],
  ['Shift Ctrl/⌘ Z', 'Redo'],
  ['Esc', 'Close'],
  ['?', 'This sheet'],
];

export function ShortcutSheet() {
  const open = useApp((s) => s.shortcuts);
  const setShortcuts = useApp((s) => s.setShortcuts);
  const sheetRef = useRef<HTMLDivElement>(null);
  const enabled = useApp((s) => s.shortcutsEnabled);
  const setEnabled = useApp((s) => s.setShortcutsEnabled);
  useDialogFocus(sheetRef, open);
  if (!open) return null;
  return (
    <div
      className="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && setShortcuts(false)}
    >
      <div
        ref={sheetRef}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="keys-h"
      >
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 id="keys-h">Keyboard shortcuts</h2>
          <button className="btn small" onClick={() => setShortcuts(false)} autoFocus>
            Close
          </button>
        </div>
        <label className="row" style={{ gap: 6 }}>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Single-key shortcuts (turn off if you use speech input or a screen reader)
        </label>
        <div className="shortcut-grid">
          {SHORTCUTS.map(([k, d]) => (
            <div key={k}>
              <span>{d}</span>
              <span className="kbd">{k}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
