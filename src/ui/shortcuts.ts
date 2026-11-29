/** Global keyboard shortcuts (Todoist-style). */
import { useEffect, useRef } from 'react';
import type { AppStore } from './store/appStore';
import type { Priority } from '../domain/models';
import * as A from '../domain/actions';
import { isTypingTarget } from './hooks';

function visibleTaskIds(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.main [data-task-id]')]
    .map((el) => el.dataset.taskId!)
    .filter(Boolean);
}

/** Text entry only (not checkboxes, radios, selects or buttons): Escape there leaves the field. */
function isTextField(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el as HTMLInputElement).type;
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(
    type,
  );
}

function focusDetailField(id: string) {
  setTimeout(() => document.getElementById(id)?.focus(), 30);
}

export function useShortcuts(store: AppStore) {
  const gPending = useRef<number>(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = store.getState();
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key;

      if (mod && key.toLowerCase() === 'k') {
        e.preventDefault();
        s.setPalette(!s.palette);
        return;
      }
      if (mod && key.toLowerCase() === 'z' && !isTypingTarget(e.target)) {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
        return;
      }
      if (key === 'Escape' && isTextField(e.target) && !s.palette && !s.quickAdd.open) {
        // First Escape leaves the text field (keeping the draft); the next one closes the panel.
        (e.target as HTMLElement).blur();
        return;
      }
      if (key === 'Escape') {
        if (s.palette) s.setPalette(false);
        else if (s.shortcuts) s.setShortcuts(false);
        else if (s.quickAdd.open) s.closeQuickAdd();
        else if (s.detailId) s.openDetail(null);
        else if (s.selection.length) s.clearSelection();
        return;
      }
      if (isTypingTarget(e.target) || s.palette || s.quickAdd.open) return;

      const focus = s.focusId && s.history.present.tasks[s.focusId] ? s.focusId : null;
      const targets = s.selection.length ? s.selection : focus ? [focus] : [];

      if (mod && (key === ']' || key === '[')) {
        if (!focus) return;
        e.preventDefault();
        s.dispatch(key === ']' ? 'Indented task' : 'Outdented task', (w, ctx) =>
          key === ']' ? A.indentTask(w, focus, ctx) : A.outdentTask(w, focus, ctx),
        );
        return;
      }
      if (mod || e.altKey) return;
      if (!s.shortcutsEnabled) return;

      if (gPending.current && Date.now() - gPending.current < 1500) {
        gPending.current = 0;
        const k = key.toLowerCase();
        const map = { i: 'inbox', t: 'today', u: 'upcoming', f: 'browse', c: 'calendar' } as const;
        if (k in map) {
          e.preventDefault();
          s.setView({ kind: map[k as keyof typeof map] });
        }
        return;
      }

      switch (key) {
        case 'q':
        case 'Q':
          e.preventDefault();
          s.openQuickAdd(defaultsForView(store));
          return;
        case '/':
          e.preventDefault();
          s.setView({ kind: 'search' });
          setTimeout(() => document.getElementById('search-input')?.focus(), 30);
          return;
        case '?':
          e.preventDefault();
          s.setShortcuts(true);
          return;
        case 'g':
        case 'G':
          gPending.current = Date.now();
          return;
        case 'j':
        case 'k': {
          const ids = visibleTaskIds();
          if (!ids.length) return;
          e.preventDefault();
          const i = focus ? ids.indexOf(focus) : -1;
          const next =
            key === 'j' ? Math.min(ids.length - 1, i + 1) : Math.max(0, i === -1 ? 0 : i - 1);
          s.setFocus(ids[next]!);
          document
            .querySelector(`[data-task-id="${CSS.escape(ids[next]!)}"]`)
            ?.scrollIntoView({ block: 'nearest' });
          return;
        }
        case 'Enter':
          // Enter on a button or link activates that control, not the focused task.
          if (e.target instanceof Element && e.target.closest('button, a, [role="button"], select'))
            return;
          if (focus) {
            e.preventDefault();
            s.openDetail(focus);
          }
          return;
        case 'e':
        case 'E':
          if (!targets.length) return;
          e.preventDefault();
          s.dispatch(
            targets.length > 1
              ? `Completed ${targets.length} tasks`
              : `Completed "${s.history.present.tasks[targets[0]!]?.title}"`,
            (w, ctx) => targets.reduce((acc, id) => A.completeTask(acc, id, ctx), w),
          );
          s.clearSelection();
          return;
        case '1':
        case '2':
        case '3':
        case '4':
          if (!targets.length) return;
          e.preventDefault();
          s.dispatch(`Set priority P${key}`, (w, ctx) =>
            targets.reduce(
              (acc, id) => A.updateTask(acc, id, { priority: Number(key) as Priority }, ctx),
              w,
            ),
          );
          return;
        case 'x':
        case 'X':
          if (focus) {
            e.preventDefault();
            s.toggleSelect(focus);
          }
          return;
        case 't':
        case 'T':
        case 'l':
        case 'L':
        case 'v':
        case 'V':
        case 'c':
        case 'C': {
          if (!focus) return;
          e.preventDefault();
          s.openDetail(focus);
          const field = {
            t: 'detail-due',
            l: 'detail-labels',
            v: 'detail-project',
            c: 'detail-comment',
          }[key.toLowerCase() as 't' | 'l' | 'v' | 'c'];
          focusDetailField(field);
          return;
        }
        default:
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);
}

export function defaultsForView(store: AppStore): A.QuickAddDefaults {
  const s = store.getState();
  const v = s.view;
  const tz = s.history.present.settings.scheduler.timeZone;
  if (v.kind === 'project') return { projectId: v.id };
  if (v.kind === 'label') return { labels: [v.name] };
  if (v.kind === 'today') {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    return { due: { date: today } };
  }
  return {};
}
