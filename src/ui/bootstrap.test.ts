import { describe, expect, it, vi } from 'vitest';
import { LazyTzCalendar } from './bootstrap';
import type { CalendarApi } from '../sync/types';

describe('LazyTzCalendar', () => {
  it('passes every argument through, including the calendar of an imported event', async () => {
    const getEvent = vi.fn(async () => null);
    const made: string[] = [];
    const cal = new LazyTzCalendar(
      (tz) => {
        made.push(tz);
        return { kind: 'google', getEvent } as unknown as CalendarApi;
      },
      () => 'Europe/Rome',
    );
    await cal.getEvent('e1', 'team@example.com');
    expect(getEvent).toHaveBeenCalledWith('e1', 'team@example.com');
    expect(made.at(-1)).toBe('Europe/Rome');
  });
});
