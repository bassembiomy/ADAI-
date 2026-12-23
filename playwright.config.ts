import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  timeout: process.env.SCALABILITY_SIZE ? 600000 : 45000,
  expect: {
    timeout: 10000,
  },
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:3000',
    // ADIA_E2E_TRACE keeps the requests and console of a failed test (about 40 % slower). On Windows the app sometimes
    // does not start: a blank page. Only its requests can tell which file failed and why.
    trace: process.env.ADIA_E2E_TRACE
      ? { mode: 'retain-on-failure', screenshots: false, snapshots: true, sources: false }
      : 'on-first-retry',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 800 },
    // The modeling-language question is answered "v1" for existing specs; tests/e2e/sysmlv2 clears this.
    storageState: {
      cookies: [],
      origins: ['http://127.0.0.1:3000', 'http://localhost:3000'].map(origin => ({
        origin,
        localStorage: [{ name: 'adia.modelingLanguage', value: 'sysml-v1' }],
      })),
    },
  },
  projects: [
    {
      // Default project: normal browser scheduling — this is the regression gate
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
      },
    },
    {
      // Supplementary benchmark project: disables Chromium background throttling
      // for deterministic timer fidelity in CI environments.
      // This is NOT the default regression gate — use explicitly via --project=chromium-benchmark.
      name: 'chromium-benchmark',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding',
          ],
        },
      },
    },
  ],
  // External production profiling already supplies its server. Starting a
  // second dev build here adds unrelated compilation load to the measurements.
  webServer: process.env.ADIA_PROFILE_URL ? undefined : {
    command: 'npm run dev',
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: true,
    timeout: 120000,
  },
});
