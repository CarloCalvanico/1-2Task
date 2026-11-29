/**
 * Smoke test of the built single-file artifact (dist-artifact/index.html) with a fake
 * window.claude. Run `npm run build:artifact` first.
 */
import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { installFakeClaude } from './fakeClaude';

const FILE = 'file://' + resolve(process.cwd(), 'dist-artifact/index.html');
const MONDAY_8AM = new Date('2026-11-30T13:00:00.000Z');

async function open(page: Page, mode: 'full' | 'none') {
  await page.clock.install({ time: MONDAY_8AM });
  await page.addInitScript(installFakeClaude, { mode });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // The artifact must not load anything from the network.
  page.on('request', (r) => {
    if (!/^(file|data|blob):/.test(r.url())) errors.push(`network request: ${r.url()}`);
  });
  await page.goto(FILE);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Today');
  return errors;
}

async function quickAdd(page: Page, text: string) {
  const fab = page.getByRole('button', { name: 'Add task' }).last();
  await fab.click();
  const input = page.locator('#quick-add-input');
  await input.fill(text);
  await input.press('Enter');
  await page.keyboard.press('Escape');
}

test('works with all capabilities: stores privately, syncs to Google Calendar, shows AI helpers', async ({
  page,
}) => {
  const errors = await open(page, 'full');
  await quickAdd(page, 'Write the quarterly report today p1 45m');
  await expect(page.getByText('Write the quarterly report').first()).toBeVisible();

  // Sync: wait for the debounced pass to create a marked event, without notifications.
  await page.clock.runFor(3000);
  await expect
    .poll(async () =>
      page.evaluate(() =>
        (window as unknown as { __fake: { mcpCalls: { tool: string }[] } }).__fake.mcpCalls.map(
          (c) => c.tool,
        ),
      ),
    )
    .toContain('create_event');
  const createCall = await page.evaluate(() =>
    (
      window as unknown as {
        __fake: {
          mcpCalls: { server: string; tool: string; input: Record<string, unknown> }[];
        };
      }
    ).__fake.mcpCalls.find((c) => c.tool === 'create_event')!,
  );
  expect(createCall.server).toBe('Google Calendar');
  const create = createCall.input;
  expect(create.summary).toBe('Write the quarterly report');
  expect(create.notificationLevel).toBe('NONE');
  expect(create.useDefaultReminders).toBe(false);
  expect(create.timeZone).toBe('America/New_York');
  expect(create).not.toHaveProperty('attendees');
  expect(String(create.description)).toMatch(/1-2task:[^:\s]+:[^:\s]+$/);
  // Scheduled after the synthetic 9–10 standup + 10-minute buffer.
  expect(create.startTime).toBe('2026-11-30T10:10:00');

  // Data lives only in the viewer's private subtree.
  await page.clock.runFor(1000);
  const writes = await page.evaluate(
    () => (window as unknown as { __fake: { dbWrites: string[] } }).__fake.dbWrites,
  );
  expect(writes.length).toBeGreaterThan(0);
  expect(writes.every((w) => w.replace(/^delete /, '').startsWith('data/users/viewer-1/'))).toBe(
    true,
  );

  // AI helper visible (sample capability present).
  await expect(page.getByRole('button', { name: /Plan my day/ })).toBeVisible();
  // On phones the status text is hidden; the button keeps it as its accessible name.
  await expect(
    page.getByRole('button', { name: /Calendar sync: (Synced|Syncing|Not synced)/ }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test('works with no capabilities: local mode with a banner', async ({ page }) => {
  await page.clock.install({ time: MONDAY_8AM });
  await page.addInitScript(installFakeClaude, { mode: 'none' as const });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (!/^(file|data|blob):/.test(r.url())) errors.push(`network request: ${r.url()}`);
  });
  await page.goto(FILE);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Today', { timeout: 15000 });
  await expect(page.getByText(/Saved in this browser only/)).toBeVisible();
  await quickAdd(page, 'Buy milk tomorrow @errands');
  await page.keyboard.press('g');
  await page.keyboard.press('u');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Upcoming');
  await expect(page.getByText('Buy milk').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Plan my day/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('has no horizontal scroll and readable layout at phone width', async ({ page }) => {
  await open(page, 'none');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('exports a backup through the downloads capability', async ({ page }) => {
  const errors = await open(page, 'full');
  await page.goto(FILE + '#options');
  await page.getByRole('button', { name: 'Export backup (JSON)' }).click();
  await expect(page.getByText('Backup downloaded.')).toBeVisible();
  const saves = await page.evaluate(
    () =>
      (window as unknown as { __fake: { saves: { filename: string; bytes: number }[] } }).__fake
        .saves,
  );
  expect(saves).toHaveLength(1);
  expect(saves[0]!.filename).toMatch(/\.json$/);
  expect(saves[0]!.bytes).toBeGreaterThan(100);
  expect(errors).toEqual([]);
});
