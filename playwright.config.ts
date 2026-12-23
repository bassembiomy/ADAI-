import { defineConfig, devices } from '@playwright/test';
import { createRequire } from 'node:module';

// Chromium 139+ on Windows picks random local ports; now and then one clashes, the connection fails at once with
// net::ERR_NO_BUFFER_SPACE, and a page that lost one module stays blank (crbug 572515601). Playwright 1.65 turns the
// feature off itself. Chromium keeps only the last --disable-features, so Playwright 1.63's own list is repeated here.
const playwrightVersion: string = createRequire(import.meta.url)('@playwright/test/package.json').version;
const [major, minor] = playwrightVersion.split('.').map(Number);
const portRandomizationOff = process.platform === 'win32' && major === 1 && minor < 65
  ? ['--disable-features=' + [
      'AvoidUnnecessaryBeforeUnloadCheckSync', 'DestroyProfileOnBrowserClose', 'DialMediaRouteProvider',
      'GlobalMediaControls', 'HttpsUpgrades', 'LensOverlay', 'MediaRouter', 'PaintHolding',
      'ThirdPartyStoragePartitioning', 'BlockOriginHeaderModificationOnRedirect', 'Translate', 'AutoDeElevate',
      'OptimizationHints', 'msForceBrowserSignIn', 'msEdgeUpdateLaunchServicesPreferredVersion',
      'TcpPortRandomizationWin',
    ].join(',')]
  : [];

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
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    launchOptions: { args: portRandomizationOff },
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
            ...portRandomizationOff,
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
