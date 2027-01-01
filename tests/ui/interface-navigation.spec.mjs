import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function ready(page, query = '') {
  await page.goto('/tests/ui/interface-fixture.html' + query);
  await expect.poll(() => page.evaluate(() => Boolean(window.__interfaceTest))).toBe(true);
}

const back = page => page.evaluate(() => window.handleAndroidBackButton());

test('mobile search does not retain a previous account filter', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, '?list');
  await page.getByRole('button', { name: 'Поиск чатов', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Поиск чатов и сообщений' }).fill('Анна');
  await page.evaluate(() => window.__interfaceTest.setUser(user => ({ ...user, id: 'another-account' })));
  await expect(page.locator('.sidebar-search input')).toBeHidden();
  await expect(page.locator('.sidebar-search input')).toHaveValue('');
  await expect(page.locator('[data-chat-id="design"]')).toBeVisible();
  expect(await back(page)).toBe(false);
});

test('Android Back closes mobile list search and restores the full list and focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, '?list');
  const trigger = page.getByRole('button', { name: 'Поиск чатов', exact: true });
  const search = page.getByRole('searchbox', { name: 'Поиск чатов и сообщений' });
  await trigger.click();
  await search.fill('Анна');
  await expect(page.locator('[data-chat-id="design"]')).toHaveCount(0);
  expect(await back(page)).toBe(true);
  await expect(search).toBeHidden();
  await expect(page.locator('.sidebar-search input')).toHaveValue('');
  await expect(trigger).toBeFocused();
  await expect(page.locator('[data-chat-id="design"]')).toBeVisible();
  expect(await back(page)).toBe(false);
});

test('Back from a search result returns to search before closing it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, '?list');
  await page.getByRole('button', { name: 'Поиск чатов', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Поиск чатов и сообщений' });
  await search.fill('Дизайн');
  await page.locator('[data-chat-id="design"]').press('Enter');
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
  expect(await back(page)).toBe(true);
  await expect(search).toBeVisible();
  await expect(search).toHaveValue('Дизайн');
  await expect(search).toBeFocused();
  expect(await back(page)).toBe(true);
  await expect(search).toBeHidden();
});

test('Back closes the media viewer before the chat or its info pane', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  await page.locator('[data-message-id="photo"] .bubble-media-open').click();
  const viewer = page.getByRole('dialog', { name: 'Просмотр изображения' });
  await expect(viewer).toBeVisible();
  expect(await back(page)).toBe(true);
  await expect(viewer).toHaveCount(0);
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');

  await page.getByRole('button', { name: 'Информация', exact: true }).click();
  await page.getByRole('button', { name: 'Вложение 1', exact: true }).click();
  await expect(viewer).toBeVisible();
  expect(await back(page)).toBe(true);
  await expect(viewer).toHaveCount(0);
  await expect(page.locator('.chat-info.open')).toBeVisible();
  expect(await back(page)).toBe(true);
  await expect(page.locator('.chat-info.open')).toHaveCount(0);
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
});

test('photo viewer traps both Tab directions and returns focus without closing the chat', async ({ page }) => {
  await ready(page);
  const trigger = page.locator('[data-message-id="photo"] .bubble-media-open');
  await trigger.focus();
  await trigger.press('Enter');
  const close = page.getByRole('button', { name: 'Закрыть просмотр' });
  await expect(close).toBeFocused();
  for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    await expect(close).toBeFocused();
  }
  // Programmatic focus also cannot reach the interface underneath the modal.
  await page.locator('.chat-header [aria-label="Поиск в чате"]').focus();
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.chat-image-viewer')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
});

test('closed info cannot receive Tab or programmatic focus and becomes accessible when open', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await ready(page);
  const info = page.locator('.chat-info');
  await page.getByRole('button', { name: 'Голосовое сообщение', exact: true }).focus();
  for (let index = 0; index < 8; index++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement.closest('.chat-info')))).toBe(false);
  }
  await info.locator('.info-icon-btn').first().evaluate(node => node.focus());
  expect(await page.evaluate(() => Boolean(document.activeElement.closest('.chat-info')))).toBe(false);
  await page.getByRole('button', { name: 'Информация', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Закрыть информацию' })).toBeVisible();
  await page.getByRole('button', { name: 'Закрыть информацию' }).focus();
  await expect(page.getByRole('button', { name: 'Закрыть информацию' })).toBeFocused();
});

async function openOverlay(page, trigger, name) {
  await trigger.focus();
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('drawer owns keyboard focus, wraps both ways and restores the menu opener', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await ready(page, '?list');
  const trigger = page.locator('.sidebar-menu-trigger');
  const dialog = await openOverlay(page, trigger, 'Главное меню');
  const close = dialog.getByRole('button', { name: 'Закрыть меню' });
  await expect(close).toBeFocused();
  const avatar = dialog.getByRole('button', { name: 'Загрузить фото профиля' });
  await avatar.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('switch')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(avatar).toBeFocused();
  await page.getByRole('button', { name: 'Поиск чатов', exact: true }).focus();
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(dialog).toHaveCount(0);
  expect(await page.locator('.drawer-container').evaluate(node => node.closest('[inert]') !== null)).toBe(true);
});

test('drawer hands focus to a newly opened dialog', async ({ page }) => {
  await ready(page, '?list');
  const dialog = await openOverlay(page, page.locator('.sidebar-menu-trigger'), 'Главное меню');
  await dialog.getByRole('button', { name: 'Создать группу' }).press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.locator('.new-chat-container').evaluate(node => node.contains(document.activeElement))).toBe(true);
});

test('story keeps focus inside, respects native Space and restores the opener from its reply field', async ({ page }) => {
  await ready(page, '?list');
  const trigger = page.getByRole('button', { name: /^История / }).first();
  const dialog = await openOverlay(page, trigger, 'Просмотр истории');
  const pause = dialog.getByRole('button', { name: 'Пауза', exact: true });
  await expect(pause).toBeFocused();
  await page.keyboard.press('Space');
  await expect(dialog.getByRole('button', { name: 'Воспроизвести', exact: true })).toBeFocused();
  const reply = dialog.getByRole('textbox', { name: 'Ответить на историю' });
  await page.keyboard.press('Shift+Tab');
  await expect(reply).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Воспроизвести', exact: true })).toBeFocused();
  await reply.fill('Проверка');
  await page.keyboard.press('ArrowLeft');
  await expect(reply).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(dialog).toHaveCount(0);
  expect(await page.locator('.story-container').evaluate(node => node.closest('[inert]') !== null)).toBe(true);
  await trigger.press('Enter');
  const close = page.getByRole('dialog', { name: 'Просмотр истории' }).getByRole('button', { name: 'Закрыть', exact: true });
  await close.press('Space');
  await expect(trigger).toBeFocused();
});

test('pasted chat queries trim outer whitespace and preserve an address inside message text', async ({ page }) => {
  await ready(page, '?list');
  await page.evaluate(() => window.__interfaceTest.setChats(chats => chats.map(chat =>
    chat.id === 'design' ? { ...chat, messages: [...chat.messages, { id: 'mail', text: 'design@example.test', senderId: 'peer',
      timestamp: '2026-10-18T10:00:00Z' }] } : chat
  )));
  const search = page.getByRole('searchbox', { name: 'Поиск чатов и сообщений' });
  if (!(await search.isVisible())) await page.getByRole('button', { name: 'Поиск чатов', exact: true }).click();
  await search.fill('  аНнА  ');
  await expect(page.locator('[data-chat-id]')).toHaveCount(1);
  await expect(page.locator('[data-chat-id="anna"]')).toBeVisible();
  await search.fill('design@example.test');
  await expect(page.locator('[data-chat-id="design"]')).toBeVisible();
  await expect(page.locator('[data-chat-id]')).toHaveCount(1);
});

test('a pending attachment belongs to its composer visit, not the next chat', async ({ page }) => {
  await ready(page, '?mock=1');
  // Hold real FileReader operations at the mock storage boundary (no account or server).
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL;
    window.__pendingReads = [];
    FileReader.prototype.readAsDataURL = function(file) {
      window.__pendingReads.push(() => new Promise(resolve => {
        this.addEventListener('loadend', () => resolve(), { once: true });
        read.call(this, file);
      }));
    };
  });
  const attach = page.getByRole('button', { name: 'Прикрепить фото, видео или аудио' });
  const mic = page.getByRole('button', { name: 'Голосовое сообщение', exact: true });
  const file = page.locator('.chat-footer-input input[type=file]');
  const image = { name: 'sample.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6vgAAAABJRU5ErkJggg==', 'base64') };
  await file.setInputFiles(image);
  await expect(attach).toBeDisabled();
  await page.evaluate(() => window.__interfaceTest.select('team'));
  await expect(page.locator('.chat-header-title')).toHaveText('Команда Coiny');
  await expect(attach).toBeEnabled();
  await expect(mic).toBeEnabled();

  await file.setInputFiles(image);
  await expect(attach).toBeDisabled();
  await expect.poll(() => page.evaluate(() => window.__pendingReads.length)).toBe(2);
  // Let the abandoned file finish while the new conversation is still uploading.
  await page.evaluate(() => window.__pendingReads.shift()());
  await expect(attach).toBeDisabled();
  await expect(mic).toBeDisabled();
  await expect(page.locator('.message-row')).toHaveCount(1);

  await page.evaluate(() => window.__pendingReads.shift()());
  await expect(page.locator('.message-row')).toHaveCount(2);
  await expect(attach).toBeEnabled();
  await page.evaluate(() => window.__interfaceTest.select('design'));
  await expect(page.locator('.message-row')).toHaveCount(6);
});

test('composer grows for multiline input, stays bounded and shrinks after sending', async ({ page }) => {
  await ready(page);
  const box = page.getByRole('textbox', { name: 'Сообщение', exact: true });
  const height = () => box.evaluate(el => el.clientHeight);
  const initial = await height();
  await box.fill('первая строка');
  await box.press('Shift+Enter');
  await box.pressSequentially('2');
  await expect(box).toHaveValue('первая строка\n2');
  await expect.poll(height).toBeGreaterThan(initial + 10);
  const long = Array.from({ length: 16 }, (_, i) => `строка ${i + 1}`).join('\n');
  await box.fill(long);
  await expect.poll(height).toBeLessThanOrEqual(132);
  expect(await box.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  const send = page.getByRole('button', { name: 'Отправить', exact: true });
  await expect(send).toBeInViewport();
  await send.click();
  await expect(box).toHaveValue('');
  await expect.poll(height).toBe(initial);
  await expect(page.locator('.message-row').filter({ hasText: 'строка 16' })).toHaveCount(1);
});

test('composer wraps long drafts without horizontal overflow and restores their height per chat', async ({ page }) => {
  await ready(page);
  const box = page.getByRole('textbox', { name: 'Сообщение', exact: true });
  const height = () => box.evaluate(el => el.clientHeight);
  const empty = await height();
  const text = 'длинноеслово'.repeat(70);
  await box.fill(text);
  await expect.poll(height).toBeGreaterThan(empty + 20);
  const grown = await height();
  expect(await box.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.evaluate(() => window.__interfaceTest.select('saved'));
  await expect(box).toHaveValue('');
  await expect.poll(height).toBe(empty);
  await page.evaluate(() => window.__interfaceTest.select('design'));
  await expect(box).toHaveValue(text);
  await expect.poll(height).toBe(grown);
  await box.fill('коротко');
  await expect.poll(height).toBe(empty);
});

for (const activation of ['keyboard', 'pointer']) {
  test(`composer accepts the next line of typing after ${activation} send`, async ({ page }) => {
    await ready(page);
    const box = page.getByRole('textbox', { name: 'Сообщение', exact: true });
    const send = page.getByRole('button', { name: 'Отправить', exact: true });
    await box.fill('первое сообщение');
    if (activation === 'keyboard') {
      await send.focus();
      await page.keyboard.press('Enter');
    } else await send.click();
    await expect(box).toHaveValue('');
    await expect(box).toBeFocused();
    await page.keyboard.type('next');
    await expect(box).toHaveValue('next');
    await expect(page.locator('.message-row').filter({ hasText: 'первое сообщение' })).toHaveCount(1);
  });
}

for (const [type, title, action] of [
  ['personal', 'Новый чат', 'Создать чат'],
  ['group', 'Создать группу', 'Создать группу'],
  ['channel', 'Создать канал', 'Создать канал']
]) {
  const start = async page => {
    await ready(page, '?list');
    if (type !== 'personal') await page.locator('.sidebar-menu-trigger').click();
    await page.getByRole('button', { name: type === 'personal' ? /^(Новый|Создать) чат$/ : action, exact: true }).click();
    const modal = page.getByRole('dialog', { name: title, exact: true });
    await expect(modal).toBeVisible();
    return modal;
  };

  test(`new-chat ${type}: failed profile lookup can retry without losing the query`, async ({ page }) => {
    const modal = await start(page);
    const input = modal.getByRole('searchbox', { name: 'Поиск пользователей' });
    // Drive only the fixture's search boundary. Nothing is sent to Supabase.
    await page.evaluate(async () => {
      const { dataService } = await import('/src/services/dataLayer.js');
      const original = dataService.searchProfiles;
      const calls = window.__lookupCalls = [];
      dataService.searchProfiles = async (q, ...rest) => {
        calls.push(q);
        if (calls.length === 1) throw Error('fixture offline');
        return q === 'нет' ? [] : original(q, ...rest);
      };
    });
    await input.fill('@anna');
    await expect(modal.getByRole('alert')).toContainText('Не удалось');
    await expect(modal.getByText(/не найден/i)).toHaveCount(0);
    await modal.getByRole('button', { name: 'Повторить поиск' }).click();
    await expect(input).toHaveValue('@anna');
    await expect(modal.getByRole('button', { name: /Анна.*@anna/ })).toBeVisible();
    expect(await page.evaluate(() => window.__lookupCalls)).toEqual(['anna', 'anna']);
    await input.fill('нет');
    await expect(modal.getByText(/не найден/i)).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Повторить поиск' })).toHaveCount(0);
  });

  if (type !== 'personal') test(`new-chat ${type}: committing a name or invite IME candidate does not create the chat`, async ({ page, context, browserName }) => {
    await page.routeWebSocket(/.*/, () => {});
    await page.route(/^https?:/, route => ['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    const modal = await start(page);
    const name = modal.getByRole('textbox');
    const lookup = modal.getByRole('searchbox');
    for (const field of [name, lookup]) {
      await field.focus();
      if (browserName === 'chromium') {
        const ime = await context.newCDPSession(page);
        try {
          await ime.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
          await field.press('Enter');
          expect(await page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat'))).toEqual([]);
          await ime.send('Input.insertText', { text: '日本' });
          await expect(field).toHaveValue('日本');
        } finally { await ime.detach(); }
      } else {
        // WebKit's OS candidate window cannot be driven in this harness.
        await field.fill('にほ');
        for (const signal of [{ isComposing:true }, { keyCode:229 }]) {
          const canceled = await field.evaluate((el, flags) => !el.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter', ...flags, bubbles: true, cancelable: true,
          })), signal);
          expect(canceled).toBe(true);
        }
        await field.fill('日本');
      }
    }
    await lookup.press('Enter');
    await expect(modal).toBeVisible();
    await name.fill('日本語');
    await name.press('Enter');
    const creations = await page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat'));
    expect(creations.map(r => [r.name, r.type])).toEqual([['日本語', type]]);
  });

  test(`new-chat ${type}: canceling an IME candidate does not discard the dialog`, async ({ page }) => {
    await page.routeWebSocket(/.*/, () => {});
    await page.route(/^https?:/, route => ['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    const modal = await start(page);
    const field = type === 'personal' ? modal.getByRole('searchbox') : modal.getByRole('textbox');
    await field.fill('にほ');
    for (const signal of [{ isComposing: true }, { keyCode: 229 }]) {
      await field.dispatchEvent('keydown', { key: 'Escape', ...signal });
      await expect(modal).toBeVisible();
      await expect(field).toHaveValue('にほ');
      await expect(field).toBeFocused();
    }
    await field.press('Escape');
    await expect(modal).toBeHidden();
  });

  if (type !== 'personal') test(`new-chat ${type}: searching for members never implicitly publishes an empty group or channel`, async ({ page }) => {
    const modal = await start(page);
    const input = modal.getByRole('searchbox');
    await modal.getByRole('textbox').fill('Учебный чат');
    await input.fill('anna');
    await input.press('Enter');
    await expect(modal).toBeVisible();
    await expect(input).toBeFocused();
    expect(await page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat'))).toHaveLength(0);
    const anna = modal.getByRole('button', { name: /Анна.*@anna/ });
    await anna.focus();
    await page.keyboard.press('Space');
    await expect(input).toBeFocused();
    const remove = modal.getByRole('button', { name: 'Убрать из списка: Анна' });
    await expect(remove).toBeVisible();
    await input.fill('oleg');
    await modal.getByRole('button', { name: /Олег.*@oleg/ }).click();
    await remove.click();
    await expect(input).toBeFocused();
    await modal.getByRole('button', { name: action, exact: true }).click();
    const creations = await page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat'));
    expect(creations).toHaveLength(1);
    expect(creations[0]).toMatchObject({ name: 'Учебный чат', type, members: ['preview-oleg'] });
  });
}

test('new-chat group: rejecting an abandoned lookup cannot hide newer members', async ({ page }) => {
  await ready(page, '?list');
  await page.locator('.sidebar-menu-trigger').click();
  await page.getByRole('button', { name: 'Создать группу', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Создать группу' });
  await page.evaluate(async () => {
    const { dataService } = await import('/src/services/dataLayer.js');
    const original = dataService.searchProfiles;
    dataService.searchProfiles = (query, ...args) => query === 'old'
      ? new Promise((_, reject) => { window.__rejectOldLookup = () => reject(Error('fixture: superseded')); })
      : original(query, ...args);
  });
  const input = modal.getByRole('searchbox');
  await input.fill('old');
  await expect.poll(() => page.evaluate(() => typeof window.__rejectOldLookup)).toBe('function');
  await input.fill('anna');
  const result = modal.getByRole('button', { name: /Анна.*@anna/ });
  await expect(result).toBeVisible();
  await page.evaluate(() => window.__rejectOldLookup());
  await expect(result).toBeVisible();
  await expect(modal.getByRole('alert')).toHaveCount(0);
});

test('Android Back dismisses a story from the chat list without exiting Coiny', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, '?list');
  const opener = page.getByRole('button', { name: 'История Анна' });
  await opener.press('Enter');
  const viewer = page.getByRole('dialog', { name: 'Просмотр истории' });
  await expect(viewer).toBeVisible();
  await viewer.getByRole('button', { name: 'Пауза' }).click();
  expect(await back(page)).toBe(true);
  await expect(viewer).toHaveCount(0);
  await expect(opener).toBeFocused();
  // The closing viewer stays mounted for an animation but cannot swallow another Back.
  expect(await back(page)).toBe(false);
});

test('Android Back dismisses a story before navigating away from an open chat on a wide screen', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await ready(page);
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
  const opener = page.getByRole('button', { name: 'История Анна' });
  await opener.press('Enter');
  const viewer = page.getByRole('dialog', { name: 'Просмотр истории' });
  await expect(viewer).toBeVisible();
  await viewer.getByRole('button', { name: 'Пауза' }).click();
  expect(await back(page)).toBe(true);
  await expect(viewer).toHaveCount(0);
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
  expect(await back(page)).toBe(true);
  await expect(page.locator('.app-container')).not.toHaveClass(/active-chat-selected/);
});

test('a story published in the local demo closes with Android Back at the app root', async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await page.addInitScript(() => {
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('No test camera', 'NotFoundError'); };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?mock=1');
  await page.getByRole('button', { name: /Быстрый вход в демо-режим/ }).click();
  const ownStory = page.getByRole('button', { name: 'Моя история', exact: true });
  await ownStory.click();
  const studio = page.locator('.story-studio-overlay.open');
  await studio.locator('input[type=file]').setInputFiles('public/logo192.png');
  await studio.locator('input.story-caption-input').fill('Локальная история');
  await studio.getByTitle('Опубликовать историю').click();
  await expect(studio).toHaveCount(0);
  await ownStory.click();
  await page.getByRole('button', { name: 'Посмотреть', exact: true }).click();
  const viewer = page.getByRole('dialog', { name: 'Просмотр истории' });
  await expect(viewer).toContainText('Локальная история');
  await expect(viewer.getByRole('img', { name: 'Локальная история' })).toHaveJSProperty('naturalWidth', 192);
  await viewer.getByRole('button', { name: 'Пауза' }).click();
  expect(await back(page)).toBe(true);
  await expect(viewer).toHaveCount(0);
  expect(await back(page)).toBe(false);
});

async function isolateGroupRegression(context) {
  const local = url => ['localhost', '127.0.0.1'].includes(new URL(url).hostname);
  await context.route(/^https?:/, route => local(route.request().url()) ? route.continue() : route.abort());
  await context.routeWebSocket(/^wss?:/, route => { if (local(route.url())) route.connectToServer(); else route.close(); });
}

test('different pending group settings merge and delayed leave never closes another chat', async ({ page, context }) => {
  await isolateGroupRegression(context);
  await ready(page, '?surface=group-preferences');
  await page.evaluate(async () => {
    const { dataService } = await import('/src/services/dataLayer.js');
    window.__saveGroup = [];
    dataService.updateChatSettings = (_id, field, value) => new Promise(resolve => {
      window.__saveGroup.push(() => resolve({ [field]: value }));
    });
    dataService.deleteChat = () => new Promise(resolve => { window.__finishGroupLeave = resolve; });
    window.__interfaceTest.setChats(old => old.map(c => c.id === 'design'
      ? { ...c, createdBy: 'preview-self', settings: { ...c.settings, only_admins_can_post: false, allow_media: true } }
      : c));
    window.__interfaceTest.openInfo();
  });
  const panel = page.locator('aside.chat-info.open');
  // Exercise native DOM activation here: the race is independent of panel
  // scrolling, which is covered by the other pointer/navigation tests.
  await panel.getByRole('button', { name: 'Настройки', exact: true }).evaluate(button => button.click());
  const post = page.getByRole('switch', { name: 'Только администраторы могут писать' });
  const media = page.getByRole('switch', { name: 'Разрешить отправку медиа' });
  await post.evaluate(input => input.click());
  await expect(post).toBeDisabled();
  await media.evaluate(input => input.click());
  await expect(media).toBeDisabled();
  await expect.poll(() => page.evaluate(() => window.__saveGroup.length)).toBe(1);
  await page.evaluate(() => window.__saveGroup.shift()());
  await expect.poll(() => page.evaluate(() => window.__saveGroup.length)).toBe(1);
  await page.evaluate(() => window.__saveGroup.shift()());
  await expect(post).toBeChecked();
  await expect(media).not.toBeChecked();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Удалить группу' }).evaluate(button => button.click());
  await expect.poll(() => page.evaluate(() => typeof window.__finishGroupLeave)).toBe('function');
  await page.evaluate(() => { window.__interfaceTest.select('team'); window.__interfaceTest.openInfo(); });
  await expect(page.locator('.chat-header-title')).toHaveText('Команда Coiny');
  await page.evaluate(() => window.__finishGroupLeave());
  await expect(page.locator('[data-chat-id="design"]')).toHaveCount(0);
  await expect(page.locator('.chat-header-title')).toHaveText('Команда Coiny');
  await expect(panel).toBeVisible();
});

test('sidebar distinguishes failed global search from an empty result and retries unchanged term', async ({ page, context }) => {
  await isolateGroupRegression(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, '?list');
  await page.evaluate(async () => {
    const { dataService } = await import('/src/services/dataLayer.js');
    let calls = 0;
    dataService.searchProfiles = async () => { if (!calls++) throw Error('fixture:offline'); return []; };
  });
  await page.getByRole('button', { name: 'Поиск чатов', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Поиск чатов и сообщений' }).fill('alex');
  await expect(page.getByRole('alert')).toHaveText('Не удалось выполнить поиск.');
  await expect(page.getByText('Пользователи не найдены', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Повторить поиск' }).click();
  await expect(page.getByText('Пользователи не найдены', { exact: true })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Поиск чатов и сообщений' })).toHaveValue('alex');
});

test('backgrounding a story preserves its remaining viewing time and manual pause', async ({ page }) => {
  await page.routeWebSocket(/.*/, () => {});
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await ready(page, '?list&surface=story-playback');
  await page.clock.install();
  const setHidden = hidden => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await page.getByRole('button', { name: 'История Анна' }).first().click();
  const viewer = page.getByRole('dialog', { name: 'Просмотр истории' });
  const caption = viewer.locator('.story-caption');
  await expect(caption).toHaveText('Рабочее место');
  await expect(viewer.locator('.story-img')).toBeVisible();

  await page.clock.fastForward(2500);
  await setHidden(true);
  await page.clock.fastForward(7000);
  await expect(caption).toHaveText('Рабочее место');
  await setHidden(false);
  await page.clock.fastForward(800);
  await expect(caption).toHaveText('Рабочее место');
  await page.clock.fastForward(2500);
  await expect(caption).toHaveText('Вторая история');

  await viewer.getByRole('button', { name: 'Пауза', exact: true }).click();
  await setHidden(true);
  await page.clock.fastForward(7000);
  await setHidden(false);
  await page.clock.fastForward(7000);
  await expect(caption).toHaveText('Вторая история');
  await viewer.getByRole('button', { name: 'Воспроизвести', exact: true }).click();
  await page.clock.fastForward(5100);
  await expect(viewer).toHaveCount(0);
});

// No realtime backend is needed here. Do not let Vite's development reload
// replace the rendered fixture between opening the settings panel and typing.
async function readySearchLayer(page) {
  await page.routeWebSocket(/.*/, () => {});
  await page.route(/^https?:/, route => {
    const local = ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname);
    return local ? route.continue() : route.abort();
  });
  await ready(page);
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
}

test('chat find shortcut leaves the foreground settings dialog and its keyboard focus alone', async ({ page }) => {
  await readySearchLayer(page);
  await page.evaluate(() => window.__interfaceTest.openSettings('profile'));
  const close = page.getByRole('button', { name: 'Закрыть настройки' });
  await expect(close).toBeFocused();
  const name = page.locator('#name-input');
  await name.focus();
  await page.keyboard.press('Control+f');
  await expect(page.getByTestId('chat-search-bar')).toHaveCount(0);
  await expect(name).toBeFocused();
  await close.click();
  await expect(close).toHaveCount(0);
  await page.keyboard.press('Control+f');
  await expect(page.getByTestId('chat-search-input')).toBeFocused();
});

test('Escape in settings preserves an existing chat search and its query', async ({ page }) => {
  await readySearchLayer(page);
  await page.getByRole('button', { name: 'Поиск в чате', exact: true }).click();
  const search = page.getByTestId('chat-search-input');
  await search.fill('обеда');
  await page.evaluate(() => window.__interfaceTest.openSettings());
  await expect(page.getByRole('button', { name: 'Закрыть настройки' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Закрыть настройки' })).toHaveCount(0);
  await expect(search).toHaveValue('обеда');
});

test('Android Back dismisses in-chat search before leaving the conversation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await readySearchLayer(page);
  const trigger = page.getByRole('button', { name: 'Поиск в чате', exact: true });
  await trigger.click();
  const input = page.getByTestId('chat-search-input');
  await input.fill('обеда');
  await expect(page.getByTestId('chat-search-counter')).toHaveText('1 из 1');
  expect(await back(page)).toBe(true);
  await expect(input).toHaveCount(0);
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
  await expect(trigger).toBeFocused();
  expect(await back(page)).toBe(true);
  await expect(page.locator('.chat-header-title')).toHaveCount(0);
});

for (const [layout, size] of [
  ['desktop', { width: 1440, height: 900 }],
  ['landscape', { width: 844, height: 390 }],
  ['portrait', { width: 390, height: 844 }]
]) {
  test(`story taps use the card edges in ${layout}`, async ({ page, hasTouch }) => {
    await page.setViewportSize(size);
    await page.routeWebSocket(/.*/, () => {});
    await page.route(/^https?:/, route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    await ready(page, '?list&surface=story-playback');
    await page.getByRole('button', { name: 'История Анна' }).first().click();
    const card = page.getByRole('dialog', { name: 'Просмотр истории' });
    await card.getByRole('button', { name: 'Пауза', exact: true }).click();
    await expect(card.locator('.story-caption')).toHaveText('Рабочее место');
    // Tap the media rather than either arrow button. Centered cards are
    // narrower than the viewport on desktop and on landscape phones.
    const rect = await card.boundingBox();
    const tap = fraction => {
      const x = Math.round(rect.x + rect.width * fraction);
      const y = Math.round(rect.y + rect.height * 0.53);
      return hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    };
    await tap(0.75);
    await expect(card.locator('.story-caption')).toHaveText('Вторая история');
    await tap(0.25);
    await expect(card.locator('.story-caption')).toHaveText('Рабочее место');
  });
}

for (const shortcut of ['Control+f', 'Meta+f']) {
  test(`repeated ${shortcut} sends typing to in-chat search, not the composer`, async ({ page }) => {
    await readySearchLayer(page);
    const search = page.getByTestId('chat-search-input');
    const composer = page.getByRole('textbox', { name: 'Сообщение', exact: true });
    const rows = page.locator('.message-row');
    const before = await rows.count();
    await page.keyboard.press(shortcut);
    await expect(search).toBeFocused();
    await search.fill('обеда');
    await composer.fill('Неотправленный черновик');
    await page.keyboard.press(shortcut);
    await page.keyboard.type('x');
    await page.keyboard.press('Enter');
    await expect(rows).toHaveCount(before);
    await expect(composer).toHaveValue('Неотправленный черновик');
    await expect(search).toHaveValue('x');
    await expect(search).toBeFocused();
  });
}

for (const key of ['Enter', 'Escape']) {
  test(`IME ${key} belongs to in-chat query composition, not search navigation`, async ({ page }) => {
    await readySearchLayer(page);
    await page.keyboard.press('Control+f');
    const search = page.getByTestId('chat-search-input');
    const counter = page.getByTestId('chat-search-counter');
    await search.fill('о');
    const before = await counter.innerText();
    expect(before).toMatch(/^1 из [2-9]$/);
    // Browser-level event with the IME bit. Native input-method candidate
    // windows themselves are outside Playwright's control.
    const notCanceled = await search.evaluate((el, key) => el.dispatchEvent(
      new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true })), key);
    expect(notCanceled).toBe(true);
    await expect(search).toBeFocused();
    await expect(counter).toHaveText(before);
    await search.press(key);
    if (key === 'Escape') await expect(search).toHaveCount(0);
    else await expect(counter).not.toHaveText(before);
  });
}

for (const earlierSucceeded of [true, false]) {
  test(`late managed chat ${earlierSucceeded ? 'success' : 'failure'} cannot take over a newer creation dialog`, async ({ page }) => {
    await ready(page, '?list&surface=pending-creation');
    const start = async title => {
      await page.locator('.sidebar-menu-trigger').click();
      await page.getByRole('button', { name: title, exact: true }).click();
      return page.getByRole('dialog', { name: title, exact: true });
    };
    const first = await start('Создать группу');
    await first.locator('#groupName').fill('Старая группа');
    await first.getByRole('button', { name: 'Создать группу' }).click();
    await expect(first.getByRole('button', { name: 'Создание...' })).toBeDisabled();
    await first.getByRole('button', { name: 'Закрыть создание чата' }).click();

    const next = await start('Создать канал');
    await next.locator('#channelName').fill('Новый канал');
    if (!earlierSucceeded) await next.getByRole('button', { name: 'Создать канал' }).click();

    await page.evaluate(ok => window.__interfaceTest.settleCreation(ok), earlierSucceeded);
    if (earlierSucceeded) {
      // The server accepted the group: it belongs in the list, but must not take focus.
      await expect(page.locator('[data-chat-id="created-group"]')).toHaveCount(1);
      await expect(next.locator('#channelName')).toHaveValue('Новый канал');
      await expect(page.locator('.app-container')).not.toHaveClass(/active-chat-selected/);
      await next.getByRole('button', { name: 'Создать канал' }).click();
    } else {
      await expect(next.getByText('Не удалось создать группу. Повторите попытку.')).toHaveCount(0);
      await expect(next.getByRole('button', { name: 'Создание...' })).toBeDisabled();
      // A failure from the current attempt, on the other hand, is displayed and retryable.
      await page.evaluate(() => window.__interfaceTest.settleCreation(false));
      await expect(next.getByRole('alert')).toHaveText('Не удалось создать канал. Повторите попытку.');
      await expect(next.locator('#channelName')).toHaveValue('Новый канал');
      await next.getByRole('button', { name: 'Создать канал' }).click();
    }
    await page.evaluate(() => window.__interfaceTest.settleCreation(true));
    await expect(next).toBeHidden();
    await expect(page.locator('.app-container')).toHaveClass(/active-chat-selected/);
    await expect(page.locator('[data-chat-id="created-channel"]')).toHaveCount(1);
    await expect(page.locator('.chat-header-title')).toHaveText('Новый канал');
    expect(await page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat').map(r => r.type))).toEqual(earlierSucceeded ? ['group', 'channel'] : ['group', 'channel', 'channel']);
  });
}

async function openPendingPersonal(page) {
  await ready(page, '?list&surface=pending-creation');
  await page.getByRole('button', { name: /^(Новый|Создать) чат$/ }).click();
  const picker = page.getByRole('dialog', { name: 'Новый чат' });
  await picker.getByRole('searchbox').fill('anna');
  await picker.getByRole('button', { name: /Анна.*@anna/ }).click();
  await expect.poll(() => page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat').length)).toBe(1);
  return picker;
}

test('cancelled personal chat opening cannot replace a different conversation when it settles', async ({ page }) => {
  await openPendingPersonal(page);
  // Escape also works if a fast transition has already dismissed the picker.
  await page.keyboard.press('Escape');
  await page.locator('[data-chat-id="design"]').click();
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
  await page.evaluate(() => window.__interfaceTest.settleCreation(true));
  await expect(page.locator('[data-chat-id="created-personal"]')).toHaveCount(1);
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
  await expect(page.locator('.chat-info.open')).toHaveCount(0);
});

test('failed personal chat opening keeps the selected search available for a single retry', async ({ page }) => {
  const picker = await openPendingPersonal(page);
  await page.evaluate(() => window.__interfaceTest.settleCreation(false));
  await expect(picker.getByRole('alert')).toHaveText('Не удалось открыть личный чат. Повторите попытку.');
  await expect(picker.getByRole('searchbox')).toHaveValue('anna');
  const contact = picker.getByRole('button', { name: /Анна.*@anna/ });
  await contact.click();
  await expect(contact).toBeDisabled();
  await expect(picker.getByRole('status')).toHaveText('Открываем чат…');
  await page.evaluate(() => window.__interfaceTest.settleCreation(true));
  await expect(picker).toBeHidden();
  await expect(page.locator('.chat-header-title')).toHaveText('Анна');
  await expect(page.locator('.chat-info.open')).toHaveCount(1);
  expect(await page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat').map(r => r.name))).toEqual(['Анна', 'Анна']);
});

async function startGlobalContact(page) {
  await ready(page, '?list&surface=pending-creation');
  // Model a contact found on the server who has no existing local personal chat.
  await page.evaluate(() => window.__interfaceTest.setChats(rows => rows.filter(row => row.type !== 'personal')));
  const box = page.getByRole('searchbox', { name: 'Поиск чатов и сообщений' });
  if (!(await box.isVisible())) await page.getByRole('button', { name: 'Поиск чатов', exact: true }).click();
  await box.fill('anna');
  const contact = page.locator('.global-search-result').filter({ hasText: '@anna' });
  await contact.click();
  await expect.poll(() => page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat').length)).toBe(1);
  return { box, contact };
}

test('pending global contact cannot replace the conversation selected after leaving search', async ({ page }) => {
  const { box } = await startGlobalContact(page);
  await box.press('Escape');
  await page.locator('[data-chat-id="design"]').click();
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
  await page.evaluate(() => window.__interfaceTest.settleCreation(true));
  await expect(page.locator('[data-chat-id="created-personal"]')).toHaveCount(1);
  await expect(page.locator('.chat-header-title')).toHaveText('Дизайн приложения');
  await expect(page.locator('.chat-info.open')).toHaveCount(0);
});

test('failed global contact keeps the query and can retry from the same result', async ({ page }) => {
  const { box, contact } = await startGlobalContact(page);
  await page.evaluate(() => window.__interfaceTest.settleCreation(false));
  await expect(page.locator('.sidebar').getByRole('alert')).toHaveText('Не удалось открыть личный чат. Повторите попытку.');
  await expect(box).toHaveValue('anna');
  await contact.click();
  await expect.poll(() => page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat').length)).toBe(2);
  await page.evaluate(() => window.__interfaceTest.settleCreation(true));
  await expect(page.locator('.chat-header-title')).toHaveText('Анна');
  await expect(page.locator('.chat-info.open')).toHaveCount(1);
  await expect(page.locator('.sidebar-search input')).toHaveValue('');
});

test('pending global contact cannot unlock or report an error for a later selection', async ({ page }) => {
  await startGlobalContact(page);
  const next = page.locator('.global-search-result').filter({ hasText: '@oleg' });
  await next.click();
  await expect.poll(() => page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat').length)).toBe(2);
  await page.evaluate(() => window.__interfaceTest.settleCreation(false));
  await expect(next).toBeDisabled();
  await expect(page.locator('.sidebar').getByRole('alert')).toHaveCount(0);
  await page.evaluate(() => window.__interfaceTest.settleCreation(true));
  await expect(page.locator('.chat-header-title')).toHaveText('Олег');
  await expect(page.locator('.chat-info.open')).toHaveCount(1);
  await expect(page.locator('.sidebar-search input')).toHaveValue('');
});

test('pending global contact can be selected again without opening a second copy', async ({ page }) => {
  const { contact } = await startGlobalContact(page);
  await page.locator('.global-search-result').filter({ hasText: '@oleg' }).click();
  await contact.click();
  await expect(contact).toBeDisabled();
  expect(await page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'createChat').map(r => r.name))).toEqual(['Анна', 'Олег']);
  await page.evaluate(() => window.__interfaceTest.settleCreation(true));
  await expect(page.locator('.chat-header-title')).toHaveText('Анна');
  await page.evaluate(() => window.__interfaceTest.settleCreation(false));
  await expect(page.locator('.chat-header-title')).toHaveText('Анна');
  await expect(page.locator('.sidebar').getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.chat-info.open')).toHaveCount(1);
});

test.describe('drawer avatar picker', () => {
  const avatar = page => page.getByRole('button', { name: 'Загрузить фото профиля' });
  const image = fileURLToPath(new URL('../../public/logo192.png', import.meta.url));
  const writes = page => page.evaluate(() => window.__interfaceTest.requests.filter(r => r.kind === 'avatar'));
  const settle = (page, error) => page.evaluate(value => window.__interfaceTest.settleAvatar(value), error);
  const pick = async page => {
    const chooser = page.waitForEvent('filechooser');
    await avatar(page).click();
    await (await chooser).setFiles(image);
  };
  test.beforeEach(async ({ page }) => {
    const external = /^(?:https?|wss?):\/\/(?!(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$))/i;
    await page.routeWebSocket(external, ws => ws.close());
    await page.route(external, route => route.abort());
  });

  for (const mock of [false, true]) {
    test(`${mock ? 'local' : 'online'} picker waits for profile save, reports rejection and retries the same image`, async ({ page }) => {
      await page.route('**/functions/v1/sanitize-public-image', route => route.fulfill({
        json: { reference: new URL('/logo192.png', page.url()).href, path: 'fixture.png' }
      }));
      await ready(page, '?surface=drawer-avatar&list' + (mock ? '&mock=1' : ''));
      await page.locator('.sidebar-menu-trigger').click();
      await pick(page);
      await expect.poll(async () => (await writes(page)).length).toBe(1);
      await expect(avatar(page)).toBeDisabled();
      expect((await writes(page))[0].patch.avatar).toMatch(mock ? /^data:image\/png;base64,/ : /\/logo192\.png$/);
      await settle(page, 'Нет связи');
      const error = page.getByRole('alert').filter({ hasText: 'Нет связи' });
      await expect(error).toBeVisible();
      await expect(page.locator('.drawer-container input[type=file]')).toHaveValue('');
      await expect(avatar(page)).toBeEnabled();
      await pick(page);
      await expect.poll(async () => (await writes(page)).length).toBe(2);
      await settle(page);
      await expect(avatar(page)).toBeEnabled();
      await expect(error).toHaveCount(0);
      await expect.poll(() => avatar(page).evaluate(button => button.querySelector('img')?.naturalWidth || 0)).toBeGreaterThan(0);
    });
  }

  test('an old upload cannot start a profile save or unlock the new account’s picker', async ({ page }) => {
    let finish;
    let seen = 0;
    await page.route('**/functions/v1/sanitize-public-image', async route => {
      seen++;
      if (seen === 1) await new Promise(resolve => { finish = resolve; });
      await route.fulfill({ json: { reference: 'fixture-avatar', path: 'fixture.png' } });
    });
    await ready(page, '?surface=drawer-avatar&list');
    await page.locator('.sidebar-menu-trigger').click();
    await pick(page);
    await expect.poll(() => seen).toBe(1);
    await page.evaluate(() => window.__interfaceTest.setUser({ id: 'other', name: 'Новый пользователь' }));
    // Switching accounts can reset the drawer; open it if the owner UI closed it.
    if (!await avatar(page).isVisible()) await page.locator('.sidebar-menu-trigger').click();
    await expect(avatar(page)).toBeEnabled();
    await pick(page);
    await expect.poll(async () => (await writes(page)).map(r => r.owner)).toEqual(['other']);
    await Promise.all([page.waitForResponse('**/functions/v1/sanitize-public-image'), Promise.resolve().then(() => finish())]);
    // Wait for body parsing/microtasks by running a UI roundtrip before settling the current save.
    await page.getByRole('button', { name: 'Закрыть меню' }).click();
    await page.locator('.sidebar-menu-trigger').click();
    await expect(avatar(page)).toBeDisabled();
    await settle(page);
    await expect(avatar(page)).toBeEnabled();
    expect((await writes(page)).map(r => r.owner)).toEqual(['other']);
  });
});
