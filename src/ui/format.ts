/** Display formatting in the settings time zone (en-US). */
import type { Due, ISODate, Task } from '../domain/models';
import { addDays, diffDays, parseHHMM, weekdayOf } from '../domain/time';
import { describeRecurrence } from '../domain/recurrence';

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatTime12(hhmm: string): string {
  const m = parseHHMM(hhmm);
  const h = Math.floor(m / 60);
  const min = m % 60;
  const ampm = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return min ? `${h12}:${String(min).padStart(2, '0')} ${ampm}` : `${h12} ${ampm}`;
}

export function formatDate(date: ISODate, today: ISODate): string {
  const d = diffDays(today, date);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d === -1) return 'Yesterday';
  const [y, m, day] = date.split('-').map(Number) as [number, number, number];
  if (d > 1 && d < 7) return WD[weekdayOf(date)]!;
  const base = `${MO[m - 1]} ${day}`;
  return y === Number(today.slice(0, 4)) ? base : `${base} ${y}`;
}

export function formatLongDate(date: ISODate, today: ISODate): string {
  const [, m, day] = date.split('-').map(Number) as [number, number, number];
  const rel = formatDate(date, today);
  const plain = `${WD[weekdayOf(date)]} ${MO[m - 1]} ${day}`;
  return rel === 'Today' || rel === 'Tomorrow' || rel === 'Yesterday' ? `${rel} · ${plain}` : plain;
}

export function formatDue(due: Due, today: ISODate): string {
  const date = formatDate(due.date, today);
  return due.time ? `${date} ${formatTime12(due.time)}` : date;
}

export function dueTone(task: Task, today: ISODate, nowMinutes: number): 'overdue' | 'today' | '' {
  if (!task.due) return '';
  if (task.due.date < today) return 'overdue';
  if (task.due.date === today) {
    if (task.due.time && parseHHMM(task.due.time) < nowMinutes) return 'overdue';
    return 'today';
  }
  return '';
}

export function formatDuration(min: number): string {
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}

export function repeatText(due: Due | null): string | null {
  return due?.recurrence ? (due.string ?? describeRecurrence(due.recurrence)) : null;
}

export function nextDays(today: ISODate, n: number): ISODate[] {
  return Array.from({ length: n }, (_, i) => addDays(today, i));
}

export const PRIORITY_LABEL: Record<number, string> = {
  1: 'Priority 1',
  2: 'Priority 2',
  3: 'Priority 3',
  4: 'Priority 4',
};

export const PROJECT_COLORS: Record<string, string> = {
  charcoal: '#7e8994',
  red: '#d1453b',
  orange: '#e07b16',
  yellow: '#c9a227',
  green: '#2b8455',
  teal: '#1d8a8a',
  blue: '#2f68d4',
  violet: '#7a5af5',
  pink: '#d4508f',
};

export function colorOf(name: string): string {
  return PROJECT_COLORS[name] ?? (/^#[0-9a-f]{6}$/i.test(name) ? name : PROJECT_COLORS.charcoal!);
}
