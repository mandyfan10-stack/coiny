import { test, expect } from '@playwright/test';

const fixture = '/tests/ui/message-delivery-fixture.html';

// Move the browser snapshot without delivering an event. In one variant the
// transition happens between first render and subscriber installation; in the
// other the browser notification has not arrived when the user presses Send.
for (const timing of ['before subscription', 'before send']) {
  test(`keeps an offline send durable when connectivity changes ${timing}`, async ({ page }) => {
    if (timing === 'before subscription') {
      await page.addInitScript(() => {
        const original = window.addEventListener;
        window.addEventListener = function (type, ...args) {
          if (type === 'offline') {
            Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
            window.addEventListener = original;
          }
          return original.call(this, type, ...args);
        };
      });
    }
    await page.goto(fixture);
    await expect.poll(() => page.evaluate(() => typeof window.__deliveryTest?.send)).toBe('function');
    if (timing === 'before subscription') {
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
      await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.online)).toBe(false);
    }
    const id = await page.evaluate((timing) => {
      if (timing === 'before send') Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      return window.__deliveryTest.send('offline snapshot');
    }, timing);
    expect(typeof id).toBe('string');
    // Explicit flush also exercises non-effect callers while the event is late.
    await page.evaluate(() => window.__deliveryTest.sync());
    await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.online)).toBe(false);
    expect(await page.evaluate(() => window.__deliveryTest.attempts.length)).toBe(0);
    expect(await page.evaluate(async () => (await window.__deliveryTest.readCache()).map(m => [m.id, m.isPending]))).toEqual([[id, true]]);
    await page.evaluate(() => window.__deliveryTest.online(true));
    await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.queue.length)).toBe(0);
    expect(await page.evaluate(() => window.__deliveryTest.sent.map(args => args[5]))).toEqual([id]);
    expect(await page.evaluate(async () => (await window.__deliveryTest.readCache()).map(m => [m.id, m.isPending]))).toEqual([[id, false]]);
  });
}

test('rechecks connectivity after waiting for another tab to release the outbox lock', async ({ page }) => {
  await page.goto(fixture);
  await expect.poll(() => page.evaluate(() => typeof window.__deliveryTest?.queue)).toBe('function');
  const id = 'held';
  const lock = 'coiny-offline:delivery-self:' + id;
  await page.evaluate(async (lock) => {
    const gate = new Promise(resolve => { window.__releaseConnectivityLock = resolve; });
    await new Promise(resolve => { void navigator.locks.request(lock, async () => { resolve(); await gate; }); });
  }, lock);
  await page.evaluate((id) => window.__deliveryTest.queue([{ queueId: id, optimisticId: id, chatId: 'group',
    senderId: 'delivery-self', text: 'held offline', isPending: true }]), id);
  await expect.poll(() => page.evaluate(async lock => (await navigator.locks.query()).pending.some(row => row.name === lock), lock)).toBe(true);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    window.__releaseConnectivityLock();
  });
  await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.online)).toBe(false);
  expect(await page.evaluate(() => window.__deliveryTest.attempts.length)).toBe(0);
  expect(await page.evaluate(() => window.__deliveryTest.state.queue.map(row => row.queueId))).toEqual([id]);
  await page.evaluate(() => window.__deliveryTest.online(true));
  await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.queue.length)).toBe(0);
  expect(await page.evaluate(() => window.__deliveryTest.sent.map(args => args[5]))).toEqual([id]);
});
