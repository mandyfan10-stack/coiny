import { test, expect } from '@playwright/test';

const fixture = '/tests/ui/message-delivery-fixture.html';

// Move the browser snapshot without delivering an event. In one variant the
// transition happens between first render and subscriber installation; in the
// other the browser notification has not arrived when the user presses Send.
for (const timing of ['before subscription', 'before send']) {
  test(`keeps an offline send durable when connectivity changes ${timing}`, async ({ page }) => {
    if (timing === 'before subscription') {
      await page.addInitScript(() => {
        const original = window.addEventListener;
        window.addEventListener = function (type, ...args) {
          if (type === 'offline') {
            Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
            window.addEventListener = original;
          }
          return original.call(this, type, ...args);
        };
      });
    }
    await page.goto(fixture);
    await expect.poll(() => page.evaluate(() => typeof window.__deliveryTest?.send)).toBe('function');
    if (timing === 'before subscription') {
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
      await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.online)).toBe(false);
    }
    const id = await page.evaluate((timing) => {
      if (timing === 'before send') Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      return window.__deliveryTest.send('offline snapshot');
    }, timing);
    expect(typeof id).toBe('string');
    // Explicit flush also exercises non-effect callers while the event is late.
    await page.evaluate(() => window.__deliveryTest.sync());
    await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.online)).toBe(false);
    expect(await page.evaluate(() => window.__deliveryTest.attempts.length)).toBe(0);
    expect(await page.evaluate(async () => (await window.__deliveryTest.readCache()).map(m => [m.id, m.isPending]))).toEqual([[id, true]]);
    await page.evaluate(() => window.__deliveryTest.online(true));
    await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.queue.length)).toBe(0);
    expect(await page.evaluate(() => window.__deliveryTest.sent.map(args => args[5]))).toEqual([id]);
    expect(await page.evaluate(async () => (await window.__deliveryTest.readCache()).map(m => [m.id, m.isPending]))).toEqual([[id, false]]);
  });
}

test('rechecks connectivity after waiting for another tab to release the outbox lock', async ({ page }) => {
  await page.goto(fixture);
  await expect.poll(() => page.evaluate(() => typeof window.__deliveryTest?.queue)).toBe('function');
  const id = 'held';
  const lock = 'coiny-offline:delivery-self:' + id;
  await page.evaluate(async (lock) => {
    const gate = new Promise(resolve => { window.__releaseConnectivityLock = resolve; });
    await new Promise(resolve => { void navigator.locks.request(lock, async () => { resolve(); await gate; }); });
  }, lock);
  await page.evaluate((id) => window.__deliveryTest.queue([{ queueId: id, optimisticId: id, chatId: 'group',
    senderId: 'delivery-self', text: 'held offline', isPending: true }]), id);
  await expect.poll(() => page.evaluate(async lock => (await navigator.locks.query()).pending.some(row => row.name === lock), lock)).toBe(true);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    window.__releaseConnectivityLock();
  });
  await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.online)).toBe(false);
  expect(await page.evaluate(() => window.__deliveryTest.attempts.length)).toBe(0);
  expect(await page.evaluate(() => window.__deliveryTest.state.queue.map(row => row.queueId))).toEqual([id]);
  await page.evaluate(() => window.__deliveryTest.online(true));
  await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.queue.length)).toBe(0);
  expect(await page.evaluate(() => window.__deliveryTest.sent.map(args => args[5]))).toEqual([id]);
});

for (const reason of ['transport recovery', 'a missed online event']) {
  test(`busy chats do not postpone a pending send after ${reason}`, async ({ page }) => {
    await page.goto(fixture);
    await expect.poll(() => page.evaluate(() => typeof window.__deliveryTest?.send)).toBe('function');
    await page.evaluate(() => {
      window.__deliveryTest.online(false);
    });
    const id = await page.evaluate(() => window.__deliveryTest.send('outbox recovery'));
    expect(typeof id).toBe('string');
    if (reason === 'transport recovery') {
      await page.evaluate(() => {
        window.__deliveryTest.modes.group = 'network';
        window.__deliveryTest.online(true);
      });
      await expect.poll(() => page.evaluate(() => window.__deliveryTest.attempts.length)).toBe(1);
    }
    await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.online)).toBe(false);

    // No connectivity event: the transport silently recovered, or the browser
    // missed its online event. Other conversations update during backoff.
    const interval = await page.evaluate(() => {
      const app = window.__deliveryTest;
      delete app.modes.group;
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
      let revision = 0;
      return window.setInterval(() => app.addChat({
        id: 'busy-chat', type: 'group', members: [],
        messages: [{ id: 'latest', text: String(++revision), timestamp: new Date() }]
      }), 200);
    });
    try {
      await expect.poll(() => page.evaluate(() => window.__deliveryTest.sent.map(args => args[5])), { timeout: 8500 }).toEqual([id]);
      await expect.poll(() => page.evaluate(() => window.__deliveryTest.state.queue.length)).toBe(0);
      expect(await page.evaluate(async () => (await window.__deliveryTest.readCache()).map(m => [m.id, m.isPending]))).toEqual([[id, false]]);
      expect(await page.evaluate(() => window.__deliveryTest.attempts.length)).toBe(reason === 'transport recovery' ? 2 : 1);
    } finally {
      await page.evaluate(timer => clearInterval(timer), interval);
    }
  });
}

test('outbox delivery restores server clock order after a peer message arrives', async ({page}) => {
 await page.goto(fixture);
 await page.waitForFunction(()=>window.__deliveryTest?.send);
 await page.evaluate(()=>window.__deliveryTest.online(false));
 const own=await page.evaluate(()=>window.__deliveryTest.send('Без сети'));
 await expect.poll(()=>page.evaluate(()=>window.__deliveryTest.state.queue.length)).toBe(1);
 await page.evaluate(id=>{
  const c=window.__deliveryTest;
  const group=c.state.chats.find(g=>g.id==='group');
  const local=group.messages.find(m=>m.id===id);
  const ts=new Date(+new Date(local.timestamp)+1000).toISOString();
  c.addChat({...group,messages:[...group.messages,{id:'peer-new',senderId:'peer',text:'Новый ответ',createdAt:ts,timestamp:ts}]});
  c.confirmedAt=new Date(+new Date(local.timestamp)+2000).toISOString();
 },own);
 await expect.poll(()=>page.evaluate(()=>window.__deliveryTest.state.chats[0].messages.map(m=>m.id))).toEqual([own,'peer-new']);
 await page.evaluate(()=>window.__deliveryTest.online(true));
 await expect.poll(()=>page.evaluate(()=>window.__deliveryTest.state.queue.length)).toBe(0);
 await expect.poll(()=>page.evaluate(()=>window.__deliveryTest.state.chats[0].messages.map(m=>m.id))).toEqual(['peer-new',own]);
 expect(await page.evaluate(async()=>[window.__deliveryTest.sent.length,(await window.__deliveryTest.readCache())[0].createdAt===window.__deliveryTest.confirmedAt])).toEqual([1,true]);
});

test('Offline retry retains an earlier Realtime-confirmed edited and read bubble on cold cache readback',async({page})=>{
 await page.routeWebSocket(/.*/,()=>{});
 await page.route(/^https?:/,r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await page.goto(fixture);
 await page.waitForFunction(()=>window.__deliveryTest?.send);
 const id=await page.evaluate(async()=>{const c=window.__deliveryTest;c.online(false);return await c.send('Исходное сообщение');});
 await expect.poll(()=>page.evaluate(()=>window.__deliveryTest.state.queue.length)).toBe(1);
 await page.evaluate(async(id)=>{
  const c=window.__deliveryTest,db=await import('/src/utils/indexedDbHelper.js');
  const g=c.state.chats[0],written='2026-03-04T14:00:00.817042Z',edited='2026-03-04T14:05:00Z';
  const afterEchoAndEdit={...g.messages.find(m=>m.id===id),text:'Поздняя правка',createdAt:written,timestamp:new Date(written),editedAt:edited,read:true,reads:['peer'],isPending:false,isOptimistic:false,isFailed:false}; c.confirmedAt=written;
  await db.saveCachedMessage(afterEchoAndEdit,'group','delivery-self'); await db.saveCachedMessages('group',[afterEchoAndEdit],'delivery-self');
  c.addChat({...g,messages:[afterEchoAndEdit]});
 },id);
 await page.evaluate(()=>window.__deliveryTest.online(true));
 await expect.poll(()=>page.evaluate(()=>window.__deliveryTest.state.queue.length)).toBe(0);
 const rows=await page.evaluate(async()=>{const c=window.__deliveryTest;return [c.state.chats[0].messages,await c.readCache(),await c.readLegacy()].map(([r])=>[r.text,r.editedAt,r.read,r.reads,r.createdAt]);});
 expect(rows).toEqual(Array(3).fill(['Поздняя правка','2026-03-04T14:05:00Z',true,['peer'],'2026-03-04T14:00:00.817042Z']));
});

test('Settled offline attachment receives its uploaded URL without replacing a newer media value', async ({page}) => {
  await page.goto(fixture);
  const rows = await page.evaluate(async () => {
    const db = await import('/src/utils/indexedDbHelper.js');
    const me = 'delivery-self', chatId = 'group';
    // No files are uploaded. Feed the public queue transaction the same
    // earlier placeholder and final storage reference the upload supplies.
    for (const [id, cachedMedia, media] of [
      ['missing', null, 'storage:uploaded-a'], ['temporary','blob:placeholder','storage:uploaded-b'],
      ['already-set','storage:newer','storage:uploaded-c']
    ]) {
      const item = { queueId:id, optimisticId:id, chatId, senderId:me, text:'До изменения', hasOfflineMedia:true };
      const original = { id, senderId:me,text:item.text,media,createdAt:'2026-03-04T14:00:00.817042Z',timestamp:new Date('2026-03-04T14:00:00Z') };
      await db.putOfflineQueueEntry(me,item,{...original,isPending:true,isOptimistic:true});
      const prior = {...original,text:'Новая подпись',editedAt:'2026-03-04T14:06:00Z',read:true,media:cachedMedia};
      await db.saveCachedMessage(prior,chatId,me);
      const old = await db.getCachedMessages(chatId,me) || [];
      await db.saveCachedMessages(chatId,[...old,prior],me);
      await db.settleOfflineQueueEntry(me,item,original);
    }
    const groups = await Promise.all([db.getCachedMessagesForChat(chatId,me),db.getCachedMessages(chatId,me)]);
    return groups.map(list=>list.map(r=>[r.id,r.media,r.text,r.read]).sort());
  });
  const expected = [
    ['already-set','storage:newer','Новая подпись',true],['missing','storage:uploaded-a','Новая подпись',true],
    ['temporary','storage:uploaded-b','Новая подпись',true]
  ];
  expect(rows).toEqual([expected,expected]);
});
