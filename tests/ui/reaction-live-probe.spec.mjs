import { test, expect } from '@playwright/test';
import { exerciseReactionLayout } from '../e2e/reaction-drawer-probe.mjs';

// Real ChatArea + composer/hover/portal. Substitute the host-side profile
// state and send boundary only; this does not attest live account enrollment.
test('fresh DM needs recipient enrollment before the top-row reaction probe can run', async ({page}) => {
  await page.route('**/*', route => {
    const host = new URL(route.request().url()).hostname;
    return ['localhost', '127.0.0.1', '[::1]'].includes(host) ? route.continue() : route.abort();
  });
  await page.routeWebSocket(/.*/, () => {});
  await page.goto('/tests/ui/message-operations-fixture.html');
  test.skip(!await page.evaluate(() => matchMedia('(min-width:769px) and (hover:hover) and (pointer:fine)').matches), 'Desktop pointer path');
  await expect(page.getByRole('textbox', { name: 'Сообщение' })).toBeVisible();

  async function loadProfile(enrolled) {
    await page.evaluate(ready => {
      const chats = window.__messageOperations.chats;
      const chat = structuredClone(chats[0]);
      chat.type = 'personal';
      chat.messages = [];
      chat.members.find(m => m.id === 'peer').hasE2ee = ready;
      localStorage.setItem('operations-messages', JSON.stringify([chat, ...chats.slice(1)]));
    }, enrolled);
    await page.reload();
  }
  await loadProfile(false);
  await expect(page.getByRole('textbox', { name: 'Сообщение' })).toBeDisabled();
  await loadProfile(true);
  await page.evaluate(async () => {
    const key = await crypto.subtle.generateKey({name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
    window.__messageOperations.enableRealtime(key);
  });
  await exerciseReactionLayout(page, async () => {}, async () => {});
});
