/**
 * Synthetic Google Calendar connector responses. The SHAPE mirrors real `list_calendars` /
 * `list_events` responses observed on 2026-11-28; every VALUE here is invented.
 */
export const googleListCalendars = {
  calendars: [
    { id: 'owner@example.com', summary: 'owner@example.com', timeZone: 'America/New_York' },
    { id: 'family000@group.calendar.google.com', summary: 'Family', timeZone: 'UTC' },
    {
      id: 'abc123@import.calendar.google.com',
      summary: 'Imported feed',
      timeZone: 'UTC',
      description: 'Feed',
    },
    {
      id: 'en.usa#holiday@group.v.calendar.google.com',
      summary: 'Holidays',
      timeZone: 'America/New_York',
      description: 'Holidays',
    },
  ],
  nextPageToken: 'TOKEN_PAGE_2',
};

export const googleListEvents = {
  accessRole: 'owner',
  defaultReminders: [{ method: 'popup', minutes: 30 }],
  events: [
    {
      availability: 'AVAILABILITY_FREE',
      conferenceData: {},
      created: '2026-11-01T10:00:00Z',
      creator: { email: 'owner@example.com', self: true },
      description: 'Synthetic all-day event.',
      end: { date: '2026-12-01' },
      eventType: 'DEFAULT',
      htmlLink: 'https://www.google.com/calendar/event?eid=SYNTHETIC1',
      id: 'allday0001_20261130',
      organizer: { email: 'owner@example.com', self: true },
      originalStartTime: { date: '2026-11-30' },
      recurringEventId: 'allday0001',
      start: { date: '2026-11-30' },
      status: 'confirmed',
      summary: 'Synthetic birthday',
      transparency: 'transparent',
      updated: '2026-11-01T10:00:00Z',
      useDefaultReminders: false,
    },
    {
      conferenceData: {},
      created: '2026-08-01T12:00:00Z',
      creator: { email: 'owner@example.com', self: true },
      description: 'Synthetic lecture.',
      end: { dateTime: '2026-11-30T14:30:00-05:00', timeZone: 'America/New_York' },
      eventType: 'DEFAULT',
      htmlLink: 'https://www.google.com/calendar/event?eid=SYNTHETIC2',
      id: 'timed0002',
      location: 'Room 1',
      organizer: { email: 'owner@example.com', self: true },
      start: { dateTime: '2026-11-30T13:00:00-05:00', timeZone: 'America/New_York' },
      status: 'confirmed',
      summary: 'Synthetic lecture',
      updated: '2026-08-01T12:00:05Z',
      useDefaultReminders: true,
    },
    {
      conferenceData: {},
      created: '2026-09-01T12:00:00Z',
      creator: { email: 'other@example.com' },
      end: { dateTime: '2026-11-30T17:30:00-05:00', timeZone: 'America/New_York' },
      eventType: 'DEFAULT',
      id: 'declined0003',
      organizer: { email: 'other@example.com' },
      attendees: [
        { email: 'other@example.com', organizer: true, responseStatus: 'accepted' },
        { email: 'owner@example.com', self: true, responseStatus: 'declined' },
      ],
      start: { dateTime: '2026-11-30T16:00:00-05:00', timeZone: 'America/New_York' },
      status: 'confirmed',
      summary: 'Synthetic declined meeting',
      updated: '2026-09-01T12:00:00Z',
    },
  ],
  nextPageToken: 'TOKEN_EVENTS_2',
  summary: 'owner@example.com',
  timeZone: 'America/New_York',
  updated: '2026-11-28T12:00:00Z',
};

/** `create_event` / `update_event` return the full event; times may come back in UTC (`Z`). */
export const googleCreateResponse = {
  availability: 'AVAILABILITY_FREE',
  colorId: '9',
  conferenceData: {},
  created: '2026-11-28T21:00:00Z',
  creator: { email: 'owner@example.com', self: true },
  description: 'Notes\n\n1-2task:task-1:block-1',
  end: { dateTime: '2026-12-02T15:15:00Z', timeZone: 'America/New_York' },
  eventType: 'DEFAULT',
  htmlLink: 'https://calendar.google.com/calendar/event?eid=SYNTHETIC3',
  id: 'created0004',
  organizer: { email: 'owner@example.com', self: true },
  start: { dateTime: '2026-12-02T15:00:00Z', timeZone: 'America/New_York' },
  status: 'confirmed',
  summary: 'Write report',
  updated: '2026-11-28T21:00:00Z',
  useDefaultReminders: false,
  visibility: 'default',
};

/** `delete_event` returns the id with status cancelled. */
export const googleDeleteResponse = { id: 'created0004', status: 'cancelled' };

/** `list_events` with no matches omits the `events` key entirely. */
export const googleEmptyList = {
  accessRole: 'owner',
  defaultReminders: [{ method: 'popup', minutes: 30 }],
  summary: 'owner@example.com',
  timeZone: 'America/New_York',
  updated: '2026-11-28T21:00:00Z',
};
