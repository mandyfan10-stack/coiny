import { test, expect } from '@playwright/test';

// Exercise the real composer, MediaRecorder and MediaStream tracks, with a
// silent synthetic audio source instead of requesting the machine's devices.
async function openRecorder(page, { delayed = false, adapter = false } = {}) {
  const linuxWebKit = test.info().project.use.browserName === 'webkit' && process.platform === 'linux';
  test.skip(adapter && !linuxWebKit, 'Lifecycle-only coverage for Linux WebKit without a native recorder.');
  await page.addInitScript(({ delayed, linuxWebKit, adapter }) => {
    window.__fixtureNativeRecorder = typeof MediaRecorder === 'function';
    // WPE builds without an encoder still expose real MediaStreamTracks.
    // In that case test capture lifetime, not encoding. Chromium must use its native recorder.
    if (adapter && linuxWebKit && !window.__fixtureNativeRecorder) {
      window.MediaRecorder = class {
        state = 'inactive';
        mimeType = 'audio/webm';
        static isTypeSupported(type) { return type.startsWith('audio/webm'); }
        start() { this.state = 'recording'; }
        stop() {
          this.state = 'inactive';
          queueMicrotask(() => this.onstop?.());
        }
      };
    }
    const capture = { tracks: [], requests: 0 };
    window.__fixtureCapture = capture;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          capture.requests++;
          const context = capture.context ||= new AudioContext();
          const stream = context.createMediaStreamDestination().stream;
          capture.tracks.push(...stream.getTracks());
          if (delayed && capture.requests === 1) {
            await new Promise(resolve => { capture.grant = resolve; });
          }
          return stream;
        },
      },
    });
  }, { delayed, linuxWebKit, adapter });
  await page.routeWebSocket(/.*/, () => {});
  await page.goto('/tests/ui/interface-fixture.html');
  await expect(page.getByRole('button', { name: 'Голосовое сообщение', exact: true })).toBeVisible();
  const nativeRecorder = await page.evaluate(() => window.__fixtureNativeRecorder);
  test.skip(!adapter && linuxWebKit && !nativeRecorder, 'This Linux WebKit build has no MediaRecorder; see track-lifecycle cases.');
  test.skip(adapter && nativeRecorder, 'Native recording is covered directly on this build.');
}

const trackStates = page => page.evaluate(() => window.__fixtureCapture.tracks.map(track => track.readyState));
const record = page => page.getByRole('button', { name: 'Голосовое сообщение', exact: true }).press('Enter');
const setSettings = (page, settings) => page.evaluate(patch => {
  window.__interfaceTest.setChats(chats => chats.map(chat => chat.id === 'design'
    ? { ...chat, settings: { ...chat.settings, ...patch } } : chat));
}, settings);

for (const adapter of [false, true]) {
  test.describe(adapter ? 'WebKit track lifecycle (simulated encoder)' : 'native recorder', () => {
    for (const [restriction, settings] of [
      ['all posting', { only_admins_can_post: true }],
      ['media only', { allow_media: false }],
    ]) {
      test(`changing group permissions during locked recording: ${restriction}`, async ({ page }) => {
        await openRecorder(page, { adapter });
        await record(page);
        await expect(page.locator('.recording-panel.locked')).toBeVisible();
        await expect.poll(() => trackStates(page)).toEqual(['live']);
        await setSettings(page, settings);
        await expect.poll(() => trackStates(page)).toEqual(['ended']);
        await expect(page.locator('.recording-panel')).toHaveCount(0);
        await expect(page.locator('.message-row')).toHaveCount(6);

        await setSettings(page, { allow_media: true, only_admins_can_post: false });
        await record(page);
        await expect(page.locator('.recording-panel.locked')).toBeVisible();
        await page.getByRole('button', { name: 'Удалить запись' }).click();
        await expect.poll(() => trackStates(page)).toEqual(['ended', 'ended']);
        await expect(page.locator('.message-row')).toHaveCount(6);
      });
    }

    test('permission loss cancels a pending capture even if posting is restored before device access arrives', async ({ page }) => {
      await openRecorder(page, { delayed: true, adapter });
      await record(page);
      await expect(page.getByRole('button', { name: 'Подготовка записи' })).toBeVisible();
      await setSettings(page, { allow_media: false });
      await expect(page.getByRole('button', { name: 'Отправка медиа ограничена' })).toBeVisible();
      await setSettings(page, { allow_media: true });
      await page.evaluate(() => window.__fixtureCapture.grant());
      await expect.poll(() => trackStates(page)).toEqual(['ended']);
      await expect(page.locator('.recording-panel')).toHaveCount(0);
      await expect(page.locator('.message-row')).toHaveCount(6);
    });
  });
}
