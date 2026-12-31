import { test, expect } from '@playwright/test';

const fixture = '/tests/ui/messenger-fixture.html';
const message = (id, text, minute = 0) => ({ id, text, senderId: 'peer', timestamp: new Date(Date.UTC(2026, 9, 6, 12, minute)).toISOString(), read: true, reactions: [] });
const state = page => page.evaluate(() => window.__messengerTest.state);
const complete = (page, kind, id, messages = [], error = null) => page.evaluate(args => window.__messengerTest.complete(...args), [kind, id, messages, error]);
const completeIndex = (page, index, messages = []) => page.evaluate(args => window.__messengerTest.completeIndex(...args), [index, messages]);
async function openChat(page, id = 'a') {
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  await page.route('https://fonts.gstatic.com/**', route => route.abort());
  await page.goto(fixture);
  // Vite's load event can precede React's first commit, particularly in WebKit.
  await page.waitForFunction(() => typeof window.__messengerTest?.select === 'function');
  await page.evaluate(id => window.__messengerTest.select(id), id);
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(2);
}

for (const first of ['cache', 'network']) {
  test(`empty history finishes when ${first} resolves first`, async ({ page }) => {
    await openChat(page);
    await expect(page.locator('.chat-skeleton-container')).toBeVisible();
    await complete(page, first, 'a');
    if (first === 'cache') await expect(page.locator('.chat-skeleton-container')).toBeVisible();
    else await expect(page.getByText('Здесь пока нет сообщений')).toBeVisible();
    await complete(page, first === 'cache' ? 'network' : 'cache', 'a');
    await expect(page.getByText('Здесь пока нет сообщений')).toBeVisible();
    await expect(page.locator('.chat-skeleton-container')).toHaveCount(0);
    expect((await state(page)).loading.a).toBe(false);
    expect((await state(page)).syncing.a).toBe(false);
  });
}

test('cached messages stay visible during failure and retry, then reconcile with a successful history', async ({ page }) => {
  await openChat(page);
  await complete(page, 'cache', 'a', [message('cached', 'Сохранённое сообщение')]);
  await expect(page.getByText('Сохранённое сообщение')).toBeVisible();
  await expect(page.locator('.chat-skeleton-container')).toHaveCount(0);
  await complete(page, 'network', 'a', [], 'Fixture network error');
  await expect(page.getByRole('alert')).toContainText('Не удалось загрузить сообщения');
  await expect(page.getByText('Сохранённое сообщение')).toBeVisible();
  await page.getByRole('button', { name: 'Повторить' }).click();
  await expect(page.getByText('Сохранённое сообщение')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await complete(page, 'network', 'a', [message('fresh', 'Новое сообщение', 1)]);
  await expect(page.getByText('Новое сообщение')).toBeVisible();
  await expect(page.getByText('Сохранённое сообщение')).toHaveCount(0);
});

test('an empty failed request is not presented as an empty successful history', async ({ page }) => {
  await openChat(page);
  await complete(page, 'cache', 'a');
  await complete(page, 'network', 'a', [], 'Fixture request failure');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByText('Здесь пока нет сообщений')).toHaveCount(0);
  await expect(page.locator('.chat-skeleton-container')).toHaveCount(0);
  await page.getByRole('button', { name: 'Повторить' }).click();
  await expect(page.locator('.chat-skeleton-container')).toBeVisible();
  await complete(page, 'network', 'a');
  await expect(page.getByText('Здесь пока нет сообщений')).toBeVisible();
});

test('late cache preserves newer bodies and receipts while restoring older history', async ({ page }) => {
  await openChat(page);
  await complete(page, 'network', 'a', [message('same', 'Свежий текст', 2), { ...message('receipt', 'Сохранённое прочтение', 3), read: false },
    ...Array.from({ length: 98 }, (_, index) => message(`filler-${index}`, `Сообщение ${index}`, index + 4))]);
  await expect(page.getByText('Свежий текст')).toBeAttached();
  await complete(page, 'cache', 'a', [message('old', 'Старая история'), { ...message('same', 'Устаревший текст', 2), read: false }, message('receipt', 'Сохранённое прочтение', 3)]);
  await expect(page.getByText('Старая история')).toBeAttached();
  await expect(page.getByText('Свежий текст')).toBeAttached();
  await expect(page.getByText('Устаревший текст')).toHaveCount(0);
  expect((await state(page)).chats[0].messages.find(item => item.id === 'same').read).toBe(true);
  expect((await state(page)).chats[0].messages.find(item => item.id === 'receipt').read).toBe(true);
});

for (const first of ['cache', 'network']) {
  test(`an empty server history removes deleted messages when ${first} resolves first`, async ({ page }) => {
    await openChat(page);
    const deleted = message('deleted', 'Удалённое сообщение');
    const pending = { ...message('pending', 'Ожидающее сообщение', 1), isPending: true, isOptimistic: true };
    await page.evaluate(messages => window.__messengerTest.cache.seed(messages), [deleted, pending]);
    await complete(page, first, 'a', first === 'cache' ? [deleted, pending] : []);
    await complete(page, first === 'cache' ? 'network' : 'cache', 'a', first === 'cache' ? [] : [deleted, pending]);
    await expect(page.getByText('Удалённое сообщение')).toHaveCount(0);
    await expect(page.getByText('Ожидающее сообщение')).toBeVisible();
    await expect.poll(() => page.evaluate(async () => (await window.__messengerTest.cache.read()).map(row => row.id))).toEqual(['pending']);
    await expect.poll(() => page.evaluate(async () => (await window.__messengerTest.cache.legacy()).map(row => row.id))).toEqual(['pending']);
    expect((await state(page)).status.a).toBe('loaded');
  });
}

test('an empty successful history clears both cache stores when there are no pending messages', async ({ page }) => {
  await openChat(page);
  const deleted = message('deleted', 'Удалённое сообщение');
  await page.evaluate(messages => window.__messengerTest.cache.seed(messages), [deleted]);
  await complete(page, 'cache', 'a', [deleted]);
  await complete(page, 'network', 'a');
  await expect(page.getByText('Здесь пока нет сообщений')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__messengerTest.cache.read())).toEqual([]);
  await expect.poll(() => page.evaluate(() => window.__messengerTest.cache.legacy())).toEqual([]);
});

test('a server-confirmed optimistic message becomes delivered and can be removed on the next refresh', async ({ page }) => {
  await openChat(page);
  const optimistic = { ...message('confirmed', 'Локальный текст'), isPending: true, isOptimistic: true, isFailed: true };
  await complete(page, 'cache', 'a', [optimistic]);
  await complete(page, 'network', 'a', [message('confirmed', 'Серверная запись', 1)]);
  await expect.poll(async () => (await state(page)).chats[0].messages.map(({ isPending, isOptimistic, isFailed }) => ({ isPending, isOptimistic, isFailed })))
    .toEqual([{ isPending: false, isOptimistic: false, isFailed: false }]);
  await page.evaluate(() => { void window.__messengerTest.load('a'); });
  await complete(page, 'network', 'a');
  await expect(page.getByText('Локальный текст')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__messengerTest.cache.read())).toEqual([]);
});

test('a delayed history reply preserves messages confirmed after the request began', async ({ page }) => {
  await openChat(page);
  const old = message('old', 'Старая история');
  const sent = { ...message('sent-during-load', 'Подтверждённая новая отправка', 1), senderId: 'messenger-self', isOptimistic: false, isPending: false };
  await complete(page, 'cache', 'a', [old]);
  await page.evaluate(messages => window.__messengerTest.replaceMessages('a', messages), [old, sent]);
  await page.evaluate(messages => window.__messengerTest.cache.seed(messages), [old, sent]);
  await expect(page.getByText(sent.text)).toBeVisible();
  // The request took its database snapshot before the new INSERT committed.
  await complete(page, 'network', 'a', [old]);
  await expect(page.getByText(sent.text)).toBeAttached();
  await expect.poll(() => page.evaluate(async () => (await window.__messengerTest.cache.read()).map(row => row.id))).toContain(sent.id);
  // A subsequent fresh snapshot must still be able to reconcile deletion.
  await page.evaluate(() => { void window.__messengerTest.load('a'); });
  await complete(page, 'network', 'a', [old]);
  await expect(page.getByText(sent.text)).toHaveCount(0);
});

for (const cacheFirst of [true, false]) {
  test(`an empty stale response retains a live arrival with ${cacheFirst ? 'early' : 'late'} cache hydration`, async ({ page }) => {
    await openChat(page);
    const deleted = message('old-deleted', 'Удалено до запроса');
    const incoming = message('live-arrival', 'Входящее во время загрузки', 2);
    if (cacheFirst) await complete(page, 'cache', 'a', [deleted]);
    await page.evaluate(messages => window.__messengerTest.replaceMessages('a', messages), cacheFirst ? [deleted, incoming] : [incoming]);
    await complete(page, 'network', 'a', []);
    if (!cacheFirst) await complete(page, 'cache', 'a', [deleted, incoming]);
    await expect(page.getByText(incoming.text)).toBeAttached();
    await expect(page.getByText(deleted.text)).toHaveCount(0);
    await expect.poll(() => page.evaluate(async () => (await window.__messengerTest.cache.read()).map(row => row.id))).toEqual([incoming.id]);
  });
}

test('a send pending before refresh stays visible when confirmed before its stale response', async ({ page }) => {
  await openChat(page);
  const pending = { ...message('pending-send', 'Отправка при обновлении'), isPending: true, isOptimistic: true };
  await complete(page, 'cache', 'a', [pending]);
  await complete(page, 'network', 'a', []);
  await expect.poll(async () => (await state(page)).status.a).toBe('loaded');
  await page.evaluate(() => { void window.__messengerTest.load('a'); });
  await page.evaluate(messages => window.__messengerTest.replaceMessages('a', messages), [{ ...pending, isPending: false, isOptimistic: false }]);
  await complete(page, 'network', 'a', []);
  await expect(page.getByText(pending.text)).toBeAttached();
  await expect.poll(() => page.evaluate(async () => (await window.__messengerTest.cache.read()).map(row => row.id))).toContain(pending.id);
});

test('older pagination uses the server cursor even when cached history starts earlier', async ({ page }) => {
  await openChat(page);
  const timestamp = '2026-10-06T12:00:00.123456Z';
  const row = number => ({ ...message(String(number).padStart(4, '0'), `Строка ${number}`), timestamp, createdAt: timestamp });
  await complete(page, 'cache', 'a', [row(30)]);
  await complete(page, 'network', 'a', Array.from({ length: 100 }, (_, index) => row(index + 100)));
  await expect.poll(async () => (await state(page)).chats[0].messages.length).toBe(101);
  await page.evaluate(() => { void window.__messengerTest.older('a'); });
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(3);
  expect(await page.evaluate(() => window.__messengerTest.requests[2].cursor)).toEqual({ id: '0100', timestamp });
  await complete(page, 'network', 'a', [row(90), row(91)]);
  // The short reply covers everything before 0100: cached 0030 was deleted offline.
  await expect.poll(async () => (await state(page)).chats[0].messages.length).toBe(102);
  expect((await state(page)).chats[0].messages.slice(0, 3).map(row => row.id)).toEqual(['0090', '0091', '0100']);
  await expect.poll(() => page.evaluate(async () => {
    const { cache } = window.__messengerTest;
    const [v2, legacy] = await Promise.all([cache.read(), cache.legacy()]);
    return [v2.some(m => m.id === '0030'), legacy.some(m => m.id === '0030')];
  })).toEqual([false, false]);
});

test('an older server page invalidates a held opening cache read after offline deletion', async ({ page }) => {
  await openChat(page);
  const old = message('ghost', 'Удалили, пока устройство было офлайн', 0);
  const live = message('new-live', 'Появилось во время запроса', 1);
  // A previous sidebar visit knows the row; the active disk hydration still holds it.
  await page.evaluate(row => window.__messengerTest.replaceMessages('a', [row]), old);
  await complete(page, 'network', 'a', Array.from({ length: 100 }, (_, i) => message('recent-' + i, 'Новое ' + i, i + 10)));
  await expect.poll(async () => (await state(page)).status.a).toBe('loaded');
  await page.evaluate(() => { void window.__messengerTest.older('a'); });
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(3);
  await page.evaluate(row => {
    const f = window.__messengerTest;
    f.replaceMessages('a', [row, ...f.state.chats[0].messages]);
  }, live);
  await complete(page, 'network', 'a', []);
  await expect(page.locator('[data-message-id="ghost"]')).toHaveCount(0);
  await complete(page, 'cache', 'a', [old]);
  await expect(page.locator('[data-message-id="new-live"]')).toBeAttached();
  await expect(page.locator('[data-message-id="ghost"]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await window.__messengerTest.cache.read()).some(m => m.id === 'ghost'))).toBe(false);
});

test('offline cache pages do not move the server cursor or prevent retry after reconnecting', async ({ page, context }) => {
  await openChat(page);
  const timestamp = '2026-10-06T12:00:00.123456Z';
  const row = number => ({ ...message(String(number).padStart(4, '0'), `Строка ${number}`), timestamp, createdAt: timestamp });
  await complete(page, 'cache', 'a');
  await complete(page, 'network', 'a', Array.from({ length: 100 }, (_, index) => row(index + 100)));
  await expect.poll(async () => (await state(page)).status.a).toBe('loaded');
  await page.evaluate(messages => window.__messengerTest.cache.seed(messages), [row(30)]);
  await context.setOffline(true);
  expect(await page.evaluate(() => window.__messengerTest.older('a'))).toBe(1);
  expect(await page.evaluate(() => window.__messengerTest.older('a'))).toBe(0);
  await context.setOffline(false);
  await page.evaluate(() => { void window.__messengerTest.older('a'); });
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(3);
  expect(await page.evaluate(() => window.__messengerTest.requests[2].cursor)).toEqual({ id: '0100', timestamp });
  await complete(page, 'network', 'a', [row(90)]);
  await expect.poll(async () => (await state(page)).chats[0].messages.map(message => message.id)).toContain('0090');
});

test('older requests cannot end or overwrite a newer refresh', async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => { void window.__messengerTest.load('a'); });
  await completeIndex(page, 1, [message('stale', 'Старый запрос')]);
  expect((await state(page)).syncing.a).toBe(true);
  await expect(page.getByText('Старый запрос')).toHaveCount(0);
  await page.evaluate(() => { void window.__messengerTest.load('a'); });
  await completeIndex(page, 3, [message('new', 'Последний запрос')]);
  await expect(page.getByText('Последний запрос')).toBeVisible();
  await completeIndex(page, 2, [message('stale', 'Устаревший ответ')]);
  await completeIndex(page, 0);
  await expect(page.getByText('Устаревший ответ')).toHaveCount(0);
  expect((await state(page)).status.a).toBe('loaded');
});

test('rapid chat changes invalidate old network and cache replies', async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => window.__messengerTest.select('b'));
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(4);
  await page.evaluate(() => window.__messengerTest.select('a'));
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(6);
  await completeIndex(page, 1, [message('stale-a', 'Старый A')]);
  await completeIndex(page, 3, [message('stale-b', 'Старый B')]);
  expect((await state(page)).syncing.a).toBe(true);
  await completeIndex(page, 5, [message('new-a', 'Новый A')]);
  await completeIndex(page, 0, [message('stale-cache', 'Старый кэш')]);
  await completeIndex(page, 4);
  await expect(page.getByText('Новый A')).toBeVisible();
  await expect(page.getByText('Старый кэш')).toHaveCount(0);
  expect((await state(page)).chats[1].messages).toEqual([]);
});

test('a cache error does not stop the pending network request', async ({ page }) => {
  await openChat(page);
  await complete(page, 'cache', 'a', [], 'Fixture cache error');
  await expect(page.locator('.chat-skeleton-container')).toBeVisible();
  await complete(page, 'network', 'a', [message('network', 'История с сервера')]);
  await expect(page.getByText('История с сервера')).toBeVisible();
});

test('a refresh failure preserves the reading anchor in a cached history', async ({ page }) => {
  await openChat(page);
  await complete(page, 'cache', 'a', Array.from({ length: 100 }, (_, index) => message(`row-${index}`, `Строка ${index}\n` + 'Текст сообщения\n'.repeat(4), index)));
  const body = page.locator('.chat-body');
  await expect(page.locator('.message-row')).toHaveCount(100);
  await body.dispatchEvent('wheel', { deltaY: -1000 });
  await body.evaluate(node => { node.scrollTop = 1200; });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('coingram-chat-scroll:messenger-self:a') || '{}').scrollTop)).toBe(1200);
  const anchor = await body.evaluate(node => {
    const top = node.getBoundingClientRect().top;
    const row = [...node.querySelectorAll('.message-row')].find(row => row.getBoundingClientRect().bottom > top);
    return { id: row.dataset.messageId, offset: row.getBoundingClientRect().top - top };
  });
  await complete(page, 'network', 'a', [], 'Fixture refresh failure');
  await expect(page.getByRole('alert')).toBeAttached();
  await expect.poll(() => body.evaluate((node, anchor) => {
    const row = node.querySelector(`[data-message-id="${anchor.id}"]`);
    return Math.abs(row.getBoundingClientRect().top - node.getBoundingClientRect().top - anchor.offset);
  }, anchor)).toBeLessThanOrEqual(2);
});

test('a previous account cannot hydrate the current account', async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => window.__messengerTest.user({ id: 'other-account', name: 'Другой пользователь' }));
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(4);
  await completeIndex(page, 0, [message('old-cache', 'Кэш другого аккаунта')]);
  await completeIndex(page, 1, [message('old-account', 'Ответ другого аккаунта')]);
  await completeIndex(page, 2);
  await completeIndex(page, 3);
  await expect(page.getByText('Здесь пока нет сообщений')).toBeVisible();
  await expect(page.getByText('Ответ другого аккаунта')).toHaveCount(0);
  await expect(page.getByText('Кэш другого аккаунта')).toHaveCount(0);
});

test('late history and cache cannot undo an edit received while loading', async ({ page }) => {
  await openChat(page);
  const stale = message('edited', 'До редактирования');
  await complete(page, 'cache', 'a', [stale]);
  const edited = { ...stale, text: 'Исправлено собеседником', editedAt: '2026-10-18T12:00:00.123456Z' };
  await page.evaluate(row => window.__messengerTest.replaceMessages('a', [row]), edited);
  await complete(page, 'network', 'a', [stale]);
  await expect(page.locator('[data-message-id="edited"]')).toContainText(edited.text);
  await expect(page.getByText(stale.text, { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await window.__messengerTest.cache.read())[0]?.text)).toBe(edited.text);
});

test('reconnect reconciles a multi-page gap, message edits and deletions', async ({ page }) => {
  await openChat(page);
  const old = message('old', 'Старое сообщение');
  const edited = message('edited', 'Старый текст', 1);
  const deleted = message('deleted', 'Удалённое между подключениями', 2);
  await complete(page, 'cache', 'a', []);
  await complete(page, 'network', 'a', [old, edited, deleted]);
  await expect.poll(async () => (await state(page)).chats[0].messages.length).toBe(3);

  await page.evaluate(() => { void window.__messengerTest.load('a', { reconcile: true }); });
  const missed = Array.from({ length: 100 }, (_, index) => message(`missed-${index}`, `Во время обрыва ${index}`, index + 4));
  await complete(page, 'network', 'a', missed);
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.find(request => !request.done && request.kind === 'network')?.cursor?.id)).toBe('missed-0');
  await complete(page, 'network', 'a', [old, { ...edited, text: 'Новый текст', editedAt: '2026-10-06T14:00:00Z' }]);
  await expect.poll(async () => (await state(page)).chats[0].messages.length).toBe(102);
  const messages = (await state(page)).chats[0].messages;
  expect(messages.find(item => item.id === 'edited')?.text).toBe('Новый текст');
  expect(messages.some(item => item.id === 'deleted')).toBe(false);
  expect(messages.at(-1)?.id).toBe('missed-99');
});

test('a focused chat marks an incoming row only after it enters the viewport', async ({ page }) => {
  await openChat(page);
  const history = Array.from({ length: 60 }, (_, index) => ({
    ...message(`history-${index}`, `Строка ${index}\n` + 'Текст сообщения\n'.repeat(4), index),
    readForViewer: true
  }));
  await complete(page, 'cache', 'a', []);
  await complete(page, 'network', 'a', history);
  const body = page.locator('.chat-body');
  await expect(body.locator('.message-row')).toHaveCount(history.length);
  await body.dispatchEvent('wheel', { deltaY: -1200 });
  await body.evaluate(node => { node.scrollTop = 500; });
  await expect.poll(() => body.evaluate(node => node.scrollTop)).toBe(500);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('coingram-chat-scroll:messenger-self:a') || '{}').scrollTop)).toBe(500);
  expect(await page.evaluate(() => document.hasFocus() && document.visibilityState === 'visible')).toBe(true);

  const visibleId = await body.evaluate(node => {
    const { top } = node.getBoundingClientRect();
    return [...node.querySelectorAll('.message-row')].find(row => {
      const rowTop = row.getBoundingClientRect().top;
      return rowTop > top + 50 && rowTop < top + 220;
    })?.dataset.messageId;
  });
  expect(visibleId).toBeTruthy();
  const incoming = { ...message('arriving', 'Новое непрочитанное', 61), read: false, readForViewer: false };
  const rows = history.map(row => row.id === visibleId ? { ...row, read: false, readForViewer: false } : row);
  await page.evaluate(rows => window.__messengerTest.replaceMessages('a', rows), [...rows, incoming]);
  const unread = body.locator('[data-message-id="arriving"]');
  await expect(unread).not.toBeInViewport();
  await expect.poll(() => page.evaluate(() => [...new Set(window.__messengerTest.readAnchors.map(anchor => anchor.id))]))
    .toEqual([visibleId]);

  await body.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(unread).toBeInViewport();
  await expect.poll(() => page.evaluate(() => window.__messengerTest.readAnchors.at(-1)))
    .toEqual({ chatId: 'a', id: 'arriving' });
});

test('older page reconciles cached IDs, newer local edits and in-flight receipts without duplicates', async ({ page }) => {
  await openChat(page);
  const old = message('older-edited', 'Закешированный текст');
  const recent = { ...message('older-current', 'Новая локальная версия', 1), editedAt: '2026-10-06T14:00:00.123456Z' };
  await complete(page, 'cache', 'a', [old, recent]);
  await complete(page, 'network', 'a', Array.from({ length: 100 }, (_, i) => message('fresh-' + i, 'Новая ' + i, i + 2)));
  await expect.poll(async () => (await state(page)).status.a).toBe('loaded');
  await page.evaluate(() => { void window.__messengerTest.older('a'); });
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(3);
  const reaction = [{ emoji: '👍', users: ['peer'], count: 1 }];
  const current = (await state(page)).chats[0].messages;
  await page.evaluate(rows => window.__messengerTest.replaceMessages('a', rows),
    current.map(m => m.id === old.id ? { ...m, reads: ['viewer'], reactions: reaction } : m));
  await complete(page, 'network', 'a', [
    { ...old, text: 'Правка с сервера', editedAt: '2026-10-06T14:00:00Z', reads: ['peer'] },
    { ...recent, text: 'Устаревшая правка', editedAt: '2026-10-06T14:00:00.123455Z' }
  ]);
  await expect(page.locator('[data-message-id="older-edited"]')).toContainText('Правка с сервера');
  const messages = (await state(page)).chats[0].messages;
  expect(messages).toHaveLength(102);
  expect(messages.find(m => m.id === old.id)).toMatchObject({ reactions: reaction, reads: expect.arrayContaining(['viewer', 'peer']) });
  expect(messages.find(m => m.id === recent.id).text).toBe(recent.text);
  await expect.poll(() => page.evaluate(async () => (await window.__messengerTest.cache.read()).find(m => m.id === 'older-edited')?.text)).toBe('Правка с сервера');
});

test('an active history reply cannot restore a known message removed while it was in flight', async ({ page }) => {
  await openChat(page);
  const old = message('deleted', 'Удалили во время загрузки');
  const keep = message('kept', 'Это сообщение остаётся', 1);
  const newRow = message('unseen', 'Ещё не загружено', 2);
  await complete(page, 'cache', 'a', []);
  await complete(page, 'network', 'a', [old, keep]);
  await expect(page.getByText(old.text, { exact: true })).toBeVisible();
  await page.evaluate(() => { void window.__messengerTest.load('a'); });
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(3);
  // Model the state/cache transition of a confirmed deletion while the SELECT is still in flight.
  await page.evaluate(async ({ old, keep }) => {
    const { deleteCachedMessage } = await import('/src/utils/indexedDbHelper.js');
    await deleteCachedMessage(old.id, 'a', 'messenger-self');
    window.__messengerTest.replaceMessages('a', [keep]);
  }, { old, keep });
  await expect(page.getByText(old.text, { exact: true })).toHaveCount(0);
  await complete(page, 'network', 'a', [old, keep, newRow]);
  await expect(page.getByText(newRow.text, { exact: true })).toBeVisible();
  await expect(page.getByText(old.text, { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => {
    const { cache } = window.__messengerTest;
    return Promise.all([cache.read(), cache.legacy()]).then(groups => groups.map(rows => rows.map(row => row.id)));
  })).toEqual([['kept', 'unseen'], ['kept', 'unseen']]);
});

for (const from of ['memory', 'cache', 'a live arrival']) {
  test(`late history does not restore a reaction removed from ${from} during the request`, async ({ page }) => {
    await openChat(page);
    const reaction = [{ emoji: '👍', count: 1, users: ['messenger-self'] }];
    const changed = { ...message('changed', 'Снимаем реакцию'), reactions: reaction };
    const unchanged = message('unchanged', 'Обновление с сервера', 1);
    if (from === 'memory') {
      await complete(page, 'cache', 'a', []);
      await complete(page, 'network', 'a', [changed, unchanged]);
      await expect.poll(async () => (await state(page)).status.a).toBe('loaded');
      await page.evaluate(() => { void window.__messengerTest.load('a', { reconcile: true }); });
      await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(3);
    } else if (from === 'cache') {
      await complete(page, 'cache', 'a', [changed, unchanged]);
    } else {
      await complete(page, 'cache', 'a', [unchanged]);
      await expect(page.getByText(unchanged.text, { exact: true })).toBeVisible();
      await page.evaluate(row => window.__messengerTest.replaceMessages('a',
        [...window.__messengerTest.state.chats[0].messages, row]), changed);
    }
    const badge = page.locator('[data-message-id="changed"] .reaction-badge');
    await badge.click();
    await expect(badge).toHaveCount(0);
    // The reply was selected before the click. Another, untouched row picked up
    // a server reaction and must still update.
    await complete(page, 'network', 'a', [changed, { ...unchanged, reactions: reaction }]);
    await expect(page.locator('[data-message-id="unchanged"] .reaction-badge')).toHaveText(/👍/);
    await expect(badge).toHaveCount(0);
    await expect.poll(() => page.evaluate(async () =>
      (await window.__messengerTest.cache.read()).find(row => row.id === 'changed')?.reactions)).toEqual([]);
    // A genuinely newer history response remains authoritative.
    await page.evaluate(() => { void window.__messengerTest.load('a'); });
    await complete(page, 'network', 'a', [changed, unchanged]);
    await expect(badge).toHaveText(/👍/);
  });
}

test('older page ignores in-flight confirmations for unloaded rows and keeps its server cursor', async ({ page }) => {
  await openChat(page);
  await complete(page, 'cache', 'a', []);
  await complete(page, 'network', 'a', Array.from({ length: 100 }, (_, i) => message('new-' + i, 'Новые ' + i, i + 30)));
  await expect.poll(async () => (await state(page)).status.a).toBe('loaded');
  const body = page.locator('.chat-body');
  await body.dispatchEvent('wheel', { deltaY: -2000 });
  await body.evaluate(node => { node.scrollTop = 0; node.dispatchEvent(new Event('scroll')); });
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests.length)).toBe(3);
  const old = Array.from({ length: 30 }, (_, i) => message('old-' + i, 'Архив ' + i, i));
  // These rows have not been loaded yet. The second DELETE has only an ID,
  // as in a legacy Realtime payload. A different chat's events are unrelated.
  await page.evaluate(() => {
    window.__messengerTest.confirmDelete('a', 'old-0');
    window.__messengerTest.confirmDelete(undefined, 'old-1');
    window.__messengerTest.confirmDelete('b', 'old-2');
  });
  await complete(page, 'network', 'a', old);
  await expect(page.locator('[data-message-id="old-2"]')).toBeAttached();
  await expect(page.locator('[data-message-id="old-0"], [data-message-id="old-1"]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => {
    const { cache } = window.__messengerTest;
    const [indexed, legacy] = await Promise.all([cache.read(), cache.legacy()]);
    // V2 keeps the full history; the backwards-compatible snapshot only stores the latest 100.
    return {
      archived: (indexed || []).filter(row => /^old-[012]$/.test(row.id)).map(row => row.id),
      legacyHasRecent: (legacy || []).some(row => row.id === 'new-99'),
      legacyHasRemoved: (legacy || []).some(row => row.id === 'old-0' || row.id === 'old-1'),
    };
  })).toEqual({ archived: ['old-2'], legacyHasRecent: true, legacyHasRemoved: false });
  expect((await state(page)).pagination.a).toMatchObject({ hasMore: true, cursor: { id: 'old-0' } });

  // Even if all 30 entries disappear concurrently, the page made progress.
  // Restoring a saved scroll position must be able to request the next page.
  const next = Array.from({ length: 30 }, (_, i) => message('gone-' + i, 'Удалено ' + i, i - 30));
  const readPage = () => page.evaluate(() => { window.historyRead = window.__messengerTest.older('a'); });
  await readPage();
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests[3]?.cursor?.id)).toBe('old-0');
  await page.evaluate(rows => rows.forEach(row => window.__messengerTest.confirmDelete('a', row.id)), next);
  await complete(page, 'network', 'a', next);
  expect(await page.evaluate(() => window.historyRead)).toBe(30);
  await expect.poll(async () => (await state(page)).pagination.a.cursor?.id).toBe('gone-0');
  await expect(page.locator('[data-message-id^="gone-"]')).toHaveCount(0);
  await readPage();
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests[4]?.cursor?.id)).toBe('gone-0');
  await complete(page, 'network', 'a', [message('survivor', 'Самое старое', -31)]);
  expect(await page.evaluate(() => window.historyRead)).toBe(1);
  await expect(page.locator('[data-message-id="survivor"]')).toBeAttached();
  expect((await state(page)).pagination.a.hasMore).toBe(false);
});

test('reopening at an actual reading anchor skips an entirely deleted archive page', async ({ page }) => {
  const latest = Array.from({ length: 100 }, (_, i) => message('new-' + i, 'Новые ' + i, i + 30));
  const archive = Array.from({ length: 30 }, (_, i) => message('old-' + i, 'Архив ' + i, i));
  const early = Array.from({ length: 15 }, (_, i) => message('early-' + i, 'Ранние ' + i, i - 15));
  await openChat(page);
  await complete(page, 'cache', 'a', []);
  await complete(page, 'network', 'a', [...early, ...latest.slice(0, 60)]);
  const body = page.locator('.chat-body');
  const anchor = body.locator('[data-message-id="early-6"]');
  await body.dispatchEvent('wheel', { deltaY: -1200 });
  await anchor.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
  const offset = () => anchor.evaluate(node => node.getBoundingClientRect().top - node.closest('.chat-body').getBoundingClientRect().top);
  await expect.poll(async () => Math.abs(await offset())).toBeLessThanOrEqual(2);
  const savedOffset = await offset();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  // Simulate an evicted offline cache; only the real persisted reading position survives.
  await expect.poll(() => page.evaluate(async () => (await window.__messengerTest.cache.read()).some(row => row.id === 'early-6'))).toBe(true);
  await page.evaluate(async () => (await import('/src/utils/indexedDbHelper.js')).clearOfflineDatabase());
  // A new document must restore from the user's saved scroll, not a held DOM or memory cache.
  await page.reload();
  await page.evaluate(() => window.__messengerTest.select('a'));
  await complete(page, 'cache', 'a', []);
  await complete(page, 'network', 'a', latest);
  const pendingCursor = () => page.evaluate(() => window.__messengerTest.requests.find(r => !r.done && r.kind === 'network')?.cursor?.id);
  await expect.poll(pendingCursor).toBe('new-0');
  await page.evaluate(rows => rows.forEach((row, i) => window.__messengerTest.confirmDelete(i % 2 ? undefined : 'a', row.id)), archive);
  await complete(page, 'network', 'a', archive);
  await expect.poll(pendingCursor).toBe('old-0');
  await complete(page, 'network', 'a', early);
  await expect(anchor).toBeInViewport();
  // WebKit can round row offsetTop/scrollTop during restoration; compare the actual row in CSS pixels.
  await expect.poll(async () => Math.abs((await offset()) - savedOffset)).toBeLessThanOrEqual(2);
  await expect(body.locator('[data-message-id^="old-"]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => {
    const rows = await window.__messengerTest.cache.read();
    return { hasAnchor: rows.some(row => row.id === 'early-6'), restoredDeleted: rows.some(row => row.id.startsWith('old-')) };
  })).toEqual({ hasAnchor: true, restoredDeleted: false });
});

test('two accounts in the same browser have independent reading positions in a shared chat', async ({ page, context }) => {
  const messages = Array.from({ length: 70 }, (_, i) => message('shared-' + i, 'Общие ' + i, i));
  await openChat(page);
  await complete(page, 'cache', 'a', []);
  await complete(page, 'network', 'a', messages);
  const body = page.locator('.chat-body');
  const anchor = body.locator('[data-message-id="shared-8"]');
  await body.dispatchEvent('wheel', { deltaY: -1000 });
  await anchor.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await expect(anchor).toBeInViewport();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

  // The tabs have independent sessions, but share the same origin localStorage.
  const second = await context.newPage();
  await second.goto(fixture);
  await second.evaluate(() => {
    window.__messengerTest.user({ id: 'another-reader', name: 'Другой читатель' });
    window.__messengerTest.select('a');
  });
  await complete(second, 'cache', 'a', []);
  await complete(second, 'network', 'a', messages);
  await expect(second.locator('[data-message-id="shared-69"]')).toBeInViewport();
  await expect(second.locator('[data-message-id="shared-8"]')).not.toBeInViewport();
  await second.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await second.close();

  await page.reload();
  await page.evaluate(() => window.__messengerTest.select('a'));
  await complete(page, 'cache', 'a', []);
  await complete(page, 'network', 'a', messages);
  await expect(anchor).toBeInViewport();
  await expect(page.locator('[data-message-id="shared-69"]')).not.toBeInViewport();
});

for (const network of ['unavailable', 'partial']) {
  test(`opening a chat never restores deleted rows from a held disk snapshot (network ${network})`, async ({ page }) => {
    await openChat(page);
    const archive = [message('deleted-here', 'Удалено из этого чата'),
      message('deleted-id-only', 'Удалено без идентификатора чата', 1),
      message('survives', 'История из кеша', 2)];
    await page.evaluate(rows => window.__messengerTest.cache.seed(rows), archive);
    // The local read already captured these rows before either DELETE was delivered.
    const held = await page.evaluate(() => window.__messengerTest.cache.read());
    await page.evaluate(async () => {
      const fixture = window.__messengerTest;
      const { deleteCachedMessage } = await import('/src/utils/indexedDbHelper.js');
      for (const [chat, id] of [['a', 'deleted-here'], [undefined, 'deleted-id-only'], ['b', 'survives']]) {
        fixture.confirmDelete(chat, id);
        await deleteCachedMessage(id, chat, 'messenger-self');
      }
    });
    if (network === 'partial') {
      // The response covers the latest 100 only, so it cannot exclude the older disk rows.
      await complete(page, 'network', 'a', Array.from({ length: 100 }, (_, i) => message('recent-' + i, 'Новое ' + i, i + 10)));
      await expect.poll(async () => (await state(page)).status.a).toBe('loaded');
    } else {
      await complete(page, 'network', 'a', [], 'Offline');
      await expect(page.getByRole('alert')).toBeVisible();
    }
    await complete(page, 'cache', 'a', held);
    await expect(page.locator('[data-message-id="survives"]')).toBeAttached();
    const archived = rows => (rows || []).filter(row => ['deleted-here', 'deleted-id-only', 'survives'].includes(row.id)).map(row => row.id);
    expect(archived((await state(page)).chats[0].messages)).toEqual(['survives']);
    await expect(page.locator('[data-message-id="deleted-here"], [data-message-id="deleted-id-only"]')).toHaveCount(0);
    await expect.poll(async () => archived(await page.evaluate(() => window.__messengerTest.cache.read()))).toEqual(['survives']);
    expect((await page.evaluate(() => window.__messengerTest.cache.legacy())).some(row => row.id.startsWith('deleted-'))).toBe(false);
  });
}

for (const archiveFirst of [true, false]) test(`a late archive cannot resurrect deleted history when ${archiveFirst ? 'archive' : 'reconnect'} settles first`, async ({ page }) => {
  await openChat(page);
  await complete(page, 'cache', 'a', []);
  const latest = Array.from({ length: 100 }, (_, i) => message('recent-' + i, 'Из истории ' + i, 30 + i));
  await complete(page, 'network', 'a', latest);
  await expect.poll(async () => (await state(page)).status.a).toBe('loaded');
  const body = page.locator('.chat-body');
  await body.dispatchEvent('wheel', { deltaY: -2000 });
  await body.evaluate(node => { node.scrollTop = 0; node.dispatchEvent(new Event('scroll')); });
  await expect.poll(() => page.evaluate(() => window.__messengerTest.requests[2]?.cursor?.id)).toBe('recent-0');

  // While the archive page is in flight, reconnect reconciles a database
  // snapshot that now contains just one surviving message for this chat.
  await page.evaluate(() => { void window.__messengerTest.load('a', { reconcile: true }); });
  const survivor = latest.at(-1);
  const obsolete = message('obsolete-archive', 'Уже удалено на другом устройстве');
  // The head request also overlaps an actual new arrival in chat state.
  // Its identity is present in the old page, so it must not be reclassified
  // as mere archive hydration just because the older SELECT returns it.
  const live = message('live-arrival', 'Пришло во время синхронизации', 1);
  await page.evaluate(row => {
    const f = window.__messengerTest;
    f.replaceMessages('a', [row, ...f.state.chats[0].messages]);
  }, live);
  await expect(body.locator('[data-message-id="live-arrival"]')).toBeAttached();
  if (archiveFirst) {
    await completeIndex(page, 2, [obsolete, live]);
    await expect.poll(async () => (await state(page)).pagination.a.cursor?.id).toBe(obsolete.id);
  }
  await completeIndex(page, 3, [survivor]);
  await expect.poll(async () => (await state(page)).chats[0].messages.map(m => m.id)).toEqual([live.id, survivor.id]);
  if (!archiveFirst) await completeIndex(page, 2, [obsolete, live]);
  // The promise chain and deferred React commit must actually have run.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect((await state(page)).pagination.a).toMatchObject({ loading: false, hasMore: false, cursor: { id: survivor.id } });
  await expect(body.locator('[data-message-id="obsolete-archive"]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => {
    const { cache } = window.__messengerTest;
    return (await Promise.all([cache.read(), cache.legacy()])).map(rows => rows.map(m => m.id));
  })).toEqual([[live.id, survivor.id], [live.id, survivor.id]]);
});
