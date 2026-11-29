import { defineConfig, devices } from '@playwright/test';

// Web smoke tests run against BASE_URL when given (a live deployment), else `vite preview` of dist/.
const BASE_URL = process.env.BASE_URL;
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } };
const phone = devices['Pixel 7'];

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  retries: 0, // a flaky test should fail loudly, not pass on retry
  reporter: process.env.CI ? 'line' : 'list',
  use: { trace: 'off' },
  projects: [
    { name: 'desktop', testMatch: 'artifact.spec.ts', use: desktop },
    { name: 'phone', testMatch: 'artifact.spec.ts', use: phone },
    {
      name: 'web-desktop',
      testMatch: 'web.spec.ts',
      use: { ...desktop, baseURL: BASE_URL ?? 'http://localhost:4173' },
    },
    {
      name: 'web-phone',
      testMatch: 'web.spec.ts',
      use: { ...phone, baseURL: BASE_URL ?? 'http://localhost:4173' },
    },
  ],
  // No preview server for a live BASE_URL or for artifact-only runs (`npm run e2e:artifact`).
  webServer:
    BASE_URL || process.env.E2E_ARTIFACT_ONLY
      ? undefined
      : {
          command: 'npx vite preview --mode web --port 4173 --strictPort',
          url: 'http://localhost:4173',
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
});
