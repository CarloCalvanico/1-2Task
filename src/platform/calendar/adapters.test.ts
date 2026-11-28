import { describe, expect, it, vi } from 'vitest';
import { ConnectorCalendar, GOOGLE_SERVER } from './connector';
import { GoogleApiCalendar, GoogleApiError } from './googleApi';
import { MockCalendar } from './mock';
import { OutlookBusy, OUTLOOK_SERVER } from '../busy/outlook';
import type { McpCallResult, McpLike } from '../claudeRuntime';
import { googleListCalendars, googleListEvents } from '../../sync/fixtures/google';
import { outlookBlocks, outlookTail } from '../../sync/fixtures/outlook';

const TZ = 'America/New_York';

function fakeMcp(
  handler: (
    server: string,
    tool: string,
    input: Record<string, unknown>,
  ) => McpCallResult | Promise<McpCallResult>,
) {
  const calls: { server: string; tool: string; input: Record<string, unknown> }[] = [];
  const mcp: McpLike = {
    callTool: vi.fn(async (server: string, tool: string, input?: unknown) => {
      calls.push({ server, tool, input: input as Record<string, unknown> });
      return handler(server, tool, input as Record<string, unknown>);
    }),
    listTools: vi.fn(async () => ({ servers: [] })),
  };
  return { mcp, calls };
}

const payload = (p: unknown): McpCallResult => ({
  content: [{ type: 'text', text: JSON.stringify(p) }],
  payload: p,
});

describe('ConnectorCalendar', () => {
  it('lists events with local times, the time zone argument, and follows pages', async () => {
    let page = 0;
    const { mcp, calls } = fakeMcp(() => {
      page += 1;
      return payload(
        page === 1
          ? googleListEvents
          : { ...googleListEvents, events: [], nextPageToken: undefined },
      );
    });
    const cal = new ConnectorCalendar(mcp, TZ);
    const r = await cal.listEvents(
      'primary',
      '2026-11-30T05:00:00.000Z',
      '2026-12-14T05:00:00.000Z',
      { fullText: '1-2task:x' },
    );
    expect(calls[0]).toMatchObject({
      server: GOOGLE_SERVER,
      tool: 'list_events',
      input: {
        calendarId: 'primary',
        startTime: '2026-11-30T00:00:00',
        endTime: '2026-12-14T00:00:00',
        timeZone: TZ,
        pageSize: 250,
        fullText: '1-2task:x',
      },
    });
    expect(calls[1]?.input.pageToken).toBe('TOKEN_EVENTS_2');
    expect(r.events).toHaveLength(3);
    expect(r.accessRole).toBe('owner');
  });

  it('lists calendars across pages', async () => {
    let n = 0;
    const { mcp } = fakeMcp(() =>
      payload(n++ === 0 ? googleListCalendars : { calendars: [{ id: 'z@x', summary: 'Z' }] }),
    );
    const cals = await new ConnectorCalendar(mcp, TZ).listCalendars();
    expect(cals.map((c) => c.id)).toEqual([
      ...googleListCalendars.calendars.map((c) => c.id),
      'z@x',
    ]);
  });

  it('creates single events with availability, colour, no notifications and no default reminders', async () => {
    const { mcp, calls } = fakeMcp((_s, tool, input) =>
      payload({
        id: 'new1',
        summary: input.summary,
        description: input.description,
        start: { dateTime: '2026-12-01T10:00:00-05:00' },
        end: { dateTime: '2026-12-01T10:30:00-05:00' },
      }),
    );
    const e = await new ConnectorCalendar(mcp, TZ).createEvent({
      title: 'Write',
      description: '1-2task:t:b',
      start: '2026-12-01T15:00:00.000Z',
      end: '2026-12-01T15:30:00.000Z',
      busy: false,
      colorId: '9',
    });
    expect(calls[0]?.input).toEqual({
      summary: 'Write',
      description: '1-2task:t:b',
      startTime: '2026-12-01T10:00:00',
      endTime: '2026-12-01T10:30:00',
      timeZone: TZ,
      availability: 'AVAILABILITY_FREE',
      colorId: '9',
      notificationLevel: 'NONE',
      useDefaultReminders: false,
    });
    expect(e.id).toBe('new1');
  });

  it('updates only the changed fields and deletes without notifications', async () => {
    const { mcp, calls } = fakeMcp(() =>
      payload({
        id: 'e1',
        start: { dateTime: '2026-12-01T10:00:00Z' },
        end: { dateTime: '2026-12-01T11:00:00Z' },
      }),
    );
    const cal = new ConnectorCalendar(mcp, TZ);
    await cal.updateEvent('e1', { title: '✓ Write', busy: false });
    expect(calls[0]?.input).toEqual({
      eventId: 'e1',
      summary: '✓ Write',
      availability: 'AVAILABILITY_FREE',
      notificationLevel: 'NONE',
    });
    await cal.deleteEvent('e1');
    expect(calls[1]).toMatchObject({
      tool: 'delete_event',
      input: { eventId: 'e1', notificationLevel: 'NONE' },
    });
  });

  it('returns null from getEvent when the tool reports an error, and rethrows others', async () => {
    const notFound = fakeMcp(() => Promise.reject({ code: 'tool_error', message: 'Not Found' }));
    expect(await new ConnectorCalendar(notFound.mcp, TZ).getEvent('x')).toBeNull();
    const down = fakeMcp(() =>
      Promise.reject({ code: 'server_unavailable', message: 'down', retryable: true }),
    );
    await expect(new ConnectorCalendar(down.mcp, TZ).getEvent('x')).rejects.toMatchObject({
      code: 'server_unavailable',
    });
    const ok = fakeMcp(() =>
      payload({
        id: 'g1',
        summary: 'S',
        start: { dateTime: '2026-12-01T10:00:00Z' },
        end: { dateTime: '2026-12-01T11:00:00Z' },
      }),
    );
    expect((await new ConnectorCalendar(ok.mcp, TZ).getEvent('g1'))?.title).toBe('S');
  });
});

describe('OutlookBusy', () => {
  it('reads every content block, follows nextOffset and keeps only busy events', async () => {
    let n = 0;
    const { mcp, calls } = fakeMcp(() => {
      n += 1;
      const items =
        n === 1
          ? [...outlookBlocks, outlookTail]
          : [{ ...outlookBlocks[0], id: 'SYNTHETIC_D' }, { totalResultCount: 4 }];
      return { content: items.map((x) => ({ type: 'text', text: JSON.stringify(x) })) };
    });
    const busy = await new OutlookBusy(mcp).listBusy(
      '2026-11-30T00:00:00.000Z',
      '2026-12-14T00:00:00.000Z',
    );
    expect(calls[0]).toMatchObject({
      server: OUTLOOK_SERVER,
      tool: 'outlook_calendar_search',
      input: { query: '*', limit: 25, offset: 0 },
    });
    expect(calls[1]?.input.offset).toBe(3);
    expect(busy.map((e) => e.id)).toEqual(['SYNTHETIC_A', 'SYNTHETIC_D']);
  });
});

describe('GoogleApiCalendar (REST)', () => {
  function fakeFetch(responses: { status: number; body?: unknown }[]) {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fn = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const r = responses.shift() ?? { status: 200, body: {} };
      return new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), {
        status: r.status,
      });
    });
    return { fn, calls };
  }

  it('lists events with timeMin/timeMax, singleEvents and the bearer token', async () => {
    const { fn, calls } = fakeFetch([
      { status: 200, body: { accessRole: 'owner', items: googleListEvents.events } },
    ]);
    const cal = new GoogleApiCalendar(async () => 'TOKEN', TZ, fn);
    const r = await cal.listEvents(
      'primary',
      '2026-11-30T05:00:00.000Z',
      '2026-12-01T05:00:00.000Z',
    );
    expect(calls[0]?.url).toContain(
      '/calendars/primary/events?timeMin=2026-11-30T05%3A00%3A00.000Z',
    );
    expect(calls[0]?.url).toContain('singleEvents=true');
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe('Bearer TOKEN');
    expect(r.events).toHaveLength(3);
    expect(r.accessRole).toBe('owner');
  });

  it('creates with transparency, no reminders and sendUpdates=none; patches only changed fields', async () => {
    const ev = {
      id: 'n1',
      start: { dateTime: '2026-12-01T15:00:00Z' },
      end: { dateTime: '2026-12-01T15:30:00Z' },
    };
    const { fn, calls } = fakeFetch([
      { status: 200, body: ev },
      { status: 200, body: ev },
      { status: 204 },
    ]);
    const cal = new GoogleApiCalendar(async () => 'T', TZ, fn);
    await cal.createEvent({
      title: 'x',
      description: 'd',
      start: ev.start.dateTime,
      end: ev.end.dateTime,
      busy: true,
      colorId: '9',
    });
    expect(calls[0]?.url).toContain('sendUpdates=none');
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({
      summary: 'x',
      transparency: 'opaque',
      reminders: { useDefault: false },
    });
    await cal.updateEvent('n1', { busy: false });
    expect(calls[1]?.init?.method).toBe('PATCH');
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ transparency: 'transparent' });
    await cal.deleteEvent('n1');
    expect(calls[2]?.init?.method).toBe('DELETE');
  });

  it('maps 404 to null/no-op and marks 5xx and 429 retryable', async () => {
    const { fn } = fakeFetch([{ status: 404 }, { status: 410 }, { status: 503 }]);
    const cal = new GoogleApiCalendar(async () => 'T', TZ, fn);
    expect(await cal.getEvent('gone')).toBeNull();
    await expect(cal.deleteEvent('gone')).resolves.toBeUndefined();
    const err = await cal.listCalendars().catch((e) => e);
    expect(err).toBeInstanceOf(GoogleApiError);
    expect((err as GoogleApiError).retryable).toBe(true);
    expect(new GoogleApiError(400, 'x').retryable).toBe(false);
  });

  it('lists calendars', async () => {
    const { fn } = fakeFetch([
      { status: 200, body: { items: [{ id: 'a', summary: 'A', accessRole: 'owner' }] } },
    ]);
    expect(await new GoogleApiCalendar(async () => 'T', TZ, fn).listCalendars()).toEqual([
      { id: 'a', name: 'A', timeZone: null },
    ]);
  });
});

describe('MockCalendar', () => {
  it('stores raw events, supports user edits, fault injection and lost create responses', async () => {
    const cal = new MockCalendar(TZ, () => '2026-11-30T14:00:00.000Z');
    const e = await cal.createEvent({
      title: 't',
      description: 'd',
      start: '2026-12-01T15:00:00.000Z',
      end: '2026-12-01T15:30:00.000Z',
      busy: true,
    });
    expect((await cal.getEvent(e.id))?.title).toBe('t');
    cal.userEdit(e.id, { title: 'renamed' });
    expect(
      (await cal.listEvents('primary', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z'))
        .events[0]?.title,
    ).toBe('renamed');
    cal.failNext = { count: 1, error: { code: 'server_unavailable' } };
    await expect(cal.listCalendars()).rejects.toMatchObject({ code: 'server_unavailable' });
    cal.loseNextCreateResponse = true;
    await expect(
      cal.createEvent({
        title: 'x',
        description: 'm',
        start: '2026-12-01T16:00:00.000Z',
        end: '2026-12-01T16:30:00.000Z',
        busy: true,
      }),
    ).rejects.toBeTruthy();
    expect(cal.events.size).toBe(2);
    await cal.deleteEvent(e.id);
    await expect(cal.deleteEvent(e.id)).rejects.toMatchObject({ code: 'tool_error' });
    await expect(cal.updateEvent('nope', {})).rejects.toMatchObject({ code: 'tool_error' });
  });
});

describe('ConnectorCalendar with live-observed response shapes (synthetic values)', () => {
  it('parses create responses with UTC times, empty listings and delete responses', async () => {
    const { googleCreateResponse, googleDeleteResponse, googleEmptyList } =
      await import('../../sync/fixtures/google');
    const responses: unknown[] = [googleCreateResponse, googleEmptyList, googleDeleteResponse];
    const { mcp } = fakeMcp(() => payload(responses.shift()));
    const cal = new ConnectorCalendar(mcp, TZ);
    const created = await cal.createEvent({
      title: 'Write report',
      description: 'x',
      start: '2026-12-02T15:00:00.000Z',
      end: '2026-12-02T15:15:00.000Z',
      busy: false,
    });
    expect(created).toMatchObject({
      id: 'created0004',
      start: '2026-12-02T15:00:00.000Z',
      busy: false,
    });
    expect(
      (await cal.listEvents('primary', '2026-12-02T05:00:00.000Z', '2026-12-03T05:00:00.000Z'))
        .events,
    ).toEqual([]);
    await expect(cal.deleteEvent('created0004')).resolves.toBeUndefined();
  });
});

describe('not-found detection (review regression)', () => {
  it('treats only "not found" tool errors as a missing event', async () => {
    const quota = fakeMcp(() =>
      Promise.reject({ code: 'tool_error', message: 'Rate Limit Exceeded' }),
    );
    await expect(new ConnectorCalendar(quota.mcp, TZ).getEvent('x')).rejects.toMatchObject({
      code: 'tool_error',
    });
    const gone = fakeMcp(() =>
      Promise.reject({
        code: 'tool_error',
        message: 'The requested resource could not be found or has been deleted.',
      }),
    );
    expect(await new ConnectorCalendar(gone.mcp, TZ).getEvent('x')).toBeNull();
    const calId = fakeMcp(() =>
      payload({
        id: 'f1',
        start: { dateTime: '2026-12-01T10:00:00Z' },
        end: { dateTime: '2026-12-01T11:00:00Z' },
      }),
    );
    await new ConnectorCalendar(calId.mcp, TZ).getEvent('f1', 'family@group');
    expect(calId.calls[0]?.input).toEqual({ eventId: 'f1', calendarId: 'family@group' });
  });
});
