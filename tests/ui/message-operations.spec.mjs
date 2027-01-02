import { test, expect } from '@playwright/test';
test.beforeEach(async ({page}) => { await page.routeWebSocket(/.*/, () => {}); });
const fixture = '/tests/ui/message-operations-fixture.html';
const input = page => page.getByRole('textbox', { name: 'Сообщение', exact: true });
async function open(page) {
 await page.goto(fixture);
 await expect(input(page)).toBeVisible();
}
async function select(page, id) { await page.evaluate(id => window.__messageOperations.select(id), id); }
async function action(page, id, name) {
 const bubble = page.locator(`[data-message-id="${id}"] .message-bubble`);
 if (await page.evaluate(() => matchMedia('(min-width:769px) and (hover:hover) and (pointer:fine)').matches)) {
  await bubble.hover();
  await page.locator(`[data-message-actions-for="${id}"]`).getByRole('button', {name, exact:true}).click();
  return;
 }
 await bubble.locator('.message-text [dir="auto"]').tap();
 const sheet = page.getByRole('dialog', { name: 'Действия с сообщением' });
 await sheet.getByRole('menuitem', { name, exact: true }).click();
}
test('receipts persist in a member’s legacy history without changing another member’s copy', async ({ page }) => {
 await open(page);
 await page.evaluate(async () => {
  const ops = window.__messageOperations;
  const { dataService } = await import('/src/services/dataLayer.js');
  const db = await import('/src/utils/indexedDbHelper.js');
  dataService.markMessagesAsRead = async () => false;
  dataService.fetchUnreadChatCounts = async () => new Map();
  const message = ops.chats.find(c => c.id === 'source').messages.find(m => m.id === 'two');
  await db.saveCachedMessages('source', [{ ...message, reads:['earlier'], readForViewer:false }], 'self');
  // Two members on the same browser may cache the same group message ID.
  await db.saveCachedMessage({ ...message, reads:['member-b'], read:true, readForViewer:true }, 'source', 'member-b');
  ops.enableRealtime(null);
 });
 await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
 await page.evaluate(() => window.__messageOperations.emit('message_reads','INSERT',{ message_id:'two', profile_id:'self' }));
 await expect.poll(() => page.evaluate(async () => {
  const db = await import('/src/utils/indexedDbHelper.js');
  const [m] = await db.getCachedMessages('source','self');
  const [b] = await db.getCachedMessagesForChat('source', 'member-b');
  return [[m.readForViewer, [...(m.reads || [])].sort()], [b.readForViewer, b.reads]];
 })).toEqual([[true, ['earlier','self']], [true, ['member-b']]]);
});

test('draft text and reply survive switching, reload and edit cancellation without mixing accounts', async ({ page }) => {
 await open(page);
 await input(page).fill('Черновик первого чата');
 await action(page, 'two', 'Ответить');
 await select(page, 'target'); await input(page).fill('Другой черновик');
 await select(page, 'source'); await expect(input(page)).toHaveValue('Черновик первого чата');
 await expect(page.getByRole('button', { name: 'Отменить ответ' })).toBeVisible();
 await action(page, 'one', 'Изменить'); await input(page).fill('Несохранённая правка');
 await page.getByRole('button', { name: 'Отменить редактирование' }).click();
 await expect(input(page)).toHaveValue('Черновик первого чата');
 await expect.poll(() => page.evaluate(async () => {
  const { loadChatDrafts } = await import('/src/utils/indexedDbHelper.js');
  return (await loadChatDrafts('self')).source?.text;
 })).toBe('Черновик первого чата');
 await page.reload(); await expect(input(page)).toHaveValue('Черновик первого чата');
 await select(page, 'target'); await expect(input(page)).toHaveValue('Другой черновик');
 await page.evaluate(() => window.__messageOperations.setUser({ id: 'another', name: 'Другой' }));
 await expect(input(page)).toHaveValue('');
});
test('edits update the same bubble, retain the draft and keep failed edit text', async ({ page }) => {
 await open(page); await input(page).fill('Черновик');
 await action(page, 'one', 'Изменить'); await input(page).fill('Исправленный текст');
 await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
 await expect(page.locator('[data-message-id="one"]')).toContainText('Исправленный текст');
 await expect(page.locator('[data-message-id="one"] .message-edited')).toHaveText('изменено');
 await expect(input(page)).toHaveValue('Черновик');
 await expect(page.locator('[data-message-id]')).toHaveCount(3);
 await action(page, 'one', 'Изменить'); await input(page).fill('Не потерять при ошибке');
 await page.evaluate(() => { window.__messageOperations.failEdit = true; });
 await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
 await expect(page.getByRole('alert')).toContainText('ошибка');
 await expect(input(page)).toHaveValue('Не потерять при ошибке');
 await expect(page.locator('[data-message-id="one"]')).toContainText('Исправленный текст');
});
test('confirmed edit survives legacy-only fallback without touching another account', async ({ page }) => {
  await open(page);
  await page.evaluate(async () => {
    const cache = await import('/src/utils/indexedDbHelper.js');
    const row = window.__messageOperations.chats[0].messages[0];
    await cache.saveCachedMessages('source', [row], 'self'); // older cache format only
    await cache.saveCachedMessagesBatch('source', [{ ...row, text: 'Чужой кеш' }], 'other');
  });
  await action(page, 'one', 'Изменить');
  await input(page).fill('Изменено в кеше');
  await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  await expect(page.locator('[data-message-id="one"]')).toContainText('Изменено в кеше');
  await expect.poll(() => page.evaluate(async () => {
    const cache = await import('/src/utils/indexedDbHelper.js');
    return Promise.all(['self', 'other'].map(async owner => (await cache.getCachedMessagesForChat('source', owner))[0]?.text));
  })).toEqual(['Изменено в кеше', 'Чужой кеш']);
});

test('forwarding multiple messages preserves order, origin, comment and source drafts', async ({ page }) => {
 await open(page); await input(page).fill('Сохранить исходный черновик');
 await action(page, 'one', 'Выбрать');
 await page.locator('[data-message-id="two"]').getByRole('checkbox').check();
 await page.getByRole('toolbar', { name: 'Выбранные сообщения' }).getByRole('button', { name: 'Переслать' }).click();
 const dialog = page.getByRole('dialog', { name: 'Переслать сообщения' });
 await dialog.getByRole('option', { name: 'Друзья' }).click();
 await dialog.getByRole('textbox', { name: 'Комментарий к пересылке' }).fill('Посмотри');
 await dialog.getByRole('button', { name: 'Отправить', exact: true }).click();
 await expect(dialog).toHaveCount(0);
 await expect(input(page)).toHaveValue('Сохранить исходный черновик');
 await select(page, 'target');
 const rows = page.locator('[data-message-id]'); await expect(rows).toHaveCount(3);
 await expect(rows.nth(0)).toContainText('Посмотри');
 await expect(rows.nth(1)).toContainText('Первое сообщение'); await expect(rows.nth(1)).toContainText('Переслано от Алексей');
 await expect(rows.nth(2)).toContainText('Сообщение Анны'); await expect(rows.nth(2)).toContainText('Переслано от Анна');
});
test('desktop Up edits the latest own message and Escape restores composition; Back dismisses forward dialog first', async ({ page }) => {
 await open(page); await input(page).press('ArrowUp');
 await expect(input(page)).toHaveValue('Ещё одно сообщение');
 await input(page).press('Escape'); await expect(input(page)).toHaveValue('');
 await action(page, 'two', 'Переслать');
 const dialog = page.getByRole('dialog', { name: 'Переслать сообщения' }); await expect(dialog).toBeVisible();
 await page.evaluate(() => window.handleAndroidBackButton());
 await expect(dialog).toHaveCount(0); await expect(input(page)).toBeVisible();
});

test('partial forwarding retry does not duplicate acknowledged messages or the comment', async ({ page }) => {
 await open(page); await action(page,'one','Выбрать');
 await page.locator('[data-message-id="two"]').getByRole('checkbox').check();
 await page.getByRole('toolbar',{name:'Выбранные сообщения'}).getByRole('button',{name:'Переслать'}).click();
 const dialog=page.getByRole('dialog',{name:'Переслать сообщения'});
 await dialog.getByRole('option',{name:'Друзья'}).click();
 await dialog.getByRole('textbox',{name:'Комментарий к пересылке'}).fill('Комментарий');
 await page.evaluate(()=>{window.__messageOperations.failSendAt=3;});
 await dialog.getByRole('button',{name:'Отправить',exact:true}).click();
 await expect(dialog.getByRole('alert')).toContainText('Не удалось');
 await expect(dialog.getByRole('status')).toContainText('1 из 2');
 await page.evaluate(()=>{window.__messageOperations.failSendAt=null;});
 await dialog.getByRole('button',{name:'Продолжить пересылку'}).click();
 await expect(dialog).toHaveCount(0); await select(page,'target');
 await expect(page.locator('[data-message-id]')).toHaveCount(3);
 await expect(page.locator('.message-text').filter({hasText:'Комментарий'})).toHaveCount(1);
});

test('drafts stay encrypted and decrypt across simultaneous tabs', async ({ page, context }) => {
 const other=await context.newPage();
 await Promise.all([open(page),open(other)]);
 await input(page).fill('Секретный черновик один');
 await select(other,'target');await input(other).fill('Секретный черновик два');
 for (const tab of [page,other]) {
  await expect.poll(()=>tab.evaluate(async()=>{
   const {loadChatDrafts}=await import('/src/utils/indexedDbHelper.js');
   const drafts=await loadChatDrafts('self');return Object.values(drafts).map(item=>item.text).sort();
  })).toEqual(['Секретный черновик два','Секретный черновик один']);
 }
 const raw=await page.evaluate(async()=>{
  const {initOfflineDB}=await import('/src/utils/indexedDbHelper.js');const db=await initOfflineDB();
  return new Promise((resolve,reject)=>{const request=db.transaction('chat-drafts','readonly').objectStore('chat-drafts').getAll();request.onsuccess=()=>resolve(JSON.stringify(request.result));request.onerror=()=>reject(request.error);});
 });
 expect(raw).not.toContain('Секретный');expect(raw).not.toContain('replyTo');
 await other.close();
});

for (const mime of ['image/png', 'video/mp4', 'audio/ogg', 'image/avif', 'audio/aac', 'audio/flac', 'video/ogg']) {
test(`forwarded ${mime} uses an allowed upload name and fresh recipient encryption`, async ({ page }) => {
 await open(page);
 const result=await page.evaluate(async(mime)=>{
  const {supabase}=await import('/src/supabaseClient.js');
  const {dataService}=await import('/src/services/dataLayer.js');
  const {prepareForwardMedia}=await import('/src/services/forwardMedia.js');
  const {getAttachmentMimeType}=await import('/src/utils/mediaValidation.ts');
  const {encryptFileForE2EE,decryptFile}=await import('/src/utils/e2eeHelper.js');
  const sourceKey=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const targetKey=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const original=new Blob(['private attachment bytes'],{type:mime});
  const encrypted=await encryptFileForE2EE(original,sourceKey); let uploaded;
  const storage=supabase.storage;const savedFrom=storage.from;
  const live=dataService.isLive;dataService.isLive=()=>true;
  storage.from=()=>({download:async()=>({data:encrypted,error:null}),upload:async(path,blob,options)=>{
   // Match the server's filename gate: the former forward_ path must fail.
   if (!/^(msg|record)_[0-9a-f-]{36}\.(jpg|jpeg|png|gif|webp|avif|mp4|webm|ogg|ogv|m4a|mp3|wav|aac|flac)$/i.test(path.split('/').pop())) return {error:new Error('Upload filename rejected')};
   uploaded={path,blob,options};return{error:null};
  }});
  const source={id:'source',type:'personal',members:[{id:'self'},{id:'peer'}]};
  const target={...source,id:'target'};
  try {
   const extension=mime==='video/ogg'?'ogv':mime.split('/')[1];
   const url=await prepareForwardMedia({text:'Подпись',media:`storage://chat-attachments/source/self/file.${extension}`},source,target,'self','ab400000-0000-4000-8000-000000000001',{
    e2eePrivateKey:null,sharedKeysCache:{source:sourceKey,target:targetKey},setSharedKeysCache:()=>{},guard:()=>{}
   });
   const decoded=await decryptFile(uploaded.blob,targetKey,getAttachmentMimeType(uploaded.path,'image/webp'));
   let sourceKeyRejected=false;try{await decryptFile(uploaded.blob,sourceKey,mime);}catch{sourceKeyRejected=true;}
   return {url,path:uploaded.path,contentType:uploaded.options.contentType,text:await decoded.text(),restoredMime:decoded.type,sourceKeyRejected,different:await uploaded.blob.text()!==await encrypted.text()};
  } finally { storage.from=savedFrom;dataService.isLive=live; }
 },mime);
 expect(result.path).toBe(`target/self/msg_ab400000-0000-4000-8000-000000000001.${mime==='video/ogg'?'ogv':mime.split('/')[1]}`);
 expect(result.restoredMime).toBe(mime);expect(result.contentType).toBe('application/octet-stream');expect(result.text).toBe('private attachment bytes');
 expect(result.sourceKeyRejected).toBe(true);expect(result.different).toBe(true);expect(result.url).not.toContain('source/self');
});
}

test('forward dialog fits a narrow low viewport and traps keyboard focus', async ({ page }) => {
 await open(page);await action(page,'one','Переслать');
 const dialog=page.getByRole('dialog',{name:'Переслать сообщения'});
 for(const size of [{width:320,height:360},{width:390,height:360},{width:1024,height:360}]){
  await page.setViewportSize(size);
  await expect.poll(()=>dialog.evaluate(node=>{const box=node.getBoundingClientRect();return box.left>=-1&&box.right<=innerWidth+1&&box.top>=-1&&box.bottom<=innerHeight+1;})).toBe(true);
 }
 await dialog.getByRole('textbox',{name:'Найти чат для пересылки'}).focus();
 await page.keyboard.press('Shift+Tab');
 await expect.poll(()=>dialog.evaluate(node=>node.contains(document.activeElement))).toBe(true);
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(input(page)).toBeFocused();
});

test('encrypted realtime edits preserve the newest revision, reactions and read receipts despite slow decryption', async ({ page }) => {
 await open(page);
 await page.evaluate(async () => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  window.__messageOperations.testKey = key;
  window.__messageOperations.enableRealtime(key);
 });
 await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
 await page.evaluate(async () => {
  const control = window.__messageOperations;
  const { encryptMessage } = await import('/src/utils/e2eeHelper.js');
  const encrypt = async text => { const value = await encryptMessage(text, control.testKey); return `e2ee:aes-gcm:${value.ciphertext}:${value.iv}`; };
  const row = { id: 'two', chat_id: 'source', sender_id: 'peer', text: await encrypt('Первая правка'), media: null,
   forwarded_from: null, reply_to: null, edited_at: '2026-10-18T12:00:00.123456Z', read: false, reactions: [] };
  const newer = { ...row, text: await encrypt('Последняя правка'), edited_at: '2026-10-18T12:00:00.123457Z',
   reactions: [{ emoji: '👍', count: 1, users: ['peer'] }] };
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const original = crypto.subtle.decrypt.bind(crypto.subtle);
  let first = true;
  crypto.subtle.decrypt = async (...args) => { if (first) { first = false; await gate; } return original(...args); };
  try {
   const pending = control.emit('messages', 'UPDATE', row);
   await new Promise(resolve => setTimeout(resolve, 0));
   await control.emit('messages', 'UPDATE', newer);
   await control.emit('message_reads', 'INSERT', { message_id: 'two', profile_id: 'self' });
   release(); await pending;
  } finally { release(); crypto.subtle.decrypt = original; }
 });
 const row = page.locator('[data-message-id="two"]');
 await expect(row).toContainText('Последняя правка');
 await expect(row.locator('.message-edited')).toHaveText('изменено');
 await expect.poll(() => page.evaluate(() => {
  const item = window.__messageOperations.chats.find(chat => chat.id === 'source').messages.find(message => message.id === 'two');
  return { text: item.text, read: item.read, reads: item.reads, reactions: item.reactions };
 })).toEqual({ text: 'Последняя правка', read: true, reads: ['self'], reactions: [{ emoji: '👍', count: 1, users: ['peer'] }] });
});

test('creating Saved for forwarding keeps the source chat and its draft open', async ({ page }) => {
 await open(page); await input(page).fill('Исходный черновик');
 await page.evaluate(() => window.__messageOperations.removeSaved());
 await action(page, 'two', 'Переслать');
 const dialog = page.getByRole('dialog', { name: 'Переслать сообщения' });
 await dialog.getByRole('button', { name: 'Добавить «Избранное»' }).click();
 await expect(dialog.getByRole('option', { name: 'Избранное' })).toHaveAttribute('aria-selected', 'true');
 await dialog.getByRole('button', { name: 'Отправить', exact: true }).click();
 await expect(dialog).toHaveCount(0); await expect(input(page)).toHaveValue('Исходный черновик');
 await select(page, 'chat-saved-self');
 await expect(page.locator('[data-message-id]')).toContainText('Сообщение Анны');
 await expect(page.locator('.message-forward-origin')).toContainText('Анна');
});

test('sending retains the keyboard focus and clears a persisted draft only after acceptance', async ({ page }) => {
 await open(page); await input(page).fill('Отправить без потери фокуса');
 await input(page).press('Enter');
 await expect(input(page)).toHaveValue(''); await expect(input(page)).toBeFocused();
 await expect.poll(() => page.evaluate(async () => {
  const { loadChatDrafts } = await import('/src/utils/indexedDbHelper.js');
  return (await loadChatDrafts('self')).source;
 })).toBeUndefined();
});

test('forwarding fits the visual viewport above a mobile keyboard', async ({ page }) => {
 await open(page); await action(page, 'one', 'Переслать');
 await page.setViewportSize({ width: 390, height: 844 });
 const dialog = page.getByRole('dialog', { name: 'Переслать сообщения' });
 await page.evaluate(() => {
  Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 320 });
  Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, value: 100 });
  window.visualViewport.dispatchEvent(new Event('resize'));
 });
 await expect.poll(() => dialog.evaluate(node => { const box = node.getBoundingClientRect(); return box.top >= 99 && box.bottom <= 421; })).toBe(true);
 await dialog.getByRole('textbox', { name: 'Комментарий к пересылке' }).fill('Комментарий с клавиатурой');
 await expect(dialog.getByRole('button', { name: 'Отправить', exact: true })).toBeInViewport();
});

test('selection replaces the header, keeps controls separate and lets message taps toggle without opening media', async ({ page }) => {
 for (const width of [320, 390, 768, 1024, 1920]) {
  await page.setViewportSize({ width: await page.evaluate(() => navigator.maxTouchPoints > 0) ? 390 : 1024, height: 600 });
  await open(page);
  const header = await page.locator('.chat-header').boundingBox();
  await action(page, 'one', 'Выбрать');
  await page.setViewportSize({ width, height:600 });
  const toolbar = page.getByRole('toolbar', { name: 'Выбранные сообщения' });
  await expect(toolbar).toBeVisible();
  await expect(page.locator('.chat-header')).toHaveCount(1);
  expect((await toolbar.boundingBox()).height).toBe(header.height);
  await expect(page.locator('.message-hover-actions-fixed')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Действия с сообщением' })).toHaveCount(0);
  for (const id of ['one', 'two', 'three']) {
   const row = page.locator(`[data-message-id="${id}"]`);
   const target = await row.locator('.message-select-target').boundingBox();
   const bubble = await row.locator('.message-bubble').boundingBox();
   expect(target.x + target.width).toBeLessThanOrEqual(bubble.x);
   expect(bubble.x + bubble.width).toBeLessThanOrEqual(width + 1);
   expect(await row.locator('input').evaluate(el => getComputedStyle(el).borderRadius)).toBe('50%');
  }
  await page.locator('[data-message-id="two"] .message-bubble').click();
  await expect(toolbar).toContainText('Выбрано: 2');
  await page.locator('[data-message-id="two"] .message-bubble').click();
  await expect(toolbar).toContainText('Выбрано: 1');
  await toolbar.getByRole('button', { name: 'Отменить выбор' }).press('Escape');
  await expect(toolbar).toHaveCount(0);
  await expect(input(page)).toBeFocused();
 }
});

test('selected image fits beside the round marker on low screens and clicking it does not open the viewer', async ({ page }, testInfo) => {
 await open(page);
 await page.evaluate(() => {
  const chats = window.__messageOperations.chats;
  chats[0].messages = [{ id:'photo', senderId:'peer', text:'', media:'/code_story.png', timestamp:'2026-10-18T10:03:00Z' }];
  localStorage.setItem('operations-messages', JSON.stringify(chats));
 });
 for (const width of [320, 390, 768, 1024, 1920]) {
  await page.setViewportSize({ width: await page.evaluate(() => navigator.maxTouchPoints > 0) ? 390 : 1024, height:360 });
  await page.reload();
  const row=page.locator('[data-message-id="photo"]');
  await expect(row.locator('img').last()).toBeVisible();
  // Enter via the same production control as a user, including the touch sheet.
  if (await page.evaluate(() => matchMedia('(min-width:769px) and (hover:hover) and (pointer:fine)').matches)) {
   await row.locator('.message-bubble').hover();
   await page.locator('[data-message-actions-for="photo"]').getByRole('button',{name:'Выбрать',exact:true}).click();
  } else {
   await row.locator('.message-bubble').dispatchEvent('contextmenu');
   await page.getByRole('menuitem',{name:'Выбрать',exact:true}).click();
  }
  await page.setViewportSize({width,height:360});
  const toolbar=page.getByRole('toolbar',{name:'Выбранные сообщения'});
  await expect(toolbar).toContainText('Выбрано: 1');
  const marker=await row.locator('.message-select-target').boundingBox();
  const bubble=await row.locator('.message-bubble').boundingBox();
  expect(marker.x+marker.width).toBeLessThanOrEqual(bubble.x);
  expect(bubble.x+bubble.width).toBeLessThanOrEqual(width+1);
  const header = await toolbar.boundingBox();
  const scrollport = await page.locator('.chat-body').boundingBox();
  expect(bubble.y).toBeGreaterThanOrEqual(header.y + header.height);
  // A reader may still be scrolled to the date/unread dividers; selecting
  // must not force them to the bottom. The whole photo must fit in one view.
  expect(bubble.height).toBeLessThanOrEqual(scrollport.height);
  await row.locator('.message-bubble').scrollIntoViewIfNeeded();
  const visible = await row.locator('.message-bubble').boundingBox();
  expect(visible.y).toBeGreaterThanOrEqual(scrollport.y - 1);
  expect(visible.y + visible.height).toBeLessThanOrEqual(scrollport.y + scrollport.height + 1);
  // The actual photo must remain visible, not disappear to satisfy the bounds.
  const image = await row.locator('img.bubble-media').boundingBox();
  expect(Math.min(image.width, image.height)).toBeGreaterThan(44);
  if (width===390 || width===1024) await page.screenshot({path:testInfo.outputPath(`selection-image-${width}.png`)});
  await row.locator('img').last().click();
  await expect(toolbar).toContainText('Выбрано: 0');
  await expect(toolbar.getByRole('button',{name:'Переслать'})).toBeDisabled();
  await expect(page.getByRole('dialog',{name:'Просмотр изображения'})).toHaveCount(0);
 }
});

test('delete keeps the bubble and both caches until confirmed, then clears the last row after retry', async ({ page }) => {
 let attempts = 0;
 await page.route('**/rest/v1/rpc/remove_chat_message', async route => {
   expect(route.request().postDataJSON()).toEqual({ p_message_id: 'one' });
   attempts++;
   await route.fulfill({ status: attempts === 1 ? 503 : 204, contentType: 'application/json',
     body: attempts === 1 ? JSON.stringify({ message: 'Fixture temporarily unavailable' }) : '' });
 });
 await open(page);
 await page.evaluate(async () => {
   const cache = await import('/src/utils/indexedDbHelper.js');
   const row = window.__messageOperations.chats[0].messages[0];
   await cache.saveCachedMessagesBatch('source', [row], 'self');
   await cache.saveCachedMessages('source', [row], 'other');
 });
 const ids = () => page.evaluate(async () => {
   const cache = await import('/src/utils/indexedDbHelper.js');
   return Promise.all([cache.getCachedMessagesForChat('source', 'self'),
     cache.getCachedMessages('source', 'self'), cache.getCachedMessages('source', 'other')])
     .then(groups => groups.map(rows => rows.map(row => row.id)));
 });
 await action(page, 'one', 'Удалить');
 await expect(page.getByRole('alert')).toContainText('Не удалось подтвердить удаление');
 await expect(page.locator('[data-message-id="one"]')).toBeVisible();
 expect(await ids()).toEqual([['one'], ['one'], ['one']]);
 await action(page, 'one', 'Удалить');
 await expect(page.locator('[data-message-id="one"]')).toHaveCount(0);
 await expect(page.getByRole('alert')).toHaveCount(0);
 expect(attempts).toBe(2);
 await page.reload();
 await expect(input(page)).toBeVisible();
 expect(await ids()).toEqual([[], [], ['one']]);
});

test('scoped deletion removes legacy-only messages without touching a different owner or chat', async ({ page }) => {
 await open(page);
 const result = await page.evaluate(async () => {
   const cache = await import('/src/utils/indexedDbHelper.js');
   const row = window.__messageOperations.chats[0].messages[0];
   await cache.saveCachedMessagesBatch('target', [row], 'other');
   await cache.saveCachedMessages('source', [row], 'self');
   await cache.saveCachedMessages('target', [row], 'self');
   await cache.deleteCachedMessage(row.id, 'source', 'self');
   return Promise.all([cache.getCachedMessagesForChat('source', 'self'),
     cache.getCachedMessagesForChat('target', 'self'), cache.getCachedMessagesForChat('target', 'other')])
     .then(groups => groups.map(rows => rows.map(message => message.id)));
 });
 expect(result).toEqual([[], ['one'], ['one']]);
});

async function persistedDraft(page, chatId) {
 return page.evaluate(async id => {
  const { loadChatDrafts } = await import('/src/utils/indexedDbHelper.js');
  return (await loadChatDrafts('self'))[id];
 }, chatId);
}

for (const identical of [false, true]) {
 test(`older tab sending must preserve newer persisted revision (same text: ${identical})`, async ({ page, context }) => {
  await open(page);
  await input(page).fill('Исходный текст');
  await expect.poll(async () => (await persistedDraft(page, 'source'))?.text).toBe('Исходный текст');
  const before = (await persistedDraft(page, 'source')).revision;
  const other = await context.newPage();
  await open(other);
  await expect(input(other)).toHaveValue('Исходный текст');
  await input(other).fill('Промежуточный текст');
  const latest = identical ? 'Исходный текст' : 'Новая версия';
  await input(other).fill(latest);
  await expect.poll(async () => {
   const saved = await persistedDraft(other, 'source');
   return saved?.text === latest && saved.revision !== before;
  }).toBe(true);
  const updated = await persistedDraft(other, 'source');
  await input(page).press('Enter');
  await expect(page.locator('.message-text').filter({ hasText: 'Исходный текст' })).toHaveCount(1);
  // Wait for acknowledgement cleanup, not only the optimistic message bubble.
  await expect.poll(() => page.evaluate(() => window.__messageOperations.drafts?.source?.revision)).toBe(updated.revision);
  await expect(input(page)).toHaveValue(latest);
  await other.reload(); await expect(input(other)).toHaveValue(latest);
  expect((await persistedDraft(other, 'source')).revision).toBe(updated.revision);
 });
}

test('late acceptance clears only the origin revision after switching chats', async ({ page }) => {
 await open(page);
 await page.evaluate(() => { window.__messageOperations.holdSend = true; });
 await input(page).fill('Уже отправлено'); await input(page).press('Enter');
 await expect.poll(() => page.evaluate(() => !!window.__messageOperations.releaseSend)).toBe(true);
 await select(page, 'target'); await input(page).fill('Черновик соседнего чата');
 await page.evaluate(() => window.__messageOperations.releaseSend());
 await expect.poll(() => persistedDraft(page, 'source')).toBeUndefined();
 await expect(input(page)).toHaveValue('Черновик соседнего чата');
 await select(page, 'source'); await expect(input(page)).toHaveValue('');
 await page.reload(); await expect(input(page)).toHaveValue('');
 await select(page, 'target'); await expect(input(page)).toHaveValue('Черновик соседнего чата');
});

test('legacy persisted draft without revision loads and clears after acceptance', async ({ page }) => {
 await open(page);
 await page.evaluate(async () => {
  // No revision matches a draft created by an earlier release.
  const { saveChatDraft } = await import('/src/utils/indexedDbHelper.js');
  await saveChatDraft('self', 'source', { text: 'Старый формат', replyTo: null });
 });
 await page.reload(); await expect(input(page)).toHaveValue('Старый формат');
 await input(page).press('Enter'); await expect(input(page)).toHaveValue('');
 await expect.poll(() => persistedDraft(page, 'source')).toBeUndefined();
});

test('editing the origin draft while send is pending keeps the newer revision', async ({ page }) => {
 await open(page);
 await page.evaluate(() => { window.__messageOperations.holdSend = true; });
 await input(page).fill('Первый текст'); await input(page).press('Enter');
 await expect.poll(() => page.evaluate(() => !!window.__messageOperations.releaseSend)).toBe(true);
 // The composer is read-only while sending; re-open the origin while its
 // delayed acknowledgement is still pending.
 await select(page, 'target'); await expect(input(page)).toHaveValue('');
 await select(page, 'source'); await expect(input(page)).toBeEditable();
 await input(page).fill('Следующий текст');
 await page.evaluate(() => window.__messageOperations.releaseSend());
 await expect(page.locator('.message-text').filter({ hasText: 'Первый текст' })).toHaveCount(1);
 await expect.poll(async () => (await persistedDraft(page, 'source'))?.text).toBe('Следующий текст');
 await page.reload(); await expect(input(page)).toHaveValue('Следующий текст');
});

test('incoming messages have reply but not delete in the action menu', async ({ page }) => {
 await open(page);
 const bubble = page.locator('[data-message-id="two"] .message-bubble');
 const desktop = await page.evaluate(() => matchMedia('(min-width:769px) and (hover:hover) and (pointer:fine)').matches);
 if (desktop) await bubble.hover();
 else await bubble.locator('.message-text [dir="auto"]').tap();
 const menu = desktop ? page.locator('[data-message-actions-for="two"]') : page.getByRole('dialog', { name: 'Действия с сообщением' });
 const role = desktop ? 'button' : 'menuitem';
 await expect(menu.getByRole(role, { name: 'Ответить', exact: true })).toBeVisible();
 // Inspect the same mounted toolbar atomically: a hover timeout unmounts
 // the entire menu and would otherwise also satisfy a negative locator.
 const labels = await menu.evaluate(node => [...node.querySelectorAll('button')]
   .map(button => (button.title || button.textContent).trim()));
 expect(labels).toContain('Ответить');
 expect(labels).not.toContain('Удалить');
});

test('ID-only realtime deletion removes an unloaded legacy row for this owner only', async ({ page }) => {
 await open(page);
 await page.evaluate(async () => {
  const cache = await import('/src/utils/indexedDbHelper.js');
  const base = window.__messageOperations.chats[0].messages[0];
  const row = { ...base, id: 'legacy-unloaded' }, keep = { ...base, id: 'legacy-keep' };
  await cache.saveCachedMessages('target', [row, keep], 'self');
  await cache.saveCachedMessages('target', [row, keep], 'self-other');
  await cache.saveCachedMessages('target', [row, keep], 'self:other');
  await cache.saveCachedMessagesBatch('another', [row], 'another-user');
  window.__messageOperations.enableRealtime(null);
 });
 await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
 const readIds = () => page.evaluate(async () => {
  const cache = await import('/src/utils/indexedDbHelper.js');
  const result = await Promise.all(['self', 'self-other', 'self:other'].map(user => cache.getCachedMessages('target', user)));
  result.push(await cache.getCachedMessagesForChat('another', 'another-user'));
  return result.map(rows => rows.map(row => row.id));
 });
 // Both legacy rows share the same timestamp: history breaks the tie by ID, not insertion order.
 const both = ['legacy-keep', 'legacy-unloaded'];
 await expect.poll(readIds).toEqual([both, both, both, ['legacy-unloaded']]);
 await page.evaluate(() => window.__messageOperations.emit('messages', 'DELETE', { id: 'legacy-unloaded' }));
 await expect.poll(readIds).toEqual([['legacy-keep'], both, both, ['legacy-unloaded']]);
});

async function revisitSource(page) {
 const choose = async name => {
  const back = page.getByRole('button', { name: 'Назад', exact: true });
  if (await back.isVisible()) await back.click();
  await page.locator('.chat-name-label').filter({ hasText: name }).click();
 };
 await choose('Друзья'); await expect(input(page)).toHaveValue('');
 await choose('Разговор'); await expect(input(page)).toBeEditable();
}

test('revisiting a chat cannot submit its pending draft revision twice', async ({ page }) => {
 await open(page);
 await page.evaluate(() => { window.__messageOperations.holdSend = true; });
 const text = 'Сообщение без дубля';
 await input(page).fill(text); await input(page).press('Enter');
 await expect.poll(() => page.evaluate(() => !!window.__messageOperations.releaseSend)).toBe(true);
 await revisitSource(page);
 await input(page).press('Enter');
 await expect(page.locator('.message-text').filter({ hasText: text })).toHaveCount(1);
 await page.evaluate(() => window.__messageOperations.releaseSend());
 await expect(input(page)).toHaveValue('');
 expect(await page.evaluate(() => window.__messageOperations.requests.filter(row => row.kind === 'send').length)).toBe(1);
});

test('older send finishing after a revisit cannot unlock a later send', async ({ page }) => {
 await open(page);
 await page.evaluate(() => { window.__messageOperations.holdSend = true; });
 await input(page).fill('Первый текст'); await input(page).press('Enter');
 await expect.poll(() => page.evaluate(() => !!window.__messageOperations.releaseSend)).toBe(true);
 await page.evaluate(() => { window.__messageOperations.releaseFirst = window.__messageOperations.releaseSend; });
 await revisitSource(page);
 await input(page).fill('Второй текст'); await input(page).press('Enter');
 await expect.poll(() => page.evaluate(() => window.__messageOperations.requests.filter(row => row.kind === 'send').length)).toBe(2);
 await page.evaluate(() => window.__messageOperations.releaseFirst());
 await expect.poll(() => page.evaluate(() => window.__messageOperations.acknowledged)).toBe(1);
 await expect(input(page)).not.toBeEditable();
 await page.evaluate(() => window.__messageOperations.releaseSend());
 await expect(input(page)).toHaveValue('');
});

test('switching conversations stops typing in the origin, not the destination', async ({ page }) => {
 await open(page);
 await input(page).fill('Пишу в первом чате');
 await select(page, 'target'); await expect(input(page)).toHaveValue('');
 await expect.poll(() => page.evaluate(() => window.__messageOperations.typingEvents)).toEqual([
  ['self', 'source', true], ['self', 'source', false]
 ]);
 await input(page).fill('Пишу во втором чате');
 await input(page).press('Enter');
 await expect(input(page)).toHaveValue('');
 expect(await page.evaluate(() => window.__messageOperations.typingEvents)).toEqual([
  ['self', 'source', true], ['self', 'source', false], ['self', 'target', true], ['self', 'target', false]
 ]);
});

test('switching accounts does not emit a typing stop as the next user or leak the old timer', async ({ page }) => {
 await open(page); await page.clock.install();
 await input(page).fill('Черновик первого пользователя');
 await page.evaluate(() => window.__messageOperations.setUser({ id: 'another', name: 'Другой' }));
 await expect(input(page)).toHaveValue('');
 await page.clock.fastForward(3100);
 expect(await page.evaluate(() => window.__messageOperations.typingEvents)).toEqual([['self', 'source', true]]);
 await input(page).fill('От другого пользователя'); await page.clock.fastForward(3100);
 expect(await page.evaluate(() => window.__messageOperations.typingEvents)).toEqual([
  ['self', 'source', true], ['another', 'source', true], ['another', 'source', false]
 ]);
});

test('a peer keeps seeing sustained typing without a broadcast per keystroke', async ({ page, context }) => {
 await open(page);
 const peer = await context.newPage();
 try {
  await peer.routeWebSocket(/.*/, () => {});
  await open(peer);
  await peer.evaluate(() => {
   const ops = window.__messageOperations;
   ops.setUser({ id: 'peer', name: 'Анна' });
   ops.enableRealtime();
  });
  await expect.poll(() => peer.evaluate(() => window.__messageOperations.listenerCount())).toBeGreaterThan(0);
  // Both tabs share this context's clock.
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T10:01:00Z'));
  let delivered = 0;
  const deliver = async () => {
   const events = await page.evaluate(from => window.__messageOperations.typingEvents.slice(from), delivered);
   delivered += events.length;
   await peer.evaluate(events => window.__messageOperations.deliverTyping(events), events);
  };
  const indicator = peer.locator('.chat-header-status');
  for (let i = 0; i < 17; i++) {
   if (i) {
    await page.clock.fastForward(500);
    // Inspect the real receiver before giving it the next input event.
    await expect(indicator, `peer at ${i * 500} ms`).toHaveText('Алексей печатает...', { timeout: 1000 });
   }
   await input(page).fill('а'.repeat(i + 1)); await deliver();
  }
  expect(delivered).toBeLessThanOrEqual(5); // At most once per 2 s across 8 s.
  await page.clock.fastForward(3100); await deliver();
  await expect(indicator).not.toHaveText('Алексей печатает...');
  expect(await page.evaluate(() => window.__messageOperations.typingEvents.at(-1))).toEqual(['self', 'source', false]);
 } finally { await peer.close(); }
});

test('a read receipt arriving before its message is rendered keeps the sender’s blue checks', async ({ page }) => {
 await page.addInitScript(() => localStorage.setItem('operations-messages', JSON.stringify([
  { id: 'source', name: 'Начальный чат', type: 'group', settings: {}, messages: [], members: [{ id: 'self', name: 'self' }] },
  { id: 'target', name: 'Группа', type: 'group', settings: {}, messages: [],
   members: ['self', 'peer', 'reader-2'].map(id => ({ id, name: id })) }
 ])));
 await page.goto(fixture);
 // The fixture selects source in a mount effect; wait for its commit before navigating.
 await expect(page.locator('.chat-header-title')).toHaveText('Начальный чат');
 const back = page.getByRole('button', { name: 'Назад', exact: true });
 if (await back.isVisible()) await back.click();
 await page.locator('[data-chat-id="target"]').click();
 await expect(page.locator('.chat-header-title')).toHaveText('Группа');
 await expect(input(page)).toBeVisible();
 await page.evaluate(async () => {
  const { dataService } = await import('/src/services/dataLayer.js');
  dataService.markMessagesAsRead = async () => false; // no automatic reads by this viewer
  dataService.fetchUnreadChatCounts = async () => new Map();
  window.__messageOperations.enableRealtime(null);
 });
 await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
 await page.evaluate(async () => {
  const control = window.__messageOperations;
  // This device has no optimistic bubble: the outgoing message was sent elsewhere.
  // A second group member's receipt must not make an incoming message read for us.
  for (const [id, sender, readers] of [
   ['other-device', 'self', ['peer', 'reader-2', 'peer']],
   ['not-read-by-me', 'peer', ['reader-2']]
  ]) {
   for (const reader of readers) await control.emit('message_reads', 'INSERT', { message_id: id, profile_id: reader });
   const row = { id, chat_id: 'target', sender_id: sender, text: id, created_at: '2026-10-19T13:00:00Z', read: false };
   await control.emit('messages', 'INSERT', row);
   await control.emit('messages', 'INSERT', row); // duplicate must not undo the receipt or add a bubble
  }
 });
 const ownBubble = page.locator('[data-message-id="other-device"]');
 await expect(ownBubble).toHaveCount(1);
 await expect(ownBubble.locator('.seen-check.blue')).toBeVisible();
 const expected = [
  ['not-read-by-me', true, ['reader-2'], false],
  ['other-device', true, ['peer', 'reader-2'], false]
 ];
 for (const source of ['memory', 'disk']) {
  await expect.poll(() => page.evaluate(async source => {
   const rows = source === 'memory' ? window.__messageOperations.chats.find(c => c.id === 'target').messages :
    await (await import('/src/utils/indexedDbHelper.js')).getCachedMessagesForChat('target', 'self');
   return (rows || []).filter(r => ['other-device', 'not-read-by-me'].includes(r.id))
    .sort((a, b) => a.id.localeCompare(b.id)).map(r => [r.id, r.read, [...(r.reads || [])].sort(), r.readForViewer]);
  }, source)).toEqual(expected);
 }
});

test('forward search cannot send to a previously selected invisible recipient', async ({page}) => {
 test.setTimeout(90000);
 await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
 await open(page); await action(page, 'two', 'Переслать');
 const dialog = page.getByRole('dialog', {name:'Переслать сообщения'});
 const recipient = dialog.getByRole('option', {name:'Друзья'});
 const send = dialog.getByRole('button', {name:'Отправить', exact:true});
 await recipient.click(); await expect(send).toBeEnabled();
 const query = dialog.getByLabel('Найти чат для пересылки');
 await query.fill('Несуществующий адресат'); await expect(dialog.getByRole('option')).toHaveCount(0);
 await expect(send).toBeDisabled();
 await query.fill(''); await expect(send).toBeDisabled();
 await recipient.click(); await send.click();
 await expect(dialog).toHaveCount(0);
 await select(page,'target'); await expect(page.locator('[data-message-id]')).toHaveCount(1);
});

test('late Saved creation cannot replace a newer forward recipient', async ({page}) => {
 test.setTimeout(90000);
 await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
 await open(page);
 await page.evaluate(() => { window.__messageOperations.holdSaved = true; window.__messageOperations.removeSaved(); });
 await action(page, 'two', 'Переслать');
 const dialog = page.getByRole('dialog',{name:'Переслать сообщения'});
 await dialog.getByRole('button',{name:'Добавить «Избранное»'}).click();
 const recipient = dialog.getByRole('option',{name:'Друзья'});
 await recipient.click(); await page.evaluate(() => window.__messageOperations.releaseSaved());
 await expect(dialog.getByRole('option',{name:'Избранное'})).toHaveAttribute('aria-selected','false');
 await expect(recipient).toHaveAttribute('aria-selected','true');
 await dialog.getByRole('button',{name:'Отправить',exact:true}).click();
 await select(page,'target'); await expect(page.locator('[data-message-id]')).toHaveCount(1);
});

test('a legacy message deleted while its realtime INSERT is decoding stays deleted', async ({ page }) => {
 await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
 await open(page);
 await page.evaluate(async () => {
  const ops = window.__messageOperations;
  const { dataService } = await import('/src/services/dataLayer.js');
  dataService.fetchUnreadChatCounts = async () => new Map();
  dataService.markMessagesAsRead = async () => false;
  ops.testKey = await crypto.subtle.generateKey({ name:'AES-GCM', length:256 }, false, ['encrypt','decrypt']);
  ops.enableRealtime(ops.testKey);
 });
 await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
 await page.evaluate(async () => {
  const ops = window.__messageOperations;
  const { encryptMessage } = await import('/src/utils/e2eeHelper.js');
  const value = await encryptMessage('Legacy body', ops.testKey);
  const row = { id:'legacy-delayed', chat_id:'source', sender_id:'peer', crypto_version:1,
   text:'e2ee:aes-gcm:' + value.ciphertext + ':' + value.iv, created_at:'2026-10-19T13:00:00Z' };
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const began = new Promise(resolve => { started = resolve; });
  const original = crypto.subtle.decrypt.bind(crypto.subtle);
  crypto.subtle.decrypt = async (...args) => { started(); await gate; return original(...args); };
  try {
   const pending = ops.emit('messages','INSERT',row);
   await began;
   // Old clients can emit only the primary key on DELETE.
   await ops.emit('messages','DELETE',{id:row.id});
   release(); await pending;
  } finally { release(); crypto.subtle.decrypt = original; }
  // Following unrelated messages must still arrive.
  await ops.emit('messages','INSERT',{...row, id:'legacy-following', text:'Following'});
 });
 await expect(page.locator('[data-message-id="legacy-following"]')).toContainText('Following');
 await expect(page.locator('[data-message-id="legacy-delayed"]')).toHaveCount(0);
 await expect.poll(() => page.evaluate(async () => {
  const db = await import('/src/utils/indexedDbHelper.js');
  return (await db.getCachedMessagesForChat('source','self')).filter(m=>m.id.startsWith('legacy-')).map(m=>m.id);
 })).toEqual(['legacy-following']);
});

for (const source of ['incoming update', 'local toggle']) {
 test(`reaction from ${source} is retained by the offline history reader`, async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await open(page);
  await page.evaluate(async () => {
   const { dataService } = await import('/src/services/dataLayer.js');
   dataService.markMessagesAsRead = async () => false;
   dataService.fetchUnreadChatCounts = async () => new Map();
   window.__messageOperations.enableRealtime(null);
  });
  await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
  const remote = [{ emoji:'👍', count:1, users:['peer'] }];
  const badge = page.locator('[data-message-id="two"] .reaction-badge');
  const expected = (users, replyTo) => ({ users, replyTo, read:true,
   ...(source === 'incoming update' ? { reads:['earlier'], readForViewer:false } : {}) });
  const readOffline = () => page.evaluate(async () => {
   const db = await import('/src/utils/indexedDbHelper.js');
   const [m] = await db.getCachedMessagesForChat('source', 'self');
   return { users:m.reactions?.[0]?.users || [], replyTo:m.replyTo, read:m.read,
    ...('reads' in m ? { reads:m.reads } : {}), ...('readForViewer' in m ? { readForViewer:m.readForViewer } : {}) };
  });
  await page.evaluate(async ({ source, remote }) => {
   const ops = window.__messageOperations;
   const db = await import('/src/utils/indexedDbHelper.js');
   const message = ops.chats.find(c => c.id === 'source').messages.find(m => m.id === 'two');
   // Old installations may only have the legacy history for a particular chat.
   await db.saveCachedMessages('source', [{...message, reactions:source === 'local toggle' ? remote : [],
    replyTo:'one', read:true, ...(source === 'incoming update' ? { reads:['earlier'], readForViewer:false } : {}) }], 'self');
   await ops.emit('messages','UPDATE',{ id:'two', chat_id:'source', reactions:remote,
    reply_to:source === 'local toggle' ? 'one' : null, read:false });
  }, { source, remote });
  await expect(badge).toBeVisible();
  if (source === 'incoming update') {
   await expect.poll(readOffline).toEqual(expected(['peer'], null));
  } else {
   await page.evaluate(async () => {
    const { dataService } = await import('/src/services/dataLayer.js');
    dataService.toggleReaction = () => new Promise((resolve, reject) => {
     window.__messageOperations.finishReaction = resolve;
     window.__messageOperations.failReaction = () => reject(new Error('Synthetic rejected reaction'));
    });
   });
   await badge.click();
   await expect(badge).toContainText('2');
   await expect.poll(readOffline).toEqual(expected(['peer','self'], 'one'));
   // The server also knows about another member. Offline history must reflect its acknowledgement.
   await page.evaluate(() => window.__messageOperations.finishReaction([{ emoji:'👍', count:3, users:['peer','self','another'] }]));
   await expect(badge).toContainText('3');
   await expect.poll(readOffline).toEqual(expected(['peer','self','another'], 'one'));
   await badge.click();
   await expect.poll(readOffline).toEqual(expected(['peer','another'], 'one'));
   await page.evaluate(() => window.__messageOperations.failReaction());
   await expect(badge).toContainText('3');
   await expect.poll(readOffline).toEqual(expected(['peer','self','another'], 'one'));
  }
 });
}

test('sending confirmation updates the sender’s offline copy and not another member’s', async ({ page }) => {
 await open(page);
 await page.evaluate(() => { window.__messageOperations.holdSend = true; });
 await input(page).fill('Проверка подтверждения');
 await input(page).press('Enter');
 await expect.poll(() => page.evaluate(() => typeof window.__messageOperations.releaseSend)).toBe('function');
 await page.evaluate(async () => {
   const ops = window.__messageOperations;
   const db = await import('/src/utils/indexedDbHelper.js');
   const row = ops.chats[0].messages.find(m => m.id === ops.requests.at(-1).id);
   // An older cached history for the sender; another signed-in tab can cache
   // the same group row under its owner in the globally keyed modern store.
   await db.saveCachedMessages('source', [row], 'self');
   await db.saveCachedMessage({ ...row, isPending:true }, 'source', 'member-b');
   ops.releaseSend();
 });
 await expect(input(page)).toHaveValue('');
 await expect.poll(() => page.evaluate(async () => {
   const db = await import('/src/utils/indexedDbHelper.js');
   const [sender] = await db.getCachedMessages('source','self');
   const [other] = await db.getCachedMessagesForChat('source','member-b');
   return [sender?.isOptimistic, sender?.isPending, other?.isOptimistic, other?.isPending];
 })).toEqual([false,false,true,true]);
});

async function pickSticker(page) {
 await page.getByRole('button', {name:'Смайлы, стикеры и GIF'}).click();
 await page.getByRole('button', {name:'Стикеры', exact:true}).click();
 await page.locator('.sticker-cell-btn').click();
}
test('failed sticker reply keeps the original reply and text draft for retry', async ({page}) => {
 await open(page);
 await input(page).fill('Пишу отдельно');
 await action(page, 'two', 'Ответить');
 await page.evaluate(() => { window.__messageOperations.failSend = true; });
 await pickSticker(page);
 await expect(page.getByRole('alert')).toContainText('Не удалось отправить');
 await expect(page.locator('.reply-bar-desc')).toHaveText('Сообщение Анны');
 await expect(input(page)).toHaveValue('Пишу отдельно');
 await page.evaluate(() => { window.__messageOperations.failSend = false; });
 await pickSticker(page);
 await expect(page.locator('.reply-indicator-bar')).toHaveCount(0);
 await expect(input(page)).toHaveValue('Пишу отдельно');
 const attempts = await page.evaluate(() => window.__messageOperations.requests.filter(row=>row.kind === 'send'));
 expect(attempts.map(row => [row.text,row.replyTo])).toEqual([['sticker:test','two'], ['sticker:test','two']]);
});

test('a late sticker acknowledgement never clears a newer reply selection', async ({page}) => {
 await open(page);
 await action(page, 'two', 'Ответить');
 await page.evaluate(() => { window.__messageOperations.holdSend = true; });
 await pickSticker(page);
 await expect.poll(() => page.evaluate(() => typeof window.__messageOperations.releaseSend)).toBe('function');
 await action(page, 'one', 'Ответить');
 await page.evaluate(() => window.__messageOperations.releaseSend());
 await expect.poll(() => page.evaluate(() => window.__messageOperations.chats[0].messages.at(-1)?.isOptimistic)).toBe(false);
 await expect(page.locator('.reply-bar-desc')).toHaveText('Первое сообщение');
});

test('GIF replies keep their selected message when delivery fails', async ({page}) => {
 await open(page);
 const url = new URL('/code_story.png', page.url()).href;
 await page.route('https://tenor.googleapis.com/v2/**', route => route.fulfill({ json:{
   results:[{id:'one', content_description:'Тестовый GIF', media_formats:{ gif:{url}, tinygif:{url} }}]
 } }));
 await action(page, 'two', 'Ответить');
 await page.evaluate(() => { window.__messageOperations.failSend = true; });
 await page.getByRole('button', {name:'Смайлы, стикеры и GIF'}).click();
 await page.getByRole('button', {name:'GIF', exact:true}).click();
 await page.getByRole('button', {name:'Тестовый GIF',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Не удалось отправить');
 await expect(page.locator('.reply-bar-desc')).toHaveText('Сообщение Анны');
 expect(await page.evaluate(() => window.__messageOperations.requests.at(-1)))
   .toMatchObject({kind:'send', text:'', media:url, replyTo:'two'});
});

for (const incoming of [true, false]) {
 test(`read-count reconciliation ${incoming ? 'preserves a newer incoming badge' : 'applies a stable server count'} after leaving the conversation`, async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await page.addInitScript(incoming => {
   const make = (id, name, unread_count, messages) => ({ id, name, unread_count, messages,
    type:'group', members:[{id:'self', name:'Я'}, {id:'peer', name:'Анна'}], settings:{} });
   localStorage.setItem('operations-messages', JSON.stringify([make('source','Начальный чат',0,[]),
    make('target','Группа',incoming ? 1 : 4,[{id:'seen-row',senderId:'peer',text:'Прочитать',timestamp:'2026-10-19T13:00:00Z'}])]));
  }, incoming);
  await open(page);
  await page.evaluate(async () => {
   const { dataService } = await import('/src/services/dataLayer.js');
   const control = window.__messageOperations;
   dataService.markMessagesAsRead = async () => true;
   dataService.fetchUnreadChatCounts = () => new Promise(resolve => { control.finishReadCount = resolve; });
   control.enableRealtime(null);
  });
  await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
  const back = page.getByRole('button',{name:'Назад', exact:true});
  if (await back.isVisible()) await back.click();
  const target = page.locator('[data-chat-id="target"]');
  await target.click();
  await expect(page.locator('[data-message-id="seen-row"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => typeof window.__messageOperations.finishReadCount)).toBe('function');
  if (await back.isVisible()) await back.click();
  await page.locator('[data-chat-id="source"]').click();
  await expect(page.locator('.chat-header-title')).toHaveText('Начальный чат');
  if (incoming) {
   await page.evaluate(() => window.__messageOperations.emit('messages','INSERT', {
    id:'arrived-after-count', chat_id:'target', sender_id:'peer', text:'Новое сообщение', created_at:'2026-10-19T13:02:00Z'
   }));
   await expect.poll(() => page.evaluate(() => window.__messageOperations.chats.find(c=>c.id==='target').unread_count)).toBe(1);
  } else {
   // A concurrent reaction changes the chat and message objects, but not who
   // has read anything. The authoritative count should still correct the badge.
   await page.evaluate(() => window.__messageOperations.emit('messages','UPDATE',{
    id:'seen-row', chat_id:'target', reactions:[{emoji:'👍',count:1,users:['peer']}]
   }));
   await expect.poll(() => page.evaluate(() => window.__messageOperations.chats.find(c=>c.id==='target').messages[0].reactions?.length)).toBe(1);
  }
  await page.evaluate(async () => {
   window.__messageOperations.finishReadCount(new Map([['target', 0]]));
   await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  if (await back.isVisible()) await back.click();
  const badge = target.locator('.unread-badge');
  if (incoming) await expect(badge).toHaveText('1');
  else await expect(badge).toHaveCount(0);
 });
}

for (const receipt of ['insert response', 'realtime echo']) {
 test(`server clock restores bubble order after ${receipt}`, async ({page}) => {
  // The optimistic clock is ahead. The server puts our row just before a
  // peer's row within the same millisecond, irrespective of lexical ID order.
  const day = '2024-01-02T03:04:05.';
  await page.addInitScript(day => {
   localStorage.setItem('operations-messages', JSON.stringify([{
    id:'source',name:'Очередность',type:'group',createdBy:'self',settings:{},
    members:[{id:'self',name:'Я'},{id:'peer',name:'Друг'}],
    messages:[{id:'000-peer', senderId:'peer',text:'От собеседника',createdAt:day+'123002Z',timestamp:day+'123Z'}]
   }]));
  }, day);
  await open(page);
  await page.evaluate(async ts=>{
   const {dataService}=await import('/src/services/dataLayer.js');
   dataService.isLive=()=>true;
   window.__messageOperations.confirmedAt=ts;
   window.__messageOperations.holdSend=true;
  },receipt==='insert response'?day+'123001Z':null);
  await input(page).fill('Моё сообщение'); await input(page).press('Enter');
  const bubbles=page.locator('.messages-list [data-message-id]');
  await expect(bubbles).toHaveCount(2);
  const own=await bubbles.nth(1).getAttribute('data-message-id');
  expect(own).not.toBe('000-peer');
  await expect.poll(()=>page.evaluate(()=>typeof window.__messageOperations.releaseSend)).toBe('function');
  // A legacy history snapshot may coexist with the relational cache.
  await page.evaluate(async()=>{
   const {saveCachedMessages}=await import('/src/utils/indexedDbHelper.js');
   await saveCachedMessages('source',window.__messageOperations.chats[0].messages,'self');
  });
  if (receipt==='realtime echo') {
   await page.evaluate(()=>window.__messageOperations.enableRealtime(null));
   await expect.poll(()=>page.evaluate(()=>window.__messageOperations.listenerCount())).toBe(3);
   await page.evaluate(([id,ts])=>window.__messageOperations.emit('messages','INSERT',{
    id,chat_id:'source',sender_id:'self',text:'Моё сообщение',created_at:ts
   }), [own,day+'123001Z']);
  }
  await page.evaluate(()=>window.__messageOperations.releaseSend());
  await expect(input(page)).toHaveValue('');
  await expect(bubbles.first()).toHaveAttribute('data-message-id',own);
  await expect(bubbles.nth(1)).toHaveAttribute('data-message-id','000-peer');
  await expect.poll(()=>page.evaluate(async id=>{
   const {getCachedMessagesForChat,getCachedMessages}=await import('/src/utils/indexedDbHelper.js');
   const m=(await getCachedMessagesForChat('source','self')).find(m=>m.id===id);
   const legacy=await getCachedMessages('source','self');
   return [m?.createdAt,m?.timestamp?.toISOString(),legacy.map(m=>m.id),legacy[0]?.timestamp.toISOString()];
  },own)).toEqual([day+'123001Z',day+'123Z',[own,'000-peer'],day+'123Z']);
 });
}

for (const mediaState of ['preview', 'missing', 'newer permanent']) {
 test(`realtime-confirmed offline image: ${mediaState} on late settlement in both open tabs`, async ({ page, context, baseURL }) => {
  const localOrigin = new URL(baseURL).origin;
  await context.route(/^https?:/, route => new URL(route.request().url()).origin === localOrigin ? route.continue() : route.abort());
  // Synthetic Storage transport serves an actual PNG; every outbox, Realtime,
  // receipt, cache and image rendering operation below uses the app's code.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQKd0JAAIrAVvlsR5bAAAAAElFTkSuQmCC';
  const init = async tab => {
   await tab.goto(fixture + '?outbox');
   await expect(input(tab)).toBeVisible();
   await expect.poll(() => tab.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
   await tab.evaluate(async png => {
    const { supabase } = await import('/src/supabaseClient.js');
    const c = window.__messageOperations;
    c.png = new Blob([Uint8Array.from(atob(png), ch => ch.charCodeAt(0))], { type: 'image/png' });
    c.uploads = [];
    // The test sender and receiver share one synthetic bucket. Never use hosted Storage.
    supabase.storage.from = bucket => ({
     upload: async (path, blob) => { c.uploads.push([bucket, path, blob.size]); return { error:null }; },
     download: async () => ({ data:c.png, error:null })
    });
   }, png);
  };
  await init(page);
  await page.evaluate(() => {
   Object.defineProperty(navigator, 'onLine', { configurable:true, get:() => false });
   window.dispatchEvent(new Event('offline'));
   window.__messageOperations.holdSend = true;
  });
  const id = await page.evaluate(() => window.__messageOperations.sendAttachment(window.__messageOperations.png));
  expect(id, 'attachment was durably queued before reading its bubble').toEqual(expect.any(String));
  const image = tab => tab.locator(`[data-message-id="${id}"] img.bubble-media`);
  const row = tab => tab.evaluate(id => window.__messageOperations.chats[0].messages.find(m => m.id === id), id);
  await expect(image(page)).toHaveCount(1);
  const preview = (await row(page)).media;
  expect(preview).toMatch(/^blob:/);
  await expect(image(page)).toHaveJSProperty('naturalWidth', 1);
  await page.evaluate(() => {
   Object.defineProperty(navigator, 'onLine', { configurable:true, get:() => true });
   window.dispatchEvent(new Event('online'));
  });
  await expect.poll(() => page.evaluate(() => typeof window.__messageOperations.releaseSend)).toBe('function');
  const media = await page.evaluate(() => window.__messageOperations.requests.find(r => r.kind === 'send').media);
  expect(media).toBe(`storage://chat-attachments/source/self/msg_${id}.png`);
  const peer = await context.newPage();
  try {
   // Sender holds the outbox lock; second tab sees the pending ID and will observe
   // completion from storage events, not submit its own copy of this message.
   await peer.routeWebSocket(/.*/, () => {});
   await init(peer);
   await expect.poll(() => peer.evaluate(() => window.__messageOperations.queue.length)).toBe(1);
   const newer = 'storage://chat-attachments/source/self/newer.png';
   const created = '2026-10-19T10:00:00.123456Z', edited = '2026-10-19T10:01:00Z';
   for (const tab of [page, peer]) {
    const packet = { id, chat_id:'source', sender_id:'self', text:'Подпись', media, created_at:created };
    await tab.evaluate(packet => window.__messageOperations.emit('messages','INSERT',packet), packet);
    await expect.poll(async () => (await row(tab)).isPending).toBe(false);
    // The sender's local preview wins in the initial echo. Later edits can
    // have no media or an already canonical, different reference.
    expect((await row(tab)).media).toBe(preview);
    if (mediaState !== 'preview') {
     await tab.evaluate(packet => window.__messageOperations.emit('messages','UPDATE',packet),
      { ...packet, text:'Новая подпись', media: mediaState === 'missing' ? null : newer, edited_at:edited });
     await expect.poll(async () => (await row(tab)).text).toBe('Новая подпись');
    }
    await tab.evaluate(id => window.__messageOperations.emit('message_reads','INSERT',{ message_id:id, profile_id:'peer' }), id);
    await expect.poll(async () => (await row(tab)).reads).toContain('peer');
   }
   await page.evaluate(() => { window.__messageOperations.confirmedAt = '2026-10-19T10:00:00.123456Z'; window.__messageOperations.releaseSend(); });
   const expectedMedia = mediaState === 'newer permanent' ? newer : media;
   for (const tab of [page, peer]) {
    await expect.poll(() => tab.evaluate(() => window.__messageOperations.queue.length)).toBe(0);
    await expect.poll(async () => (await row(tab)).media).toBe(expectedMedia);
    const settled = await row(tab);
    expect(settled.reads).toContain('peer');
    expect(settled.createdAt).toBe(created);
    if (mediaState !== 'preview') expect([settled.text, settled.editedAt]).toEqual(['Новая подпись',edited]);
    await expect(image(tab)).toHaveJSProperty('naturalWidth',1);
    expect(await image(tab).getAttribute('src')).not.toBe(preview);
   }
   expect(await page.evaluate(() => window.__messageOperations.uploads.length)).toBe(1);
   expect(await peer.evaluate(() => window.__messageOperations.requests.filter(x => x.kind === 'send').length)).toBe(0);
  } finally { await peer.close(); }
 });
}
test('offline attachment: byte fallback survives a reload and unrelated storage errors remain failures', async ({ context, page, baseURL }) => {
 const localOrigin = new URL(baseURL).origin;
 await context.route(/^https?:/, route => new URL(route.request().url()).origin === localOrigin ? route.continue() : route.abort());
 await page.goto(fixture + '?outbox');
 const saved = await page.evaluate(async () => {
  const { saveOfflineAttachment } = await import('/src/utils/indexedDbHelper.js');
  const bytes = Uint8Array.of(0,255,1,128,64);
  const original = IDBObjectStore.prototype.put;
  const attempts = [];
  IDBObjectStore.prototype.put = function(value, ...args) {
   if (this.name === 'offline-attachments') {
    const [id] = args;
    attempts.push([id, value.version]);
    if (value.blob instanceof Blob) {
     if (id === 'quota') throw new DOMException('Storage exhausted', 'QuotaExceededError');
     if (id === 'unknown') throw new DOMException('Storage unavailable', 'UnknownError');
     throw new DOMException('Cannot serialize Blob', 'DataCloneError');
    }
   }
   return original.call(this, value, ...args);
  };
  const failed = [];
  try {
   const blob = new Blob([bytes], {type:'audio/webm'});
   await saveOfflineAttachment('byte-fallback', blob, 'self');
   for (const id of ['quota','unknown']) {
    try { await saveOfflineAttachment(id, blob, 'self'); } catch (error) { failed.push(error.name); }
   }
   return { attempts, failed };
  } finally { IDBObjectStore.prototype.put = original; }
 });
 expect(saved).toEqual({ attempts:[['byte-fallback',1],['byte-fallback',2],['quota',1],['unknown',1]],
  failed:['QuotaExceededError','UnknownError'] });
 await page.reload();
 const restored = await page.evaluate(async () => {
  const { getOfflineAttachment } = await import('/src/utils/indexedDbHelper.js');
  const record = await getOfflineAttachment('byte-fallback','self');
  return {
   bytes:[...new Uint8Array(await record.arrayBuffer())], type:record.type,
   wrongOwner:await getOfflineAttachment('byte-fallback','another'),
   failedRows:await Promise.all(['quota','unknown'].map(id => getOfflineAttachment(id,'self')))
  };
 });
 expect(restored).toEqual({bytes:[0,255,1,128,64],type:'audio/webm',wrongOwner:null,failedRows:[null,null]});
});

for (const outcome of ['old account accepted', 'old account rejected', 'current account rejected', 'current account accepted']) {
 test(`late reaction response keeps newer group reactions: ${outcome}`, async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await open(page);
  const owner = outcome.startsWith('old') ? 'second' : 'self';
  await page.evaluate(async owner => {
   const ops = window.__messageOperations;
   const { dataService } = await import('/src/services/dataLayer.js');
   const db = await import('/src/utils/indexedDbHelper.js');
   dataService.markMessagesAsRead = async () => false;
   dataService.fetchUnreadChatCounts = async () => new Map();
   const row = ops.chats.find(c => c.id === 'source').messages.find(m => m.id === 'two');
   for (const account of ['self', 'second']) await db.saveCachedMessages('source', [row], account);
   await db.saveCachedMessage(row, 'source', owner);
   dataService.toggleReaction = () => new Promise((resolve, reject) => {
    ops.finishToggle = (accepted) => accepted
     ? resolve([{ emoji:'👍', count:2, users:['peer','self'] }])
     : reject(new Error('Synthetic reaction rejection'));
   });
   ops.enableRealtime(null, false);
  }, owner);
  const updates = users => page.evaluate(users => window.__messageOperations.emit('messages', 'UPDATE', {
   id:'two', chat_id:'source', reactions:[{ emoji:'👍', count:users.length, users }]
  }), users);
  await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
  await updates(['peer']);
  const badge = page.locator('[data-message-id="two"] .reaction-badge');
  await badge.click();
  await expect(badge).toContainText('2');
  if (owner === 'second') {
   await page.evaluate(() => window.__messageOperations.setUser({ id:'second', name:'Борис' }));
   // Waiting for the new session's effect, not just for the (same size) channel array.
   await expect.poll(() => page.evaluate(() => window.__messageOperations.realtimeOwner)).toBe('second');
  }
  const fresh = ['peer','reader-2','reader-3'];
  await updates(fresh);
  await expect(badge).toContainText('3');
  await page.evaluate(accept => window.__messageOperations.finishToggle(accept), outcome.endsWith('accepted'));
  // An unrelated subsequent receipt is a deterministic UI barrier after the settlement.
  await page.evaluate(() => window.__messageOperations.emit('message_reads','INSERT',{ message_id:'two', profile_id:'reader-2' }));
  await expect.poll(() => page.evaluate(() => window.__messageOperations.chats.find(c=>c.id === 'source')
   .messages.find(m=>m.id === 'two').reads?.includes('reader-2'))).toBe(true);
  await expect(badge).toContainText('3');
  const snapshot = () => page.evaluate(async owner => {
   const db = await import('/src/utils/indexedDbHelper.js');
   const [legacy, page] = await Promise.all([db.getCachedMessages('source', owner), db.getCachedMessagesForChat('source', owner)]);
   return [legacy?.[0]?.reactions?.[0]?.users, page?.[0]?.reactions?.[0]?.users];
  }, owner);
  await expect.poll(snapshot).toEqual([fresh, fresh]);
 });
}

test('rapid reaction clicks settle in order per message without blocking other bubbles', async ({ page }) => {
 await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
 await open(page);
 await page.evaluate(async () => {
  const ops = window.__messageOperations;
  const { dataService } = await import('/src/services/dataLayer.js');
  dataService.markMessagesAsRead = async () => false;
  dataService.fetchUnreadChatCounts = async () => new Map();
  ops.reactionCalls = [];
  dataService.toggleReaction = (id) => new Promise((resolve, reject) => {
   ops.reactionCalls.push({ id, finish: ok => ok ? resolve([{ emoji:'👍', count:2, users:['peer','self'] }])
    : reject(new Error('Synthetic first click rejection')) });
  });
  ops.enableRealtime(null, false);
 });
 await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
 await page.evaluate(async () => {
  for (const id of ['two','three']) await window.__messageOperations.emit('messages','UPDATE',{
   id, chat_id:'source', reactions:[{ emoji:'👍', count:1, users:['peer'] }]
  });
 });
 const badge = id => page.locator(`[data-message-id="${id}"] .reaction-badge`);
 await badge('two').click();
 await badge('two').click();
 await badge('three').click();
 const calls = () => page.evaluate(() => window.__messageOperations.reactionCalls.map(call=>call.id));
 expect(await calls()).toEqual(['two','three']);
 await page.evaluate(() => {
  const { reactionCalls } = window.__messageOperations;
  reactionCalls[1].finish(true);
  reactionCalls[0].finish(false);
 });
 await expect.poll(calls).toEqual(['two','three','two']);
 await page.evaluate(() => window.__messageOperations.reactionCalls[2].finish(true));
 for (const id of ['two','three']) await expect(badge(id)).toContainText('2');
});

for (const outcome of ['accepted','rejected','superseded','modern superseded','repersisted','deleted']) {
 test(`an evicted optimistic reaction settles only its own surviving cache rows: ${outcome}`, async ({ page }) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await open(page);
  await page.evaluate(async () => {
   const ops = window.__messageOperations;
   const { dataService } = await import('/src/services/dataLayer.js');
   const db = await import('/src/utils/indexedDbHelper.js');
   dataService.markMessagesAsRead = async () => false;
   dataService.fetchUnreadChatCounts = async () => new Map();
   const row = ops.chats.find(c=>c.id === 'source').messages.find(m=>m.id === 'two');
   await db.saveCachedMessages('source', [row], 'self'); await db.saveCachedMessage(row, 'source', 'self');
   dataService.toggleReaction = () => new Promise((resolve, reject) => {
    ops.finishToggle = ok => ok ? resolve([{ emoji:'👍', count:3, users:['peer','self','other'] }])
     : reject(new Error('Synthetic rejected reaction'));
   });
   ops.enableRealtime(null, false);
  });
  await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
  await page.evaluate(() => window.__messageOperations.emit('messages','UPDATE',{
   id:'two', chat_id:'source', reactions:[{ emoji:'👍', count:1, users:['peer'] }]
  }));
  const badge = page.locator('[data-message-id="two"] .reaction-badge');
  await badge.click(); await expect(badge).toContainText('2');
  const snapshot = () => page.evaluate(async () => {
   const db = await import('/src/utils/indexedDbHelper.js');
   return Promise.all([db.getCachedMessages('source','self'), db.getCachedMessagesForChat('source','self')]
    .map(async pending => (await pending)?.[0]?.reactions?.[0]?.users || []));
  });
  await expect.poll(snapshot).toEqual([['peer','self'], ['peer','self']]);
  if (outcome === 'repersisted') await page.evaluate(async () => {
   const ops = window.__messageOperations, db = await import('/src/utils/indexedDbHelper.js');
   const row = ops.chats.find(c=>c.id === 'source').messages.find(m=>m.id === 'two');
   await db.saveCachedMessagesBatch('source', [row], 'self');
   const [hydrated] = await db.getCachedMessagesForChat('source', 'self');
   if ('localReactionToken' in hydrated) throw new Error('Modern persistence marker escaped into application row');
   await db.saveCachedMessagesBatch('source', [hydrated], 'self');
   const [legacy] = await db.getCachedMessages('source', 'self');
   if ('localReactionToken' in legacy) throw new Error('Legacy persistence marker escaped into application row');
   await db.saveCachedMessages('source', [legacy], 'self');
  });
  await page.evaluate(() => window.__messageOperations.evictMessage('source','two'));
  await expect(badge).toHaveCount(0);
  await page.evaluate(async mode => {
   const db = await import('/src/utils/indexedDbHelper.js');
   if (mode === 'deleted') await db.deleteCachedMessage('two','source','self');
   if (mode === 'superseded') {
    // The value is identical, but this time a different tab confirmed it.
    await db.updateCachedMessageFields('two', { reactions:[{ emoji:'👍', count:2, users:['peer','self'] }] },
     { chatId:'source', userId:'self' });
   }
   if (mode === 'modern superseded') {
    const [row] = await db.getCachedMessagesForChat('source', 'self');
    await db.saveCachedMessage({ ...row, reactions:[{ emoji:'👍', count:1, users:['reader-3'] }] }, 'source', 'self');
   }
   window.__messageOperations.finishToggle(mode === 'accepted');
   await window.__messageOperations.lastReaction;
   await window.__messageOperations.emit('message_reads','INSERT',{ message_id:'three', profile_id:'reader-2' });
  }, outcome);
  await expect.poll(() => page.evaluate(() => window.__messageOperations.chats.find(c=>c.id === 'source')
   .messages.find(m=>m.id === 'three').reads?.includes('reader-2'))).toBe(true);
  const expected = outcome === 'deleted' ? [] : ['rejected','repersisted'].includes(outcome) ? ['peer'] :
   outcome === 'superseded' ? ['peer','self'] : ['peer','self','other'];
  await expect.poll(snapshot).toEqual(outcome === 'modern superseded' ? [['peer'], ['reader-3']] : [expected, expected]);
  await expect(badge).toHaveCount(0);
 });
}

for (const failure of ['network', 'rejected']) {
 test(`composer keeps a realtime-confirmed send after the HTTP reply is lost: ${failure}`, async ({page, baseURL}) => {
  const origin = new URL(baseURL).origin;
  await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(fixture + '?outbox');
  await expect(input(page)).toBeVisible();
  await page.evaluate(failure => {
   const ops = window.__messageOperations;
   ops.holdSend = true; ops.failNetwork = failure === 'network'; ops.failSend = failure === 'rejected';
   ops.alerts = []; window.alert = text => ops.alerts.push(text);
  }, failure);
  await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
  const text = 'Сообщение уже доставлено';
  await input(page).fill(text); await input(page).press('Enter');
  await expect.poll(() => page.evaluate(() => typeof window.__messageOperations.releaseSend)).toBe('function');
  const id = await page.evaluate(() => window.__messageOperations.requests.find(r => r.kind === 'send').id);
  await page.evaluate(([id,text]) => window.__messageOperations.emit('messages','INSERT',{
   id, chat_id:'source', sender_id:'self', text, created_at:'2026-10-19T13:02:00Z'
  }), [id,text]);
  await expect.poll(() => page.evaluate(id => window.__messageOperations.chats
   .find(c => c.id === 'source').messages.find(m => m.id === id)?.isOptimistic, id)).toBe(false);
  await page.evaluate(failure => {
   // Don't let an erroneous fallback entry disappear in a background drain.
   if (failure === 'network') {
    Object.defineProperty(navigator, 'onLine', {configurable:true, get:() => false});
    window.dispatchEvent(new Event('offline'));
   }
   window.__messageOperations.releaseSend();
  }, failure);
  await expect(input(page)).toBeEditable();
  await expect(input(page)).toHaveValue('');
  await expect(page.locator(`[data-message-id="${id}"]`)).toHaveCount(1);
  expect(await page.evaluate(() => [window.__messageOperations.queue.length, window.__messageOperations.alerts])).toEqual([0, []]);
  await expect.poll(() => page.evaluate(async id => {
   const {getCachedMessagesForChat, getOfflineQueueEntry} = await import('/src/utils/indexedDbHelper.js');
   const row = (await getCachedMessagesForChat('source','self')).find(row => row.id === id);
   return [row?.text, row?.isPending, row?.isOptimistic, await getOfflineQueueEntry('self', id)];
  }, id)).toEqual([text,false,false,null]);
 });
}

test('unrelated inserts cannot acknowledge a failed composer send', async ({page, baseURL}) => {
 const origin = new URL(baseURL).origin;
 await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
 await open(page);
 await page.evaluate(() => {
  const ops = window.__messageOperations;
  ops.enableRealtime(null, false); ops.holdSend = true; ops.failSend = true;
  ops.alerts = []; window.alert = text => ops.alerts.push(text);
 });
 await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
 const text = 'Не терять при ошибке';
 await input(page).fill(text); await input(page).press('Enter');
 await expect.poll(() => page.evaluate(() => typeof window.__messageOperations.releaseSend)).toBe('function');
 await page.evaluate(async () => {
  const ops = window.__messageOperations;
  const {id} = ops.requests.find(r => r.kind === 'send');
  const row = {id, chat_id:'source', sender_id:'self', text:'Другое сообщение', created_at:'2026-10-19T13:02:00Z'};
  for (const fields of [{chat_id:'target'}, {id:'other-message'}, {sender_id:'peer'}]) {
   await ops.emit('messages','INSERT',{...row, ...fields});
  }
  ops.releaseSend();
 });
 await expect(input(page)).toBeEditable();
 await expect(input(page)).toHaveValue(text);
 await expect.poll(() => page.evaluate(() => window.__messageOperations.alerts.length)).toBe(1);
});

for (const mode of ['send', 'edit']) {
 test(`IME confirmation does not ${mode} unfinished chat text`, async ({page}) => {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await open(page);
  if (mode === 'edit') await action(page, 'one', 'Изменить');
  const composer = input(page);
  await composer.fill('にほ');
  // Some IMEs finish composition before the confirming keydown; legacy
  // keyCode 229 still marks the key as owned by the input method.
  for (const flags of [{ isComposing:true }, { isComposing:false, keyCode:229 }]) {
   const handledByApp = await composer.evaluate((el, flags) => !el.dispatchEvent(
    new KeyboardEvent('keydown', { key:'Enter', bubbles:true, cancelable:true, ...flags })
   ), flags);
   expect(handledByApp).toBe(false);
   await expect(composer).toHaveValue('にほ');
  }
  expect(await page.evaluate(() => window.__messageOperations.requests)).toEqual([]);
  await composer.fill('日本');
  await composer.press('Enter');
  await expect.poll(() => page.evaluate(() => window.__messageOperations.requests.map(({kind,text}) => [kind,text])))
   .toEqual([[mode,'日本']]);
  await expect(composer).toHaveValue('');
  await expect(page.locator('[data-message-id]').filter({hasText:'日本'})).toHaveCount(1);
 });
}

test('late forward delivery does not dismiss a new forwarding dialog on a return visit', async ({page}) => {
 await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
 await open(page);
 const dialog = page.getByRole('dialog',{name:'Переслать сообщения'});
 await action(page, 'one', 'Переслать');
 await dialog.getByRole('option',{name:'Друзья'}).click();
 await page.evaluate(() => { window.__messageOperations.holdSend = true; });
 await dialog.getByRole('button',{name:'Отправить',exact:true}).click();
 await expect.poll(() => page.evaluate(() => typeof window.__messageOperations.releaseSend)).toBe('function');
 await select(page,'target'); await expect(dialog).toHaveCount(0);
 await select(page,'source'); await action(page,'two','Переслать');
 const comment = dialog.getByLabel('Комментарий к пересылке');
 await dialog.getByRole('option',{name:'Избранное'}).click();
 await comment.fill('Новый комментарий');
 await page.evaluate(() => { const ops = window.__messageOperations; ops.holdSend = false; ops.releaseSend(); });
 // Verify the original delivery really completed before checking the newer UI.
 await expect.poll(() => page.evaluate(() => window.__messageOperations.chats.find(c => c.id === 'target').messages.map(m => [m.text,m.isOptimistic]))).toEqual([['Первое сообщение',false]]);
 await expect(comment).toHaveValue('Новый комментарий');
 await expect(comment).toBeFocused();
 await expect(dialog.getByRole('option',{name:'Избранное'})).toHaveAttribute('aria-selected','true');
 await dialog.getByRole('button',{name:'Отправить',exact:true}).click();
 await expect(dialog).toHaveCount(0);
 await select(page,'saved');
 const rows = page.locator('[data-message-id]');
 await expect(rows).toHaveCount(2);
 await expect(rows.nth(0)).toContainText('Новый комментарий');
 await expect(rows.nth(1)).toContainText('Сообщение Анны');
});

for (const mode of ['confirmed deletion','ordinary eviction','deletion in another tab']) {
 const removed = mode !== 'ordinary eviction';
 test(`late outbox receipt after ${mode} preserves server history`, async ({page, context, baseURL}) => {
  const local = new URL(baseURL).origin;
  await context.route(/^https?:/, route => new URL(route.request().url()).origin === local ? route.continue() : route.abort());
  await page.goto(fixture + '?outbox');
  await expect(input(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
  const online = value => page.evaluate(value => {
   Object.defineProperty(navigator, 'onLine', {configurable:true, get:() => value});
   window.dispatchEvent(new Event(value ? 'online' : 'offline'));
  }, value);
  await online(false);
  await input(page).fill('Проверка очереди'); await input(page).press('Enter');
  await expect(input(page)).toHaveValue('');
  await expect.poll(() => page.evaluate(() => window.__messageOperations.queue.length)).toBe(1);
  const id = await page.evaluate(() => {
   window.__messageOperations.holdSend = true;
   return window.__messageOperations.queue[0].optimisticId;
  });
  const bubble = page.locator(`[data-message-id="${id}"]`);
  await online(true);
  await expect.poll(() => page.evaluate(() => typeof window.__messageOperations.releaseSend)).toBe('function');
  await page.evaluate(id => window.__messageOperations.emit('messages','INSERT',{id, chat_id:'source', sender_id:'self',
   text:'Проверка очереди',created_at:'2026-10-19T10:00:00Z'}), id);
  await expect.poll(() => page.evaluate(id => window.__messageOperations.chats[0].messages.find(m=>m.id===id)?.isOptimistic, id)).toBe(false);
  // Receiving tab may be the only one with a working Realtime channel.
  // Eviction alone in the originating tab must not stand in for a deletion.
  if (mode === 'deletion in another tab') {
   const other = await context.newPage();
   try {
    await other.routeWebSocket(/.*/, () => {});
    await other.goto(fixture + '?outbox');
    await expect.poll(() => other.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
    await other.evaluate(id => window.__messageOperations.emit('messages','DELETE',{id}), id);
    await expect.poll(() => other.evaluate(async id =>
     !(await (await import('/src/utils/indexedDbHelper.js')).getOfflineQueueEntry('self',id)), id)).toBe(true);
   } finally { await other.close(); }
  }
  await page.evaluate(async ({id,removed}) => {
   const c = window.__messageOperations;
   if (removed === 'confirmed deletion') await c.emit('messages','DELETE',{id});
   else if (removed === 'ordinary eviction') c.evictMessage('source',id);
  }, {id,removed:mode});
  await expect(bubble).toHaveCount(0);
  await page.evaluate(async () => {
   const c = window.__messageOperations, drained = c.sync();
   c.releaseSend(); await drained;
  });
  await expect.poll(() => page.evaluate(() => window.__messageOperations.queue.length)).toBe(0);
  await expect(bubble).toHaveCount(removed ? 0 : 1);
  await expect.poll(() => page.evaluate(async id => {
   const db = await import('/src/utils/indexedDbHelper.js');
   return (await db.getCachedMessagesForChat('source','self')).some(m=>m.id===id);
  }, id)).toBe(!removed);
  expect(await page.evaluate(() => window.__messageOperations.requests.filter(x=>x.kind==='send').length)).toBe(1);
 });
}

test('confirmed deletion releases the queued image preview and keeps unrelated outbox entries', async ({page, baseURL}) => {
 const local = new URL(baseURL).origin;
 await page.route(/^https?:/, route => new URL(route.request().url()).origin === local ? route.continue() : route.abort());
 await page.goto(fixture + '?outbox');
 await expect(input(page)).toBeVisible();
 await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
 const id = await page.evaluate(async () => {
  const c = window.__messageOperations, db = await import('/src/utils/indexedDbHelper.js');
  const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQKd0JAAIrAVvlsR5bAAAAAElFTkSuQmCC'), ch => ch.charCodeAt(0));
  const png = new Blob([bytes],{type:'image/png'});
  Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false});
  window.dispatchEvent(new Event('offline'));
  const id = await c.sendAttachment(png);
  const own = await db.getOfflineQueueEntry('self',id);
  await db.putOfflineQueueEntry('sibling',{...own,senderId:'sibling'});
  await db.deleteCachedMessage(id, 'another-chat', 'self', {confirmedDelete:true});
  if (!(await db.getOfflineQueueEntry('self',id)) || !(await db.getOfflineAttachment(id,'self'))) throw new Error('Unrelated deletion changed the queue');
  return id;
 });
 const image=page.locator(`[data-message-id="${id}"] img.bubble-media`);
 await expect(image).toHaveJSProperty('naturalWidth',1);
 const preview=await page.evaluate(id=>window.__messageOperations.chats[0].messages.find(x=>x.id===id).media,id);
 expect(preview).toMatch(/^blob:/);
 expect(await page.evaluate(async url=>(await fetch(url)).ok,preview)).toBe(true);
 await page.evaluate(id=>window.__messageOperations.emit('messages','DELETE',{id,chat_id:'source'}),id);
 await expect(image).toHaveCount(0);
 await expect.poll(()=>page.evaluate(()=>window.__messageOperations.queue.length)).toBe(0);
 const entries = await page.evaluate(async id=>{
  const db=await import('/src/utils/indexedDbHelper.js');
  return [await db.getOfflineQueueEntry('self',id),await db.getOfflineAttachment(id,'self'),(await db.getOfflineQueueEntry('sibling',id))?.senderId];
 },id);
 expect(entries).toEqual([null,null,'sibling']);
 // URL registry uses a three-second grace period to let mounted consumers unwind.
 await expect.poll(()=>page.evaluate(async url=>{try { return (await fetch(url)).ok; } catch { return false; }},preview),{timeout:8000}).toBe(false);
});

test('outbox deletion revalidates a concurrent failure write and does not remove a changed destination', async ({page}) => {
 await open(page);
 const results = await page.evaluate(async () => {
  const db = await import('/src/utils/indexedDbHelper.js');
  const results = [];
  for (const changeChat of [false,true]) {
   const id=crypto.randomUUID(), user='self';
   const initial={queueId:id,optimisticId:id,chatId:'source',senderId:user,text:'Исходный текст',queuedAt:Date.now()};
   await db.putOfflineQueueEntry(user,initial);
   const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
   let notify, resume, held=false;
   const started=new Promise(resolve=>{notify=resolve;});
   const gate=new Promise(resolve=>{resume=resolve;});
   crypto.subtle.decrypt=async (...args)=>{
    const plaintext=await decrypt(...args);
    if (!held && new TextDecoder().decode(args[0].additionalData).includes(id)) {
      held=true; notify(); await gate;
    }
    return plaintext;
   };
   try {
    const deletion=db.deleteCachedMessage(id,'source',user,{confirmedDelete:true});
    await started;
    await db.putOfflineQueueEntry(user,{...initial,chatId:changeChat?'target':'source',isFailed:true},null,{update:true});
    resume(); await deletion;
    results.push((await db.getOfflineQueueEntry(user,id))?.chatId || null);
   } finally { resume(); crypto.subtle.decrypt=decrypt; }
  }
  return results;
 });
 expect(results).toEqual([null,'target']);
});

for (const outcome of ['confirmed','unrelated','same revision','superseded','hard rejection','offline rejection','deleted','another login']) {
 test(`an edit with a missing HTTP reply respects the latest matching receipt: ${outcome}`, async ({page, baseURL}) => {
  const origin = new URL(baseURL).origin;
  await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  let heldRpc;
  if (outcome === 'confirmed') {
    await page.route('**/fixture-edit-api/messages?**', route => route.fulfill({
      json:{text:'Исходная правка',edited_at:'2026-10-19T13:02:00.123455Z'}
    }));
    await page.route('**/fixture-edit-api/rpc/edit_message_text', route => { heldRpc = route; });
  }
  await open(page);
  await page.evaluate(async outcome => {
    const ops = window.__messageOperations;
    const { dataService } = await import('/src/services/dataLayer.js');
    dataService.markMessagesAsRead = async () => true;
    dataService.fetchUnreadChatCounts = async () => new Map();
    if (outcome === 'confirmed') ops.useEditTransport();
    else dataService.editMessage = async (id, body, revision) => {
      ops.editRequest = {id, body, revision};
      await new Promise((_, reject) => { ops.rejectEdit = reject; });
    };
    ops.enableRealtime(null, false);
  }, outcome);
  await expect.poll(() => page.evaluate(() => window.__messageOperations.listenerCount())).toBe(3);
  const old = '2026-10-19T13:02:00.123455Z', match = '2026-10-19T13:02:00.123456Z';
  await page.evaluate(old => window.__messageOperations.emit('messages','UPDATE',{
    id:'one',chat_id:'source',sender_id:'self',text:'Исходная правка',edited_at:old,
  }), old);
  await expect(page.locator('[data-message-id="one"]')).toContainText('Исходная правка');
  await input(page).fill('Черновик'); await action(page, 'one', 'Изменить');
  await input(page).fill('Новая правка'); await input(page).press('Enter');
  if (outcome === 'confirmed') {
    await expect.poll(() => heldRpc?.request().postDataJSON()).toEqual({
      p_message_id:'one', p_text:'Новая правка', p_expected_text:'Исходная правка', p_expected_edited_at:old,
    });
  } else await expect.poll(() => page.evaluate(() => window.__messageOperations.editRequest?.revision)).toBe(old);
  await page.evaluate(async ({outcome, old, match}) => {
    const ops = window.__messageOperations;
    const row = {id:'one',chat_id:'source',sender_id:'self',text:'Новая правка',edited_at:match};
    const update = patch => ops.emit('messages','UPDATE',{...row, ...patch});
    if (outcome === 'same revision') {
      await update({edited_at:old});
    } else if (outcome === 'unrelated') {
      for (const patch of [{id:'three'}, {chat_id:'target'}, {sender_id:'peer'}, {edited_at:old}, {text:'Другой текст'}]) await update(patch);
    } else {
      await update({});
      if (outcome === 'superseded') {
        await update({text:'Более поздняя правка',edited_at:'2026-10-19T13:02:00.123457Z'});
        await update({}); // Late repeat of the older acknowledgement.
      }
      if (outcome === 'deleted') await ops.emit('messages','DELETE',{id:'one'});
    }
  }, {outcome, old, match});
  if (outcome === 'another login') {
    for (const [id,name] of [['another','Другой'],['self','Алексей']]) {
      await page.evaluate(user => window.__messageOperations.setUser(user), {id,name});
      await expect.poll(() => page.evaluate(() => window.__messageOperations.realtimeOwner)).toBe(id);
    }
    await input(page).fill('Черновик нового входа');
  }
  if (heldRpc) await heldRpc.abort('failed');
  else await page.evaluate(outcome => {
    if (outcome === 'offline rejection') Object.defineProperty(navigator, 'onLine', {configurable:true, get:() => false});
    const failure = outcome === 'hard rejection' ? Object.assign(new Error('Отказ сервера'), {status:403})
      : outcome === 'offline rejection' ? new Error('Отказ сервера') : new TypeError('Failed to fetch');
    window.__messageOperations.rejectEdit(failure);
  }, outcome);
  if (outcome === 'another login') {
    await expect(input(page)).toHaveValue('Черновик нового входа'); await expect(page.getByRole('alert')).toHaveCount(0); return;
  }
  if (outcome === 'confirmed') {
    await expect(input(page)).toHaveValue('Черновик');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('[data-message-id="one"]')).toContainText('Новая правка');
  } else {
    await expect(input(page)).toHaveValue('Новая правка');
    await expect(page.getByRole('alert')).toContainText(outcome.endsWith('rejection') ? 'Отказ сервера' : 'Failed to fetch');
    if (outcome === 'superseded') await expect(page.locator('[data-message-id="one"]')).toContainText('Более поздняя правка');
    if (outcome === 'deleted') await expect(page.locator('[data-message-id="one"]')).toHaveCount(0);
  }
 });
}
