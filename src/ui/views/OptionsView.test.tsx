// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { OptionsView } from './OptionsView';
import { createAppStore, type AppStore, type Services } from '../store/appStore';
import { MemoryStorage } from '../../platform/storage/memory';
import { NoneAi } from '../../platform/ai/ai';
import { StoreContext } from '../hooks';
import * as A from '../../domain/actions';
import { defaultWorkspace } from '../../domain/factory';
import { exportJSON } from '../../domain/importExport';

const NOW = '2026-11-30T13:00:00.000Z';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW)); // Monday 08:00 New York
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup(extra: Partial<Services> = {}): Promise<AppStore> {
  const store = createAppStore({
    storage: new MemoryStorage(),
    calendar: null,
    busy: null,
    ai: new NoneAi(),
    now: () => new Date(),
    ...extra,
  });
  await store.getState().init();
  render(
    <StoreContext.Provider value={store}>
      <OptionsView />
    </StoreContext.Provider>,
  );
  return store;
}

const settings = (store: AppStore) => store.getState().ws().settings;

function setNumber(label: string, value: string) {
  const input = screen.getByLabelText(label);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

function chooseFile(label: string, file: File) {
  fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
}

describe('OptionsView', () => {
  it('renders every section', async () => {
    await setup();
    for (const name of [
      'Calendar',
      'Scheduling',
      'Extras',
      'Appearance & reminders',
      'Import & export',
      'Sync log',
      "Couldn't fit",
      'Keyboard & about',
    ])
      expect(screen.getByRole('region', { name })).toBeTruthy();
    expect(screen.getByText(/1-2Task \d+\.\d+\.\d+ · web app/)).toBeTruthy();
  });

  it('saves the default duration and buffer as undoable changes', async () => {
    const store = await setup();
    setNumber('Default duration', '45');
    setNumber('Buffer between blocks', '15');
    expect(settings(store).scheduler.defaultDurationMin).toBe(45);
    expect(settings(store).scheduler.bufferMin).toBe(15);
    expect(store.getState().history.past.at(-1)?.label).toBe('Set the buffer to 15 min');
    act(() => store.getState().undo());
    expect(settings(store).scheduler.bufferMin).toBe(10);
    expect((screen.getByLabelText('Buffer between blocks') as HTMLInputElement).value).toBe('10');
  });

  it('shows inline errors instead of saving bad values', async () => {
    const store = await setup();
    setNumber('Default duration', '2');
    expect(screen.getByText('Use a value from 5 to 1440.')).toBeTruthy();
    expect(settings(store).scheduler.defaultDurationMin).toBe(30);

    setNumber('Shortest chunk', '200');
    expect(
      screen.getByText("The shortest chunk can't be longer than the longest (120 min)."),
    ).toBeTruthy();
    expect(settings(store).scheduler.chunkMinMin).toBe(30);

    const to = screen.getByLabelText('Work hours: to');
    fireEvent.change(to, { target: { value: '08:00' } });
    fireEvent.blur(to);
    expect(screen.getByText('End must be after start.')).toBeTruthy();
    expect(settings(store).scheduler.timeMaps[0]!.windows[0]!.end).toBe('18:00');
    fireEvent.change(to, { target: { value: '17:00' } });
    fireEvent.blur(to);
    expect(settings(store).scheduler.timeMaps[0]!.windows[0]!.end).toBe('17:00');
    expect(screen.queryByText('End must be after start.')).toBeNull();
  });

  it('saves the daily cap in hours and edits work days', async () => {
    const store = await setup();
    setNumber('Daily cap', '2.5');
    expect(settings(store).scheduler.maxTaskMinutesPerDay).toBe(150);
    const workDays = screen.getByRole('group', { name: 'Work hours' });
    fireEvent.click(within(workDays).getByLabelText('Saturday'));
    expect(settings(store).scheduler.timeMaps[0]!.windows[0]!.days).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('toggles preview-first and other extras', async () => {
    const store = await setup();
    const box = screen.getByLabelText('Preview changes before they reach the calendar');
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box);
    expect(settings(store).scheduler.previewFirst).toBe(true);
    fireEvent.click(screen.getByLabelText('Free→busy defence'));
    setNumber('Switch to busy within', '8');
    expect(settings(store).scheduler).toMatchObject({
      freeBusyDefence: true,
      freeBusyFlipWorkHours: 8,
    });
  });

  it('adds, edits and deletes a flexible habit', async () => {
    const store = await setup();
    fireEvent.click(screen.getByLabelText('Flexible habits'));
    expect(settings(store).scheduler.habitsEnabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add habit' }));
    const form = screen.getByRole('form', { name: 'New habit' });
    fireEvent.click(within(form).getByRole('button', { name: 'Add habit' }));
    expect(within(form).getByText('Give the habit a name.')).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Run' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add habit' }));
    const habits = Object.values(store.getState().ws().habits);
    expect(habits).toHaveLength(1);
    expect(habits[0]).toMatchObject({ title: 'Run', days: [1, 2, 3, 4, 5], durationMin: 30 });

    fireEvent.click(screen.getByRole('button', { name: 'Edit the habit Run' }));
    const edit = screen.getByRole('form', { name: 'Edit habit Run' });
    fireEvent.change(within(edit).getByLabelText('Duration (min)'), { target: { value: '45' } });
    fireEvent.click(within(edit).getByRole('button', { name: 'Save habit' }));
    expect(Object.values(store.getState().ws().habits)[0]!.durationMin).toBe(45);

    fireEvent.click(screen.getByRole('button', { name: 'Delete the habit Run' }));
    expect(Object.keys(store.getState().ws().habits)).toHaveLength(0);
  });

  it('adds and deletes a custom time map; Work and Personal have no delete button', async () => {
    const store = await setup();
    fireEvent.click(screen.getByLabelText('Custom time maps'));
    fireEvent.change(screen.getByLabelText('New time map'), { target: { value: 'Deep work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add time map' }));
    expect(settings(store).scheduler.timeMaps.map((m) => m.name)).toEqual([
      'Work',
      'Personal',
      'Deep work',
    ]);
    expect(
      screen.queryByRole('button', { name: /Delete the time map (Work|Personal)/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete the time map Deep work' }));
    expect(settings(store).scheduler.timeMaps).toHaveLength(2);
  });

  it('switches theme and sync options', async () => {
    const store = await setup();
    fireEvent.click(screen.getByLabelText('Dark'));
    expect(settings(store).theme).toBe('dark');
    fireEvent.change(screen.getByLabelText('Block colour in Google Calendar'), {
      target: { value: '11' },
    });
    expect(settings(store).sync.colorId).toBe('11');
    fireEvent.click(screen.getByLabelText('Count Outlook busy time'));
    expect(settings(store).sync.outlookEnabled).toBe(false);
    setNumber('Check for changes every', '61');
    expect(screen.getByText('Use a value from 1 to 60.')).toBeTruthy();
    setNumber('Check for changes every', '5');
    expect(settings(store).sync.pollMinutes).toBe(5);
  });

  it('explains how to enable Google sign-in when the web build has no client id', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Connect Google Calendar' }));
    expect(
      await screen.findByText(
        'To sync with Google Calendar here, the site owner needs to add a Google OAuth client (see docs/GOOGLE_SETUP.md).',
      ),
    ).toBeTruthy();
    expect((screen.getByRole('button', { name: /Sync now/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('explains connector sync in artifact mode', async () => {
    await setup({ mode: 'artifact' });
    expect(screen.getByText(/only runs while this page is open/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect Google Calendar' })).toBeNull();
  });

  it('shows the backup JSON with a Copy button when downloads are blocked', async () => {
    const download = vi.fn(async () => 'unavailable' as const);
    await setup({ download });
    fireEvent.click(screen.getByRole('button', { name: 'Export backup (JSON)' }));
    const area = (await screen.findByLabelText('Backup JSON')) as HTMLTextAreaElement;
    expect(download).toHaveBeenCalledWith(
      '1-2task-backup-2026-11-30.json',
      expect.any(String),
      'application/json',
    );
    expect(area.readOnly).toBe(true);
    expect(JSON.parse(area.value)).toMatchObject({ app: '1-2task', exportedAt: NOW });

    // No clipboard API in this frame: the text is selected for a manual copy.
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(screen.getByText(/press Ctrl\+C/)).toBeTruthy();
    expect(area.selectionEnd - area.selectionStart).toBe(area.value.length);

    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(area.value);
    expect(await screen.findByText('Copied to the clipboard.')).toBeTruthy();
  });

  it('says the export was cancelled when the viewer declines, without the copy box', async () => {
    await setup({ download: async () => 'declined' as const });
    fireEvent.click(screen.getByRole('button', { name: 'Export backup (JSON)' }));
    expect(await screen.findByText(/Export cancelled/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Copy/ })).toBeNull();
  });

  it('disables the button while a save prompt is open', async () => {
    let finish!: (v: 'saved') => void;
    const download = vi.fn(() => new Promise<'saved'>((r) => (finish = r)));
    await setup({ download });
    const btn = screen.getByRole('button', { name: 'Export backup (JSON)' }) as HTMLButtonElement;
    fireEvent.click(btn);
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(download).toHaveBeenCalledTimes(1);
    await act(async () => finish('saved'));
    expect(btn.disabled).toBe(false);
  });

  it('says the backup was downloaded when the page can download', async () => {
    await setup({ download: async () => 'saved' as const });
    fireEvent.click(screen.getByRole('button', { name: 'Export backup (JSON)' }));
    expect(await screen.findByText('Backup downloaded.')).toBeTruthy();
    expect(screen.queryByLabelText('Backup JSON')).toBeNull();
  });

  it('imports a backup after an in-page confirmation', async () => {
    const store = await setup();
    act(() =>
      store.getState().dispatch('a', (w, ctx) => A.addTask(w, { title: 'Current' }, ctx).ws),
    );
    const backup = A.addTask(defaultWorkspace(NOW), { title: 'From backup' }, { now: NOW }).ws;
    chooseFile(
      'Import backup (JSON)',
      new File([exportJSON(backup, NOW)], 'backup.json', { type: 'application/json' }),
    );
    const confirm = await screen.findByRole('button', { name: 'Replace current tasks' });
    expect(screen.getByText(/replaces your current 1 task/)).toBeTruthy();
    expect(Object.values(store.getState().ws().tasks).map((t) => t.title)).toEqual(['Current']);
    fireEvent.click(confirm);
    expect(Object.values(store.getState().ws().tasks).map((t) => t.title)).toEqual(['From backup']);
    expect(store.getState().history.past.at(-1)?.label).toBe('Imported a backup');
    expect(screen.queryByRole('button', { name: 'Replace current tasks' })).toBeNull();
  });

  it('cancelling the import keeps the current tasks', async () => {
    const store = await setup();
    const before = store.getState().ws();
    chooseFile(
      'Import backup (JSON)',
      new File([exportJSON(defaultWorkspace(NOW), NOW)], 'b.json'),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(store.getState().ws()).toBe(before);
  });

  it('shows the error for an invalid backup file', async () => {
    const store = await setup();
    const before = store.getState().ws();
    chooseFile('Import backup (JSON)', new File(['{ not json'], 'broken.json'));
    expect(await screen.findByText(/The file is not valid JSON/)).toBeTruthy();
    chooseFile('Import backup (JSON)', new File(['{"app":"other","workspace":{}}'], 'x.json'));
    expect(await screen.findByText('Not a 1-2Task backup (it was made by "other")')).toBeTruthy();
    expect(store.getState().ws()).toBe(before);
  });

  it('imports a Todoist CSV into the named project and reports counts and warnings', async () => {
    const store = await setup();
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'Errands' } });
    const csv = [
      'TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,DATE',
      'section,Shop,,,,',
      'task,Buy milk @home,,1,1,tomorrow',
      'note,Two litres,,,,',
      'weird,Row,,,,',
    ].join('\n');
    chooseFile('Choose CSV file', new File([csv], 'todoist.csv', { type: 'text/csv' }));
    expect(
      await screen.findByText('Added 1 task, 1 section and 1 comment to “Errands”.'),
    ).toBeTruthy();
    expect(screen.getByText(/unknown TYPE "weird" skipped/)).toBeTruthy();
    const task = Object.values(store.getState().ws().tasks)[0]!;
    expect(task).toMatchObject({ title: 'Buy milk', priority: 1, labels: ['home'] });
    expect(task.due).toEqual({ date: '2026-12-01' });
    expect(store.getState().ws().projects[task.projectId]?.name).toBe('Errands');

    chooseFile('Choose CSV file', new File(['a,b\n1,2'], 'bad.csv'));
    expect(
      await screen.findByText('Not a Todoist CSV: the header row needs TYPE and CONTENT columns'),
    ).toBeTruthy();
  });

  it('lists the last 50 sync log entries newest first, and tasks that could not fit', async () => {
    const store = await setup();
    let taskId = '';
    act(() =>
      store.getState().dispatch('a', (w, ctx) => {
        const r = A.addTask(w, { title: 'Huge job' }, ctx);
        taskId = r.task.id;
        return r.ws;
      }),
    );
    act(() => {
      const st = store.getState();
      const log = Array.from({ length: 55 }, (_, i) => ({
        at: new Date(Date.parse(NOW) - (55 - i) * 60_000).toISOString(),
        kind: i === 54 ? ('error' as const) : ('push' as const),
        message: `entry ${i}`,
      }));
      store.setState({
        sync: { ...st.sync, log },
        plan: {
          ...st.plan!,
          unfit: [{ taskId, reason: 'too-long', detail: 'Longer than any free window' }],
        },
      });
    });
    const items = within(screen.getByRole('region', { name: 'Sync log entries' })).getAllByRole(
      'listitem',
    );
    expect(items).toHaveLength(50);
    expect(items[0]!.textContent).toContain('entry 54');
    expect(items[0]!.textContent).toContain('error');
    expect(items[49]!.textContent).toContain('entry 5');

    expect(screen.getByText('Longer than any free window')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Huge job' }));
    expect(store.getState().detailId).toBe(taskId);
  });

  it('opens the keyboard shortcut sheet', async () => {
    const store = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    expect(store.getState().shortcuts).toBe(true);
  });

  it('offers notifications when the browser supports them', async () => {
    const requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
    vi.stubGlobal('Notification', { permission: 'default', requestPermission });
    await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }));
    expect(await screen.findByText(/Notifications are on/)).toBeTruthy();
    expect(requestPermission).toHaveBeenCalled();
  });

  it('explains toasts when notifications are unavailable', async () => {
    await setup();
    expect(screen.getByText(/can't show notifications here/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
  });
});
