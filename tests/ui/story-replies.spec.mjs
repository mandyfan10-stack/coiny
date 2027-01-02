import { test, expect } from '@playwright/test';
test.beforeEach(async ({ page }) => { await page.routeWebSocket(/.*/, () => {}); });
async function openReplyFixture(page) {
  await page.goto('/tests/ui/message-operations-fixture.html');
  // load can fire before React's first commit exposes the synthetic story controls.
  await page.waitForFunction(() => typeof window.__messageOperations?.openStory === 'function');
}

for (const existing of [true, false]) {
  test(`real AuthProvider and ChatProvider send an encrypted story reply via ${existing ? 'an existing' : 'a new'} personal chat`, async ({ page }) => {
    await page.goto('/tests/ui/account-isolation-fixture.html?story=1');
    await expect(page.getByTestId('owner')).toHaveText('signed-out');
    await page.evaluate(() => window.__accountIsolation.login('story-owner', 'fixture-password'));
    await expect(page.getByTestId('owner')).toHaveText('story-owner');
    await expect.poll(() => page.evaluate(() => window.__accountIsolation.requests.some(row => row.kind === 'chats'))).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__accountIsolation.chat.stories.some(story => story.id === 'peer-story'))).toBe(true);
    await page.evaluate(existing => {
      const control = window.__accountIsolation;
      const group = { id: 'source', type: 'group', name: 'Группа', members: [], messages: [] };
      const peer = { id: 'story-peer', publicKey: control.storyKeys.peerPublic, hasE2ee: true };
      const personal = { id: 'story-private', type: 'personal', members: [{ id: 'story-owner' }, peer], messages: [] };
      control.complete(0, existing ? [group, personal] : [group]);
      control.holdSend = true;
    }, existing);
    await expect.poll(() => page.evaluate(() => window.__accountIsolation.chat.chats.some(chat => chat.id === 'source'))).toBe(true);
    await page.evaluate(() => window.__accountIsolation.chat.setActiveChatId('source'));
    await page.getByRole('button', { name: 'Открыть историю', exact: true }).click();
    const reply = page.getByRole('textbox', { name: 'Ответить на историю', exact: true });
    await reply.fill('Проверка настоящего контекста');
    await reply.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__accountIsolation.sent.length)).toBe(1);
    await expect(page.getByPlaceholder('Ответ отправлен!')).toHaveCount(0);
    const sent = await page.evaluate(async () => {
      const control = window.__accountIsolation;
      const { importPublicKey, deriveSymmetricKey, decryptMessage } = await import('/src/utils/e2eeHelper.js');
      const key = await deriveSymmetricKey(control.storyKeys.peer.privateKey, await importPublicKey(control.storyKeys.ownerPublic));
      const row = control.sent[0];
      const [body, iv] = row.text.slice('e2ee:aes-gcm:'.length).split(':');
      return { chatId: row.chatId, senderId: row.senderId, replyTo: row.replyTo,
        text: await decryptMessage(body, iv, key), created: control.created,
        active: control.chat.activeChatId, sourceMessages: control.chat.chats.find(chat => chat.id === 'source').messages.length };
    });
    expect(sent).toEqual({ chatId: 'story-private', senderId: 'story-owner', replyTo: null,
      text: 'Ответ на историю: Проверка настоящего контекста', created: existing ? [] : ['story-peer'], active: 'source', sourceMessages: 0 });
    await page.evaluate(() => window.__accountIsolation.confirmSend());
    await expect(page.getByPlaceholder('Ответ отправлен!')).toBeVisible();
  });
}

for (const existing of [true, false]) {
  test(`story reply reaches its author with ${existing ? 'an existing' : 'a newly created'} personal chat while another group is active`, async ({ page }) => {
    await openReplyFixture(page);
    const composer = page.getByRole('textbox', { name: 'Сообщение', exact: true });
    await composer.fill('Черновик группы');
    await page.evaluate(existing => window.__messageOperations.openStory(existing), existing);
    const reply = page.getByRole('textbox', { name: 'Ответить на историю', exact: true });
    await reply.fill('Привет из истории');
    await reply.press('Enter');
    await expect(page.getByPlaceholder('Ответ отправлен!')).toBeVisible();
    const result = await page.evaluate(async () => {
      const control = window.__messageOperations;
      const { decryptMessage } = await import('/src/utils/e2eeHelper.js');
      const sent = control.requests.find(request => request.kind === 'send');
      const [ciphertext, iv] = sent.text.slice('e2ee:aes-gcm:'.length).split(':');
      return { chatId: sent.chatId, replyTo: sent.replyTo, text: await decryptMessage(ciphertext, iv, control.storyKey),
        creates: control.requests.filter(request => request.kind === 'create').length,
        sourceMessages: control.chats.find(chat => chat.id === 'source').messages.length };
    });
    expect(result).toEqual({ chatId: 'story-private', replyTo: null, text: 'Ответ на историю: Привет из истории', creates: existing ? 0 : 1, sourceMessages: 3 });
    await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await expect(composer).toHaveValue('Черновик группы');
  });
}

test('story reply retains text on failure and retries without a false success', async ({ page }) => {
  await openReplyFixture(page);
  await page.evaluate(async () => { await window.__messageOperations.openStory(); window.__messageOperations.failSend = true; });
  const reply = page.getByRole('textbox', { name: 'Ответить на историю', exact: true });
  await reply.fill('Не потерять ответ'); await reply.press('Enter');
  await expect(reply).toHaveValue('Не потерять ответ');
  await expect(page.getByRole('alert')).toContainText('Не удалось отправить');
  await expect(page.getByPlaceholder('Ответ отправлен!')).toHaveCount(0);
  await page.evaluate(() => { window.__messageOperations.failSend = false; });
  await reply.press('Enter');
  await expect(page.getByPlaceholder('Ответ отправлен!')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__messageOperations.chats.find(chat => chat.id === 'story-private').messages.length)).toBe(1);
  await expect(reply).toBeEnabled({ timeout: 5000 });
});

for (const offline of [true, false]) {
  test(`story reply needs server confirmation when ${offline ? 'already offline' : 'the request loses its connection'}`, async ({ page }) => {
    await openReplyFixture(page);
    await page.evaluate(async offline => {
      await window.__messageOperations.openStory();
      if (offline) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      else window.__messageOperations.failNetwork = true;
    }, offline);
    const reply = page.getByRole('textbox', { name: 'Ответить на историю', exact: true });
    await reply.fill('Ответ после восстановления сети');
    await reply.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Не удалось отправить');
    await expect(reply).toHaveValue('Ответ после восстановления сети');
    await expect(page.getByPlaceholder('Ответ отправлен!')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__messageOperations.chats.find(chat => chat.id === 'story-private').messages.length)).toBe(0);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
      window.__messageOperations.failNetwork = false;
    });
    await reply.press('Enter');
    await expect(page.getByPlaceholder('Ответ отправлен!')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__messageOperations.chats.find(chat => chat.id === 'story-private').messages.length)).toBe(1);
  });
}

test('story draft is published once and a retake owns its own pending state', async ({ page }) => {
  test.setTimeout(90000);
  await page.routeWebSocket(/.*/, () => {});
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await page.addInitScript(() => {
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('No test camera','NotFoundError'); };
    window.__pendingStoryReads = [];
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function(file) {
      window.__pendingStoryReads.push(() => read.call(this, file));
    };
  });
  await page.goto('/?mock=1');
  await page.getByRole('button', { name:/Быстрый вход в демо-режим/ }).click();
  await page.getByRole('button', { name:'Моя история', exact:true }).click();
  const studio = page.locator('.story-studio-overlay.open'), picker = studio.locator('input[type=file]');
  const caption = studio.locator('input.story-caption-input'), send = studio.getByTitle('Опубликовать историю');
  await picker.setInputFiles('public/logo192.png'); await caption.fill('Старая');
  await send.click(); await page.waitForFunction(() => window.__pendingStoryReads.length === 1);
  await studio.getByRole('button',{name:'Переснять'}).click(); await picker.setInputFiles('public/logo512.png');
  await expect(send).toBeEnabled(); await caption.fill('Новая');
  await caption.press('Enter'); await page.waitForFunction(() => window.__pendingStoryReads.length === 2);
  await page.evaluate(() => window.__pendingStoryReads.shift()());
  await expect(send).toBeDisabled(); await caption.press('Enter');
  expect(await page.evaluate(() => window.__pendingStoryReads.length)).toBe(1);
  await page.evaluate(() => window.__pendingStoryReads.splice(0).forEach(done => done()));
  await expect(studio).toHaveCount(0);
  const own = await page.evaluate(() => JSON.parse(localStorage.getItem('tg-stories-mock')).filter(row => ['Новая','Старая'].includes(row.caption)).map(row => row.caption));
  expect(own).toEqual(['Новая']);
});

test('story retry after a lost acknowledgement keeps the first caption and one publication', async ({ page }) => {
  test.setTimeout(90000);
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await page.routeWebSocket(/.*/, () => {});
  await page.goto('/?mock=1');
  await page.getByRole('button', { name:/Быстрый вход в демо-режим/ }).click();
  await page.getByRole('button', { name:'Моя история', exact:true }).click();
  const studio = page.locator('.story-studio-overlay.open'), caption = studio.locator('input.story-caption-input');
  await studio.locator('input[type=file]').setInputFiles('public/logo192.png');
  await caption.fill('Исходная подпись');
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      write.call(this, key, value);
      if (key === 'tg-stories-mock') { Storage.prototype.setItem = write; throw new Error('test: lost acknowledgement'); }
    };
  });
  const send = studio.getByTitle('Опубликовать историю');
  await send.click();
  await expect(send).toBeEnabled();
  await expect(caption).not.toBeEditable();
  await expect(studio.getByRole('button',{name:'🔥'})).toBeDisabled();
  await send.click();
  await expect(studio).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tg-stories-mock')).filter(row => row.caption === 'Исходная подпись').length)).toBe(1);
});

test('confirming IME text in a story caption does not publish the unfinished story', async ({ browserName, page, context }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await page.goto('/?mock=1');
  await page.getByRole('button', { name: /Быстрый вход в демо-режим/ }).click();
  await page.getByRole('button', { name: 'Моя история', exact: true }).click();
  const studio = page.locator('.story-studio-overlay.open');
  await studio.locator('input[type=file]').setInputFiles('public/logo192.png');
  const caption = studio.getByPlaceholder('Добавить подпись...');
  await caption.focus();
  if (browserName === 'chromium') {
    // Engine-level composition: an unguarded native form can submit on this Enter.
    const ime = await context.newCDPSession(page);
    try {
      await ime.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
      await caption.press('Enter');
      await expect(caption).toBeEditable();
      await ime.send('Input.insertText', { text: '日本' });
      await expect(caption).toHaveValue('日本');
    } finally { await ime.detach(); }
  } else {
    // Playwright cannot open a native WebKit candidate window. Cover composing
    // and end-of-composition key signals and verify native submit is suppressed.
    await caption.fill('にほ');
    for (const flags of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) {
      const canceled = await caption.evaluate((input, flags) => !input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', ...flags, bubbles: true, cancelable: true
      })), flags);
      expect(canceled).toBe(true);
      await expect(caption).toBeEditable();
    }
  }
  await caption.fill('日本の写真');
  await caption.press('Enter');
  await expect(studio).toHaveCount(0);
  const own = await page.evaluate(() => JSON.parse(localStorage.getItem('tg-stories-mock'))
    .filter(row => ['にほ', '日本の写真'].includes(row.caption)).map(row => row.caption));
  expect(own).toEqual(['日本の写真']);
});

test('confirming an IME candidate does not send an unfinished private story reply', async ({ browserName, page, context }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await openReplyFixture(page);
  // No personal chat yet. A candidate confirmation must not even start creating one.
  await page.evaluate(() => window.__messageOperations.openStory(false));
  const reply = page.getByRole('textbox', { name: 'Ответить на историю', exact: true });
  await reply.focus();
  await reply.evaluate(input => {
    window.__storyReplySubmits = 0;
    input.form.addEventListener('submit', () => { window.__storyReplySubmits++; });
  });
  if (browserName === 'chromium') {
    const ime = await context.newCDPSession(page);
    try {
      await ime.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
      await reply.press('Enter');
      expect(await page.evaluate(() => window.__storyReplySubmits)).toBe(0);
      await ime.send('Input.insertText', { text: '日本' });
      await expect(reply).toHaveValue('日本');
    } finally { await ime.detach(); }
  } else {
    await reply.fill('にほ');
    for (const flags of [{ isComposing: true }, { keyCode: 229 }]) {
      const canceled = await reply.evaluate((input, flags) => !input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', ...flags, bubbles: true, cancelable: true
      })), flags);
      expect(canceled).toBe(true);
    }
  }
  const operations = () => page.evaluate(() => window.__messageOperations.requests
    .filter(row => ['create', 'send'].includes(row.kind)).map(row => row.kind));
  expect(await operations()).toEqual([]);
  await reply.fill('日本の写真');
  await reply.press('Enter');
  await expect(page.getByPlaceholder('Ответ отправлен!')).toBeVisible();
  expect(await operations()).toEqual(['create', 'send']);
  expect(await page.evaluate(() => window.__messageOperations.chats
    .find(chat => chat.id === 'story-private').messages.map(message => message.text)))
    .toEqual(['Ответ на историю: 日本の写真']);
});
