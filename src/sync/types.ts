import type { ISOInstant } from '../domain/models';

/** A calendar event normalised across providers. */
export interface CalEvent {
  id: string;
  calendarId: string;
  title: string;
  description: string;
  start: ISOInstant;
  end: ISOInstant;
  allDay: boolean;
  /** Blocks time (availability/transparency/showAs resolved, all-day rule applied). */
  busy: boolean;
  /** The owner declined this invitation. */
  declined: boolean;
  cancelled: boolean;
  /** Last modification time, when the provider reports it. */
  updated: ISOInstant | null;
  /** Creation time, when the provider reports it. */
  created?: ISOInstant | null;
  recurringEventId: string | null;
  provider: 'google' | 'outlook';
  eventType: string | null;
}

export interface CalendarInfo {
  id: string;
  name: string;
  timeZone: string | null;
}

/** What the app writes for one block. */
export interface EventWrite {
  title: string;
  description: string;
  start: ISOInstant;
  end: ISOInstant;
  busy: boolean;
  colorId?: string;
}

export interface EventsPage {
  events: CalEvent[];
  accessRole: string | null;
  nextPageToken?: string;
}

/** Read/write calendar provider (Google via the artifact connector, GIS in the web app, or a mock). */
export interface CalendarApi {
  readonly kind: 'connector' | 'google-api' | 'mock';
  listCalendars(): Promise<CalendarInfo[]>;
  /** All events in [from, to) on one calendar (pages followed). `fullText` narrows the search. */
  listEvents(
    calendarId: string,
    from: ISOInstant,
    to: ISOInstant,
    opts?: { fullText?: string },
  ): Promise<{ events: CalEvent[]; accessRole: string | null }>;
  /** One event by id (`null` only when the provider says it doesn't exist). */
  getEvent(eventId: string, calendarId?: string): Promise<CalEvent | null>;
  /** Creates a single, non-recurring event on the primary calendar. */
  createEvent(w: EventWrite): Promise<CalEvent>;
  updateEvent(eventId: string, patch: Partial<EventWrite>): Promise<CalEvent>;
  deleteEvent(eventId: string): Promise<void>;
}

/** Read-only busy time (Outlook). */
export interface BusyApi {
  readonly kind: 'outlook' | 'mock';
  listBusy(from: ISOInstant, to: ISOInstant): Promise<CalEvent[]>;
}

/** True when a provider error means "this event doesn't exist" (and nothing else). */
export function isNotFoundError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const x = e as { code?: unknown; status?: unknown; message?: unknown };
  if (x.status === 404 || x.status === 410) return true;
  return (
    x.code === 'tool_error' &&
    typeof x.message === 'string' &&
    /not\s*found|been deleted|\b404\b|\b410\b/i.test(x.message)
  );
}
