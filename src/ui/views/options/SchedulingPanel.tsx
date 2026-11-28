/** Settings → Scheduling: time zone, Work/Personal hours, block rules, chunking, horizon. */
import { useId, useMemo } from 'react';
import type { TimeWindow } from '../../../domain/models';
import { useApp } from '../../hooks';
import { formatTime12 } from '../../format';
import {
  RANGES,
  parseHours,
  setTimeMapWindows,
  timeZoneOptions,
  validateChunks,
} from '../../optionsForm';
import { NumberSetting, Panel, TimeRange, Toggle, WindowsEditor, useSaveSettings } from './fields';

export function SchedulingPanel() {
  const s = useApp((st) => st.history.present.settings.scheduler);
  const dispatch = useApp((st) => st.dispatch);
  const save = useSaveSettings();
  const tzId = useId();
  const zones = useMemo(() => timeZoneOptions(s.timeZone), [s.timeZone]);
  const work = s.timeMaps.find((m) => m.id === 'work');
  const personal = s.timeMaps.find((m) => m.id === 'personal');

  const saveWindows = (id: string, name: string) => (windows: TimeWindow[]) =>
    dispatch(`Changed ${name}`, (w) => setTimeMapWindows(w, id, windows));

  return (
    <Panel id="scheduling" title="Scheduling">
      <div className="field opt-field">
        <label htmlFor={tzId} className="label-text">
          Time zone
        </label>
        <select
          id={tzId}
          className="select"
          value={s.timeZone}
          onChange={(e) =>
            save(`Set the time zone to ${e.target.value}`, {
              scheduler: { timeZone: e.target.value },
            })
          }
        >
          {zones.map((z) => (
            <option key={z} value={z}>
              {z.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      </div>

      {work && (
        <WindowsEditor
          name="Work hours"
          windows={work.windows}
          onSave={saveWindows('work', 'work hours')}
        />
      )}
      {personal && (
        <WindowsEditor
          name="Personal hours"
          windows={personal.windows}
          onSave={saveWindows('personal', 'personal hours')}
        />
      )}
      <span className="opt-hint">
        Each task uses its project's hours (the Inbox uses Work, the Personal project uses
        Personal).
      </span>

      <div className="opt-grid">
        <NumberSetting
          label="Default duration"
          unit="min"
          min={RANGES.defaultDurationMin[0]}
          max={RANGES.defaultDurationMin[1]}
          step={5}
          hint="For tasks without an estimate."
          value={s.defaultDurationMin}
          onSave={(v) =>
            save(`Set the default duration to ${v} min`, { scheduler: { defaultDurationMin: v } })
          }
        />
        <NumberSetting
          label="Buffer between blocks"
          unit="min"
          min={RANGES.bufferMin[0]}
          max={RANGES.bufferMin[1]}
          step={5}
          hint="Also kept around meetings."
          value={s.bufferMin}
          onSave={(v) => save(`Set the buffer to ${v} min`, { scheduler: { bufferMin: v } })}
        />
        <NumberSetting
          label="Daily cap"
          unit="hours"
          min={RANGES.maxTaskMinutesPerDay[0] / 60}
          max={RANGES.maxTaskMinutesPerDay[1] / 60}
          step={0.25}
          hint="Most task time per day."
          value={s.maxTaskMinutesPerDay}
          display={(v) => String(Math.round((v / 60) * 100) / 100)}
          parse={(raw) =>
            parseHours(raw, RANGES.maxTaskMinutesPerDay[0], RANGES.maxTaskMinutesPerDay[1])
          }
          onSave={(v) =>
            save(`Set the daily cap to ${Math.round((v / 60) * 100) / 100} h`, {
              scheduler: { maxTaskMinutesPerDay: v },
            })
          }
        />
        <NumberSetting
          label="Plan ahead"
          unit="days"
          min={RANGES.horizonDays[0]}
          max={RANGES.horizonDays[1]}
          value={s.horizonDays}
          onSave={(v) => save(`Set planning to ${v} days ahead`, { scheduler: { horizonDays: v } })}
        />
      </div>

      <Toggle
        label="Keep lunch free"
        checked={!!s.lunch}
        onChange={(v) =>
          save(v ? 'Turned on lunch break' : 'Turned off lunch break', {
            scheduler: { lunch: v ? { start: '12:30', end: '13:30' } : null },
          })
        }
      >
        {s.lunch && (
          <TimeRange
            name="Lunch"
            start={s.lunch.start}
            end={s.lunch.end}
            onSave={(start, end) =>
              save(`Set lunch to ${formatTime12(start)}–${formatTime12(end)}`, {
                scheduler: { lunch: { start, end } },
              })
            }
          />
        )}
      </Toggle>

      <fieldset className="opt-fieldset">
        <legend className="label-text">Splitting long tasks</legend>
        <div className="opt-grid">
          <NumberSetting
            label="Split tasks longer than"
            unit="min"
            min={RANGES.chunkThresholdMin[0]}
            max={RANGES.chunkThresholdMin[1]}
            step={5}
            value={s.chunkThresholdMin}
            onSave={(v) =>
              save(`Split tasks longer than ${v} min`, { scheduler: { chunkThresholdMin: v } })
            }
          />
          <NumberSetting
            label="Shortest chunk"
            unit="min"
            min={RANGES.chunkMinMin[0]}
            max={RANGES.chunkMinMin[1]}
            step={5}
            value={s.chunkMinMin}
            check={(v) => validateChunks(v, s.chunkMaxMin)}
            onSave={(v) =>
              save(`Set the shortest chunk to ${v} min`, { scheduler: { chunkMinMin: v } })
            }
          />
          <NumberSetting
            label="Longest chunk"
            unit="min"
            min={RANGES.chunkMaxMin[0]}
            max={RANGES.chunkMaxMin[1]}
            step={5}
            value={s.chunkMaxMin}
            check={(v) => validateChunks(s.chunkMinMin, v, 'max')}
            onSave={(v) =>
              save(`Set the longest chunk to ${v} min`, { scheduler: { chunkMaxMin: v } })
            }
          />
        </div>
      </fieldset>
    </Panel>
  );
}
