import { defineConfig, devices } from '@playwright/test';

const requiredLive = process.env.COINY_MANDATORY_LIVE_E2E === 'true';
const liveCredentials = requiredLive || Boolean(process.env.E2E_USER_A || process.env.E2E_USER_B);
const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:4173';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: requiredLive ? [['./scripts/live-qa-reporter.mjs']] : process.env.CI
    ? [['line'], ['html', { outputFolder: 'playwright-report', open: 'never' }]]
    : 'list',
  use: {
    baseURL,
    trace: liveCredentials ? 'off' : 'retain-on-failure',
    screenshot: liveCredentials ? 'off' : 'only-on-failure',
    video: liveCredentials ? 'off' : 'retain-on-failure',
    permissions: ['microphone', 'camera'],
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
      ],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
