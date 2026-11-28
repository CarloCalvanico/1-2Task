/**
 * App-owned events carry a machine marker on the last line of their description:
 *   1-2task:<taskId>:<blockId>
 * An event is app-owned only if its id is in the local map AND its marker matches (spec §4.1).
 */
import { markdownToPlainText } from '../domain/markdown';

export const MARKER_PREFIX = '1-2task:';
export const DONE_PREFIX = '✓ ';
const MARKER_RE = /^1-2task:([^:\s]+):([^:\s]+)$/;
const NOTES_MAX = 500;

export function makeMarker(taskId: string, blockId: string): string {
  return `${MARKER_PREFIX}${taskId}:${blockId}`;
}

export function parseMarker(
  description: string | null | undefined,
): { taskId: string; blockId: string } | null {
  if (!description) return null;
  const lines = description
    .split(/\r?\n|<br\s*\/?>/i)
    .map((l) => l.replace(/<[^>]*>/g, '').trim())
    .filter(Boolean);
  const last = lines[lines.length - 1];
  const m = last ? MARKER_RE.exec(last) : null;
  return m ? { taskId: m[1]!, blockId: m[2]! } : null;
}

/** Notes summary (plain text, truncated) followed by the marker line. */
export function buildDescription(notes: string, marker: string): string {
  let text = markdownToPlainText(notes ?? '').trim();
  if (text.length > NOTES_MAX) text = `${text.slice(0, NOTES_MAX - 1)}…`;
  return text ? `${text}\n\n${marker}` : marker;
}

export function stripDone(title: string): string {
  return title.startsWith(DONE_PREFIX)
    ? title.slice(DONE_PREFIX.length)
    : title.replace(/^✓\s*/, '');
}
