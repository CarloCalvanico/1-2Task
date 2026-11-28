/**
 * Google Calendar through the viewer's claude.ai connector (artifact mode, `mcp` capability).
 * Argument names come from the connector's tool schemas (checked 2026-11-28): times are local ISO
 * with no offset plus a `timeZone` argument; writes use `availability` and `notificationLevel`.
 */
import type { McpLike } from '../claudeRuntime';
import type { CalEvent, CalendarApi, CalendarInfo, EventWrite } from '../../sync/types';
import {
  normalizeGoogleEvent,
  parseGoogleCalendars,
  parseGoogleEvents,
} from '../../sync/normalize';
import { toLocalISO } from '../../domain/time';

export const GOOGLE_SERVER = 'Google Calendar';
export const GOOGLE_TOOLS = [
  'list_calendars',
  'list_events',
  'get_event',
  'create_event',
  'update_event',
  'delete_event',
] as const;
const MAX_PAGES = 10;

export class ConnectorCalendar implements CalendarApi {
  readonly kind = 'connector' as const;

  constructor(
    private readonly mcp: McpLike,
    private readonly timeZone: string,
  ) {}

  private async call(
    tool: (typeof GOOGLE_TOOLS)[number],
    input: Record<string, unknown>,
  ): Promise<unknown> {
    const r = await this.mcp.callTool(GOOGLE_SERVER, tool, input, { cache: false });
    return r.payload ?? r.structuredContent ?? null;
  }

  async listCalendars(): Promise<CalendarInfo[]> {
    const out: CalendarInfo[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const p = parseGoogleCalendars(
        await this.call('list_calendars', { pageSize: 250, ...(pageToken ? { pageToken } : {}) }),
      );
      out.push(...p.calendars);
      if (!p.nextPageToken) break;
      pageToken = p.nextPageToken;
    }
    return out;
  }

  async listEvents(calendarId: string, from: string, to: string, opts: { fullText?: string } = {}) {
    const events: CalEvent[] = [];
    let accessRole: string | null = null;
    let pageToken: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const input: Record<string, unknown> = {
        calendarId,
        startTime: toLocalISO(from, this.timeZone),
        endTime: toLocalISO(to, this.timeZone),
        timeZone: this.timeZone,
        pageSize: 250,
        orderBy: 'startTime',
      };
      if (opts.fullText) input.fullText = opts.fullText;
      if (pageToken) input.pageToken = pageToken;
      const p = parseGoogleEvents(await this.call('list_events', input), calendarId, this.timeZone);
      events.push(...p.events);
      accessRole ??= p.accessRole;
      if (!p.nextPageToken) break;
      pageToken = p.nextPageToken;
    }
    return { events, accessRole };
  }

  async getEvent(eventId: string): Promise<CalEvent | null> {
    try {
      const raw = await this.call('get_event', { eventId });
      if (!raw || typeof raw !== 'object') return null;
      const e = normalizeGoogleEvent(raw, 'primary', this.timeZone);
      return e.id ? e : null;
    } catch (err) {
      if ((err as { code?: string })?.code === 'tool_error') return null;
      throw err;
    }
  }

  private writeArgs(w: Partial<EventWrite>): Record<string, unknown> {
    const a: Record<string, unknown> = { notificationLevel: 'NONE' };
    if (w.title !== undefined) a.summary = w.title;
    if (w.description !== undefined) a.description = w.description;
    if (w.start !== undefined) a.startTime = toLocalISO(w.start, this.timeZone);
    if (w.end !== undefined) a.endTime = toLocalISO(w.end, this.timeZone);
    if (w.start !== undefined || w.end !== undefined) a.timeZone = this.timeZone;
    if (w.busy !== undefined) a.availability = w.busy ? 'AVAILABILITY_BUSY' : 'AVAILABILITY_FREE';
    if (w.colorId !== undefined) a.colorId = w.colorId;
    return a;
  }

  async createEvent(w: EventWrite): Promise<CalEvent> {
    const raw = await this.call('create_event', {
      ...this.writeArgs(w),
      useDefaultReminders: false,
    });
    return normalizeGoogleEvent(raw, 'primary', this.timeZone);
  }

  async updateEvent(eventId: string, patch: Partial<EventWrite>): Promise<CalEvent> {
    const raw = await this.call('update_event', { eventId, ...this.writeArgs(patch) });
    return normalizeGoogleEvent(raw, 'primary', this.timeZone);
  }

  async deleteEvent(eventId: string): Promise<void> {
    await this.call('delete_event', { eventId, notificationLevel: 'NONE' });
  }
}
