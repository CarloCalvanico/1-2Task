/** Settings → Extras: preview-first, free→busy defence, flexible habits, custom time maps. */
import { useEffect, useId, useState, type FormEvent } from 'react';
import type { Habit, ID, TimeMap, TimeWindow } from '../../../domain/models';
import * as A from '../../../domain/actions';
import { newId } from '../../../domain/factory';
import { useApp } from '../../hooks';
import { formatDuration, formatTime12 } from '../../format';
import { Icon } from '../../icons';
import {
  PROTECTED_TIME_MAPS,
  RANGES,
  addTimeMap,
  deleteTimeMap,
  describeDays,
  draftToHabit,
  habitToDraft,
  renameTimeMap,
  setTimeMapWindows,
  type HabitDraft,
  type HabitErrors,
  type HabitFields,
} from '../../optionsForm';
import {
  DayPicker,
  FieldError,
  NumberSetting,
  Panel,
  Toggle,
  WindowsEditor,
  useSaveSettings,
} from './fields';

export function ExtrasPanel() {
  const s = useApp((st) => st.history.present.settings.scheduler);
  const save = useSaveSettings();
  const on = (v: boolean) => (v ? 'Turned on' : 'Turned off');
  return (
    <Panel id="extras" title="Extras">
      <span className="opt-hint">All off by default.</span>
      <Toggle
        label="Preview changes before they reach the calendar"
        hint="Schedule changes wait in a banner until you apply them."
        checked={s.previewFirst}
        onChange={(v) => save(`${on(v)} preview-first`, { scheduler: { previewFirst: v } })}
      />
      <Toggle
        label="Free→busy defence"
        hint="Blocks are written as Free so others can still book you, and switch to Busy close to the deadline."
        checked={s.freeBusyDefence}
        onChange={(v) => save(`${on(v)} free→busy defence`, { scheduler: { freeBusyDefence: v } })}
      >
        <NumberSetting
          label="Switch to busy within"
          unit="work hours of the deadline"
          min={RANGES.freeBusyFlipWorkHours[0]}
          max={RANGES.freeBusyFlipWorkHours[1]}
          value={s.freeBusyFlipWorkHours}
          onSave={(v) =>
            save(`Set free→busy to ${v} work hours`, { scheduler: { freeBusyFlipWorkHours: v } })
          }
        />
      </Toggle>
      <Toggle
        label="Flexible habits"
        hint="Routines placed near an ideal time, shrinking to a minimum on busy days."
        checked={s.habitsEnabled}
        onChange={(v) => save(`${on(v)} flexible habits`, { scheduler: { habitsEnabled: v } })}
      >
        <HabitsEditor />
      </Toggle>
      <Toggle
        label="Custom time maps"
        hint="Named weekly hours beyond Work and Personal. Projects pick a map in Filters & labels."
        checked={s.customTimeMapsEnabled}
        onChange={(v) =>
          save(`${on(v)} custom time maps`, { scheduler: { customTimeMapsEnabled: v } })
        }
      >
        <TimeMapsEditor />
      </Toggle>
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------
// Habits

function HabitsEditor() {
  const habits = useApp((st) => st.history.present.habits);
  const dispatch = useApp((st) => st.dispatch);
  const [editing, setEditing] = useState<ID | 'new' | null>(null);
  const list = Object.values(habits).sort((a, b) => a.title.localeCompare(b.title));

  return (
    <div className="opt-sub" aria-label="Habits" role="group">
      {list.length === 0 && editing !== 'new' && <span className="opt-hint">No habits yet.</span>}
      <ul className="opt-list">
        {list.map((h) =>
          editing === h.id ? (
            <li key={h.id}>
              <HabitForm
                habit={h}
                onCancel={() => setEditing(null)}
                onSave={(fields) => {
                  dispatch(`Updated the habit "${fields.title}"`, (w) =>
                    A.updateHabit(w, h.id, fields),
                  );
                  setEditing(null);
                }}
              />
            </li>
          ) : (
            <li key={h.id} className="opt-item">
              <div className="opt-item-main">
                <strong>{h.title}</strong>
                {!h.enabled && <span className="chip">Paused</span>}
                <span className="opt-hint">
                  {describeDays(h.days)} · around {formatTime12(h.idealTime)} (
                  {formatTime12(h.windowStart)}–{formatTime12(h.windowEnd)}) ·{' '}
                  {formatDuration(h.durationMin)}, at least {formatDuration(h.minDurationMin)}
                </span>
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn small"
                  aria-label={`Edit the habit ${h.title}`}
                  onClick={() => setEditing(h.id)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="btn small danger"
                  aria-label={`Delete the habit ${h.title}`}
                  onClick={() =>
                    dispatch(`Deleted the habit "${h.title}"`, (w) => A.deleteHabit(w, h.id))
                  }
                >
                  Delete
                </button>
              </div>
            </li>
          ),
        )}
      </ul>
      {editing === 'new' ? (
        <HabitForm
          onCancel={() => setEditing(null)}
          onSave={(fields) => {
            dispatch(
              `Added the habit "${fields.title}"`,
              (w, ctx) => A.addHabit(w, fields, ctx).ws,
            );
            setEditing(null);
          }}
        />
      ) : (
        <div>
          <button type="button" className="btn small" onClick={() => setEditing('new')}>
            <Icon name="plus" size={14} /> Add habit
          </button>
        </div>
      )}
    </div>
  );
}

function HabitForm({
  habit,
  onSave,
  onCancel,
}: {
  habit?: Habit;
  onSave: (fields: HabitFields) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [d, setD] = useState<HabitDraft>(() => habitToDraft(habit));
  const [errors, setErrors] = useState<HabitErrors>({});
  const set = (patch: Partial<HabitDraft>) => setD((x) => ({ ...x, ...patch }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = draftToHabit(d);
    if (!r.ok) return setErrors(r.errors);
    setErrors({});
    onSave(r.value);
  };
  const err = (k: keyof HabitErrors) => (errors[k] ? `${id}-${k}` : undefined);

  const fieldProps = (k: keyof HabitErrors, describe: keyof HabitErrors = k) => ({
    id: `${id}-f-${k}`,
    'aria-invalid': !!errors[describe],
    'aria-describedby': err(describe),
  });

  return (
    <form
      className="opt-form"
      onSubmit={submit}
      aria-label={habit ? `Edit habit ${habit.title}` : 'New habit'}
      noValidate
    >
      <div className="field">
        <label htmlFor={`${id}-f-title`} className="label-text">
          Name
        </label>
        <input
          {...fieldProps('title')}
          className="input"
          value={d.title}
          onChange={(e) => set({ title: e.target.value })}
          placeholder="Run, Read, Inbox zero…"
        />
        <FieldError id={`${id}-title`} message={errors.title ?? null} />
      </div>
      <div className="field">
        <span className="label-text">Days</span>
        <DayPicker
          legend="Habit days"
          days={d.days}
          onChange={(days) => set({ days })}
          error={errors.days ?? null}
        />
      </div>
      <div className="opt-grid">
        <div className="field">
          <label htmlFor={`${id}-f-idealTime`} className="label-text">
            Ideal time
          </label>
          <input
            {...fieldProps('idealTime')}
            type="time"
            className="input"
            value={d.idealTime}
            onChange={(e) => set({ idealTime: e.target.value })}
          />
          <FieldError id={`${id}-idealTime`} message={errors.idealTime ?? null} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-f-windowStart`} className="label-text">
            Window from
          </label>
          <input
            {...fieldProps('windowStart', 'window')}
            type="time"
            className="input"
            value={d.windowStart}
            onChange={(e) => set({ windowStart: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-f-windowEnd`} className="label-text">
            Window to
          </label>
          <input
            {...fieldProps('windowEnd', 'window')}
            type="time"
            className="input"
            value={d.windowEnd}
            onChange={(e) => set({ windowEnd: e.target.value })}
          />
          <FieldError id={`${id}-window`} message={errors.window ?? null} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-f-durationMin`} className="label-text">
            Duration (min)
          </label>
          <input
            {...fieldProps('durationMin')}
            type="number"
            inputMode="numeric"
            className="input"
            min={RANGES.habitDurationMin[0]}
            max={RANGES.habitDurationMin[1]}
            step={5}
            value={d.durationMin}
            onChange={(e) => set({ durationMin: e.target.value })}
          />
          <FieldError id={`${id}-durationMin`} message={errors.durationMin ?? null} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-f-minDurationMin`} className="label-text">
            At least (min)
          </label>
          <input
            {...fieldProps('minDurationMin')}
            type="number"
            inputMode="numeric"
            className="input"
            min={RANGES.habitDurationMin[0]}
            max={RANGES.habitDurationMin[1]}
            step={5}
            value={d.minDurationMin}
            onChange={(e) => set({ minDurationMin: e.target.value })}
          />
          <FieldError id={`${id}-minDurationMin`} message={errors.minDurationMin ?? null} />
        </div>
      </div>
      <div className="opt-toggle">
        <input
          id={`${id}-enabled`}
          type="checkbox"
          checked={d.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
        />
        <label htmlFor={`${id}-enabled`}>Active (place it on the calendar)</label>
      </div>
      <div className="row">
        <button type="submit" className="btn primary">
          {habit ? 'Save habit' : 'Add habit'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Custom time maps

function TimeMapsEditor() {
  const maps = useApp((st) => st.history.present.settings.scheduler.timeMaps);
  const projects = useApp((st) => st.history.present.projects);
  const dispatch = useApp((st) => st.dispatch);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const custom = maps.filter((m) => !PROTECTED_TIME_MAPS.includes(m.id));

  const add = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return setError('Give the time map a name.');
    if (maps.some((m) => m.name.toLowerCase() === n.toLowerCase()))
      return setError('A time map with that name already exists.');
    setError(null);
    const mapId = newId();
    dispatch(`Added the time map "${n}"`, (w) => addTimeMap(w, n, mapId));
    setName('');
  };

  return (
    <div className="opt-sub" role="group" aria-label="Custom time maps">
      <span className="opt-hint">
        Work and Personal are set under Scheduling and can't be deleted.
      </span>
      <ul className="opt-list">
        {custom.map((m) => (
          <li key={m.id} className="opt-map">
            <TimeMapRow
              map={m}
              users={Object.values(projects).filter((p) => p.timeMapId === m.id).length}
              taken={(n) =>
                maps.some((x) => x.id !== m.id && x.name.toLowerCase() === n.toLowerCase())
              }
              onRename={(n) =>
                dispatch(`Renamed the time map to "${n}"`, (w) => renameTimeMap(w, m.id, n))
              }
              onWindows={(windows) =>
                dispatch(`Changed the hours of "${m.name}"`, (w) =>
                  setTimeMapWindows(w, m.id, windows),
                )
              }
              onDelete={() =>
                dispatch(`Deleted the time map "${m.name}"`, (w) => deleteTimeMap(w, m.id))
              }
            />
          </li>
        ))}
      </ul>
      <form className="row opt-add" onSubmit={add} noValidate>
        <label className="field" style={{ flex: '1 1 180px' }}>
          <span>New time map</span>
          <input
            className="input"
            value={name}
            placeholder="Deep work"
            onChange={(e) => setName(e.target.value)}
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-err` : undefined}
          />
        </label>
        <button type="submit" className="btn">
          <Icon name="plus" size={14} /> Add time map
        </button>
        <FieldError id={`${id}-err`} message={error} />
      </form>
    </div>
  );
}

function TimeMapRow({
  map,
  users,
  taken,
  onRename,
  onWindows,
  onDelete,
}: {
  map: TimeMap;
  users: number;
  taken: (name: string) => boolean;
  onRename: (name: string) => void;
  onWindows: (windows: TimeWindow[]) => void;
  onDelete: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(map.name);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setName(map.name), [map.name]);
  const commit = () => {
    const n = name.trim();
    if (!n) return setError('Give the time map a name.');
    if (taken(n)) return setError('A time map with that name already exists.');
    setError(null);
    if (n !== map.name) onRename(n);
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row">
        <label className="field" style={{ flex: '1 1 180px' }}>
          <span>Name</span>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commit();
              }
            }}
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-err` : undefined}
          />
        </label>
        <button
          type="button"
          className="btn small danger"
          aria-label={`Delete the time map ${map.name}`}
          onClick={onDelete}
        >
          <Icon name="trash" size={14} /> Delete
        </button>
      </div>
      <FieldError id={`${id}-err`} message={error} />
      {users > 0 && (
        <span className="opt-hint">
          Used by {users} project{users === 1 ? '' : 's'}; deleting moves them back to Work.
        </span>
      )}
      <WindowsEditor name={`${map.name} hours`} windows={map.windows} onSave={onWindows} />
    </div>
  );
}
