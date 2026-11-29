/**
 * In-memory Google Calendar for tests. Stores events in the connector's raw shape (see
 * sync/fixtures/google.ts, built from anonymised real responses) and normalises them on read, so
 * tests exercise the same parsing path as production. Supports fault injection.
 */
import type { CalEvent, CalendarApi, CalendarInfo, EventWrite } from '../../sync/types';
import { normalizeGoogleEvent } from '../../sync/normalize';

export interface RawGoogleEvent {
  id: string;
  summary?: string;
  description?: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  availability?: string;
  transparency?: string;
  status?: string;
  updated?: string;
  created?: string;
  eventType?: string;
  colorId?: string;
  attendees?: { email: string; self?: boolean; responseStatus?: string }[];
  recurringEventId?: string;
}

export class MockCalendar implements CalendarApi {
  readonly kind = 'mock' as const;
  calendars: (CalendarInfo & { accessRole: string })[] = [
    { id: 'primary', name: 'Primary', timeZone: 'America/New_York', accessRole: 'owner' },
  ];
  events = new Map<string, RawGoogleEvent & { calendarId: string }>();
  calls: { op: string; arg?: unknown }[] = [];
  /** Fail the next N calls with this error. */
  failNext: { count: number; error: unknown } = { count: 0, error: null };
  /** Create the event but throw as if the response was lost (tests idempotent retries). */
  loseNextCreateResponse = false;
  private seq = 0;

  constructor(
    private readonly timeZone = 'America/New_York',
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {}

  private gate(op: string, arg?: unknown) {
    this.calls.push({ op, arg });
    if (this.failNext.count > 0) {
      this.failNext.count -= 1;
      throw this.failNext.error;
    }
  }

  add(calendarId: string, raw: RawGoogleEvent): void {
    this.events.set(raw.id, { ...raw, calendarId });
  }

  private norm(raw: RawGoogleEvent & { calendarId: string }): CalEvent {
    return normalizeGoogleEvent(raw, raw.calendarId, this.timeZone);
  }

  async listCalendars(): Promise<CalendarInfo[]> {
    this.gate('listCalendars');
    return this.calendars.map(({ id, name, timeZone }) => ({ id, name, timeZone }));
  }

  async listEvents(calendarId: string, from: string, to: string, opts: { fullText?: string } = {}) {
    this.gate('listEvents', { calendarId, fullText: opts.fullText });
    const cal = this.calendars.find((c) => c.id === calendarId);
    const events = [...this.events.values()]
      .filter((e) => e.calendarId === calendarId && e.status !== 'cancelled')
      .map((e) => this.norm(e))
      .filter((e) => e.end > from && e.start < to)
      .filter(
        (e) =>
          !opts.fullText ||
          `${e.title}\n${e.description}`.toLowerCase().includes(opts.fullText.toLowerCase()),
      )
      .sort((a, b) => a.start.localeCompare(b.start));
    return { events, accessRole: cal?.accessRole ?? null };
  }

  async getEvent(eventId: string, _calendarId?: string): Promise<CalEvent | null> {
    this.gate('getEvent', eventId);
    const e = this.events.get(eventId);
    return e && e.status !== 'cancelled' ? this.norm(e) : null;
  }

  private apply(raw: RawGoogleEvent, w: Partial<EventWrite>) {
    if (w.title !== undefined) raw.summary = w.title;
    if (w.description !== undefined) raw.description = w.description;
    if (w.start !== undefined) raw.start = { dateTime: w.start, timeZone: this.timeZone };
    if (w.end !== undefined) raw.end = { dateTime: w.end, timeZone: this.timeZone };
    if (w.busy !== undefined) raw.availability = w.busy ? 'AVAILABILITY_BUSY' : 'AVAILABILITY_FREE';
    if (w.colorId !== undefined) raw.colorId = w.colorId;
    raw.updated = this.clock();
  }

  async createEvent(w: EventWrite): Promise<CalEvent> {
    this.gate('createEvent', w);
    const raw: RawGoogleEvent & { calendarId: string } = {
      id: `evt${++this.seq}`,
      calendarId: 'primary',
      start: { dateTime: w.start },
      end: { dateTime: w.end },
      status: 'confirmed',
      eventType: 'DEFAULT',
      created: this.clock(),
    };
    this.apply(raw, w);
    this.events.set(raw.id, raw);
    if (this.loseNextCreateResponse) {
      this.loseNextCreateResponse = false;
      throw { code: 'server_unavailable', message: 'response lost', retryable: true };
    }
    return this.norm(raw);
  }

  async updateEvent(eventId: string, patch: Partial<EventWrite>): Promise<CalEvent> {
    this.gate('updateEvent', { eventId, patch });
    const raw = this.events.get(eventId);
    if (!raw) throw { code: 'tool_error', message: 'Not found' };
    // Like the real connector: a start-only update keeps the event's duration.
    if (
      patch.start !== undefined &&
      patch.end === undefined &&
      raw.start?.dateTime &&
      raw.end?.dateTime
    ) {
      const dur = Date.parse(raw.end.dateTime) - Date.parse(raw.start.dateTime);
      patch = { ...patch, end: new Date(Date.parse(patch.start) + dur).toISOString() };
    }
    this.apply(raw, patch);
    return this.norm(raw);
  }

  async deleteEvent(eventId: string): Promise<void> {
    this.gate('deleteEvent', eventId);
    if (!this.events.delete(eventId)) throw { code: 'tool_error', message: 'Not found' };
  }

  /** Simulate a user edit in Google Calendar. */
  userEdit(eventId: string, patch: Partial<EventWrite>): void {
    const raw = this.events.get(eventId);
    if (raw) this.apply(raw, patch);
  }
}
