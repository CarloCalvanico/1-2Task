/** Settings view (#options): calendar, scheduling, extras, appearance, data, logs, about. */
import { useState } from 'react';
import type { Theme } from '../../domain/models';
import type { Unfit } from '../../scheduler/types';
import { formatHHMM, instantToZoned, todayIn } from '../../domain/time';
import { version } from '../../../package.json';
import { useApp } from '../hooks';
import { formatDate, formatTime12 } from '../format';
import { Icon } from '../icons';
import { recentLog } from '../optionsForm';
import { CalendarPanel } from './options/CalendarPanel';
import { SchedulingPanel } from './options/SchedulingPanel';
import { ExtrasPanel } from './options/ExtrasPanel';
import { DataPanel } from './options/DataPanel';
import { Panel, useSaveSettings } from './options/fields';
import './OptionsView.css';

export function OptionsView() {
  return (
    <div className="options">
      <CalendarPanel />
      <SchedulingPanel />
      <ExtrasPanel />
      <AppearancePanel />
      <DataPanel />
      <SyncLogPanel />
      <UnfitPanel />
      <AboutPanel />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Appearance & reminders

type Perm = NotificationPermission | 'unsupported';

function currentPermission(): Perm {
  try {
    return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
  } catch {
    return 'unsupported';
  }
}

const PERM_TEXT: Record<Perm, string> = {
  granted: 'Notifications are on: reminders show as system notifications while this page is open.',
  default: 'Reminders show as in-app messages until you turn on notifications.',
  denied:
    "Notifications are blocked for this page, so reminders show as in-app messages. You can allow them in your browser's site settings.",
  unsupported:
    "This browser can't show notifications here (for example inside the claude.ai frame), so reminders show as in-app messages.",
};

const THEMES: { value: Theme; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'Match system' },
];

function AppearancePanel() {
  const theme = useApp((s) => s.history.present.settings.theme);
  const save = useSaveSettings();
  const [perm, setPerm] = useState<Perm>(currentPermission);
  const [asking, setAsking] = useState(false);

  const ask = async () => {
    if (typeof Notification === 'undefined') return setPerm('unsupported');
    setAsking(true);
    try {
      // Older Safari returns undefined and uses a callback; fall back to reading the permission.
      const r: NotificationPermission | undefined = await Promise.resolve(
        Notification.requestPermission(),
      );
      setPerm(r ?? currentPermission());
    } catch {
      setPerm(currentPermission());
    } finally {
      setAsking(false);
    }
  };

  return (
    <Panel id="appearance" title="Appearance & reminders">
      <fieldset className="opt-fieldset">
        <legend className="label-text">Theme</legend>
        <div className="row opt-radios">
          {THEMES.map((t) => (
            <label key={t.value} className="opt-radio">
              <input
                type="radio"
                name="opt-theme"
                value={t.value}
                checked={theme === t.value}
                onChange={() =>
                  save(
                    t.value === 'system'
                      ? 'Matched the system theme'
                      : `Switched to the ${t.value} theme`,
                    { theme: t.value },
                  )
                }
              />
              {t.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="opt-block">
        <span className="label-text">Reminders</span>
        <p className="opt-text" role="status">
          {PERM_TEXT[perm]}
        </p>
        {perm === 'default' && (
          <div>
            <button type="button" className="btn" onClick={() => void ask()} disabled={asking}>
              Turn on notifications
            </button>
          </div>
        )}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------
// Sync log

const KIND_TONE: Record<string, string> = {
  error: 'danger',
  conflict: 'warn',
  push: 'accent',
  pull: 'accent',
  import: 'ok',
  info: '',
};

function SyncLogPanel() {
  const log = useApp((s) => s.sync.log);
  const tz = useApp((s) => s.history.present.settings.scheduler.timeZone);
  const entries = recentLog(log, 50);
  const today = todayIn(tz, new Date());
  return (
    <Panel id="log" title="Sync log">
      {entries.length === 0 ? (
        <span className="opt-hint">Nothing logged yet.</span>
      ) : (
        <div className="opt-scroll" tabIndex={0} role="region" aria-label="Sync log entries">
          <ol className="opt-log">
            {entries.map((e, i) => {
              const z = instantToZoned(e.at, tz);
              return (
                <li key={`${e.at}-${i}`}>
                  <time dateTime={e.at} className="opt-hint num">
                    {formatDate(z.date, today)} {formatTime12(formatHHMM(z.minutes))}
                  </time>
                  <span className={`chip ${KIND_TONE[e.kind] ?? ''}`}>{e.kind}</span>
                  <span className="opt-log-msg">{e.message}</span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------
// Couldn't fit

/** Stable fallback so the selector doesn't return a new array on every call. */
const NO_UNFIT: Unfit[] = [];

function UnfitPanel() {
  const unfit = useApp((s) => s.plan?.unfit ?? NO_UNFIT);
  const tasks = useApp((s) => s.history.present.tasks);
  const habits = useApp((s) => s.history.present.habits);
  const openDetail = useApp((s) => s.openDetail);
  return (
    <Panel id="unfit" title="Couldn't fit">
      {unfit.length === 0 ? (
        <span className="opt-hint">Everything fits in your hours.</span>
      ) : (
        <ul className="opt-list">
          {unfit.map((u) => {
            const habitId = u.taskId.startsWith('habit:') ? u.taskId.slice(6) : null;
            const task = tasks[u.taskId];
            const title = task?.title ?? (habitId ? habits[habitId]?.title : undefined) ?? 'Task';
            return (
              <li key={u.taskId} className="opt-item">
                <div className="opt-item-main">
                  {task ? (
                    <button type="button" className="opt-link" onClick={() => openDetail(task.id)}>
                      {title}
                    </button>
                  ) : (
                    <strong>{title}</strong>
                  )}
                  <span className="opt-hint">{u.detail}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------
// Shortcuts & about

function AboutPanel() {
  const setShortcuts = useApp((s) => s.setShortcuts);
  const mode = useApp((s) => s.mode);
  return (
    <Panel id="about" title="Keyboard & about">
      <div>
        <button type="button" className="btn" onClick={() => setShortcuts(true)}>
          <Icon name="keyboard" size={16} /> Keyboard shortcuts
        </button>
      </div>
      <span className="opt-hint">
        1-2Task {version} · {mode === 'artifact' ? 'claude.ai artifact' : 'web app'}
      </span>
    </Panel>
  );
}
