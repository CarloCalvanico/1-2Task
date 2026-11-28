/**
 * Provider payload → CalEvent. Connector payloads are untrusted data: every field is read
 * defensively and only ever used as text.
 */
import type { CalEvent, CalendarInfo } from './types';
import { fromLocalISO, zonedToInstant } from '../domain/time';
import { toIanaZone } from './windowsZones';

type Obj = Record<string, unknown>;

const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');
const strOrNull = (x: unknown): string | null => (typeof x === 'string' && x ? x : null);

function googleTime(t: unknown, tz: string): { iso: string; allDay: boolean } {
  if (isObj(t)) {
    if (typeof t.dateTime === 'string')
      return { iso: new Date(t.dateTime).toISOString(), allDay: false };
    if (typeof t.date === 'string')
      return { iso: zonedToInstant(t.date, 0, tz).toISOString(), allDay: true };
  }
  return { iso: new Date(0).toISOString(), allDay: false };
}

export function normalizeGoogleEvent(raw: unknown, calendarId: string, tz: string): CalEvent {
  const e = isObj(raw) ? raw : {};
  const start = googleTime(e.start, tz);
  const end = googleTime(e.end, tz);
  const cancelled = e.status === 'cancelled';
  const availability = str(e.availability);
  const transparency = str(e.transparency);
  const eventType = strOrNull(e.eventType);
  const attendees = Array.isArray(e.attendees) ? e.attendees.filter(isObj) : [];
  const declined = attendees.some((a) => a.self === true && a.responseStatus === 'declined');
  let busy: boolean;
  if (cancelled) busy = false;
  else if (eventType === 'WORKING_LOCATION' || eventType === 'BIRTHDAY') busy = false;
  else if (start.allDay) busy = availability === 'AVAILABILITY_BUSY' || transparency === 'opaque';
  else busy = availability !== 'AVAILABILITY_FREE' && transparency !== 'transparent';
  return {
    id: str(e.id),
    calendarId,
    title: str(e.summary),
    description: str(e.description),
    start: start.iso,
    end: end.iso,
    allDay: start.allDay,
    busy,
    declined,
    cancelled,
    updated: strOrNull(e.updated),
    created: strOrNull(e.created),
    recurringEventId: strOrNull(e.recurringEventId),
    provider: 'google',
    eventType,
  };
}

export function parseGoogleEvents(
  payload: unknown,
  calendarId: string,
  tz: string,
): { events: CalEvent[]; accessRole: string | null; nextPageToken?: string } {
  const p = isObj(payload) ? payload : {};
  const events = Array.isArray(p.events)
    ? p.events.map((e) => normalizeGoogleEvent(e, calendarId, tz))
    : [];
  const out: { events: CalEvent[]; accessRole: string | null; nextPageToken?: string } = {
    events: events.filter((e) => e.id),
    accessRole: strOrNull(p.accessRole),
  };
  if (typeof p.nextPageToken === 'string' && p.nextPageToken) out.nextPageToken = p.nextPageToken;
  return out;
}

export function parseGoogleCalendars(payload: unknown): {
  calendars: CalendarInfo[];
  nextPageToken?: string;
} {
  const p = isObj(payload) ? payload : {};
  const calendars = (Array.isArray(p.calendars) ? p.calendars : [])
    .filter(isObj)
    .map((c) => ({
      id: str(c.id),
      name: str(c.summary) || str(c.id),
      timeZone: strOrNull(c.timeZone),
    }))
    .filter((c) => c.id);
  const out: { calendars: CalendarInfo[]; nextPageToken?: string } = { calendars };
  if (typeof p.nextPageToken === 'string' && p.nextPageToken) out.nextPageToken = p.nextPageToken;
  return out;
}

function outlookTime(t: unknown, allDayZone: string | null): string {
  if (!isObj(t) || typeof t.dateTime !== 'string') return new Date(0).toISOString();
  // All-day events are calendar dates: place them in the owner's zone, not the zone Outlook reports.
  if (allDayZone) return zonedToInstant(t.dateTime.slice(0, 10), 0, allDayZone).toISOString();
  const tz = toIanaZone(str(t.timeZone)) ?? 'UTC';
  return fromLocalISO(t.dateTime.slice(0, 16), tz).toISOString();
}

export function normalizeOutlookEvent(raw: unknown, ownerTz = 'UTC'): CalEvent {
  const e = isObj(raw) ? raw : {};
  const cancelled = e.isCancelled === true;
  const allDay = e.isAllDay === true;
  const showAs = str(e.showAs).toLowerCase();
  let busy = !cancelled && showAs !== 'free';
  if (allDay) busy = !cancelled && (showAs === 'busy' || showAs === 'oof');
  return {
    id: str(e.id),
    calendarId: str(e.calendarName) || 'outlook',
    title: str(e.subject),
    description: '',
    start: outlookTime(e.start, allDay ? ownerTz : null),
    end: outlookTime(e.end, allDay ? ownerTz : null),
    allDay,
    busy,
    declined: false,
    cancelled,
    updated: null,
    recurringEventId: null,
    provider: 'outlook',
    eventType: null,
  };
}

/** The Outlook search returns one text block per event, then a paging tail block. */
export function parseOutlookContent(
  content: unknown,
  ownerTz = 'UTC',
): { events: CalEvent[]; nextOffset?: number } {
  const blocks = Array.isArray(content) ? content : [];
  const events: CalEvent[] = [];
  let nextOffset: number | undefined;
  for (const b of blocks) {
    if (!isObj(b) || b.type !== 'text' || typeof b.text !== 'string') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(b.text);
    } catch {
      continue;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (!isObj(item)) continue;
      if (typeof item.nextOffset === 'number') nextOffset = item.nextOffset;
      if (typeof item.id === 'string' && isObj(item.start))
        events.push(normalizeOutlookEvent(item, ownerTz));
    }
  }
  const out: { events: CalEvent[]; nextOffset?: number } = { events };
  if (nextOffset !== undefined) out.nextOffset = nextOffset;
  return out;
}
