/**
 * Google Calendar REST v3 for the hosted web app. Authorised with an OAuth access token from the
 * Google Identity Services token client (see gis.ts). Same CalendarApi contract as the connector.
 */
import type { CalEvent, CalendarApi, CalendarInfo, EventWrite } from '../../sync/types';
import { normalizeGoogleEvent } from '../../sync/normalize';

const BASE = 'https://www.googleapis.com/calendar/v3';
const MAX_PAGES = 10;

export type TokenGetter = () => Promise<string>;
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
  get retryable(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

export class GoogleApiCalendar implements CalendarApi {
  readonly kind = 'google-api' as const;

  constructor(
    private readonly getToken: TokenGetter,
    private readonly timeZone: string,
    private readonly fetchFn: FetchLike = (u, i) => fetch(u, i),
  ) {}

  private async req(method: string, path: string, body?: unknown): Promise<unknown> {
    const token = await this.getToken();
    const res = await this.fetchFn(`${BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 204) return null;
    if (!res.ok)
      throw new GoogleApiError(res.status, `Google Calendar ${method} failed (${res.status})`);
    return res.json();
  }

  async listCalendars(): Promise<CalendarInfo[]> {
    const out: CalendarInfo[] = [];
    let pageToken = '';
    for (let i = 0; i < MAX_PAGES; i++) {
      const q = new URLSearchParams({ maxResults: '250', ...(pageToken ? { pageToken } : {}) });
      const r = (await this.req('GET', `/users/me/calendarList?${q}`)) as {
        items?: { id?: string; summary?: string; timeZone?: string; accessRole?: string }[];
        nextPageToken?: string;
      };
      for (const c of r.items ?? [])
        if (c.id) out.push({ id: c.id, name: c.summary ?? c.id, timeZone: c.timeZone ?? null });
      if (!r.nextPageToken) break;
      pageToken = r.nextPageToken;
    }
    return out;
  }

  async listEvents(calendarId: string, from: string, to: string, opts: { fullText?: string } = {}) {
    const events: CalEvent[] = [];
    let accessRole: string | null = null;
    let pageToken = '';
    for (let i = 0; i < MAX_PAGES; i++) {
      const q = new URLSearchParams({
        timeMin: from,
        timeMax: to,
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '250',
        ...(opts.fullText ? { q: opts.fullText } : {}),
        ...(pageToken ? { pageToken } : {}),
      });
      const r = (await this.req(
        'GET',
        `/calendars/${encodeURIComponent(calendarId)}/events?${q}`,
      )) as {
        items?: unknown[];
        accessRole?: string;
        nextPageToken?: string;
      };
      accessRole ??= r.accessRole ?? null;
      for (const raw of r.items ?? []) {
        const e = normalizeGoogleEvent(raw, calendarId, this.timeZone);
        if (e.id) events.push(e);
      }
      if (!r.nextPageToken) break;
      pageToken = r.nextPageToken;
    }
    return { events, accessRole };
  }

  async getEvent(eventId: string, calendarId = 'primary'): Promise<CalEvent | null> {
    try {
      const raw = await this.req(
        'GET',
        `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      );
      return normalizeGoogleEvent(raw, calendarId, this.timeZone);
    } catch (e) {
      if (e instanceof GoogleApiError && (e.status === 404 || e.status === 410)) return null;
      throw e;
    }
  }

  private body(w: Partial<EventWrite>): Record<string, unknown> {
    const b: Record<string, unknown> = {};
    if (w.title !== undefined) b.summary = w.title;
    if (w.description !== undefined) b.description = w.description;
    if (w.start !== undefined) b.start = { dateTime: w.start, timeZone: this.timeZone };
    if (w.end !== undefined) b.end = { dateTime: w.end, timeZone: this.timeZone };
    if (w.busy !== undefined) b.transparency = w.busy ? 'opaque' : 'transparent';
    if (w.colorId !== undefined) b.colorId = w.colorId;
    return b;
  }

  async createEvent(w: EventWrite): Promise<CalEvent> {
    const raw = await this.req('POST', '/calendars/primary/events?sendUpdates=none', {
      ...this.body(w),
      reminders: { useDefault: false },
    });
    return normalizeGoogleEvent(raw, 'primary', this.timeZone);
  }

  async updateEvent(eventId: string, patch: Partial<EventWrite>): Promise<CalEvent> {
    const raw = await this.req(
      'PATCH',
      `/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=none`,
      this.body(patch),
    );
    return normalizeGoogleEvent(raw, 'primary', this.timeZone);
  }

  async deleteEvent(eventId: string): Promise<void> {
    try {
      await this.req(
        'DELETE',
        `/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=none`,
      );
    } catch (e) {
      if (e instanceof GoogleApiError && (e.status === 404 || e.status === 410)) return;
      throw e;
    }
  }
}
