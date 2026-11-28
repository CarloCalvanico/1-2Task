// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { BoardView } from './BoardView';
import { createAppStore, type AppStore } from '../store/appStore';
import { MemoryStorage } from '../../platform/storage/memory';
import { NoneAi } from '../../platform/ai/ai';
import { StoreContext } from '../hooks';
import * as A from '../../domain/actions';
import type { Task, Workspace } from '../../domain/models';

const ctx = { now: '2026-11-30T13:00:00.000Z' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T13:00:00.000Z')); // Monday 08:00 New York
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup() {
  const store: AppStore = createAppStore({
    storage: new MemoryStorage(),
    calendar: null,
    busy: null,
    ai: new NoneAi(),
    now: () => new Date(),
  });
  await store.getState().init();
  let ws: Workspace = store.getState().ws();
  const p = A.addProject(ws, { name: 'Work' }, ctx);
  ws = p.ws;
  const projectId = p.project.id;
  const s1 = A.addSection(ws, { name: 'Doing', projectId }, ctx);
  ws = s1.ws;
  const s2 = A.addSection(ws, { name: 'Done', projectId }, ctx);
  ws = s2.ws;
  const add = (title: string, sectionId: string | null, extra: Partial<Task> = {}) => {
    const r = A.addTask(ws, { title, projectId, sectionId, ...extra }, ctx);
    ws = r.ws;
    return r.task.id;
  };
  const loose = add('Loose end', null);
  const report = add('Write report', s1.section.id, {
    priority: 1,
    due: { date: '2026-11-30' },
    labels: ['deep'],
  });
  const launch = add('Plan launch', s1.section.id);
  const agenda = add('Draft agenda', s1.section.id, { parentId: launch });
  add('Book room', s1.section.id, { parentId: launch });
  ws = A.completeTask(ws, agenda, ctx);
  const ship = add('Ship it', s2.section.id);
  store.getState().amend(() => ws);
  render(
    <StoreContext.Provider value={store}>
      <BoardView projectId={projectId} />
    </StoreContext.Provider>,
  );
  const tasks = () => store.getState().ws().tasks;
  return {
    store,
    projectId,
    doing: s1.section.id,
    done: s2.section.id,
    loose,
    report,
    launch,
    ship,
    tasks,
  };
}

const column = (name: string) => screen.getByRole('region', { name });
const cardTitles = (name: string) =>
  [...column(name).querySelectorAll('[data-card-id] .board-card-title')].map(
    (el) => el.textContent,
  );
const status = () => screen.getByRole('status').textContent ?? '';

/** Fake geometry: columns 280px wide every 300px; cards 50px tall every 60px from y=100. */
function mockLayout() {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.colIndex !== undefined)
      return rect(Number(this.dataset.colIndex) * 300, 0, 280, 600);
    if (this.dataset.cardId !== undefined) {
      const col = Number(this.closest<HTMLElement>('[data-col-index]')?.dataset.colIndex ?? 0);
      const i = [...(this.parentElement?.children ?? [])].indexOf(this);
      return rect(col * 300 + 10, 100 + i * 60, 260, 50);
    }
    if (this.classList.contains('board')) return rect(0, 0, 1200, 700);
    return rect(0, 0, 0, 0);
  });
}

const card = (title: string) =>
  screen.getByText(title, { selector: '.board-card-title' }).closest('li')!;
const pointer = (x: number, y: number) => ({
  pointerId: 1,
  pointerType: 'mouse',
  button: 0,
  clientX: x,
  clientY: y,
});

describe('BoardView', () => {
  it('shows "No section" then each section as a column, with top-level open tasks as cards', async () => {
    await setup();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'No section',
      'Doing',
      'Done',
    ]);
    expect(cardTitles('No section')).toEqual(['Loose end']);
    expect(cardTitles('Doing')).toEqual(['Write report', 'Plan launch']);
    expect(cardTitles('Done')).toEqual(['Ship it']);
    // Subtasks are not cards; the parent shows their progress.
    expect(screen.queryByText('Draft agenda')).toBeNull();
    expect(within(card('Plan launch')).getByText('1/2')).toBeTruthy();
    expect(within(column('Doing')).getByText('2', { selector: '.board-count' })).toBeTruthy();
    // Due chip, labels and priority colour.
    const report = card('Write report');
    expect(within(report).getByText('Today')).toBeTruthy();
    expect(within(report).getByText('@deep')).toBeTruthy();
    expect(
      within(report).getByRole('checkbox', { name: 'Complete Write report' }).className,
    ).toContain('p1');
  });

  it('moves a card with the "Move to section" select and with Alt+Arrow keys, announcing each move', async () => {
    const t = await setup();
    const select = within(card('Write report')).getByRole('combobox', {
      name: 'Move Write report to section',
    });
    fireEvent.change(select, { target: { value: `s:${t.done}` } });
    expect(t.tasks()[t.report]?.sectionId).toBe(t.done);
    expect(cardTitles('Done')).toEqual(['Ship it', 'Write report']);
    expect(status()).toContain('Moved "Write report" to Done.');
    // Focus follows the card into its new column.
    expect(document.activeElement).toBe(
      within(column('Done')).getByRole('combobox', { name: 'Move Write report to section' }),
    );

    const title = () => within(card('Write report')).getByRole('button', { name: 'Write report' });
    fireEvent.keyDown(title(), { key: 'ArrowLeft', altKey: true });
    expect(t.tasks()[t.report]?.sectionId).toBe(t.doing);
    expect(document.activeElement).toBe(title());
    fireEvent.keyDown(title(), { key: 'ArrowLeft', altKey: true });
    expect(t.tasks()[t.report]?.sectionId).toBeNull();
    expect(cardTitles('No section')).toEqual(['Loose end', 'Write report']);
    fireEvent.keyDown(title(), { key: 'ArrowLeft', altKey: true });
    expect(t.tasks()[t.report]?.sectionId).toBeNull();
    expect(status()).toContain('already in the first column');
    // Plain arrows do nothing.
    fireEvent.keyDown(title(), { key: 'ArrowRight' });
    expect(t.tasks()[t.report]?.sectionId).toBeNull();
  });

  it('drags a card to another column at the pointer position, with a drop indicator', async () => {
    const t = await setup();
    mockLayout();
    fireEvent.pointerDown(card('Write report'), pointer(310, 120));
    fireEvent.pointerMove(card('Write report'), pointer(320, 128));
    expect(document.querySelector('.board.is-dragging')).not.toBeNull();
    expect(document.querySelector('.board-ghost')?.textContent).toBe('Write report');
    // Over "Done", above the midpoint of "Ship it" (y=125).
    fireEvent.pointerMove(card('Write report'), pointer(610, 110));
    expect(column('Done').className).toContain('drop');
    expect(card('Ship it').className).toContain('drop-before');
    fireEvent.pointerUp(card('Write report'), pointer(610, 110));
    expect(t.tasks()[t.report]?.sectionId).toBe(t.done);
    expect(cardTitles('Done')).toEqual(['Write report', 'Ship it']);
    expect(document.querySelector('.board.is-dragging')).toBeNull();
    expect(document.querySelector('.drop')).toBeNull();
    // The click that ends a mouse drag does not open the details.
    fireEvent.click(card('Write report'));
    expect(t.store.getState().detailId).toBeNull();
  });

  it('reorders within a column, ignores drops in place, and cancels with Escape', async () => {
    const t = await setup();
    mockLayout();
    // "Plan launch" (2nd in Doing) dropped above "Write report".
    fireEvent.pointerDown(card('Plan launch'), pointer(310, 180));
    fireEvent.pointerMove(card('Plan launch'), pointer(312, 105));
    fireEvent.pointerUp(card('Plan launch'), pointer(312, 105));
    expect(cardTitles('Doing')).toEqual(['Plan launch', 'Write report']);

    const undoSteps = t.store.getState().history.past.length;
    fireEvent.pointerDown(card('Plan launch'), pointer(310, 120));
    fireEvent.pointerMove(card('Plan launch'), pointer(310, 130));
    fireEvent.pointerUp(card('Plan launch'), pointer(310, 130));
    expect(t.store.getState().history.past.length).toBe(undoSteps);

    fireEvent.pointerDown(card('Plan launch'), pointer(310, 120));
    fireEvent.pointerMove(card('Plan launch'), pointer(610, 200));
    expect(column('Done').className).toContain('drop');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('.board.is-dragging')).toBeNull();
    fireEvent.pointerUp(card('Plan launch'), pointer(610, 200));
    expect(t.tasks()[t.launch]?.sectionId).toBe(t.doing);
    expect(status()).toContain('Move cancelled.');
  });

  it('deletes a section only after an in-page confirmation that says its tasks go too', async () => {
    const t = await setup();
    const menu = screen.getByRole('button', { name: 'Section actions for Doing' });
    fireEvent.click(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(within(column('Doing')).getByRole('button', { name: 'Delete section' }));
    // 4 tasks: two cards plus the two subtasks (one completed).
    expect(within(column('Doing')).getByText(/This also deletes the 4 tasks in it/)).toBeTruthy();
    const cancel = within(column('Doing')).getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(t.store.getState().ws().sections[t.doing]).toBeDefined();
    expect(within(column('Doing')).queryByText(/This also deletes/)).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Section actions for Doing' }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Section actions for Doing' }));
    fireEvent.click(within(column('Doing')).getByRole('button', { name: 'Delete section' }));
    fireEvent.click(
      within(column('Doing')).getByRole('button', { name: 'Delete section and 4 tasks' }),
    );
    expect(t.store.getState().ws().sections[t.doing]).toBeUndefined();
    expect(t.tasks()[t.report]).toBeUndefined();
    expect(t.tasks()[t.launch]).toBeUndefined();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'No section',
      'Done',
    ]);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Add task to No section' }),
    );

    t.store.getState().undo();
    expect(await screen.findByRole('heading', { level: 2, name: 'Doing' })).toBeTruthy();
  });

  it('renames a section inline (Escape cancels) and adds a new section', async () => {
    const t = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Section actions for Doing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    let input = screen.getByLabelText('Section name') as HTMLInputElement;
    expect(input.value).toBe('Doing');
    fireEvent.change(input, { target: { value: 'Nope' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(t.store.getState().ws().sections[t.doing]?.name).toBe('Doing');

    fireEvent.click(screen.getByRole('button', { name: 'Section actions for Doing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    input = screen.getByLabelText('Section name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '  In progress ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(t.store.getState().ws().sections[t.doing]?.name).toBe('In progress');
    expect(screen.getByRole('heading', { level: 2, name: 'In progress' })).toBeTruthy();

    const add = screen.getByLabelText('New section') as HTMLInputElement;
    fireEvent.change(add, { target: { value: 'Review' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add section' }));
    const review = Object.values(t.store.getState().ws().sections).find((s) => s.name === 'Review');
    expect(review?.projectId).toBe(t.projectId);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'No section',
      'In progress',
      'Done',
      'Review',
    ]);
    expect(add.value).toBe('');
  });

  it('adds a task to a column, completes a card and opens details', async () => {
    const t = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add task to Done' }));
    expect(t.store.getState().quickAdd).toEqual({
      open: true,
      defaults: { projectId: t.projectId, sectionId: t.done },
    });

    fireEvent.click(screen.getByRole('checkbox', { name: 'Complete Ship it' }));
    expect(t.tasks()[t.ship]?.completed).toBe(true);
    expect(within(column('Done')).getByText('No tasks')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Write report' }));
    expect(t.store.getState().detailId).toBe(t.report);
  });
});
