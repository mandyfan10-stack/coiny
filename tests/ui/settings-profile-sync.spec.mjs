import { test, expect } from '@playwright/test';

// These cases exercise concurrent writes, not transition timing.
test.use({ reducedMotion: 'reduce' });
// Loading the real settings fixture on a busy WebKit worker can take most
// of one test window; keep assertion timeouts and the enclosing CI gate intact.
test.slow(({ browserName }) => browserName === 'webkit', 'Headless WebKit settings fixture under load');

test.beforeEach(async ({ page }) => {
  // Leave the loopback Vite asset stream alone: proxying every module
  // through the test runner is especially expensive in headless WebKit.
  const external = /^(?:https?|wss?):\/\/(?!(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$))/i;
  await page.routeWebSocket(external, socket => socket.close());
  await page.route(external, route => route.abort());
  await page.goto('/tests/ui/settings-fixture.html');
  await page.waitForFunction(() => window.__settingsTest?.open);
  await page.evaluate(() => window.__settingsTest.open('profile'));
});

test('saving a name does not revert a newer bio while the request is in flight', async ({ page }) => {
  await page.locator('#name-input').fill('Новое имя');
  await page.getByRole('button', { name: 'Сохранить профиль' }).click();
  await page.evaluate(() => {
    const harness = window.__settingsTest;
    harness.setUser(user => ({ ...user, bio: 'Описание с другого устройства' }));
    harness.resolve(0);
  });
  await expect(page.getByRole('status')).toHaveText('Профиль сохранён.');
  const saved = await page.evaluate(() => {
    const { user, requests } = window.__settingsTest;
    return { name: user.name, bio: user.bio, fields: requests[0].fields };
  });
  expect(saved).toEqual({ name: 'Новое имя', bio: 'Описание с другого устройства', fields: { name: 'Новое имя' } });
  await expect(page.locator('#bio-input')).toHaveValue('Описание с другого устройства');
  await expect(page.getByRole('button', { name: 'Сохранить профиль' })).toBeDisabled();
});

test('an empty bio is a real edit; a reverted name follows the saved profile', async ({ page }) => {
  const name = page.locator('#name-input');
  await name.fill('Передумал');
  await name.fill('Тестовый пользователь');
  await page.locator('#bio-input').fill('');
  await page.evaluate(() => window.__settingsTest.setUser(user => ({ ...user, name: 'Имя с другого устройства' })));
  await expect(name).toHaveValue('Имя с другого устройства');
  await expect(page.locator('#bio-input')).toHaveValue('');
  await page.getByRole('button', { name: 'Сохранить профиль' }).click();
  await page.evaluate(() => window.__settingsTest.resolve(0, 'Не удалось сохранить'));
  await expect(page.getByRole('alert')).toHaveText('Не удалось сохранить');
  await expect(page.locator('#bio-input')).toHaveValue('');
  await page.getByRole('button', { name: 'Сохранить профиль' }).click();
  await page.evaluate(() => window.__settingsTest.resolve(1));
  await expect(page.getByRole('status')).toHaveText('Профиль сохранён.');
  expect(await page.evaluate(() => window.__settingsTest.requests.map(request => request.fields))).toEqual([{ bio: '' }, { bio: '' }]);
});
