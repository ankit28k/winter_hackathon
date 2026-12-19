import { defineConfig } from '@playwright/test';

// End-to-end tests of the dispatcher console against the real local API (in-memory store, demo data).
// Uses the system Chrome (channel: 'chrome') so no browser download is needed.
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  workers: 1,
  // On CI: one retry for a slow shared runner, and an HTML report + traces that the workflow uploads on failure.
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    baseURL: 'http://localhost:5173',
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    permissions: ['microphone'],
    // Chrome's fake microphone (a beep) lets the voice-note flow run headless.
    launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  },
  webServer: [
    { command: 'npm run start -w @alaav/api', cwd: '../..', port: 8787, reuseExistingServer: true, env: { ALAAV_QUIET_LOGS: 'true' } },
    { command: 'npx vite --port 5173 --strictPort', port: 5173, reuseExistingServer: true },
  ],
});
