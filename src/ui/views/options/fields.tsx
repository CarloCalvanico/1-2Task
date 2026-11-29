/** Small form controls shared by the Settings panels. */
import { useEffect, useId, useState, type ReactNode } from 'react';
import type { TimeWindow, Weekday } from '../../../domain/models';
import * as A from '../../../domain/actions';
import { useApp } from '../../hooks';
import { Icon } from '../../icons';
import {
  WEEKDAY_LONG,
  WEEKDAY_SHORT,
  WEEK_ORDER,
  parseWhole,
  toggleDay,
  validateRange,
  validateWindows,
  type Parsed,
} from '../../optionsForm';

/** `save(label, patch)`: an undoable settings change. */
export function useSaveSettings(): (label: string, patch: A.SettingsPatch) => void {
  const dispatch = useApp((s) => s.dispatch);
  return (label, patch) => dispatch(label, (w) => A.updateSettings(w, patch));
}

export function Panel({ title, id, children }: { title: string; id: string; children: ReactNode }) {
  return (
    <section className="panel opt-panel" aria-labelledby={`opt-${id}`}>
      <h2 id={`opt-${id}`}>{title}</h2>
      {children}
    </section>
  );
}

export function FieldError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return (
    <span id={id} className="opt-error" role="alert">
      {message}
    </span>
  );
}

/**
 * A number setting edited as text and saved on blur or Enter. Invalid input shows an inline error
 * and is not saved.
 */
export function NumberSetting({
  label,
  value,
  unit,
  min,
  max,
  step = 1,
  hint,
  parse,
  display = String,
  check,
  onSave,
}: {
  label: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  step?: number;
  hint?: string;
  parse?: (raw: string) => Parsed<number>;
  display?: (v: number) => string;
  /** Extra validation against other settings; returns an error message or null. */
  check?: (v: number) => string | null;
  onSave: (v: number) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(display(value));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setDraft(display(value));
    setError(null);
    // `display` is a formatting function; only a new stored value should reset the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const commit = () => {
    const parsed = parse ? parse(draft) : parseWhole(draft, min, max);
    if (!parsed.ok) return setError(parsed.error);
    const problem = check?.(parsed.value) ?? null;
    if (problem) return setError(problem);
    setError(null);
    setDraft(display(parsed.value));
    if (parsed.value !== value) onSave(parsed.value);
  };

  const describedBy = [error ? `${id}-err` : '', hint ? `${id}-hint` : ''].filter(Boolean);
  return (
    <div className="field opt-field">
      <label htmlFor={id} className="label-text">
        {label}
      </label>
      <div className="row opt-number">
        <input
          id={id}
          className="input"
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step={step}
          value={draft}
          aria-invalid={!!error}
          aria-describedby={describedBy.length ? describedBy.join(' ') : undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            }
          }}
        />
        <span className="muted">{unit}</span>
      </div>
      {hint && (
        <span id={`${id}-hint`} className="opt-hint">
          {hint}
        </span>
      )}
      <FieldError id={`${id}-err`} message={error} />
    </div>
  );
}

export function Toggle({
  label,
  hint,
  checked,
  onChange,
  children,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="opt-toggle-wrap">
      <div className="opt-toggle">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        <label htmlFor={id}>{label}</label>
      </div>
      {hint && (
        <span id={`${id}-hint`} className="opt-hint opt-toggle-hint">
          {hint}
        </span>
      )}
      {checked && children ? <div className="opt-nested">{children}</div> : null}
    </div>
  );
}

/** Seven weekday checkboxes shown as pills, Monday first. */
export function DayPicker({
  legend,
  days,
  onChange,
  error,
}: {
  legend: string;
  days: Weekday[];
  onChange: (days: Weekday[]) => void;
  error?: string | null;
}) {
  const id = useId();
  return (
    <fieldset className="opt-days" aria-describedby={error ? `${id}-err` : undefined}>
      <legend className="sr-only">{legend}</legend>
      {WEEK_ORDER.map((d) => (
        <label key={d} className="opt-day">
          <input
            type="checkbox"
            className="sr-only"
            checked={days.includes(d)}
            aria-label={WEEKDAY_LONG[d]}
            onChange={() => onChange(toggleDay(days, d))}
          />
          <span aria-hidden="true">{WEEKDAY_SHORT[d]}</span>
        </label>
      ))}
      {error ? <FieldError id={`${id}-err`} message={error} /> : null}
    </fieldset>
  );
}

function sameWindows(a: TimeWindow[], b: TimeWindow[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Edits a list of weekly windows. Changes are kept as a draft and saved when every window is valid
 * (day toggles and add/remove save at once; time fields save on blur).
 */
export function WindowsEditor({
  name,
  windows,
  onSave,
}: {
  /** e.g. "Work hours"; used for accessible names. */
  name: string;
  windows: TimeWindow[];
  onSave: (windows: TimeWindow[]) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<TimeWindow[]>(windows);
  useEffect(() => setDraft(windows), [windows]);
  const errors = validateWindows(draft);

  const commit = (next: TimeWindow[]) => {
    if (validateWindows(next).every((e) => e === null) && !sameWindows(next, windows)) onSave(next);
  };
  const change = (i: number, patch: Partial<TimeWindow>, save: boolean) => {
    const next = draft.map((w, k) => (k === i ? { ...w, ...patch } : w));
    setDraft(next);
    if (save) commit(next);
  };

  return (
    <div className="opt-windows" role="group" aria-labelledby={`${id}-name`}>
      <span id={`${id}-name`} className="label-text">
        {name}
      </span>
      {draft.length === 0 && (
        <span className="opt-hint">
          No hours set: tasks that use these hours won't be scheduled.
        </span>
      )}
      {draft.map((w, i) => {
        const n = draft.length > 1 ? ` ${i + 1}` : '';
        return (
          <div key={i} className="opt-window">
            <DayPicker
              legend={`${name}${n}: days`}
              days={w.days}
              onChange={(days) => change(i, { days }, true)}
            />
            <div className="row opt-window-times">
              <label className="field">
                <span>From</span>
                <input
                  type="time"
                  className="input"
                  value={w.start}
                  aria-label={`${name}${n}: from`}
                  aria-invalid={!!errors[i]}
                  aria-describedby={errors[i] ? `${id}-err-${i}` : undefined}
                  onChange={(e) => change(i, { start: e.target.value }, false)}
                  onBlur={() => commit(draft)}
                />
              </label>
              <label className="field">
                <span>To</span>
                <input
                  type="time"
                  className="input"
                  value={w.end}
                  aria-label={`${name}${n}: to`}
                  aria-invalid={!!errors[i]}
                  aria-describedby={errors[i] ? `${id}-err-${i}` : undefined}
                  onChange={(e) => change(i, { end: e.target.value }, false)}
                  onBlur={() => commit(draft)}
                />
              </label>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove ${name.toLowerCase()}${n}`}
                onClick={() => {
                  const next = draft.filter((_, k) => k !== i);
                  setDraft(next);
                  commit(next);
                }}
              >
                <Icon name="trash" />
              </button>
            </div>
            <FieldError id={`${id}-err-${i}`} message={errors[i] ?? null} />
          </div>
        );
      })}
      <div>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            const next: TimeWindow[] = [
              ...draft,
              { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' },
            ];
            setDraft(next);
            commit(next);
          }}
        >
          <Icon name="plus" size={14} /> Add hours
        </button>
      </div>
    </div>
  );
}

/** Start/end time pair saved on blur when valid. */
export function TimeRange({
  name,
  start,
  end,
  onSave,
}: {
  name: string;
  start: string;
  end: string;
  onSave: (start: string, end: string) => void;
}) {
  const id = useId();
  const [s, setS] = useState(start);
  const [e, setE] = useState(end);
  useEffect(() => setS(start), [start]);
  useEffect(() => setE(end), [end]);
  const error = validateRange(s, e);
  const commit = () => {
    if (!error && (s !== start || e !== end)) onSave(s, e);
  };
  const describedBy = error ? `${id}-err` : undefined;
  return (
    <div className="opt-range">
      <div className="row">
        <label className="field">
          <span>From</span>
          <input
            type="time"
            className="input"
            value={s}
            aria-label={`${name}: from`}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            onChange={(ev) => setS(ev.target.value)}
            onBlur={commit}
          />
        </label>
        <label className="field">
          <span>To</span>
          <input
            type="time"
            className="input"
            value={e}
            aria-label={`${name}: to`}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            onChange={(ev) => setE(ev.target.value)}
            onBlur={commit}
          />
        </label>
      </div>
      <FieldError id={`${id}-err`} message={error} />
    </div>
  );
}
