import { expect } from '@playwright/test';

export async function exerciseReactionLayout(page, progress, saveMetrics) {
  await progress('composer-ready');
  const composer = page.locator('.chat-footer-input');
  const textarea = composer.getByRole('textbox', { name: 'Сообщение', exact: true });
  await expect(textarea).toBeEditable({ timeout: 15_000 });

  // Populate enough real space below our marker to bring it to the top even
  // in a brand-new conversation. Never fall back to an arbitrary older row.
  await progress('seed');
  const marker = `E2E-REACT-TOP-${Date.now()}`;
  for (const value of [marker, Array.from({ length: 48 }, (_, i) => `QA layout ${i + 1}`).join('\n')]) {
    await textarea.fill(value);
    await composer.getByRole('button', { name: 'Отправить', exact: true }).click();
    await expect(textarea).toHaveValue('');
  }
  await progress('position-row');
  const chatBody = page.locator('.chat-body').first();
  await chatBody.waitFor({ state: 'visible' });

  // Register manual intent so background synchronization does not pin the chat
  // back to the latest message while the test inspects an older row.
  await chatBody.dispatchEvent('wheel', { deltaY: -1000 });

  // Bring the exact test marker up without jumping through unrelated history.
  const targetRow = page.locator('.message-row').filter({ hasText: marker });
  await expect(targetRow).toBeVisible({ timeout: 15_000 });

  await targetRow.evaluate((el) => {
    el.scrollIntoView({ block: 'start', inline: 'nearest' });
  });
  // Nudge so the row sits flush under the header / top of scroll area
  await chatBody.evaluate((el) => {
    el.scrollTop = Math.max(0, el.scrollTop - 8);
  });
  await page.waitForTimeout(200);

  // Exercise the actual mouse path so clipped or unreachable controls fail the test.
  await progress('open-toolbar');
  const bubble = targetRow.locator('.message-bubble');
  await bubble.hover();
  const topGap = await bubble.evaluate(el => el.getBoundingClientRect().top - el.closest('.chat-body').getBoundingClientRect().top);
  expect(topGap).toBeGreaterThanOrEqual(-1);
  expect(topGap).toBeLessThan(32);
  const id = await targetRow.getAttribute('data-message-id');
  expect(id).toBeTruthy();
  const smileBtn = page.locator(`[data-message-actions-for="${id}"]`).getByRole('button', { name: 'Реакция', exact: true });
  await expect(smileBtn).toBeVisible();
  await progress('open-drawer');
  await smileBtn.click();

  const drawer = page.locator('.reaction-drawer').first();
  await expect(drawer).toBeAttached({ timeout: 8_000 });
  // Wait until layout effect places it (visibility: visible)
  const visibleWidth = () => page.evaluate(() => {
    const el = document.querySelector('.reaction-drawer');
    return el && getComputedStyle(el).visibility === 'visible' ? el.getBoundingClientRect().width : 0;
  });
  await expect.poll(visibleWidth, { timeout: 5_000 }).toBeGreaterThan(100);

  await progress('measure');
  const metrics = await drawer.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    const items = [...el.querySelectorAll('.reaction-drawer-item')].map((item) => {
      const r = item.getBoundingClientRect();
      return { w: r.width, h: r.height, hasLabel: Boolean(item.textContent?.trim()) };
    });
    return {
      width: rect.width,
      height: rect.height,
      top: rect.top,
      left: rect.left,
      right: rect.right,
      bottom: rect.bottom,
      visibility: style.visibility,
      overflow: style.overflow,
      itemCount: items.length,
      items,
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
    };
  });

  // Keep release diagnostics limited to layout measurements, without network traces.
  await saveMetrics(metrics);

  // Core assertions for the bug: drawer must not be a narrow sliver
  expect(metrics.visibility).toBe('visible');
  expect(metrics.itemCount).toBeGreaterThanOrEqual(6);
  expect(metrics.width, `drawer too narrow: ${metrics.width}px`).toBeGreaterThan(160);
  expect(metrics.height, `drawer too short: ${metrics.height}px`).toBeGreaterThan(24);

  // Fully inside the viewport (not clipped at edges)
  expect(metrics.top).toBeGreaterThanOrEqual(0);
  expect(metrics.left).toBeGreaterThanOrEqual(0);
  expect(metrics.right).toBeLessThanOrEqual(metrics.viewportW + 1);
  expect(metrics.bottom).toBeLessThanOrEqual(metrics.viewportH + 1);

  // Each emoji cell must be readable
  for (const item of metrics.items) {
    expect(item.w, 'emoji cell too narrow').toBeGreaterThan(16);
    expect(item.h, 'emoji cell too short').toBeGreaterThan(16);
    expect(item.hasLabel).toBe(true);
  }

  await progress('scroll');
  // Scroll the chat while drawer is open — it should reposition or stay usable.
  await chatBody.evaluate((el) => {
    el.scrollTop = Math.min(el.scrollHeight, el.scrollTop + 40);
  });
  await page.waitForTimeout(200);

  // An offscreen anchor closes its drawer. Query absence directly: locator
  // evaluation would wait for the absent drawer until the entire test expires.
  if ((await visibleWidth()) <= 100) {
    await progress('reopen');
    await targetRow.scrollIntoViewIfNeeded();
    await targetRow.locator('.message-bubble').hover();
    await smileBtn.click();
    await expect.poll(visibleWidth, { timeout: 5_000 }).toBeGreaterThan(100);
  }

  await progress('verify');
  await expect(drawer).toBeVisible({ timeout: 5_000 });
  await expect.poll(visibleWidth, { timeout: 5_000 }).toBeGreaterThan(160);
}
