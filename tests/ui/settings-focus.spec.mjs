import { test, expect } from '@playwright/test';

test('settings receive focus after delayed visibility in reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/tests/ui/settings-fixture.html');
  // Reproduce a browser frame where the open class precedes actual visibility.
  await page.addStyleTag({ content: '.settings-dialog-overlay { transition: visibility 0s linear 180ms !important; }' });
  await page.getByRole('button', { name: 'Открыть настройки', exact: true }).click();
  const close = page.getByRole('button', { name: 'Закрыть настройки' });
  await expect(close).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.settings-dialog')).toContainText('Профиль');
  expect(await page.locator('.settings-dialog').evaluate(node => node.contains(document.activeElement))).toBe(true);
});

test('closing before visibility cancels deferred focus and reopening works', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/tests/ui/settings-fixture.html');
  await page.addStyleTag({ content: '.settings-dialog-overlay { transition: visibility 0s linear 500ms !important; }' });
  const trigger = page.getByRole('button', { name: 'Открыть настройки', exact: true });
  await trigger.click();
  await expect(page.locator('.settings-dialog-overlay')).toHaveClass(/open/);
  await page.evaluate(() => window.__settingsTest.ui.setIsSettingsOpen(false));
  await expect(page.locator('.settings-dialog')).toHaveCount(0);
  await trigger.focus();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(page.getByRole('button', { name: 'Закрыть настройки' })).toBeFocused();
});

test('cache clear reports an aborted write and can retry without losing the original count', async ({page}) => {
  await page.goto('/tests/ui/settings-fixture.html');
  await page.waitForFunction(() => window.__settingsTest?.open);
  await page.evaluate(async () => {
    await window.__settingsTest.seedCache();
    window.__settingsTest.open('storage');
  });
  const button = page.getByRole('button',{name:'Очистить кэш'});
  await expect(button).toBeEnabled();
  await page.evaluate(() => {
    const real = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(...args) {
      const t = real.apply(this,args);
      if (args[1] === 'readwrite') {
        IDBDatabase.prototype.transaction = real;
        queueMicrotask(() => t.abort());
      }
      return t;
    };
  });
  await button.click();
  await expect(page.getByText('Не удалось очистить кэш.')).toBeVisible();
  await expect(page.getByText('Кэш очищен.')).toHaveCount(0);
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByText('Кэш очищен.')).toBeVisible();
  await expect(button).toBeDisabled();
});

test('missing device storage is displayed as unavailable rather than an empty cache', async ({page}) => {
  await page.goto('/tests/ui/settings-fixture.html');
  await page.waitForFunction(() => window.__settingsTest?.open);
  await page.evaluate(() => { Object.defineProperty(window,'indexedDB',{value:undefined,configurable:true}); window.__settingsTest.open('storage'); });
  await expect(page.getByText('Хранилище недоступно.')).toBeVisible();
  await expect(page.getByText('Недоступно',{exact:true})).toHaveCount(3);
});

test('settings remain open on logout failure and close after a successful retry', async ({page}) => {
  await page.goto('/tests/ui/settings-fixture.html');
  await page.waitForFunction(() => window.__settingsTest?.open);
  await page.evaluate(() => {window.__settingsTest.logoutError=true; window.__settingsTest.open();});
  await expect(page.getByRole('dialog')).toBeVisible();
  const exit = page.getByRole('button',{name:'Выйти из аккаунта'});
  page.on('dialog', dialog => dialog.accept());
  await exit.click();
  await expect(page.getByRole('alert')).toHaveText('Не удалось выйти из аккаунта. Попробуйте ещё раз.');
  await page.evaluate(() => {window.__settingsTest.logoutError=false;});
  await exit.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => window.__settingsTest.loggedOut)).toBe(true);
});

test('reduced-motion settings open without waiting for animation frames', async ({page}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.routeWebSocket(/^wss?:/, route => {
    if (['localhost', '127.0.0.1'].includes(new URL(route.url()).hostname)) route.connectToServer(); else route.close();
  });
  await page.route(/^https?:/, route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  await page.goto('/tests/ui/settings-fixture.html');
  const opener = page.getByRole('button', { name: 'Открыть настройки', exact: true });
  await opener.focus();
  // Simulate a throttled renderer: there is no entry animation to paint.
  await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
  await opener.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Закрыть настройки' })).toBeFocused();
});
