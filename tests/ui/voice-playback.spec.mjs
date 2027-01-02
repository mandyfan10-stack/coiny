import { test, expect } from '@playwright/test';

function silentWav() {
  // A 12-second silent PCM sample keeps real playback alive across slow test runners.
  const bytes = 12 * 8000 * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + bytes, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(bytes, 40);
  return wav;
}

test('playing another voice message pauses the first and preserves its position', async ({ page }) => {
  const wav = silentWav();
  await page.route('**/fixture-voice-*.wav', route => route.fulfill({ contentType: 'audio/wav', body: wav }));
  await page.routeWebSocket(/.*/, () => {});
  await page.goto('/tests/ui/interface-fixture.html');
  await expect.poll(() => page.evaluate(() => Boolean(window.__interfaceTest))).toBe(true);
  await page.evaluate(() => {
    window.__interfaceTest.select('design');
    window.__interfaceTest.setChats(prev => prev.map(chat => chat.id !== 'design' ? chat : { ...chat, messages:
      ['a', 'b'].map(id => ({ id, senderId: 'preview-anna', text: 'Голосовое сообщение',
        timestamp: new Date().toISOString(), media: '/fixture-voice-' + id + '.wav' })) }));
  });
  const a = page.locator('[data-message-id="a"] .voice-player-bubble');
  const b = page.locator('[data-message-id="b"] .voice-player-bubble');
  await a.getByRole('button', { name: 'Воспроизвести', exact: true }).click();
  await expect.poll(() => a.locator('audio').evaluate(audio => audio.currentTime)).toBeGreaterThan(0.1);
  await b.getByRole('button', { name: 'Воспроизвести', exact: true }).click();
  await expect.poll(() => b.locator('audio').evaluate(audio => audio.currentTime)).toBeGreaterThan(0.1);
  await expect(a.getByRole('button', { name: 'Воспроизвести', exact: true })).toBeVisible({ timeout: 2000 });
  const stopped = await a.locator('audio').evaluate(audio => ({ paused: audio.paused, time: audio.currentTime }));
  expect(stopped.paused).toBe(true); expect(stopped.time).toBeGreaterThan(0.1);
  await a.getByRole('button', { name: 'Воспроизвести', exact: true }).click();
  await expect.poll(() => a.locator('audio').evaluate(audio => audio.currentTime)).toBeGreaterThan(stopped.time);
  await expect(b.getByRole('button', { name: 'Воспроизвести', exact: true })).toBeVisible();
  expect(await b.locator('audio').evaluate(audio => audio.paused)).toBe(true);

  // Unmounting the owner on a chat change must not leave an orphan audible.
  const leaving = await a.locator('audio').elementHandle();
  await page.evaluate(() => window.__interfaceTest.select('anna'));
  await expect(a).toHaveCount(0);
  await expect.poll(() => leaving.evaluate(audio => audio.paused)).toBe(true);
  await leaving.dispose();
});

test('voice note retries a failed audio load in place on an explicit click', async ({ page }) => {
  await page.context().route(/^https?:/, route =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  let available = false;
  let requests = 0;
  const wav = silentWav();
  await page.route('**/fixture-voice-retry.wav', route => {
    requests++;
    return available
      ? route.fulfill({ contentType: 'audio/wav', body: wav, headers: { 'cache-control': 'no-store' } })
      : route.fulfill({ status: 503, body: '', headers: { 'cache-control': 'no-store' } });
  });
  await page.routeWebSocket(/.*/, () => {});
  await page.goto('/tests/ui/interface-fixture.html');
  await expect.poll(() => page.evaluate(() => Boolean(window.__interfaceTest))).toBe(true);
  await page.evaluate(() => {
    window.__interfaceTest.select('design');
    window.__interfaceTest.setChats(prev => prev.map(chat => chat.id !== 'design' ? chat : { ...chat, messages: [{
      id: 'retry-voice', senderId: 'preview-anna', text: 'Голосовое сообщение',
      timestamp: new Date().toISOString(), media: '/fixture-voice-retry.wav',
    }] }));
  });
  const note = page.locator('[data-message-id="retry-voice"] .voice-player-bubble');
  const audio = note.locator('audio');
  await expect.poll(() => audio.evaluate(el => Boolean(el.error))).toBe(true);
  const retry = note.getByRole('button', { name: 'Повторить воспроизведение' });
  await expect(retry).toBeVisible();
  await expect(note.getByRole('status')).toHaveText('Не удалось воспроизвести');
  await expect(note.getByRole('slider')).toBeDisabled();
  // Another failed user attempt stays recoverable; no tab or chat reload.
  const first = requests;
  await retry.click();
  await expect.poll(() => requests).toBeGreaterThan(first);
  await expect.poll(() => audio.evaluate(el => Boolean(el.error))).toBe(true);
  await expect(retry).toBeVisible();
  available = true;
  await retry.click();
  await expect.poll(() => audio.evaluate(el => !el.paused && el.currentTime > 0.1)).toBe(true);
  await expect(note.getByRole('button', { name: 'Пауза' })).toBeVisible();
  await expect(note.locator('.voice-player-meta')).toContainText('/ 0:12');
  await expect(note.getByRole('status')).toHaveCount(0);
  await expect(note.getByRole('slider')).toBeEnabled();
});
