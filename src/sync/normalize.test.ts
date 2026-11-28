import { describe, expect, it } from 'vitest';
import {
  normalizeGoogleEvent,
  normalizeOutlookEvent,
  parseOutlookContent,
  parseGoogleEvents,
  parseGoogleCalendars,
} from './normalize';
import { googleListCalendars, googleListEvents } from './fixtures/google';
import { outlookBlocks, outlookTail } from './fixtures/outlook';
import { buildDescription, makeMarker, parseMarker, stripDone, DONE_PREFIX } from './marker';

const TZ = 'America/New_York';

describe('Google normalisation', () => {
  const [allDay, timed, declined] = googleListEvents.events.map((e) =>
    normalizeGoogleEvent(e, 'owner@example.com', TZ),
  );

  it('normalises timed events to UTC instants and marks them busy by default', () => {
    expect(timed).toMatchObject({
      id: 'timed0002',
      calendarId: 'owner@example.com',
      title: 'Synthetic lecture',
      start: '2026-11-30T18:00:00.000Z',
      end: '2026-11-30T19:30:00.000Z',
      allDay: false,
      busy: true,
      declined: false,
      cancelled: false,
      updated: '2026-08-01T12:00:05Z',
      provider: 'google',
    });
  });

  it('treats free/transparent all-day events as not busy and maps dates in the zone', () => {
    expect(allDay).toMatchObject({
      allDay: true,
      busy: false,
      start: '2026-11-30T05:00:00.000Z',
      end: '2026-12-01T05:00:00.000Z',
      recurringEventId: 'allday0001',
    });
  });

  it('only counts all-day events as busy when explicitly marked busy', () => {
    const raw = {
      id: 'x',
      summary: 'Trip',
      start: { date: '2026-12-01' },
      end: { date: '2026-12-02' },
    };
    expect(normalizeGoogleEvent(raw, 'c', TZ).busy).toBe(false);
    expect(normalizeGoogleEvent({ ...raw, availability: 'AVAILABILITY_BUSY' }, 'c', TZ).busy).toBe(
      true,
    );
  });

  it('detects declined invitations, cancellations and non-blocking event types', () => {
    expect(declined?.declined).toBe(true);
    const base = {
      id: 'y',
      summary: 's',
      start: { dateTime: '2026-12-01T10:00:00Z' },
      end: { dateTime: '2026-12-01T11:00:00Z' },
    };
    expect(normalizeGoogleEvent({ ...base, status: 'cancelled' }, 'c', TZ)).toMatchObject({
      cancelled: true,
      busy: false,
    });
    expect(normalizeGoogleEvent({ ...base, eventType: 'WORKING_LOCATION' }, 'c', TZ).busy).toBe(
      false,
    );
    expect(normalizeGoogleEvent({ ...base, eventType: 'OUT_OF_OFFICE' }, 'c', TZ).busy).toBe(true);
  });

  it('parses list_events and list_calendars payloads', () => {
    const parsed = parseGoogleEvents(googleListEvents, 'owner@example.com', TZ);
    expect(parsed.events).toHaveLength(3);
    expect(parsed.accessRole).toBe('owner');
    expect(parsed.nextPageToken).toBe('TOKEN_EVENTS_2');
    const cals = parseGoogleCalendars(googleListCalendars);
    expect(cals.calendars.map((c) => c.id)).toContain('owner@example.com');
    expect(cals.nextPageToken).toBe('TOKEN_PAGE_2');
  });

  it('tolerates missing fields', () => {
    const e = normalizeGoogleEvent(
      {
        id: 'z',
        start: { dateTime: '2026-12-01T10:00:00Z' },
        end: { dateTime: '2026-12-01T10:30:00Z' },
      },
      'c',
      TZ,
    );
    expect(e).toMatchObject({ title: '', description: '', updated: null });
    expect(parseGoogleEvents(null, 'c', TZ).events).toEqual([]);
    expect(parseGoogleCalendars(undefined).calendars).toEqual([]);
  });
});

describe('Outlook normalisation', () => {
  it('converts Windows zone wall-clock times to instants', () => {
    const e = normalizeOutlookEvent(outlookBlocks[0]!);
    expect(e).toMatchObject({
      id: 'SYNTHETIC_A',
      title: 'Synthetic project sync',
      start: '2026-12-01T15:00:00.000Z', // 09:00 Central = 15:00Z
      end: '2026-12-01T16:00:00.000Z',
      busy: true, // tentative isn't free
      provider: 'outlook',
    });
  });

  it('treats free and cancelled events as not busy', () => {
    expect(normalizeOutlookEvent(outlookBlocks[1]!).busy).toBe(false);
    expect(normalizeOutlookEvent(outlookBlocks[2]!)).toMatchObject({
      busy: false,
      cancelled: true,
    });
  });

  it('parses one content block per event plus the paging tail', () => {
    const content = [...outlookBlocks, outlookTail].map((x) => ({
      type: 'text',
      text: JSON.stringify(x),
    }));
    const r = parseOutlookContent(content);
    expect(r.events).toHaveLength(3);
    expect(r.nextOffset).toBe(3);
    expect(parseOutlookContent([{ type: 'text', text: 'not json' }]).events).toEqual([]);
  });

  it('falls back to UTC for unknown zones', () => {
    const e = normalizeOutlookEvent({
      ...outlookBlocks[0]!,
      start: { dateTime: '2026-12-01T09:00:00', timeZone: 'Mars Standard Time' },
      end: { dateTime: '2026-12-01T10:00:00', timeZone: 'Mars Standard Time' },
    });
    expect(e.start).toBe('2026-12-01T09:00:00.000Z');
  });
});

describe('ownership marker', () => {
  it('round-trips the marker on the last line of the description', () => {
    const marker = makeMarker('task-1', 'block-1');
    expect(marker).toBe('1-2task:task-1:block-1');
    const d = buildDescription('Some notes', marker);
    expect(d.endsWith(marker)).toBe(true);
    expect(parseMarker(d)).toEqual({ taskId: 'task-1', blockId: 'block-1' });
  });

  it('reads markers through HTML line breaks and ignores markers that are not on the last line', () => {
    expect(parseMarker('notes<br>1-2task:t:b')).toEqual({ taskId: 't', blockId: 'b' });
    expect(parseMarker('1-2task:t:b\nmore text')).toBeNull();
    expect(parseMarker('')).toBeNull();
    expect(parseMarker(undefined)).toBeNull();
  });

  it('truncates long notes and drops markdown', () => {
    const d = buildDescription('**bold** ' + 'x'.repeat(2000), makeMarker('t', 'b'));
    expect(d.length).toBeLessThan(700);
    expect(d.startsWith('bold')).toBe(true);
  });

  it('strips the done prefix', () => {
    expect(stripDone(`${DONE_PREFIX}Write report`)).toBe('Write report');
    expect(stripDone('Write report')).toBe('Write report');
  });
});

describe('Outlook all-day events (review regression)', () => {
  it("uses the owner's time zone for all-day dates", () => {
    const e = normalizeOutlookEvent(
      {
        ...outlookBlocks[0]!,
        isAllDay: true,
        showAs: 'oof',
        start: { dateTime: '2026-12-01T00:00:00.0000000', timeZone: 'UTC' },
        end: { dateTime: '2026-12-02T00:00:00.0000000', timeZone: 'UTC' },
      },
      'America/New_York',
    );
    expect(e).toMatchObject({
      allDay: true,
      busy: true,
      start: '2026-12-01T05:00:00.000Z',
      end: '2026-12-02T05:00:00.000Z',
    });
  });
});
