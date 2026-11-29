// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App, hashToView, viewToHash } from './App';
import { createAppStore, type AppStore } from './store/appStore';
import { MemoryStorage } from '../platform/storage/memory';
import { NoneAi } from '../platform/ai/ai';
import * as A from '../domain/actions';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T13:00:00.000Z')); // Monday 08:00 New York
  window.matchMedia ??= ((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = '';
});

async function setup(): Promise<AppStore> {
  const store = createAppStore({
    storage: new MemoryStorage(),
    calendar: null,
    busy: null,
    ai: new NoneAi(),
    now: () => new Date(),
  });
  await store.getState().init();
  render(<App store={store} />);
  return store;
}

const key = (k: string, opts: Partial<KeyboardEventInit> = {}) =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...opts }));
  });

describe('App shell', () => {
  it('opens Quick Add with Q, highlights tokens and adds a parsed task', async () => {
    const store = await setup();
    key('q');
    const input = screen.getByLabelText(/New task/) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Call the bank today p1 30m' } });
    expect(screen.getByText('P1')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    const task = Object.values(store.getState().ws().tasks)[0]!;
    expect(task).toMatchObject({
      title: 'Call the bank',
      priority: 1,
      durationMin: 30,
      due: { date: '2026-11-30' },
    });
    expect(screen.getAllByText('Call the bank').length).toBeGreaterThan(0);
  });

  it('navigates with G shortcuts and the sidebar, and keeps the hash in sync', async () => {
    const store = await setup();
    key('g');
    key('i');
    expect(store.getState().view).toEqual({ kind: 'inbox' });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Inbox');
    key('g');
    key('u');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Upcoming');
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByText('Filters & labels'),
    );
    expect(store.getState().view).toEqual({ kind: 'browse' });
  });

  it('moves focus with J/K, completes with E and undoes with Ctrl+Z', async () => {
    const store = await setup();
    act(() => {
      store
        .getState()
        .dispatch(
          'a',
          (w, ctx) => A.addTask(w, { title: 'First', due: { date: '2026-11-30' } }, ctx).ws,
        );
      store
        .getState()
        .dispatch(
          'b',
          (w, ctx) => A.addTask(w, { title: 'Second', due: { date: '2026-11-30' } }, ctx).ws,
        );
    });
    key('j');
    const first = store.getState().focusId!;
    expect(store.getState().ws().tasks[first]?.title).toBe('First');
    key('j');
    expect(store.getState().ws().tasks[store.getState().focusId!]?.title).toBe('Second');
    key('k');
    key('e');
    expect(store.getState().ws().tasks[first]?.completed).toBe(true);
    key('z', { ctrlKey: true });
    expect(store.getState().ws().tasks[first]?.completed).toBe(false);
    key('2');
    expect(store.getState().ws().tasks[first]?.priority).toBe(2);
    key('x');
    expect(store.getState().selection).toEqual([first]);
  });

  it('indents and outdents with Ctrl+] and Ctrl+[', async () => {
    const store = await setup();
    act(() => {
      store.getState().dispatch('a', (w, ctx) => A.addTask(w, { title: 'Parent' }, ctx).ws);
      store.getState().dispatch('b', (w, ctx) => A.addTask(w, { title: 'Child' }, ctx).ws);
      store.getState().setView({ kind: 'inbox' });
    });
    const child = Object.values(store.getState().ws().tasks).find((t) => t.title === 'Child')!;
    act(() => store.getState().setFocus(child.id));
    key(']', { ctrlKey: true });
    expect(store.getState().ws().tasks[child.id]?.parentId).not.toBeNull();
    key('[', { ctrlKey: true });
    expect(store.getState().ws().tasks[child.id]?.parentId).toBeNull();
  });

  it('opens the command palette and the shortcut sheet', async () => {
    const store = await setup();
    key('k', { ctrlKey: true });
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'upcoming' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(store.getState().view).toEqual({ kind: 'upcoming' });
    key('?');
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy();
    key('Escape');
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
  });

  it('opens task details, edits the date with natural language and deletes with an in-page confirmation', async () => {
    const store = await setup();
    act(() => {
      store
        .getState()
        .dispatch(
          'a',
          (w, ctx) => A.addTask(w, { title: 'Write report', due: { date: '2026-11-30' } }, ctx).ws,
        );
    });
    fireEvent.click(screen.getAllByText('Write report')[0]!);
    const due = screen.getByLabelText('Date') as HTMLInputElement;
    fireEvent.change(due, { target: { value: 'tomorrow 5pm' } });
    fireEvent.blur(due);
    const id = Object.keys(store.getState().ws().tasks)[0]!;
    expect(store.getState().ws().tasks[id]?.due).toEqual({ date: '2026-12-01', time: '17:00' });
    fireEvent.change(due, { target: { value: 'gibberish words' } });
    fireEvent.blur(due);
    expect(screen.getByText(/Try “tomorrow 5pm”/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Delete task/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(store.getState().ws().tasks[id]).toBeUndefined();
  });

  it('shows the toast with Undo after a change', async () => {
    const store = await setup();
    act(() => {
      store.getState().dispatch('Added "x"', (w, ctx) => A.addTask(w, { title: 'x' }, ctx).ws);
    });
    const toastUndo = screen
      .getAllByRole('button', { name: 'Undo' })
      .find((b) => b.closest('.toast'))!;
    fireEvent.click(toastUndo);
    expect(Object.keys(store.getState().ws().tasks)).toHaveLength(0);
  });
});

describe('hash routes', () => {
  it('round-trips views and avoids reserved names', () => {
    expect(viewToHash({ kind: 'options' })).toBe('options');
    expect(hashToView('#project-abc')).toEqual({ kind: 'project', id: 'abc' });
    expect(hashToView('#filter-f1')).toEqual({ kind: 'filter', id: 'f1' });
    expect(hashToView('#label-l1', (id) => (id === 'l1' ? 'home' : undefined))).toEqual({
      kind: 'label',
      name: 'home',
    });
    expect(viewToHash({ kind: 'label', name: 'home' }, () => 'l1')).toBe('label-l1');
    expect(hashToView('#settings')).toBeNull();
    expect(hashToView('')).toBeNull();
  });
});

describe('Task detail review regressions', () => {
  it('saves a typed date once (Enter then blur) and shows the undone date after undo', async () => {
    const store = await setup();
    act(() =>
      store.getState().dispatch('Added', (ws, ctx) => A.addTask(ws, { title: 'Pay rent' }, ctx).ws),
    );
    const id = Object.keys(store.getState().ws().tasks)[0]!;
    act(() => store.getState().openDetail(id));
    const due = screen.getByLabelText('Date') as HTMLInputElement;
    const depth = store.getState().history.past.length;
    fireEvent.change(due, { target: { value: 'tomorrow' } });
    fireEvent.keyDown(due, { key: 'Enter' });
    fireEvent.blur(due);
    expect(store.getState().history.past.length).toBe(depth + 1);
    expect(store.getState().ws().tasks[id]!.due?.date).toBe('2026-12-01');
    act(() => store.getState().undo());
    expect(store.getState().ws().tasks[id]!.due).toBeNull();
    expect(due.value).toBe('');
    fireEvent.blur(due);
    expect(store.getState().ws().tasks[id]!.due).toBeNull();
  });

  it('focuses the panel, not the title field, when details open', async () => {
    const store = await setup();
    act(() =>
      store.getState().dispatch('Added', (ws, ctx) => A.addTask(ws, { title: 'Read' }, ctx).ws),
    );
    act(() => store.getState().openDetail(Object.keys(store.getState().ws().tasks)[0]!));
    expect(document.activeElement).toBe(
      screen.getByRole('complementary', { name: 'Task details' }),
    );
  });
});

describe('Off calendar chip', () => {
  it('puts a task back on the calendar in one tap', async () => {
    const store = await setup();
    act(() =>
      store
        .getState()
        .dispatch(
          'Added',
          (ws, ctx) =>
            A.addTask(
              ws,
              { title: 'Off cal', due: { date: '2026-11-30' }, autoSchedule: false },
              ctx,
            ).ws,
        ),
    );
    const id = Object.keys(store.getState().ws().tasks)[0]!;
    fireEvent.click(screen.getByRole('button', { name: /Off calendar: put "Off cal" back/ }));
    expect(store.getState().ws().tasks[id]!.autoSchedule).toBe(true);
    expect(Object.values(store.getState().ws().blocks).some((b) => b.taskId === id)).toBe(true);
  });
});
