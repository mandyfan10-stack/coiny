import { test, expect } from '@playwright/test';
const fixture='/tests/ui/interface-fixture.html';
const sizes=[{width:320,height:640},{width:390,height:844},{width:768,height:360},{width:1024,height:360},{width:1920,height:900}];
test.use({reducedMotion:'reduce'});
async function ready(page,query=''){await page.goto(fixture+query);await expect.poll(()=>page.evaluate(()=>Boolean(window.__interfaceTest))).toBe(true);}
async function readingAnchor(page){
 return page.locator('.chat-body').evaluate(node=>{
  const top=node.getBoundingClientRect().top;
  const row=[...node.querySelectorAll('[data-message-id]')].find(item=>item.getBoundingClientRect().bottom>top+5);
  return {id:row.dataset.messageId,offset:row.getBoundingClientRect().top-top};
 });
}
async function expectReadingAnchor(page,anchor){
 await expect.poll(()=>page.locator('.chat-body').evaluate((node,anchor)=>{
  const row=[...node.querySelectorAll('[data-message-id]')].find(item=>item.dataset.messageId===anchor.id);
  return row?Math.abs(row.getBoundingClientRect().top-node.getBoundingClientRect().top-anchor.offset):Infinity;
 },anchor)).toBeLessThanOrEqual(1);
}
async function inside(page,selector){
 await expect.poll(()=>page.locator(selector).evaluate(node=>{const box=node.getBoundingClientRect();return box.left>=-1&&box.right<=innerWidth+1&&box.top>=-1&&box.bottom<=innerHeight+1;})).toBe(true);
 const value=await page.locator(selector).evaluate(node=>{const style=getComputedStyle(node);return {gradient:style.backgroundImage,blur:style.backdropFilter||'none'};});
 expect(value.gradient).toBe('none');expect(value.blur).toBe('none');
}
test('drawer and profile keep native sizes, flat surfaces and a working shared switch',async({page})=>{
 await ready(page,'?list');
 for(const size of sizes){
  await page.setViewportSize(size);
  await page.locator('.sidebar').getByRole('button',{name:'Настройки',exact:true}).click();
  await expect(page.locator('.drawer-overlay.open')).toBeVisible();
  await expect.poll(()=>page.locator('.drawer-container').evaluate(node=>getComputedStyle(node).transform)).toBe('none');
  await inside(page,'.drawer-container');
  const toggle=page.getByRole('switch',{name:'Ночной режим'});
  await toggle.setChecked(false);await expect(page.locator('html')).toHaveClass(/theme-light/);
  await toggle.setChecked(true);await expect(page.locator('html')).not.toHaveClass(/theme-light/);
  await page.getByRole('button',{name:'Мой профиль'}).click();
  await expect(page.locator('.drawer-overlay')).toHaveCSS('visibility','hidden');
  await expect(page.locator('#name-input')).toBeVisible();
  await inside(page,'.settings-dialog');
  await expect(page.getByTestId('live-profile-preview')).toHaveCSS('box-shadow','none');
  if(size.width<=768){
   for(const light of [true,false]){
    await page.evaluate(light=>window.__interfaceTest.setDark(!light),light);
    const color=light?'rgb(255, 255, 255)':'rgb(245, 245, 245)';
    await expect(page.locator('.settings-dialog .settings-header h2')).toHaveCSS('color',color);
    const close=page.getByRole('button',{name:'Закрыть настройки',exact:true});
    await close.hover();await expect(close).toHaveCSS('color',color);
   }
  }
  await expect(page.getByRole('button',{name:'Загрузить обложку'})).toBeVisible();
  expect((await page.getByRole('button',{name:'Загрузить обложку'}).boundingBox()).height).toBeGreaterThanOrEqual(44);
  await page.getByRole('button',{name:'Закрыть настройки',exact:true}).click();
 }
});
test('info and create-chat search use the shared field without overflow',async({page})=>{
 await ready(page);
 for(const size of sizes){
  await page.setViewportSize(size);
  await page.evaluate(()=>window.__interfaceTest.openInfo());
  await expect(page.locator('.chat-info.open')).toBeVisible();
  await inside(page,'.chat-info');
  await expect(page.getByRole('button',{name:'Закрыть информацию'})).toBeVisible();
  await page.getByRole('button',{name:'Закрыть информацию'}).click();
  await page.evaluate(()=>window.__interfaceTest.openSettings('appearance'));
  await page.getByRole('button',{name:'Закрыть настройки',exact:true}).click();
 }
 await page.setViewportSize({width:390,height:844});
 await page.evaluate(()=>window.handleAndroidBackButton());
 await page.getByRole('button',{name:'Создать чат',exact:true}).click();
 await inside(page,'.new-chat-container');
 await page.getByRole('searchbox',{name:'Поиск пользователей'}).fill('Анна');
 await expect(page.locator('.search-user-item').first()).toContainText('Анна');
 await page.locator('.search-user-item').first().focus();await page.keyboard.press('Enter');
 await expect.poll(()=>page.evaluate(()=>window.__interfaceTest.requests.at(-1)?.kind)).toBe('createChat');
});
test('login, registration and recovery retain form behavior in both modes on short screens',async({page})=>{
 await ready(page,'?surface=auth');
 for(const light of [false,true]){
  await page.evaluate(light=>window.__interfaceTest.setDark(!light),light);
  for(const size of sizes){
   await page.setViewportSize(size);await inside(page,'.auth-screen-container');
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await page.locator('#loginIdentifier').fill('preview_user');await page.locator('#password').fill('PreviewPassword1!');
   await page.getByRole('button',{name:'Показать пароль'}).click();
   await expect(page.locator('#password')).toBeFocused();await expect(page.locator('#password')).toHaveAttribute('type','text');
   await page.getByRole('button',{name:'Скрыть пароль'}).click();
   await page.locator('#password').press('Enter');
   await expect.poll(()=>page.evaluate(()=>window.__interfaceTest.requests.at(-1)?.kind)).toBe('login');
  }
 }
 await page.getByRole('tab',{name:'Регистрация'}).click();await page.locator('#username').fill('preview_user');await page.locator('#password').fill('PreviewPassword1!');
 await page.getByRole('button',{name:'Создать аккаунт',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.__interfaceTest.requests.at(-1)?.kind)).toBe('register');
 await page.getByRole('button',{name:'Забыли пароль?'}).click();await page.locator('#resetIdentifier').fill('preview@example.test');
 await page.getByRole('button',{name:'Отправить инструкции'}).click();
 await expect.poll(()=>page.evaluate(()=>window.__interfaceTest.requests.at(-1)?.kind)).toBe('recovery');
});
test('encryption setup and unlock retain validation and fit a low screen',async({page})=>{
 await ready(page,'?surface=setup');
 for(const size of sizes){await page.setViewportSize(size);await inside(page,'.e2ee-modal-content');}
 await page.setViewportSize({width:390,height:844});
 const fields=page.locator('.e2ee-modal-content input[type=password]');
 await fields.nth(0).fill('PreviewPassword1!');await fields.nth(1).fill('PreviewPassword1!');
 await page.getByRole('button',{name:'Создать ключи шифрования'}).click();await expect(page.locator('.e2ee-modal-overlay')).toHaveCount(0);
 await ready(page,'?surface=unlock');
 await page.locator('.e2ee-modal-content input').fill('PreviewPassword1!');
 await page.getByRole('button',{name:'Разблокировать историю'}).click();await expect(page.locator('.e2ee-modal-overlay')).toHaveCount(0);
});
test('stories and calls keep controls reachable without decorative effects',async({page})=>{
 await ready(page);
 await page.evaluate(()=>window.__interfaceTest.openStory());
 await expect(page.locator('.story-container')).toBeVisible();
 await page.getByRole('button',{name:'Пауза',exact:true}).click();
 for(const size of sizes){await page.setViewportSize(size);await inside(page,'.story-container');}
 await page.getByRole('button',{name:'Закрыть',exact:true}).click();
 await page.evaluate(()=>window.__interfaceTest.startCall());
 await expect(page.locator('.call-card')).toBeVisible();
 for(const size of sizes){await page.setViewportSize(size);await inside(page,'.call-card');}
 await expect(page.locator('.wave-pulse')).toHaveCount(0);
 await page.getByRole('button',{name:'Свернуть',exact:true}).press('Escape');await expect(page.locator('.call-card')).toHaveCount(0);
});

test('update dialog scrolls its content and retains keyboard dismissal',async({page})=>{
 await ready(page,'?surface=update');
 for(const size of sizes){await page.setViewportSize(size);await inside(page,'.app-update-dialog');}
 await expect(page.getByRole('button',{name:'Закрыть обновление'})).toBeFocused();
 await page.keyboard.press('Shift+Tab');await expect(page.getByRole('button',{name:'Позже',exact:true})).toBeFocused();
 await page.keyboard.press('Tab');await expect(page.getByRole('button',{name:'Закрыть обновление'})).toBeFocused();
 await page.keyboard.press('Escape');await expect(page.locator('.app-update-dialog')).toHaveCount(0);
});

test('image viewing retains Escape, focus and the chat reading position',async({page})=>{
 await ready(page);
 for(const size of sizes){
  await page.setViewportSize(size);
  const photo=page.locator('[data-message-id="photo"] img');
  await expect.poll(()=>photo.evaluate(node=>node.complete&&node.naturalWidth>0)).toBe(true);
  // Reading history starts with user input; programmatic layout changes keep the bottom pin.
  await page.locator('.chat-body').dispatchEvent('wheel',{deltaY:-1000});
  await photo.scrollIntoViewIfNeeded();
  const trigger=page.locator('[data-message-id="photo"] .bubble-media-open');
  await trigger.focus();
  // Resize/focus may dispatch scroll after the DOM already reports its new top.
  // Start the viewer scenario only after the reading anchor has been captured.
  await expect.poll(()=>page.locator('.chat-body').evaluate(node=>{
   const saved=JSON.parse(localStorage.getItem('coingram-chat-scroll:preview-self:design')||'{}');
   const anchor=[...node.querySelectorAll('[data-message-id]')].find(row=>row.dataset.messageId===saved.topMessageId);
   if(typeof saved.scrollTop!=='number'||!anchor)return Infinity;
   const offset=anchor.getBoundingClientRect().top-node.getBoundingClientRect().top;
   return Math.max(Math.abs(saved.scrollTop-node.scrollTop),Math.abs(saved.topMessageOffset-offset));
  })).toBeLessThanOrEqual(1);
  const anchor=await readingAnchor(page);
  // Keyboard activation does not add Playwright's pointer auto-scroll.
  await trigger.press('Enter');
  await expect(page.getByRole('dialog',{name:'Просмотр изображения'})).toBeVisible();
  await inside(page,'.chat-image-viewer');
  const close=page.getByRole('button',{name:'Закрыть просмотр'});
  await expect(close).toBeFocused();expect((await close.boundingBox()).height).toBeGreaterThanOrEqual(44);
  const media=page.locator('.chat-image-viewer img');
  const bounds=await media.boundingBox();expect(bounds.width).toBeLessThanOrEqual(size.width);expect(bounds.height).toBeLessThanOrEqual(size.height);
  await page.keyboard.press('Escape');await expect(page.locator('.chat-image-viewer')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  // A pending viewport reflow may change scrollTop to preserve the visible row.
  // The reading position is its visual offset, with at most one pixel of rounding.
  await expectReadingAnchor(page,anchor);
 }
});

test('image viewing preserves its reading anchor when earlier messages grow behind the viewer',async({page})=>{
 await ready(page);
 await page.setViewportSize({width:390,height:844});
 await page.evaluate(()=>window.__interfaceTest.setChats(chats=>chats.map(chat=>chat.id==='design'?{
  ...chat,messages:[...Array.from({length:12},(_,index)=>({
   ...chat.messages[0],id:`earlier-${index}`,text:`Ранее в переписке: сообщение ${index}`
  })),...chat.messages]
 }:chat)));
 const photo=page.locator('[data-message-id="photo"] img');
 await expect.poll(()=>photo.evaluate(node=>node.complete&&node.naturalWidth>0)).toBe(true);
 await page.locator('.chat-body').dispatchEvent('wheel',{deltaY:-1000});
 await photo.evaluate(node=>node.closest('.message-row').scrollIntoView({block:'start'}));
 const trigger=page.locator('[data-message-id="photo"] .bubble-media-open');
 await trigger.focus();
 const anchor=await readingAnchor(page);
 expect(anchor.id).toBe('photo');
 await expect.poll(()=>page.locator('.chat-body').evaluate(node=>{
  const saved=JSON.parse(localStorage.getItem('coingram-chat-scroll:preview-self:design')||'{}');
  return typeof saved.scrollTop==='number'?Math.abs(saved.scrollTop-node.scrollTop):Infinity;
 })).toBeLessThanOrEqual(1);
 const before=await page.locator('.chat-body').evaluate(node=>({top:node.scrollTop,height:node.scrollHeight}));
 await trigger.press('Enter');
 await expect(page.getByRole('dialog',{name:'Просмотр изображения'})).toBeVisible();
 // A message above the reading position can change while the modal is open.
 await page.evaluate(()=>window.__interfaceTest.setChats(chats=>chats.map(chat=>chat.id==='design'?{
  ...chat,messages:chat.messages.map(message=>message.id==='earlier-0'?{
   ...message,text:message.text+'\nДополнение к сообщению.\nЕщё одна строка.'
  }:message)
 }:chat)));
 await expect.poll(()=>page.locator('.chat-body').evaluate(node=>node.scrollHeight)).toBeGreaterThan(before.height+20);
 await expectReadingAnchor(page,anchor);
 await page.keyboard.press('Escape');
 await expect(page.locator('.chat-image-viewer')).toHaveCount(0);
 await expect(trigger).toBeFocused();
 await expectReadingAnchor(page,anchor);
 // Maintaining the same raw scrollTop here would cause an actual visual jump.
 expect(await page.locator('.chat-body').evaluate(node=>node.scrollTop)).toBeGreaterThan(before.top+20);
});

test('add-member form only applies to its current chat and ignores old responses', async ({ page }) => {
 await ready(page);
 await page.evaluate(() => {
  window.__interfaceTest.setChats(chats => chats.map(chat => chat.id === 'weekend'
   ? { ...chat, settings: { ...chat.settings, allow_add_members: false } }
   : chat));
  window.__interfaceTest.openInfo();
 });
 const trigger = page.getByRole('button', { name: 'Добавить', exact: true });
 const username = page.getByPlaceholder('Введите @username...');
 const info = page.locator('.chat-info.open');
 await expect(info).toBeVisible();

 await trigger.click();
 await username.fill('@from_first_chat');
 await info.getByRole('button', { name: 'ОК', exact: true }).click();
 await expect.poll(() => page.evaluate(() => window.__interfaceTest.requests.at(-1)))
  .toEqual({ kind: 'addMember', chatId: 'design', username: 'from_first_chat' });

 await page.evaluate(() => window.__interfaceTest.select('weekend'));
 await expect(info).toContainText('Планы на выходные');
 await expect(trigger).toHaveCount(0);
 await expect(username).toHaveCount(0);

 await page.evaluate(() => window.__interfaceTest.select('team'));
 await expect(info).toContainText('Команда Coiny');
 await trigger.click();
 await expect(username).toHaveValue('');
 await username.fill('@second_chat_draft');
 await page.evaluate(() => window.__interfaceTest.respondToMemberRequest({ error: 'Ошибка из прошлого чата' }));
 await expect(username).toHaveValue('@second_chat_draft');
 await expect(info.getByRole('alert')).toHaveCount(0);

 await info.getByRole('button', { name: 'ОК', exact: true }).click();
 await expect.poll(() => page.evaluate(() => window.__interfaceTest.requests.at(-1)))
  .toEqual({ kind: 'addMember', chatId: 'team', username: 'second_chat_draft' });
 await page.evaluate(() => window.__interfaceTest.respondToMemberRequest({ success: true }));
 await expect(username).toHaveCount(0);
});

test('a group owner can create a shareable invite from chat info', async ({ page }) => {
 await ready(page);
 await page.evaluate(() => {
  window.__interfaceTest.setChats(chats => chats.map(chat => chat.id === 'design'
   ? { ...chat, createdBy: 'preview-self' } : chat));
  window.__interfaceTest.openInfo();
 });
 const info = page.locator('.chat-info.open');
 const copy = info.getByRole('button', { name: 'Скопировать ссылку', exact: true });
 await expect(copy).toBeDisabled();
 await info.getByRole('button', { name: 'Создать ссылку', exact: true }).click();
 await expect(info.locator('.info-item-value').filter({ hasText: /[?&]invite=preview-invite$/ })).toBeVisible();
 await expect(copy).toBeEnabled();
});

test('group owner removing a member can cancel or retry a failed removal without affecting other members', async ({ page }) => {
 const calls = [];
 const payload = { p_chat_id: 'design', p_profile_id: 'preview-anna', p_block_rejoin: false };
 await page.route('**/rest/v1/rpc/remove_chat_member', async route => {
  calls.push(route.request().postDataJSON());
  await route.fulfill(calls.length === 1
   ? { status: 400, json: { message: 'Fixture removal failed' } }
   : { status: 200, json: true });
 });
 await ready(page);
 await page.evaluate(() => {
  window.__interfaceTest.setChats(chats => chats.map(chat => chat.id === 'design'
   ? { ...chat, createdBy: 'preview-self', members: chat.members.map(member => member.id === 'preview-oleg'
    ? { ...member, role: 'admin' } : member) } : chat));
  window.__interfaceTest.openInfo();
 });
 const info = page.locator('.chat-info.open');
 const member = name => info.locator('.info-member-row').filter({ has: page.getByText(name, { exact: true }) });
 const anna = member('Анна');
 const oleg = member('Олег');
 const owner = member('Михаил');
 const actions = anna.getByRole('button', { name: 'Действия' });
 const remove = anna.getByRole('button', { name: 'Удалить участника' });
 async function confirmRemoval(accept) {
  const handled = page.waitForEvent('dialog').then(async dialog => {
   const prompt = dialog.message();
   if (accept) await dialog.accept(); else await dialog.dismiss();
   expect(prompt).toContain('Удалить участника Анна');
  });
  await Promise.all([handled, remove.click()]);
 }
 await expect(owner).toContainText('Владелец (Вы)');
 await expect(owner.getByRole('button', { name: 'Действия' })).toHaveCount(0);
 await expect(oleg).toContainText('Админ');
 await actions.click();
 await expect(anna.getByRole('button', { name: 'Сделать админом' })).toBeVisible();

 await confirmRemoval(false);
 await expect(anna).toBeVisible();
 expect(calls).toEqual([]);

 await confirmRemoval(true);
 await expect(info.getByRole('alert')).toHaveText('Не удалось сохранить изменение.');
 expect(calls).toEqual([payload]);
 await expect(anna).toBeVisible();

 await actions.click();
 await confirmRemoval(true);
 await expect(anna).toHaveCount(0);
 await expect(info.getByRole('alert')).toHaveCount(0);
 await expect(info.locator('.info-member-row')).toHaveCount(2);
 await expect(owner).toBeVisible();
 await expect(oleg).toContainText('Админ');
 expect(calls).toEqual([payload, payload]);

 await page.evaluate(() => window.__interfaceTest.select('team'));
 await expect(info).toContainText('Команда Coiny');
 await expect(anna).toBeVisible();
 await expect(info.getByRole('button', { name: 'Действия' })).toHaveCount(0);
});

test('Escape in chat info never hangs up an active or minimized call', async ({page}) => {
  await ready(page);
  await page.getByRole('button', {name:'Информация',exact:true}).click();
  const start = page.getByTestId('start-call');
  await start.click();
  const card = page.locator('.call-card');
  await expect(card).toBeVisible();
  await start.focus();
  await page.keyboard.press('Escape');
  await expect(card).toBeVisible();
  await card.getByRole('button', {name:'Свернуть',exact:true}).click();
  const restore = page.getByRole('button', {name:/^Развернуть звонок/});
  await expect(restore).toBeFocused();
  await restore.press('Escape');
  await expect(restore).toBeVisible();
  const box = await restore.boundingBox();
  await page.mouse.move(box.x + 32, box.y + 32);
  await page.mouse.down();
  await page.mouse.move(box.x - 24, box.y - 16, {steps: 6});
  await page.mouse.up();
  await expect(restore).toBeVisible(); // dragging is not activation
  await expect.poll(async () => (await restore.boundingBox()).x).toBeLessThan(box.x - 12);
  for (const key of ['Enter','Space']) {
    await restore.press(key);
    const minimize = card.getByRole('button', {name:'Свернуть',exact:true});
    await expect(minimize).toBeFocused();
    if (key === 'Enter') await minimize.press('Space');
  }
  await card.getByRole('button', {name:'Свернуть',exact:true}).press('Escape');
  await expect(card).toHaveCount(0);
});

test('a minimized dialing call stays minimized when answered; the next incoming call is visible', async ({page}) => {
  await ready(page);
  await page.evaluate(()=>window.__interfaceTest.setCallState({status:'calling',chatId:'anna',callId:'1'}));
  await page.getByRole('button', {name:'Свернуть',exact:true}).click();
  await page.evaluate(()=>window.__interfaceTest.setCallState(s=>({...s,status:'connected',webrtcState:'connected'})));
  await expect(page.locator('.call-bubble-timer')).toHaveText(/\d+:\d+/);
  await expect(page.locator('.call-card')).toHaveCount(0);
  await page.evaluate(()=>window.__interfaceTest.setCallState({status:'idle'}));
  await expect(page.locator('.call-minimized-bubble')).toHaveCount(0);
  await page.evaluate(()=>window.__interfaceTest.setCallState({status:'incoming',chatId:'anna',callId:'2'}));
  const incoming = page.getByRole('dialog',{name:/Входящий звонок/});
  await expect(incoming.getByRole('button',{name:'Ответить на звонок'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(incoming).toHaveCount(0);
});

// Exercise the real info controls with a deterministic system clipboard boundary.
async function openClipboardFixture(page) {
 await page.addInitScript(() => {
  const calls = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
   writeText: value => new Promise((resolve, reject) => calls.push({ value, resolve, reject }))
  } });
  // An actual denied write also takes the legacy browser fallback.
  let fallbackCalls = 0;
  document.execCommand = command => { if (command === 'copy') fallbackCalls++; return false; };
  window.__copyFixture = { calls, fallbackCount: () => fallbackCalls };
 });
 await ready(page);
 await page.evaluate(() => {
  window.__interfaceTest.setChats(cs => cs.map(c =>
   ['design','team'].includes(c.id) ? { ...c, username: c.id + '_public' } : c));
  window.__interfaceTest.openInfo();
 });
 const info = page.locator('.chat-info.open');
 await expect(info.getByText('@design_public', { exact: true })).toBeVisible();
 return {
  info, quick: info.locator('.quick-action-item[title="Скопировать ссылку"]'),
  invite: info.locator('.info-copy-pill-btn[title="Скопировать ссылку"]'),
  username: info.locator('button[title="Скопировать @username"]'),
  result: (index, success) => page.evaluate(([i, ok]) => {
   const c = window.__copyFixture.calls[i];
   if (ok) c.resolve(); else c.reject(new Error('Fixture clipboard denied'));
   return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, [index, success])
 };
}

test('chat info copy reports denied writes and a retry copies the requested value', async ({page, hasTouch}) => {
 const { info, quick, invite, username, result } = await openClipboardFixture(page);
 if (hasTouch) await quick.tap();
 else {
  await quick.focus(); await expect(quick).toBeFocused(); await quick.press('Enter');
 }
 await expect.poll(() => page.evaluate(() => window.__copyFixture.calls[0]?.value)).toMatch(/\?invite=design_public$/);
 await result(0, false);
 await expect.poll(() => page.evaluate(() => window.__copyFixture.fallbackCount())).toBe(1);
 expect(await quick.textContent()).not.toContain('Скопировано');
 if (!hasTouch) await expect(quick).toBeFocused();
 await expect(info.getByRole('alert')).toContainText('Не удалось скопировать ссылку');
 await invite.click(); await result(1, true);
 await expect(quick).toContainText('Скопировано');
 await expect(info.getByRole('alert')).toHaveCount(0);
 await username.click();
 await expect.poll(() => page.evaluate(() => window.__copyFixture.calls[2]?.value)).toBe('@design_public');
 await result(2, false);
 await expect(info.getByRole('alert')).toContainText('Не удалось скопировать имя пользователя');
 await expect(username).not.toHaveClass(/copied/);
 await username.click(); await result(3, true);
 await expect(username).toHaveClass(/copied/);
 await expect(info.getByRole('alert')).toHaveCount(0);
 // A rename and a later rename back is not another completed copy.
 for (const name of ['design_changed', 'design_public']) {
  await page.evaluate(name => window.__interfaceTest.setChats(cs => cs.map(c =>
   c.id === 'design' ? { ...c, username: name } : c)), name);
  await expect(info.getByText('@' + name, { exact: true })).toBeVisible();
  expect(await username.getAttribute('class')).not.toContain('copied');
 }
});

test('chat info copy feedback belongs to the newest attempt and current panel visit', async ({page}) => {
 const { info, quick, invite, username, result } = await openClipboardFixture(page);
 await invite.click(); await username.click();
 await page.evaluate(() => window.__interfaceTest.select('team'));
 await expect(info.getByText('@team_public', { exact: true })).toBeVisible();
 await page.evaluate(() => window.__interfaceTest.select('design'));
 await expect(info.getByText('@design_public', { exact: true })).toBeVisible();
 await result(0, true); await result(1, true);
 expect(await invite.getAttribute('class')).not.toContain('copied'); expect(await username.getAttribute('class')).not.toContain('copied');
 await invite.click(); await quick.click();
 await result(3, true); await expect(invite).toHaveClass(/copied/);
 await result(2, false);
 expect(await page.evaluate(() => window.__copyFixture.fallbackCount())).toBe(0);
 await expect(quick).toContainText('Скопировано'); await expect(info.getByRole('alert')).toHaveCount(0);
 await info.getByRole('button', { name:'Закрыть информацию' }).click();
 await page.evaluate(() => window.__interfaceTest.openInfo());
 await expect(info).toBeVisible(); await expect(invite).not.toHaveClass(/copied/);
});
