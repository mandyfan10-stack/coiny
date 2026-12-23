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
  });
}
