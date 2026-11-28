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
  getEvent(eventId: string): Promise<CalEvent | null>;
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
