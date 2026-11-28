// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CalendarView } from './CalendarView';
import { createAppStore, type AppStore } from '../store/appStore';
import { MemoryStorage } from '../../platform/storage/memory';
import { NoneAi } from '../../platform/ai/ai';
import { StoreContext } from '../hooks';
import * as A from '../../domain/actions';
import type { ID } from '../../domain/models';

const realMatchMedia = window.matchMedia;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T13:00:00.000Z')); // Monday 08:00 New York
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.matchMedia = realMatchMedia;
});

async function setup(prepare?: (store: AppStore) => void): Promise<AppStore> {
  const store = createAppStore({
    storage: new MemoryStorage(),
    calendar: null,
    busy: null,
    ai: new NoneAi(),
    now: () => new Date(),
  });
  await store.getState().init();
  prepare?.(store);
  render(
    <StoreContext.Provider value={store}>
      <CalendarView />
    </StoreContext.Provider>,
  );
  return store;
}

function addTask(store: AppStore, fields: Parameters<typeof A.addTask>[1]): ID {
  let id = '';
  act(() => {
    store.getState().dispatch(`Added "${fields.title}"`, (w, ctx) => {
      const r = A.addTask(w, fields, ctx);
      id = r.task.id;
      return r.ws;
    });
  });
  return id;
}

const blocksOf = (store: AppStore, taskId: ID) =>
  Object.values(store.getState().ws().blocks).filter((b) => b.taskId === taskId);

const column = (name: string) => screen.getByRole('group', { name });

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Gives the day columns (100px wide, grid top at y=0) and the scroll box real-looking geometry. */
function mockGeometry() {
  document.querySelectorAll<HTMLElement>('.cal-day').forEach((el, i) => {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect(100 * i, 0, 100, 816));
  });
  const scroll = document.querySelector<HTMLElement>('.cal-scroll')!;
  vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue(rect(0, 0, 700, 816));
}

describe('CalendarView', () => {
  it('shows a scheduled block in the Monday column and moves it 15 minutes with ArrowDown', async () => {
    const store = await setup();
    const id = addTask(store, { title: 'Write report', due: { date: '2026-11-30' } });
    const [block] = blocksOf(store, id);
    expect(block).toMatchObject({
      start: '2026-11-30T14:00:00.000Z',
      end: '2026-11-30T14:30:00.000Z',
    });

    const btn = within(column('Monday, Nov 30')).getByRole('button', { name: /Write report/ });
    expect(btn.textContent).toContain('9 AM–9:30 AM');
    expect(screen.queryByText(/Nothing scheduled/)).toBeNull();

    btn.focus();
    fireEvent.keyDown(btn, { key: 'ArrowDown' });
    const moved = store.getState().ws().blocks[block!.id]!;
    expect(moved).toMatchObject({
      start: '2026-11-30T14:15:00.000Z',
      end: '2026-11-30T14:45:00.000Z',
      locked: true,
    });
    const after = within(column('Monday, Nov 30')).getByRole('button', {
      name: /Write report.*locked/,
    });
    expect(after.textContent).toContain('9:15 AM–9:45 AM');
    expect(document.activeElement).toBe(after);
    expect(screen.getByRole('status').textContent).toBe(
      'Moved "Write report" to Mon Nov 30, 9:15 AM–9:45 AM.',
    );
  });

  it('moves a block to the next day with ArrowRight in week mode and keeps focus on it', async () => {
    const store = await setup();
    const id = addTask(store, { title: 'Write report', due: { date: '2026-11-30' } });
    const btn = within(column('Monday, Nov 30')).getByRole('button', { name: /Write report/ });
    btn.focus();
    fireEvent.keyDown(btn, { key: 'ArrowRight' });
    expect(blocksOf(store, id)[0]).toMatchObject({
      start: '2026-12-01T14:00:00.000Z',
      locked: true,
    });
    const moved = within(column('Tuesday, Dec 1')).getByRole('button', { name: /Write report/ });
    expect(document.activeElement).toBe(moved);
  });

  it('opens the task when a block is clicked', async () => {
    const store = await setup();
    const id = addTask(store, { title: 'Write report', due: { date: '2026-11-30' } });
    fireEvent.click(screen.getByRole('button', { name: /Write report/ }));
    expect(store.getState().detailId).toBe(id);
  });

  it('lists unscheduled tasks; "Find a time" turns on auto-scheduling with a duration', async () => {
    const store = await setup();
    const id = addTask(store, { title: 'Read book' });
    const panel = screen.getByRole('complementary', { name: 'Scheduling' });
    expect(within(panel).getByText('Read book')).toBeTruthy();
    expect(blocksOf(store, id)).toHaveLength(0);

    fireEvent.click(within(panel).getByRole('button', { name: 'Find a time for Read book' }));
    expect(store.getState().ws().tasks[id]).toMatchObject({ autoSchedule: true, durationMin: 30 });
    expect(blocksOf(store, id)).toHaveLength(1);
    expect(within(panel).queryByText('Read book')).toBeNull();
    expect(
      within(column('Monday, Nov 30')).getByRole('button', { name: /Read book/ }),
    ).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/^Scheduled "Read book" for Mon Nov 30/);

    fireEvent.click(screen.getByRole('button', { name: /Read book/ }));
    expect(store.getState().detailId).toBe(id);
  });

  it('drags a block down an hour and onto the next day', async () => {
    const store = await setup();
    const id = addTask(store, { title: 'Write report', due: { date: '2026-11-30' } });
    mockGeometry();
    const btn = within(column('Monday, Nov 30')).getByRole('button', { name: /Write report/ });
    // 09:00 is 144px below the top of the grid.
    fireEvent.pointerDown(btn, { pointerId: 1, button: 0, clientX: 50, clientY: 150 });
    fireEvent.pointerMove(btn, { pointerId: 1, clientX: 60, clientY: 175 });
    fireEvent.pointerMove(btn, { pointerId: 1, clientX: 150, clientY: 198 });
    expect(document.querySelector('.cal-ghost')?.textContent).toContain('10 AM–10:30 AM');
    fireEvent.pointerUp(btn, { pointerId: 1, clientX: 150, clientY: 198 });
    expect(blocksOf(store, id)[0]).toMatchObject({
      start: '2026-12-01T15:00:00.000Z',
      end: '2026-12-01T15:30:00.000Z',
      locked: true,
    });
    expect(document.querySelector('.cal-ghost')).toBeNull();
  });

  it('resizes a block from its bottom edge, snapping to 15 minutes', async () => {
    const store = await setup();
    const id = addTask(store, { title: 'Write report', due: { date: '2026-11-30' } });
    mockGeometry();
    const btn = within(column('Monday, Nov 30')).getByRole('button', { name: /Write report/ });
    const handle = btn.querySelector('.resize')!;
    fireEvent.pointerDown(handle, { pointerId: 2, button: 0, clientX: 50, clientY: 167 });
    fireEvent.pointerMove(btn, { pointerId: 2, clientX: 50, clientY: 205 }); // 10:16 -> 10:15
    fireEvent.pointerUp(btn, { pointerId: 2, clientX: 50, clientY: 205 });
    // Same column, so the button stays mounted: the click that follows a drag must not open the task.
    expect(btn.isConnected).toBe(true);
    fireEvent.click(btn);
    expect(store.getState().detailId).toBeNull();
    fireEvent.click(btn);
    expect(store.getState().detailId).toBe(id);
    expect(blocksOf(store, id)[0]).toMatchObject({
      start: '2026-11-30T14:00:00.000Z',
      end: '2026-11-30T15:15:00.000Z',
      locked: true,
    });
    expect(store.getState().ws().tasks[id]!.durationMin).toBe(75);
  });

  it('schedules an unscheduled task dropped on a slot', async () => {
    const store = await setup();
    const id = addTask(store, { title: 'Read book', durationMin: 45, autoSchedule: false });
    mockGeometry();
    const item = screen.getByText('Read book').closest('li')!;
    fireEvent.pointerDown(item, { pointerId: 3, button: 0, clientX: 650, clientY: 900 });
    // Tuesday column, 13:05 -> the 13:00 slot.
    fireEvent.pointerMove(item, { pointerId: 3, clientX: 150, clientY: 340 });
    fireEvent.pointerUp(item, { pointerId: 3, clientX: 150, clientY: 340 });
    expect(blocksOf(store, id)).toEqual([
      expect.objectContaining({
        start: '2026-12-01T18:00:00.000Z',
        end: '2026-12-01T18:45:00.000Z',
        locked: true,
        source: 'manual',
      }),
    ]);
    expect(store.getState().ws().tasks[id]!.autoSchedule).toBe(true);
  });

  it('does not move blocks of completed tasks', async () => {
    const store = await setup();
    const id = addTask(store, { title: 'Write report', due: { date: '2026-11-30' } });
    act(() => store.getState().dispatch('Completed', (w, ctx) => A.completeTask(w, id, ctx)));
    const before = blocksOf(store, id)[0]!;
    const btn = screen.getByRole('button', { name: /Write report.*completed/ });
    expect(btn.querySelector('.resize')).toBeNull();
    fireEvent.keyDown(btn, { key: 'ArrowDown' });
    expect(blocksOf(store, id)[0]).toEqual(before);
    expect(screen.getByRole('status').textContent).toMatch(/completed tasks can’t be moved/);
  });

  it('shows busy time as non-interactive boxes', async () => {
    await setup((store) =>
      store.setState({
        busy: [{ start: '2026-12-01T15:00:00.000Z', end: '2026-12-01T16:00:00.000Z' }],
      }),
    );
    const tue = column('Tuesday, Dec 1');
    expect(within(tue).getByText('Busy')).toBeTruthy();
    expect(within(tue).getByText('10 AM–11 AM')).toBeTruthy();
    expect(within(tue).queryByRole('button')).toBeNull();
  });

  it('navigates weeks, switches to day mode and back to today', async () => {
    const store = await setup();
    expect(screen.getByRole('heading', { level: 2, name: 'Nov 30 – Dec 6, 2026' })).toBeTruthy();
    expect(screen.getByText(/Nothing scheduled this week/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Dec 7 – 13, 2026' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Day' }));
    expect(store.getState().calendarMode).toBe('day');
    expect(screen.getByRole('heading', { level: 2, name: 'Mon, Dec 7, 2026' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }));
    expect(store.getState().calendarDate).toBe('2026-12-08');
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(store.getState().calendarDate).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Mon, Nov 30, 2026' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show Wednesday, Dec 2' }));
    expect(store.getState()).toMatchObject({ calendarMode: 'day', calendarDate: '2026-12-02' });
  });

  it('defaults to day mode on phones', async () => {
    window.matchMedia = ((q: string) => ({
      matches: q === '(max-width: 760px)',
      media: q,
      addEventListener() {},
      removeEventListener() {},
    })) as never;
    const store = await setup();
    expect(store.getState().calendarMode).toBe('day');
    expect(screen.getByRole('heading', { level: 2, name: 'Mon, Nov 30, 2026' })).toBeTruthy();
  });
});
