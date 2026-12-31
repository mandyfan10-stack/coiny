import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/ui', timeout: 30_000, expect: { timeout: 5_000 },
  // The suite (~1000 tests across four projects) outgrew one serial worker: on
  // GitHub runners it took ~34 min and hit the 35 min step limit in Release.
  // Two workers fit the 4-vCPU runner without starving timing-sensitive tests.
  workers: process.env.CI ? 2 : 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: { baseURL: 'http://127.0.0.1:5194', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
    { name: 'webkit-desktop', testMatch: /(reaction-hover|bubble-webkit|message-clock|interface-redesign|secondary-interface|interface-navigation|settings-focus|settings-profile-sync|call-signaling|call-transport|call-signal-session|call-media-order|call-group-lifetime|message-operations|offline-connectivity|account-isolation|media-security|story-replies|auth-login|auth-session|password-recovery|enrollment-retry|saved-messages|video-note-progress|voice-playback|recording-permissions|gif-search|invite-navigation|notification-navigation)\.spec\.mjs/, use: { browserName: 'webkit', viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', testMatch: /(bubble-webkit|message-clock|interface-redesign|secondary-interface|interface-navigation|settings-focus|settings-profile-sync|call-signaling|call-transport|call-signal-session|call-media-order|call-group-lifetime|message-operations|offline-connectivity|account-isolation|media-security|story-replies|auth-login|auth-session|password-recovery|enrollment-retry|saved-messages|video-note-progress|voice-playback|recording-permissions|gif-search|invite-navigation|notification-navigation)\.spec\.mjs/, use: { browserName: 'webkit', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }
  ],
  webServer: {
    command: 'npm run dev -- --mode ui-test --host 127.0.0.1 --port 5194 --strictPort',
    url: 'http://127.0.0.1:5194', reuseExistingServer: false, timeout: 60_000,
    // Deliberately synthetic public configuration; fixture providers never access an account.
    env: { VITE_TENOR_API_KEY: 'fixture-tenor-key', VITE_MOCK: 'false', VITE_SUPABASE_URL: 'https://audit.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'fixture-public-key' }
  }
});
