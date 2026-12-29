// A row in the conversation list opens the chat; a global profile result
// opens the chat AND its info pane. Don't toggle an already-open pane shut.
export async function prepareCallStart(page) {
  const pane = page.locator('aside.chat-info');
  await pane.waitFor({ state: 'attached' });
  if (await pane.getAttribute('aria-hidden') === 'true') {
    await page.getByRole('button', { name: 'Информация', exact: true }).click();
  }
  const action = page.locator('aside.chat-info.open:not([inert])').getByTestId('start-call');
  await action.waitFor({ state: 'visible', timeout: 15_000 });
  return action;
}
