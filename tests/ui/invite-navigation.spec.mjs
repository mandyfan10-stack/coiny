import { test, expect } from '@playwright/test';
const fixture = '/tests/ui/invite-navigation-fixture.html';
async function ready(page, query = '') {
  await page.route('https://audit.supabase.co/**', route => route.abort());
  await page.goto(fixture + query);
  await expect.poll(() => page.evaluate(() => Boolean(window.__invite?.auth))).toBe(true);
}
const open = (page, target) => page.evaluate(target => window.__invite.open(target), target);
test('a user URL opens the personal chat, not a group containing that user', async ({ page }) => {
  await ready(page, '?invite=pasha_gug');
  await expect(page.getByTestId('active-chat')).toHaveText('chat-viewer-pasha_gug');
  expect(await page.evaluate(() => window.__invite.pending())).toBeNull();
  expect(new URL(page.url()).searchParams.has('invite')).toBe(false);
  const state = await page.evaluate(() => ({
    requests: window.__invite.requests.map(request => request.name),
    chats: window.__invite.chats.get('viewer').map(chat => chat.id)
  }));
  expect(state.requests).toEqual(['join_chat_by_invite']);
  expect(state.chats).toEqual(['shared-group', 'chat-viewer-pasha_gug']);
});
test('a pending user link survives login and resolves after the authenticated profile loads', async ({ page }) => {
  await ready(page, '?signedOut&invite=pasha_gug');
  await expect(page.getByTestId('owner')).toHaveText('signed-out');
  expect(await page.evaluate(() => window.__invite.pending())).toBe('pasha_gug');
  expect(await page.evaluate(() => window.__invite.requests.length)).toBe(0);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByTestId('active-chat')).toHaveText('chat-viewer-pasha_gug');
});
test('missing API keeps the link and exposes a retry instead of silently discarding it', async ({ page }) => {
  await ready(page);
  await expect(page.getByTestId('loaded')).not.toHaveText('0');
  await page.evaluate(() => { window.__invite.rpcError = 'PGRST202'; });
  await open(page, 'pasha_gug');
  await expect(page.getByRole('alert')).toContainText('Не удалось открыть чат по ссылке');
  expect(await page.evaluate(() => window.__invite.pending())).toBe('pasha_gug');
  expect(await page.evaluate(() => window.__invite.requests.length)).toBe(1);
  await page.evaluate(() => { window.__invite.rpcError = null; });
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(page.getByTestId('active-chat')).toHaveText('chat-viewer-pasha_gug');
  await expect(page.getByRole('alert')).toHaveCount(0);
});
test('failed hydration never activates an unloaded chat, and retry reuses the created conversation', async ({ page }) => {
  await ready(page);
  await expect(page.getByTestId('loaded')).not.toHaveText('0');
  await page.evaluate(() => { window.__invite.failRefresh = true; });
  await open(page, 'pasha_gug');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('active-chat')).toHaveText('none');
  await page.evaluate(() => { window.__invite.failRefresh = false; });
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(page.getByTestId('active-chat')).toHaveText('chat-viewer-pasha_gug');
  expect(await page.evaluate(() => window.__invite.chats.get('viewer').filter(c => c.id === 'chat-viewer-pasha_gug').length)).toBe(1);
});
test('an invalid link can be dismissed without blocking later links', async ({ page }) => {
  await ready(page);
  await expect(page.getByTestId('loaded')).not.toHaveText('0');
  await page.evaluate(() => { window.__invite.rpcError = 'P0002'; });
  await open(page, 'missing-user');
  await expect(page.getByRole('alert')).toContainText('не найден');
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  expect(await page.evaluate(() => window.__invite.pending())).toBeNull();
  await page.evaluate(() => { window.__invite.rpcError = null; });
  await open(page, 'pasha_gug');
  await expect(page.getByTestId('active-chat')).toHaveText('chat-viewer-pasha_gug');
});
test('self links open Saved Messages and the same link can be opened again', async ({ page }) => {
  await ready(page, '?invite=viewer');
  await expect(page.getByTestId('active-chat')).toHaveText('saved-viewer');
  await page.evaluate(() => window.__invite.chat.setActiveChatId(null));
  await open(page, 'viewer');
  await expect(page.getByTestId('active-chat')).toHaveText('saved-viewer');
});
test('a newer link wins over a delayed earlier response', async ({ page }) => {
  await ready(page);
  await expect(page.getByTestId('loaded')).not.toHaveText('0');
  await page.evaluate(() => { window.__invite.holdRpc = true; });
  await open(page, 'first'); await open(page, 'second');
  await expect.poll(() => page.evaluate(() => window.__invite.requests.length)).toBe(2);
  await page.evaluate(() => window.__invite.requests[1].resolve());
  await expect(page.getByTestId('active-chat')).toHaveText('chat-viewer-second');
  await page.evaluate(() => window.__invite.requests[0].resolve());
  await expect.poll(() => page.evaluate(() => window.__invite.chat.chats.some(c => c.id === 'chat-viewer-first'))).toBe(true);
  await expect(page.getByTestId('active-chat')).toHaveText('chat-viewer-second');
});
test('a delayed invite cannot navigate or clear the pending link of another account', async ({ page }) => {
  await ready(page);
  await expect(page.getByTestId('loaded')).not.toHaveText('0');
  await page.evaluate(() => { window.__invite.holdRpc = true; });
  await open(page, 'pasha_gug');
  await expect.poll(() => page.evaluate(() => window.__invite.requests.length)).toBe(1);
  await page.evaluate(() => window.__invite.auth.signInWithIdentifier('other', 'test-password'));
  await expect(page.getByTestId('owner')).toHaveText('other');
  await expect.poll(() => page.evaluate(() => window.__invite.requests.length)).toBe(2);
  await page.evaluate(() => window.__invite.requests[0].resolve());
  await expect(page.getByTestId('active-chat')).toHaveText('none');
  expect(await page.evaluate(() => window.__invite.pending())).toBe('pasha_gug');
  await page.evaluate(() => window.__invite.requests[1].resolve());
  await expect(page.getByTestId('active-chat')).toHaveText('chat-other-pasha_gug');
  expect(await page.evaluate(() => window.__invite.history.includes('chat-viewer-pasha_gug'))).toBe(false);
});

test('following a fragment invite in the already-open tab opens the chat without reloading', async ({ page }) => {
  await ready(page, '?theme=dark');
  await expect(page.getByTestId('loaded')).not.toHaveText('0');
  await page.evaluate(() => { window.__invite.sameDocument = true; });
  await page.goto(page.url() + '#/start/pasha_gug');
  await expect(page.getByTestId('active-chat')).toHaveText('chat-viewer-pasha_gug');
  expect(await page.evaluate(() => window.__invite.sameDocument)).toBe(true);
  await expect(page).toHaveURL(/\?theme=dark$/);
  expect(await page.evaluate(() => window.__invite.pending())).toBeNull();

  // A second visit, even to the same invite, is an explicit navigation.
  await page.evaluate(() => window.__invite.chat.setActiveChatId(null));
  await page.goto(page.url() + '#invite=pasha_gug');
  await expect(page.getByTestId('active-chat')).toHaveText('chat-viewer-pasha_gug');
});

test('a consumed start route is removed before reloading or dismissing a failed invite', async ({ page }) => {
  await ready(page, '?theme=dark#/start/pasha_gug');
  await expect(page.getByTestId('active-chat')).toHaveText('chat-viewer-pasha_gug');
  await expect(page).toHaveURL(/\?theme=dark$/);

  await page.evaluate(() => { window.__invite.rpcError = 'P0002'; });
  await page.goto(page.url() + '#/start/missing-user');
  await expect(page.getByRole('alert')).toContainText('не найден');
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.reload();
  await expect(page.getByTestId('loaded')).not.toHaveText('0');
  await expect(page.getByTestId('active-chat')).toHaveText('none');
  expect(await page.evaluate(() => window.__invite.requests.length)).toBe(0);
});

test('the full messenger follows fragment invites from an open conversation', async ({ page }) => {
  // Use only local demo identities and block all external HTTP requests.
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await page.goto('/?mock=1');
  await page.getByRole('button', { name: /Быстрый вход в демо-режим/ }).click();
  await page.locator('[data-chat-id="mock-coiny-community"]').click();
  await expect(page.locator('.chat-header-title')).toContainText('Coiny Community');
  await page.goto(page.url() + '#/start/echo_bot');
  await expect(page.locator('.chat-header-title')).toContainText('Echo Bot');
  await expect(page).toHaveURL(/\?mock=1$/);
  await page.goto(page.url() + '#invite=coiny_news');
  await expect(page.locator('.chat-header-title')).toContainText('Coiny News');
});
