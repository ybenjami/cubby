import { tmpdir } from 'node:os';
import { defineConfig } from '@playwright/test';

// Single-slot plan + run store means tests must run serially against one
// server instance. Honor the project convention from AGENTS.md.
const workersEnv = process.env.CUBBY_TEST_WORKERS;
const workers = workersEnv ? Math.max(1, parseInt(workersEnv, 10)) : 1;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:5173',
    viewport: { width: 1440, height: 960 },
    deviceScaleFactor: 2,
    trace: 'retain-on-failure',
    channel: 'chrome',
  },
  // The whole app is booted with CUBBY_MODEL=fixture so no real API key is
  // needed. Start fresh every run so state from a previous dev session can't
  // leak in. reuseExistingServer: false means `npm run test:e2e` locally will
  // fail if the dev server is already on 5173.
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    timeout: 60_000,
    reuseExistingServer: false,
    env: {
      CUBBY_MODEL: 'fixture',
      // Keep the real key out of the webServer process even if it happens
      // to be in the parent shell.
      OPENAI_API_KEY: '',
      // Specs seed throwaway folders under the OS temp directory, which is
      // outside the default allowlist (the home directory).
      CUBBY_ALLOWED_ROOTS: tmpdir(),
    },
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
