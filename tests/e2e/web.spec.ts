/**
 * Smoke test of the hosted web build (PWA). Runs against `vite preview` of dist/ by default, or
 * against a live deployment with BASE_URL=https://… npm run e2e:web.
 */
import { expect, test, type Page } from '@playwright/test';

async function quickAdd(page: Page, text: string) {
  await page.getByRole('button', { name: 'Add task' }).last().click();
  const input = page.locator('#quick-add-input');
  await input.fill(text);
  await input.press('Enter');
  await page.keyboard.press('Escape');
}

test('loads, keeps tasks across reloads, and has no page errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Today', { timeout: 15000 });
  await quickAdd(page, 'Smoke-test task today 30m');
  await expect(page.getByText('Smoke-test task').first()).toBeVisible();
  // Wait for the debounced save to IndexedDB to finish.
  await page.evaluate(() =>
    (
      window as unknown as { __oneTwoTask: { store: { getState(): { flush(): Promise<void> } } } }
    ).__oneTwoTask.store
      .getState()
      .flush(),
  );
  await page.reload();
  await expect(page.getByText('Smoke-test task').first()).toBeVisible({ timeout: 15000 });
  expect(errors).toEqual([]);
});

test('is installable: manifest with icons, service worker, offline reload', async ({
  page,
  context,
}) => {
  await page.goto('/');
  const manifest = await page.evaluate(async () => {
    const href = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.href;
    return href ? ((await (await fetch(href)).json()) as { name: string; icons: unknown[] }) : null;
  });
  expect(manifest?.name).toBe('1-2Task');
  expect(manifest?.icons.length).toBeGreaterThanOrEqual(3);
  // First visit only: the worker precaches the shell and its assets at install.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Today', { timeout: 15000 });
  await context.setOffline(false);
});

test('explains how to connect Google and has no horizontal scroll', async ({ page }) => {
  await page.goto('/#options');
  await expect(page.getByRole('button', { name: /Connect Google Calendar/ })).toBeVisible({
    timeout: 15000,
  });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('passes redirects through, and serves the cached app only on a server error', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload(); // controlled by the worker from here on
  // Matches the worker's own network request for the app page.
  const isAppPage = (u: URL) => u.pathname === '/';
  // A redirect on "/" (e.g. a domain move) must be followed, not answered from the cache.
  await context.route(isAppPage, (route) =>
    route.fulfill({ status: 302, headers: { location: '/moved' } }),
  );
  await page.goto('/');
  await expect(page).toHaveURL(/\/moved$/);
  await context.unroute(isAppPage);
  // A 503 on "/" falls back to the precached shell.
  await context.route(isAppPage, (route) => route.fulfill({ status: 503, body: 'down' }));
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Today', { timeout: 15000 });
  await context.unroute(isAppPage);
});

test('a second tab is read-only, and a reload keeps the first tab in charge', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Today', { timeout: 15000 });
  await page.reload();
  await expect(page.getByText(/open in another tab/)).toHaveCount(0);
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByText(/open in another tab/)).toBeVisible({ timeout: 15000 });
  await second.close();
});
