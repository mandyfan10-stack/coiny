import { test, expect } from '@playwright/test';
import { prepareCallStart } from '../e2e/call-entry.mjs';

for (const route of ['conversation list', 'global profile search']) {
  test('live call setup reaches the call action from ' + route, async ({ page }) => {
    await page.goto('/tests/ui/interface-fixture.html?list');
    await expect(page.locator('[data-chat-id="anna"]')).toBeVisible();
    if (route === 'conversation list') {
      await page.locator('[data-chat-id="anna"]').click();
    } else {
      const field = page.getByRole('searchbox', { name: 'Поиск чатов и сообщений' });
      if (!(await field.isVisible())) {
        await page.getByRole('button', { name: 'Поиск чатов', exact: true }).click();
      }
      await field.fill('anna');
      await page.locator('.global-search-result').filter({ hasText: '@anna' }).click();
    }
    await expect(page.locator('.chat-header-title')).toHaveText('Анна');
    await expect(page.locator('aside.chat-info')).toHaveAttribute('aria-hidden', String(route === 'conversation list'));
    const action = await prepareCallStart(page);
    await action.click();
    // The local fixture's startCall handler opens the overlay. Real media/RTP
    // are still required by the two hosted live specs, not asserted here.
    await expect(page.locator('.call-overlay-wrapper.active')).toBeVisible();
  });
}
