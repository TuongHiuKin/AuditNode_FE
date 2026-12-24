import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { mockedServerSettings } from './e2e/mockedServerPort.ts';

/**
 * The slot a task folder runs on, as `hermes/tools/slots.mjs take` writes it. Reading it here is
 * what lets a slot run start with no environment prefix on the command line; a plain checkout and
 * CI have no such file and fall through to the environment and the localhost defaults below.
 */
type Slot = {
  slot: number;
  project: string;
  envFile?: string;
  backendUrl: string;
  frontendUrl: string;
  backendPeerUrl?: string;
  frontendImageUrl?: string;
};

function readSlot(): Slot | null {
  const file = fileURLToPath(new URL('./e2e/.slot.json', import.meta.url));
  if (!existsSync(file)) return null;

  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Slot;
  } catch (error) {
    // A half-written slot file would otherwise silently fall back to the wrong stack.
    throw new Error(`e2e/.slot.json is not valid JSON (${file}): ${(error as Error).message}`);
  }
}

// A slot file belongs to a stack run. The unit contract for the mocked dev server evaluates this
// config from a plain checkout, where a slot held by another run must not change its answer.
const slot = process.env.E2E_IGNORE_SLOT === '1' ? null : readSlot();
if (slot) {
  // The stack's actor credentials live in the env file the slot wrote outside the repositories.
  // They are read here, not exported by the operator, so `npx playwright test` alone is enough.
  if (slot.envFile && existsSync(slot.envFile)) {
    for (const line of readFileSync(slot.envFile, 'utf8').split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2];
    }
  }

  // A slot file means that stack already exists on its own ports and project: do not start a
  // second dev server, and point the API-facing helpers at the slot's backend.
  process.env.E2E_EXTERNAL_STACK ??= '1';
  process.env.E2E_BACKEND_URL ??= slot.backendUrl;
  // The peer backend and the published frontend image have their own slot ports as well. A slot
  // file written before those fields existed leaves the defaults below in place.
  if (slot.backendPeerUrl) process.env.E2E_BACKEND_PEER_URL ??= slot.backendPeerUrl;
  if (slot.frontendImageUrl) process.env.E2E_FRONTEND_IMAGE_URL ??= slot.frontendImageUrl;
}

// The mocked project serves the working tree it runs from: a task folder gets a dev server port
// of its own and never reuses a server that is already listening. A slot file, an external
// stack or E2E_FRONTEND_URL keep pointing the run where they did before.
const worktreePath = fileURLToPath(new URL('.', import.meta.url));
const mocked = mockedServerSettings(worktreePath, process.env);
const baseURL = process.env.E2E_FRONTEND_URL
  ?? slot?.frontendUrl
  ?? mocked.baseURL;
const stagingBaseURL = process.env.E2E_STAGING_FRONTEND_URL ?? baseURL;
const productionBaseURL = process.env.E2E_PRODUCTION_FRONTEND_URL ?? baseURL;
const desktopChrome = { ...devices['Desktop Chrome'] };
const remoteTarget = process.env.E2E_EXTERNAL_STACK === '1'
  || process.env.E2E_SKIP_WEBSERVER === '1'
  || !!process.env.E2E_STAGING_FRONTEND_URL
  || !!process.env.E2E_PRODUCTION_FRONTEND_URL;
const desktopFirefox = { ...devices['Desktop Firefox'] };
const desktopWebkit = { ...devices['Desktop Safari'] };

/**
 * Firefox and WebKit cost minutes, so they run where a pull request is not waiting on them: a
 * push to main, a manual dispatch, or the nightly schedule. `E2E_BROWSERS=all` forces them.
 */
const mobileSpecs = 'fullstack/mobile/**';
const crossBrowser = process.env.E2E_BROWSERS === 'all'
  || process.env.GITHUB_EVENT_NAME === 'schedule'
  || process.env.GITHUB_EVENT_NAME === 'workflow_dispatch'
  || (process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF === 'refs/heads/main');

export default defineConfig({
  testDir: './e2e',
  /* Maximum time one test can run for. */
  timeout: 30 * 1000,
  expect: {
    timeout: 5000
  },
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Stateful full-stack tests fail visibly; only remote smoke retries transient transport once. */
  retries: 0,
  /* Opt out of parallel tests on CI. */
  workers: process.env.CI || process.env.E2E_EXTERNAL_STACK === '1' ? 1 : undefined,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: process.env.CI
    ? [['line'], ['junit', { outputFile: 'artifacts/playwright-junit.xml' }], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  globalSetup: './e2e/global-setup.ts',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    baseURL,
    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
    // Only the cross-browser job sets this, for the per-run self-signed certificate on the
    // https e2e origin (e2e/stack/nginx-tls.conf). Everywhere else certificates are verified.
    ignoreHTTPSErrors: process.env.E2E_IGNORE_HTTPS_ERRORS === '1',
  },

  /* Configure projects for major browsers */
  projects: [
    {
      name: 'fullstack',
      testMatch: 'fullstack/**/*.spec.ts',
      // The mobile specs assert phone-width layout; at a desktop viewport they fail by design.
      // They run in the `mobile` and `mobile-iphone` projects below.
      testIgnore: mobileSpecs,
      use: desktopChrome,
    },
    {
      name: 'mocked',
      testMatch: 'mocked/**/*.spec.ts',
      use: desktopChrome,
    },
    {
      name: 'simulated',
      testMatch: 'simulated/**/*.spec.ts',
      use: desktopChrome,
    },
    {
      name: 'mobile',
      testMatch: 'fullstack/mobile/**/*.spec.ts',
      use: { ...devices['Pixel 7'] },
    },
    {
      name: 'mobile-iphone',
      testMatch: 'fullstack/mobile/**/*.spec.ts',
      use: { ...devices['iPhone 14'] },
    },
    {
      name: 'smoke-staging',
      testMatch: 'smoke/staging.spec.ts',
      retries: process.env.CI ? 1 : 0,
      use: { ...desktopChrome, baseURL: stagingBaseURL },
    },
    // The same specs, other engines. Skipped on pull requests so the gate stays fast.
    ...(crossBrowser
      ? [
          { name: "fullstack-firefox", testMatch: "fullstack/**/*.spec.ts", testIgnore: mobileSpecs, use: desktopFirefox },
          { name: "fullstack-webkit", testMatch: "fullstack/**/*.spec.ts", testIgnore: mobileSpecs, use: desktopWebkit },
          { name: "mocked-firefox", testMatch: "mocked/**/*.spec.ts", use: desktopFirefox },
          { name: "mocked-webkit", testMatch: "mocked/**/*.spec.ts", use: desktopWebkit },
        ]
      : []),
    {
      name: 'smoke-production',
      testMatch: 'smoke/production.spec.ts',
      retries: process.env.CI ? 1 : 0,
      use: { ...desktopChrome, baseURL: productionBaseURL },
    },
  ],

  /* Run your local dev server before starting the tests */
  webServer: remoteTarget || !mocked.webServerCommand ? undefined : {
    command: mocked.webServerCommand,
    url: baseURL,
    reuseExistingServer: mocked.reuseExistingServer,
    timeout: 120 * 1000,
  },
});
