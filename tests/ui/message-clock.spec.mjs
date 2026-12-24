import { test, expect } from '@playwright/test';

for (const [locale, timezoneId] of [['ru-RU', 'Europe/Moscow'], ['en-US', 'America/New_York']]) {
  test.describe(locale, () => {
    test.use({ locale, timezoneId });
    test('message times keep the local clock format for the label and its spacer', async ({ page }) => {
      await page.goto('/tests/ui/messenger-fixture.html');
      const times = ['2026-03-08T06:59:00Z', '2026-03-08T07:01:00Z', '2026-03-08T21:00:00Z', 'bad timestamp'];
      const expected = await page.evaluate(times => {
        const fixture = window.__messengerTest;
        fixture.replaceMessages('a', times.map((timestamp, i) => ({
          id: 'clock-' + i, timestamp, text: 'Часы', read: true, senderId: 'peer', reactions: []
        })));
        fixture.select('a');
        return times.map(timestamp => new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      }, times);
      for (const [i, label] of expected.entries()) {
        const row = page.locator(`[data-message-id="clock-${i}"]`);
        await expect(row.locator('.message-time')).toHaveText(label);
        await expect(row.locator('.bubble-metadata-spacer[aria-hidden="true"]')).toHaveText(label);
      }
    });
    test('sidebar preview clocks preserve locale, DST, and invalid-date fallback', async ({ page }) => {
      await page.goto('/tests/ui/interface-fixture.html?list=1');
      const times = ['2026-03-08T06:59:00Z', '2026-03-08T07:01:00Z', 'bad timestamp'];
      const expected = await page.evaluate(times => {
        window.__interfaceTest.setChats(prev => times.map((timestamp, i) => ({
          ...prev[0], id: 'preview-' + i, messages: [{ ...prev[0].messages[0], timestamp }]
        })));
        return times.map(timestamp => new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      }, times);
      for (const [i, label] of expected.entries()) {
        await expect(page.locator(`[data-chat-id="preview-${i}"] .chat-time`)).toHaveText(label);
      }
    });
  });
}

test('a new message moves only its own preview without rebuilding unaffected avatars', async ({ page }) => {
  await page.goto('/tests/ui/interface-fixture.html?list=1');
  await page.evaluate(() => {
    window.__unchangedAvatarReads = 0;
    window.__interfaceTest.setChats(prev => {
      const idle = { ...prev[1], id: 'idle' };
      Object.defineProperty(idle, 'avatar', { get() { window.__unchangedAvatarReads++; return 'Анна'; } });
      return [prev[0], idle, prev[3]];
    });
  });
  const idle = page.locator('[data-chat-id="idle"]');
  await expect(idle).toBeVisible();
  await expect(idle.locator('.unread-badge')).toHaveText('2');
  const before = await page.evaluate(() => window.__unchangedAvatarReads);
  expect(before).toBeGreaterThan(0);
  await page.evaluate(() => window.__interfaceTest.setChats(prev => prev.map(chat => chat.id === 'team' ? {
    ...chat, unread_count: 13,
    messages: [...chat.messages, { id: 'new', text: 'Новый ответ', senderId: 'oleg', timestamp: '2027-01-02T03:04:00Z' }]
  } : chat)));
  await expect(page.locator('[data-chat-id="team"] .chat-last-message')).toHaveText('Новый ответ');
  await expect(page.locator('[data-chat-id="team"] .unread-badge')).toHaveText('13');
  await expect(page.locator('.chat-list [data-chat-id]').nth(0)).toHaveAttribute('data-chat-id', 'design'); // pinned
  await expect(page.locator('.chat-list [data-chat-id]').nth(1)).toHaveAttribute('data-chat-id', 'team');
  expect(await page.evaluate(() => window.__unchangedAvatarReads)).toBe(before);
});
