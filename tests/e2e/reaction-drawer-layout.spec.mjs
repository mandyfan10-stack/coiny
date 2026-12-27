import { test, expect } from '@playwright/test';
import path from 'node:path';
import { exerciseReactionLayout } from './reaction-drawer-probe.mjs';
import { reactionProgress } from './reaction-diagnostics.mjs';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  loadE2eAccounts,
  loginAndUnlock,
  openPersonalChat,
} from './helpers.mjs';

const accounts = loadE2eAccounts();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shotDir = path.join(__dirname, '../../test-results/reaction-drawer');

test.skip(
  accounts.missing.length > 0,
  `Live reaction-drawer E2E requires: ${accounts.missing.join(', ')}`,
);

/**
 * Verifies the reaction emoji bar is not clipped/squeezed for messages
 * near the top of the chat (the original UI bug).
 */
test('reaction drawer stays wide and fully visible at chat top', async ({ browser, page }, testInfo) => {
  test.setTimeout(120_000);
  const progress = reactionProgress(shotDir, testInfo.retry);
  page.setDefaultTimeout(12_000);
  let pageErrors = 0;
  page.on('pageerror', () => { pageErrors++; });

  // On a fresh QA project the peer has no encryption profile until its first
  // login/setup. Load the sender only after the recipient is ready, so that
  // the DM cannot cache a missing recipient key from an earlier profile read.
  await progress('recipient-setup');
  const peer = await browser.newContext();
  try {
    const recipient = await peer.newPage();
    recipient.setDefaultTimeout(12_000);
    await loginAndUnlock(recipient, accounts.second);
  } finally {
    await peer.close();
  }
  await progress('sender-setup');

  await loginAndUnlock(page, accounts.first);
  await progress('open-chat');
  await openPersonalChat(page, accounts.second.username);
  // A new conversation opened from global search may still show its info pane.
  const closeInfo = page.getByRole('button', { name: 'Закрыть информацию', exact: true });
  if (await closeInfo.isVisible()) await closeInfo.click();

  await exerciseReactionLayout(page, progress, metrics =>
    fs.writeFile(path.join(shotDir, `top-message-reaction-${testInfo.retry}.json`), JSON.stringify(metrics, null, 2)),
  );
  expect(pageErrors).toBe(0);
  await progress('complete');
});
