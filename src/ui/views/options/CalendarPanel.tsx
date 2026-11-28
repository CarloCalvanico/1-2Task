/** Settings → Calendar: connection status, sync now, Outlook, sync options. */
import { useId, useState } from 'react';
import { formatHHMM, instantToZoned, todayIn } from '../../../domain/time';
import { useApp } from '../../hooks';
import { formatDate, formatTime12 } from '../../format';
import { Icon } from '../../icons';
import { GOOGLE_COLORS, RANGES, outlookStatus } from '../../optionsForm';
import { NumberSetting, Panel, Toggle, useSaveSettings } from './fields';

export const NO_CLIENT_ID_MESSAGE =
  'To sync with Google Calendar here, the site owner needs to add a Google OAuth client (see docs/GOOGLE_SETUP.md).';

function statusText(connected: boolean, status: string, hasSynced: boolean): string {
  if (!connected) return 'Not connected';
  switch (status) {
    case 'syncing':
      return 'Syncing…';
    case 'offline':
      return 'Offline: changes are kept and sent on the next sync';
    case 'partial':
      return 'Partly synced: some changes will be retried';
    case 'off':
      return 'Sync is off: tasks stay in this app only';
    case 'ok':
      return 'Synced';
    default:
      return hasSynced ? 'Synced' : 'Not synced yet';
  }
}

export function CalendarPanel() {
  const sync = useApp((s) => s.history.present.settings.sync);
  const tz = useApp((s) => s.history.present.settings.scheduler.timeZone);
  const connected = useApp((s) => s.calendarConnected);
  const label = useApp((s) => s.calendarLabel);
  const status = useApp((s) => s.syncStatus);
  const error = useApp((s) => s.syncError);
  const last = useApp((s) => s.sync.lastSyncedAt);
  const outlook = useApp((s) => s.sync.outlook);
  const mode = useApp((s) => s.mode);
  const connect = useApp((s) => s.connectCalendar);
  const syncNow = useApp((s) => s.syncNow);
  const save = useSaveSettings();
  const colorId = useId();
  const [connecting, setConnecting] = useState(false);
  const [connectNote, setConnectNote] = useState<string | null>(null);

  const tone =
    !connected || status === 'idle' || status === 'off'
      ? ''
      : status === 'offline' || status === 'partial'
        ? 'warn'
        : status === 'syncing'
          ? 'accent'
          : 'ok';
  const lastText = (() => {
    if (!last) return 'never';
    const z = instantToZoned(last, tz);
    return `${formatDate(z.date, todayIn(tz, new Date()))} ${formatTime12(formatHHMM(z.minutes))}`;
  })();
  const ol = outlookStatus(outlook, sync.outlookEnabled, mode);

  const onConnect = async () => {
    setConnecting(true);
    setConnectNote(null);
    try {
      const ok = await connect();
      if (!ok && mode === 'web' && !import.meta.env.VITE_GOOGLE_CLIENT_ID)
        setConnectNote(NO_CLIENT_ID_MESSAGE);
    } finally {
      setConnecting(false);
    }
  };

  const on = (v: boolean) => (v ? 'Turned on' : 'Turned off');

  return (
    <Panel id="calendar" title="Calendar">
      <div className="opt-status">
        <div className="row">
          <span className={`chip ${tone}`}>
            <Icon name="sync" size={12} /> {statusText(connected, status, !!last)}
          </span>
          <span className="muted">{label}</span>
        </div>
        <span className="opt-hint">Last synced: {lastText}</span>
        {error && connected && <span className="opt-error">Last problem: {error}</span>}
      </div>

      {mode === 'artifact' ? (
        <p className="opt-text">
          Sync uses your Google Calendar connector on claude.ai and only runs while this page is
          open.
          {!connected && ' Allow the Google Calendar connector for this artifact to start syncing.'}
        </p>
      ) : (
        !connected && (
          <p className="opt-text">
            Connect your Google Calendar to place task blocks on it and read your busy time.
          </p>
        )
      )}

      <div className="row">
        {mode === 'web' && !connected && (
          <button
            type="button"
            className="btn primary"
            onClick={() => void onConnect()}
            disabled={connecting}
          >
            {connecting ? 'Connecting…' : 'Connect Google Calendar'}
          </button>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => void syncNow()}
          disabled={!connected || status === 'syncing'}
        >
          <Icon name="sync" size={16} /> {status === 'syncing' ? 'Syncing…' : 'Sync now'}
        </button>
      </div>
      {connectNote && (
        <p className="opt-text opt-note" role="status">
          {connectNote}
        </p>
      )}

      <Toggle
        label="Sync with the calendar"
        hint="Off: tasks are still planned here, but nothing is written to or read from the calendar."
        checked={sync.enabled}
        onChange={(v) => save(`${on(v)} calendar sync`, { sync: { enabled: v } })}
      />
      <Toggle
        label="Count Outlook busy time"
        checked={sync.outlookEnabled}
        onChange={(v) => save(`${on(v)} Outlook busy time`, { sync: { outlookEnabled: v } })}
      />
      <div className="opt-outlook">
        <span className={`chip ${ol.tone}`}>Outlook: {ol.label}</span>
        <span className="opt-hint">{ol.detail}</span>
      </div>
      <Toggle
        label="Import todo: and task: events as tasks"
        hint='A calendar event titled "todo: Call Sam" becomes a task pinned to that time.'
        checked={sync.importTodoEvents}
        onChange={(v) => save(`${on(v)} importing todo: events`, { sync: { importTodoEvents: v } })}
      />

      <div className="opt-grid">
        <NumberSetting
          label="Check for changes every"
          unit="min"
          min={RANGES.pollMinutes[0]}
          max={RANGES.pollMinutes[1]}
          value={sync.pollMinutes}
          onSave={(v) => save(`Set sync to every ${v} min`, { sync: { pollMinutes: v } })}
        />
        <NumberSetting
          label="Look back"
          unit="days"
          min={RANGES.windowPastDays[0]}
          max={RANGES.windowPastDays[1]}
          value={sync.windowPastDays}
          onSave={(v) =>
            save(`Set the sync window to ${v} days back`, { sync: { windowPastDays: v } })
          }
        />
        <NumberSetting
          label="Look ahead"
          unit="days"
          min={RANGES.windowFutureDays[0]}
          max={RANGES.windowFutureDays[1]}
          value={sync.windowFutureDays}
          onSave={(v) =>
            save(`Set the sync window to ${v} days ahead`, { sync: { windowFutureDays: v } })
          }
        />
        <div className="field opt-field">
          <label htmlFor={colorId} className="label-text">
            Block colour in Google Calendar
          </label>
          <select
            id={colorId}
            className="select"
            value={sync.colorId}
            onChange={(e) => {
              const c = GOOGLE_COLORS.find((x) => x.id === e.target.value);
              save(`Set the block colour to ${c?.name ?? e.target.value}`, {
                sync: { colorId: e.target.value },
              });
            }}
          >
            {GOOGLE_COLORS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>
    </Panel>
  );
}
