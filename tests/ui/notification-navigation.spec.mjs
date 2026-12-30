import { test, expect } from '@playwright/test';

test('cold launch waits for the recipient session and chat list', async ({ page }) => {
  await page.goto('/tests/ui/notification-navigation-fixture.html?notificationChat=chat-1&notificationOwner=alice&invite=keep');
  await expect(page.locator('output')).toHaveText('none');
  await page.evaluate(() => window.__notifications.setUser({ id: 'alice' }));
  await expect(page.locator('output')).toHaveText('none');
  await page.evaluate(() => window.__notifications.setChats([{ id: 'chat-1' }]));
  await expect(page.locator('output')).toHaveText('chat-1');
  await expect(page).not.toHaveURL(/notificationChat/);
  await expect(page).toHaveURL(/invite=keep/);
});

test('another account cannot consume a notification target after switching accounts', async ({ page }) => {
  await page.goto('/tests/ui/notification-navigation-fixture.html?notificationChat=chat-1&notificationOwner=alice');
  await page.waitForFunction(() => window.__notifications);
  await page.evaluate(() => { window.__notifications.setChats([{ id: 'chat-1' }]); window.__notifications.setUser({ id: 'bob' }); });
  await expect(page).not.toHaveURL(/notificationChat/);
  await page.evaluate(() => window.__notifications.setUser({ id: 'alice' }));
  await expect(page.locator('output')).toHaveText('none');
});

test('service worker messages open an existing chat and ignore arbitrary payloads', async ({ page }) => {
  await page.goto('/tests/ui/notification-navigation-fixture.html');
  await page.waitForFunction(() => window.__notifications);
  await page.evaluate(() => {
    window.__notifications.setUser({ id: 'alice' });
    window.__notifications.setChats([{ id: 'chat-1' }]);
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'coiny:open-chat', target: { ownerId: 'alice', chatId: '../admin' } } }));
  });
  await expect(page.locator('output')).toHaveText('none');
  await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'coiny:open-chat', target: { ownerId: 'alice', chatId: 'chat-1' } } })));
  await expect(page.locator('output')).toHaveText('chat-1');
});

test('account probes identify the recipient tab without changing its active chat', async ({ page }) => {
  await page.goto('/tests/ui/notification-navigation-fixture.html');
  await page.waitForFunction(() => window.__notifications);
  await page.evaluate(() => window.__notifications.setUser({ id: 'alice' }));
  await page.waitForFunction(() => window.__notifications.currentUser?.id === 'alice');
  for (const ownerId of ['bob', 'alice']) {
    const accepted = await page.evaluate(owner => new Promise(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = event => { channel.port1.close(); resolve(event.data.accepted); };
      navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {
        data: { type: 'coiny:notification-probe', target: { ownerId: owner, chatId: 'chat-1' } }, ports: [channel.port2]
      }));
    }), ownerId);
    expect(accepted).toBe(ownerId === 'alice');
  }
  await expect(page.locator('output')).toHaveText('none');
});

test('stale notification waits for a successful membership fetch, then drops only its route', async ({page}) => {
  await page.goto('/tests/ui/notification-navigation-fixture.html?notificationChat=gone&notificationOwner=alice&invite=keep');
  await page.waitForFunction(() => window.__notifications);
  await page.evaluate(() => window.__notifications.setUser({id:'alice'}));
  await page.waitForFunction(() => window.__notifications.currentUser?.id === 'alice');
  await expect(page).toHaveURL(/notificationChat/);
  await page.evaluate(() => { window.__notifications.confirmed=[]; window.dispatchEvent(new Event('online')); });
  await expect(page).not.toHaveURL(/notificationChat/);
  await expect(page).toHaveURL(/invite=keep/);
  await expect(page.locator('output')).toHaveText('none');
});

test('leaving a cold notification fragment cancels its delayed membership result, not a later worker click', async ({ page }) => {
  await page.goto('/tests/ui/notification-navigation-fixture.html#/notification/alice/old-chat');
  await page.waitForFunction(() => window.__notifications);
  await page.evaluate(() => {
    window.__notifications.confirmed = { then(resolve) { window.__finishMembership = resolve; } };
    window.__notifications.setUser({ id: 'alice' });
  });
  await page.waitForFunction(() => typeof window.__finishMembership === 'function');
  await page.evaluate(() => {
    location.hash = '/invite/keep';
    window.__finishMembership([{ id: 'old-chat' }]);
  });
  // Wait for the settled promise, hashchange and React effects, not a transient negative.
  await page.waitForFunction(() => location.hash === '#/invite/keep');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('output')).toHaveText('none');
  await expect(page).toHaveURL(/#\/invite\/keep$/);
  await page.evaluate(() => {
    window.__notifications.confirmed = { then(resolve) { window.__finishWorker = resolve; } };
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {
      data: { type: 'coiny:open-chat', target: { ownerId: 'alice', chatId: 'next-chat' } }
    }));
  });
  await page.waitForFunction(() => typeof window.__finishWorker === 'function');
  await page.evaluate(() => {
    location.hash = 'other';
    window.__finishWorker([{ id: 'next-chat' }]);
  });
  await expect(page.locator('output')).toHaveText('next-chat');
  await expect(page).toHaveURL(/#other$/);
});
