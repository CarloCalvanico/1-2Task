// @vitest-environment jsdom
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createAppStore, type AppStore } from '../store/appStore';
import { MemoryStorage } from '../../platform/storage/memory';
import { NoneAi } from '../../platform/ai/ai';
import { StoreContext } from '../hooks';
import * as A from '../../domain/actions';
import { parseHHMM, zonedToInstant } from '../../domain/time';
import { StatsView } from './StatsView';

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-11-30T13:00:00.000Z')); // Monday 08:00 New York

afterEach(cleanup);
afterAll(() => {
  vi.useRealTimers();
});

const NY = 'America/New_York';
const at = (date: string, hhmm = '12:00') =>
  zonedToInstant(date, parseHHMM(hhmm), NY).toISOString();

async function setup(seed?: (store: AppStore) => void) {
  const store = createAppStore({
    storage: new MemoryStorage(),
    calendar: null,
    busy: null,
    ai: new NoneAi(),
    now: () => new Date(),
  });
  await store.getState().init();
  seed?.(store);
  render(
    <StoreContext.Provider value={store}>
      <StatsView />
    </StoreContext.Provider>,
  );
  return store;
}

/** Adds a task and completes it now, through the store like the UI does. */
function complete(store: AppStore, title: string) {
  let id = '';
  store.getState().dispatch(`Added "${title}"`, (ws, ctx) => {
    const r = A.addTask(ws, { title }, ctx);
    id = r.task.id;
    return r.ws;
  });
  store.getState().dispatch(`Completed "${title}"`, (ws, ctx) => A.completeTask(ws, id, ctx));
}

/** Adds a completed task whose history holds the given completion instants. */
function completedAt(store: AppStore, title: string, instants: string[]) {
  store.getState().dispatch(
    `Added "${title}"`,
    (ws, ctx) =>
      A.addTask(
        ws,
        {
          title,
          completed: true,
          completedAt: instants.at(-1) ?? null,
          history: instants.map((i) => ({ at: i })),
        },
        ctx,
      ).ws,
  );
}

const tile = (name: string) => screen.getByRole('group', { name });
const settings = (store: AppStore) => store.getState().ws().settings;

describe('StatsView', () => {
  it('explains the empty charts before anything is completed', async () => {
    await setup();
    expect(screen.getByText(/completing tasks fills these charts/i)).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect((screen.getByLabelText('Daily goal') as HTMLInputElement).value).toBe('5');
    expect((screen.getByLabelText('Weekly goal') as HTMLInputElement).value).toBe('25');
  });

  it('shows today and this week against the goals', async () => {
    await setup((store) => {
      for (const t of ['Write report', 'Call Ana', 'Pay rent']) complete(store, t);
    });
    const today = tile('Today');
    expect(within(today).getByText('3')).toBeTruthy();
    expect(within(today).getByText('/ 5')).toBeTruthy();
    expect(within(today).getByText('2 to go')).toBeTruthy();
    expect(within(today).queryByText('Goal met')).toBeNull();
    const week = tile('This week');
    expect(within(week).getByText('3')).toBeTruthy();
    expect(within(week).getByText('/ 25')).toBeTruthy();
    expect(within(tile('Total completed')).getByText('3')).toBeTruthy();
  });

  it('updates the daily goal from its input and marks the goal met', async () => {
    const store = await setup((s) => {
      for (const t of ['Write report', 'Call Ana', 'Pay rent']) complete(s, t);
    });
    const input = screen.getByLabelText('Daily goal');
    fireEvent.change(input, { target: { value: '3' } });
    fireEvent.blur(input);
    expect(settings(store).dailyGoal).toBe(3);
    expect(store.getState().toasts.at(-1)?.message).toBe('Updated your goals');
    expect(within(tile('Today')).getByText('Goal met')).toBeTruthy();
    expect(within(tile('Today')).getByText('/ 3')).toBeTruthy();
  });

  it('updates the weekly goal on Enter', async () => {
    const store = await setup();
    const input = screen.getByLabelText('Weekly goal');
    fireEvent.change(input, { target: { value: '30' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(settings(store).weeklyGoal).toBe(30);
  });

  it('rejects a goal that is not a whole number from 0 to 999 and keeps the old one', async () => {
    const store = await setup();
    const undoSteps = store.getState().history.past.length;
    const input = screen.getByLabelText('Daily goal') as HTMLInputElement;
    for (const bad of ['-2', '2.5', '1000', '']) {
      fireEvent.change(input, { target: { value: bad } });
      fireEvent.blur(input);
      expect(settings(store).dailyGoal).toBe(5);
      expect(input.value).toBe('5');
    }
    expect(store.getState().history.past.length).toBe(undoSteps);
    expect(screen.getByText(/whole number from 0 to 999/i)).toBeTruthy();
  });

  it('does not add an undo step when the goal is unchanged', async () => {
    const store = await setup();
    const undoSteps = store.getState().history.past.length;
    fireEvent.blur(screen.getByLabelText('Daily goal'));
    expect(store.getState().history.past.length).toBe(undoSteps);
  });

  it('shows the restored goal after undo', async () => {
    const store = await setup();
    const input = screen.getByLabelText('Daily goal') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '8' } });
    fireEvent.blur(input);
    expect(input.value).toBe('8');
    act(() => store.getState().undo());
    expect(settings(store).dailyGoal).toBe(5);
    expect(input.value).toBe('5');
  });

  it('turns vacation mode on and off', async () => {
    const store = await setup();
    const toggle = screen.getByRole('switch', { name: /vacation mode/i }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    expect(settings(store).vacationMode).toBe(true);
    expect(toggle.checked).toBe(true);
    expect(screen.getByText(/vacation mode is on/i)).toBeTruthy();
    expect(store.getState().toasts.at(-1)?.message).toBe('Updated your goals');
    fireEvent.click(toggle);
    expect(settings(store).vacationMode).toBe(false);
    expect(screen.queryByText(/vacation mode is on/i)).toBeNull();
  });

  it('toggles days off, kept in weekday order', async () => {
    const store = await setup();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Saturday' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sunday' }));
    expect(settings(store).daysOff).toEqual([0, 6]);
    expect((screen.getByRole('checkbox', { name: 'Sunday' }) as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Saturday' }));
    expect(settings(store).daysOff).toEqual([0]);
  });

  it('draws both charts with a summary, a data table and the streaks', async () => {
    await setup((store) => {
      const five = (date: string) => Array.from({ length: 5 }, () => at(date));
      completedAt(store, 'Weekend sprint', [
        ...five('2026-11-27'),
        ...five('2026-11-28'),
        ...five('2026-11-29'),
      ]);
      complete(store, 'Write report');
    });
    const days = screen.getByRole('img', { name: /last 7 days/i });
    expect(days.getAttribute('aria-label')).toMatch(/16 completed/);
    expect(days.getAttribute('aria-label')).toMatch(/goal of 5 met on 3 days/);
    const table = screen.getByRole('table', { name: /completed per day/i });
    const fri = within(table).getByRole('row', { name: /Fri Nov 27/ });
    expect(within(fri).getByText('5')).toBeTruthy();
    expect(within(fri).getByText('Yes')).toBeTruthy();
    expect(screen.getByRole('img', { name: /last 4 weeks/i })).toBeTruthy();
    expect(screen.getByRole('table', { name: /completed per week/i })).toBeTruthy();
    const streak = tile('Daily streak');
    expect(within(streak).getByText('3')).toBeTruthy();
    expect(within(streak).getByText('Longest 3 days')).toBeTruthy();
    expect(within(tile('Weekly streak')).getByText('0')).toBeTruthy();
  });

  it('keeps every chart label inside the drawing', async () => {
    await setup((store) => complete(store, 'Write report'));
    for (const svg of screen.getAllByRole('img')) {
      const [, , w, h] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number);
      for (const text of svg.querySelectorAll('text')) {
        const x = Number(text.getAttribute('x'));
        const y = Number(text.getAttribute('y'));
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(w!);
        expect(y).toBeGreaterThanOrEqual(9); // room for the 11px glyphs above the baseline
        expect(y).toBeLessThanOrEqual(h!);
      }
    }
  });

  it('lists recently completed tasks with their completion time', async () => {
    await setup((store) => {
      completedAt(store, 'File taxes', [at('2026-11-27', '15:30')]);
      complete(store, 'Write report');
    });
    const list = screen.getByRole('list', { name: /recently completed/i });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining('Write report'),
      expect.stringContaining('File taxes'),
    ]);
    expect(within(items[0]!).getByText('Today · 8 AM')).toBeTruthy();
    expect(within(items[1]!).getByText('Nov 27 · 3:30 PM')).toBeTruthy();
  });
});
