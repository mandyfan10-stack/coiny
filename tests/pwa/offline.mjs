// Isolated end-to-end regression. Locally built synthetic input only; no hosted accounts.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'vite';

const directory = await mkdtemp(join(tmpdir(), 'coiny-test-shell-'));
const types = { '.js':'text/javascript', '.css':'text/css', '.html':'text/html', '.png':'image/png', '.svg':'image/svg+xml', '.json':'application/json' };
let holdNextStart = false, releaseStart;
let nextBody = null, releaseBody;
let emptyReply = null;
let release = 'A', disconnected = false, corrupt = false, unavailable = 0;
const server = createServer(async (req, res) => {
  if (disconnected) return req.socket.destroy();
  const url = new URL(req.url, 'http://127.0.0.1');
  const rel = url.pathname.substring('/Coiny/'.length) || 'index.html';
  if (emptyReply && ['/Coiny/', '/Coiny/index.html', '/Coiny/empty-page'].includes(url.pathname)) {
    const { type, status } = emptyReply;
    emptyReply = null;
    res.writeHead(status, { 'Content-Type': type, 'X-Empty-Live': 'yes', 'Cache-Control': 'no-store' });
    return res.end();
  }
  if (holdNextStart && (url.pathname === '/Coiny/' || url.pathname === '/Coiny/index.html') && !url.search) {
    holdNextStart = false;
    await new Promise(resolve => { releaseStart = resolve; res.once('close', resolve); });
    if (res.destroyed) return;
  }
  if (nextBody && (url.pathname === '/Coiny/' || url.pathname === '/Coiny/index.html') && !url.search) {
    const behavior = nextBody;
    nextBody = null;
    res.writeHead(behavior === 'denied' ? 403 : 200, {
      'Content-Type': behavior === 'plain' ? 'text/plain' : 'text/html; charset=utf-8',
      'X-Fixture-Live-Document': 'yes', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
      ...(behavior === 'declared-large' ? { 'Content-Length': 100000 } : {})
    });
    res.write('<!doctype html><title>Incomplete' + ' '.repeat(1024));
    if (behavior === 'large') res.write('x'.repeat(70 * 1024));
    if (behavior === 'slow-valid') {
      setTimeout(() => res.end('</title><p id="live-finish">Complete live document</p>'), 150);
    } else if (behavior === 'truncated') {
      // Let the browser receive headers and part of the HTML first.
      setTimeout(() => res.destroy(), 100);
    } else {
      await new Promise(resolve => { releaseBody = resolve; res.once('close', resolve); });
      if (!res.destroyed) res.end('</title>');
    }
    return;
  }
  const reply = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
  if (url.pathname === '/Coiny/probe-fixture') return reply(200, 'text/html', '<!doctype html><title>Probe fixture</title>');
  if (unavailable && url.pathname.startsWith('/Coiny/')) return reply(unavailable, 'text/plain', 'Synthetic upstream response');
  if (url.pathname === '/health' || url.search || url.pathname === '/Coiny/private-message' || url.pathname === '/Coiny/media/photo') return reply(200, 'text/plain', 'synthetic-only');
  if (!url.pathname.startsWith('/Coiny/') || rel.split('/').includes('..')) return reply(404, 'text/plain', '');
  try {
    let data = await readFile(join(directory,release,rel));
    if (rel === 'index.html') res.setHeader('X-Fixture-Live-Document', 'yes');
    if (corrupt && rel.startsWith('coiny-shell-')) data = Buffer.from('not this release');
    reply(200, types[extname(rel)] || 'application/octet-stream', data);
  } catch { reply(404, 'text/plain', 'missing'); }
});
let browser;
try {
  for (const id of ['A','B']) {
    await build({
      mode: 'mock',
      define: { 'import.meta.env.VITE_FORCE_MOCK': JSON.stringify('true'), 'import.meta.env.VITE_ALLOW_MOCK': JSON.stringify('true') },
      logLevel: 'error',
      plugins: [{ name: 'mark-shell-fixture', transformIndexHtml(html) { return html.replace('<title>Coiny</title>', '<title>Coiny ' + id + '</title>'); } }],
      build: { outDir: join(directory,id), emptyOutDir: true }
    });
  }
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const start = origin + '/Coiny/';
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--disable-gpu','--disable-software-rasterizer','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const context = await browser.newContext();
  async function tab() {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.clearBrowserCache');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled:true });
    return page;
  }
  const main = await tab();
  await main.goto(start);
  // Startup deliberately skips notifications in webdriver sessions: register the real built worker.
  await main.evaluate(async () => { await navigator.serviceWorker.register('./sw.js'); await navigator.serviceWorker.ready; });
  await main.waitForFunction(() => !!navigator.serviceWorker.controller);
  const keysA = await main.evaluate(() => caches.keys());
  assert.equal(keysA.length, 1);
  // These benign synthetic reads must not enter Cache Storage, online or offline.
  await main.evaluate(() => Promise.all(['private-message','media/photo','?code=synthetic'].map(path => fetch(path))));
  const entries = await main.evaluate(async key => (await (await caches.open(key)).keys()).map(x=>new URL(x.url).pathname), keysA[0]);
  assert.ok(entries.length > 3 && entries.every(path => /^\/Coiny\/(assets\/[\w.-]+\.(?:css|js)|assets\/logo-[\w-]+\.png|coiny-shell-[0-9a-f]{64}\.html)$/.test(path)));
  // The actual worker enumerates real WindowClients and probes their real ports.
  // Model only the OS click and the user-activation-gated final openWindow handoff.
  const closingTab = await tab(), delayedTab = await tab();
  for (const [page, match] of [[closingTab, true], [delayedTab, false]]) {
    await page.goto(start + 'probe-fixture');
    await page.evaluate(match => {
      navigator.serviceWorker.addEventListener('message', event => {
        if (event.data?.type !== 'coiny:notification-probe') return;
        window.__probeSeen = true;
        if (match) event.ports[0].postMessage({ accepted: true });
        else window.__replyToProbe = () => event.ports[0].postMessage({ accepted: false });
      });
    }, match);
  }
  const probeWorker = context.serviceWorkers().find(w => w.url() === start + 'sw.js');
  const pendingClick = probeWorker.evaluate(async () => {
    let pending, destination;
    Object.defineProperty(self.clients, 'openWindow', { configurable: true, value: async url => { destination = url; return null; } });
    try {
      const event = new Event('notificationclick');
      Object.assign(event, {
        notification: { data: { ownerId: 'race-owner', chatId: 'race-chat' }, close() {} },
        waitUntil(work) { pending = work; }
      });
      self.dispatchEvent(event);
      await pending;
      return destination;
    } finally { delete self.clients.openWindow; }
  });
  // Attach the rejection observer immediately if a click is lost on an expired client.
  const clickResult = pendingClick.then(destination => ({ destination }), error => ({ error: String(error) }));
  await Promise.all([closingTab.waitForFunction(() => window.__probeSeen), delayedTab.waitForFunction(() => !!window.__replyToProbe)]);
  await closingTab.close();
  await delayedTab.evaluate(() => window.__replyToProbe());
  const recoveredClick = await clickResult;
  assert.equal(recoveredClick.destination, start + '#/notification/race-owner/race-chat', recoveredClick.error);
  await delayedTab.close();
  console.log('PASS closing the recipient tab during probes preserves the notification destination');

  // Two notification clicks can overlap while different windows answer their
  // account probes. Deliver the newest click even if the first probe finishes last.
  const orderTab = await tab();
  await orderTab.goto(start + 'probe-fixture');
  await orderTab.evaluate(() => {
    window.__openedChats = [];
    navigator.serviceWorker.addEventListener('message', event => {
      const { type, target } = event.data || {};
      if (type === 'fixture:read-opened') return event.ports[0].postMessage(window.__openedChats);
      if (!target || target.ownerId !== 'order-owner') return;
      if (type === 'coiny:notification-probe') {
        if (target.chatId === 'first') {
          window.__heldReply = () => event.ports[0].postMessage({ accepted: true });
          navigator.serviceWorker.controller.postMessage({ type: 'fixture:second-click' });
        } else event.ports[0].postMessage({ accepted: true });
      } else if (type === 'coiny:open-chat') {
        window.__openedChats.push(target.chatId);
        if (target.chatId === 'second') window.__heldReply();
      }
    });
  });
  const orderRun = probeWorker.evaluate(async () => {
    // OS click and user-activation-gated focus are modeled. The installed
    // worker's enumeration, probes, responses, and deliveries use real clients.
    function click(chatId) {
      let work;
      const event = new Event('notificationclick');
      Object.assign(event, {
        notification: { data: { ownerId: 'order-owner', chatId }, close() {} },
        waitUntil(promise) { work = promise; }
      });
      self.dispatchEvent(event);
      return work;
    }
    const focus = WindowClient.prototype.focus;
    const cold = [];
    WindowClient.prototype.focus = async function () { return this; };
    Object.defineProperty(self.clients, 'openWindow', { configurable: true, value: async url => { cold.push(url); return null; } });
    try {
      let second;
      const started = new Promise(resolve => {
        self.addEventListener('message', function next(event) {
          if (event.data?.type !== 'fixture:second-click') return;
          self.removeEventListener('message', next);
          second = click('second');
          resolve();
        });
      });
      const first = click('first');
      await started;
      await Promise.all([first, second]);
      // Fence the real page message queue behind both completed operations.
      const client = (await self.clients.matchAll()).find(c => c.url.endsWith('/probe-fixture'));
      const channel = new MessageChannel();
      const observed = new Promise(resolve => { channel.port1.onmessage = e => { channel.port1.close(); resolve(e.data); }; });
      client.postMessage({ type: 'fixture:read-opened' }, [channel.port2]);
      return { opened: await observed, cold };
    } finally { WindowClient.prototype.focus = focus; delete self.clients.openWindow; }
  });
  let orderTimer;
  try {
    const clickOrder = await Promise.race([orderRun, new Promise((_, reject) => {
      orderTimer = setTimeout(() => reject(new Error('notification click order fixture did not settle')), 10000);
    })]);
    assert.deepEqual(clickOrder, { opened: ['second'], cold: [] });
  } finally { clearTimeout(orderTimer); }
  await orderTab.close();
  console.log('PASS a slower first notification click cannot reopen the previous conversation');

  // A reachable gateway can return an HTTP error rather than drop the connection.
  const outage = await tab();
  holdNextStart = true;
  try {
    assert.equal((await outage.goto(start, { timeout: 12000 })).status(), 200);
    await outage.locator('#loginIdentifier').waitFor();
    assert.equal(await outage.title(), 'Coiny A');
    assert.equal(holdNextStart, false);
  } finally { releaseStart?.(); }
  console.log('PASS stalled public start falls back before upstream sends headers');

  for (const mode of ['stalled', 'truncated']) {
    nextBody = mode; releaseBody = null;
    try {
      const response = await outage.goto(start, { timeout: 10000 });
      assert.equal(response.status(), 200);
      await outage.locator('#loginIdentifier').waitFor({ timeout: 3000 });
      assert.equal(await outage.title(), 'Coiny A');
      assert.equal(nextBody, null);
    } finally { releaseBody?.(); }
  }
  console.log('PASS stalled or truncated public HTML after headers renders the installed login');
  nextBody = 'slow-valid';
  const completeLive = await outage.goto(start + 'index.html');
  assert.equal(completeLive.headers()['x-fixture-live-document'], 'yes');
  assert.equal(await outage.locator('#live-finish').innerText(), 'Complete live document');
  // Do not wait for an open stream or replace a live denial after its headers arrive.
  for (const [mode, status] of [['large', 200], ['declared-large', 200], ['plain', 200], ['denied', 403]]) {
    nextBody = mode; releaseBody = null;
    try {
      const response = await outage.goto(start, { waitUntil: 'commit', timeout: 10000 });
      assert.equal(response.status(), status);
      assert.equal(response.headers()['x-fixture-live-document'], 'yes', mode);
      assert.equal(nextBody, null);
    } finally { releaseBody?.(); }
  }
  console.log('PASS large streaming HTML, non-HTML and refused launches preserve live response');

  // A gateway can complete a successful HTML request without transferring any app.
  for (const path of ['', 'index.html']) {
    emptyReply = { type: 'text/html; charset=utf-8', status: 200 };
    const response = await outage.goto(start + path);
    assert.ok(response.fromServiceWorker());
    assert.equal(response.headers()['x-empty-live'], undefined, 'zero-byte public HTML must use the installed shell');
    await outage.locator('#loginIdentifier').waitFor({ timeout: 3000 });
    assert.equal(await outage.title(), 'Coiny A');
  }
  for (const [path, type, status] of [['', 'text/plain', 200], ['', 'text/html', 403], ['?code=synthetic', 'text/html', 200], ['empty-page', 'text/html', 200]]) {
    emptyReply = { type, status };
    const live = await outage.goto(start + path);
    assert.equal(live.status(), status);
    assert.equal(live.headers()['x-empty-live'], 'yes', 'non-HTML, denial, callback and subroute must stay live');
  }
  console.log('PASS empty public HTML serves installed app without masking callback, subroute, denial or non-HTML');

  for (const [path, status] of [['', 502], ['index.html', 503], ['', 504], ['index.html', 500]]) {
    unavailable = status;
    const response = await outage.goto(start+path);
    assert.equal(response.status(), 200, 'installed Coiny must reopen when upstream returns '+status);
    await outage.locator('#loginIdentifier').waitFor();
    assert.equal(await outage.title(), 'Coiny A');
  }
  // Neither access refusals nor missing pages may turn into a successful app navigation.
  for (const status of [401, 403, 404]) {
    unavailable = status;
    assert.equal((await outage.goto(start)).status(), status);
  }
  unavailable = 503;
  for (const path of ['?code=synthetic', 'private-message']) {
    assert.equal((await outage.goto(start+path)).status(), 503);
  }
  unavailable = 0;
  assert.equal((await outage.goto(start)).headers()['x-fixture-live-document'], 'yes', 'prefer recovered live document');
  await outage.close();
  console.log('PASS cold launch during 500/502/503/504 serves installed login; refuses to mask other responses and URLs');
  disconnected = true;
  await main.close();
  const reopened = await tab();
  assert.ok((await reopened.goto(start)).fromServiceWorker());
  await reopened.locator('#loginIdentifier').waitFor();
  assert.equal(await reopened.title(), 'Coiny A');
  const forbidden = await reopened.evaluate(() => Promise.all(['./private-message','./media/photo','./?code=synthetic'].map(path => fetch(path).then(()=>false,()=>true))));
  assert.deepEqual(forbidden, [true,true,true]);
  const callback = await tab();
  await assert.rejects(() => callback.goto(start+'?code=synthetic',{timeout:5000}));
  await callback.close();
  console.log('PASS cold new tab without network or HTTP cache renders interactive login; no API/media/callback fallback');
  disconnected = false;
  release = 'B';
  // A malformed partial B release must not replace the usable A worker.
  corrupt = true;
  const attempt = async () => reopened.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const workerResult = new Promise((resolve,reject) => {
      const timer = setTimeout(()=>reject(new Error('worker update timed out')),15000);
      reg.addEventListener('updatefound',()=> {
        const worker=reg.installing;
        worker.addEventListener('statechange',()=> {
          if (worker.state === 'installed' || worker.state === 'redundant') { clearTimeout(timer); resolve(worker.state); }
        });
      },{once:true});
    });
    await reg.update();
    return workerResult;
  });
  assert.equal(await attempt(),'redundant');
  disconnected = true;
  assert.ok((await reopened.reload()).fromServiceWorker());
  assert.equal(await reopened.title(),'Coiny A');
  console.log('PASS corrupt incoming release rejected; previous installed shell still boots');
  disconnected = false; corrupt = false;
  assert.equal(await attempt(),'installed');
  assert.equal(await reopened.evaluate(async () => !!(await navigator.serviceWorker.getRegistration()).waiting),true);
  const outside = await tab();
  await outside.goto(origin+'/health');
  await reopened.close();
  await outside.waitForFunction(async key=>(await caches.keys()).length===1 && !(await caches.keys()).includes(key), keysA[0]);
  disconnected = true;
  const latest = await tab();
  assert.ok((await latest.goto(start)).fromServiceWorker());
  await latest.locator('#loginIdentifier').waitFor();
  assert.equal(await latest.title(),'Coiny B');
  console.log('PASS update waits for old tabs, activates B, reclaims A, and new offline tab boots B');
  await latest.locator('.auth-demo-quick-btn').click();
  await latest.locator('.sidebar').waitFor();
  // Local demo data is synthetic; it uses the app's original account storage, not the SW cache.
  assert.deepEqual(await latest.evaluate(async () => (await (await caches.open((await caches.keys())[0])).keys()).map(r=>new URL(r.url).pathname).filter(path => !path.includes('/assets/') && !path.includes('/coiny-shell-'))), []);
  console.log('PASS offline UI opens the local demo messenger with no private records in shell cache');

  // Capture the real installed worker's cold-click destination. The OS click and opening a
  // window require trusted user activation, so only those two edges are simulated here.
  const ownerId = await latest.evaluate(() => JSON.parse(localStorage.getItem('tg-user-mock')).id);
  await latest.locator('[data-chat-id="mock-coiny-community"]').waitFor();
  const installed = context.serviceWorkers().find(w => w.url() === start + 'sw.js');
  const coldUrl = await installed.evaluate(async ({ ownerId }) => {
    const clients = self.clients;
    let pending, destination;
    try {
      Object.defineProperty(clients, 'matchAll', { configurable: true, value: async () => [] });
      Object.defineProperty(clients, 'openWindow', { configurable: true, value: async url => { destination = url; return null; } });
      const event = new Event('notificationclick');
      Object.assign(event, {
        notification: { data: { ownerId, chatId: 'mock-coiny-community' }, close() {} },
        waitUntil(work) { pending = work; }
      });
      self.dispatchEvent(event);
      await pending;
    } finally { delete clients.matchAll; delete clients.openWindow; }
    return destination;
  }, { ownerId });
  const notificationTab = await tab();
  assert.ok((await notificationTab.goto(coldUrl)).fromServiceWorker());
  await notificationTab.locator('[data-chat-id="mock-coiny-community"][aria-current="page"]').waitFor();
  assert.match(await notificationTab.locator('.chat-header-title').innerText(), /Coiny Community/);
  assert.equal(notificationTab.url(), start);
  await notificationTab.evaluate(() => { window.__keptChatWindow = true; });
  const switchChat = new URL(coldUrl);
  switchChat.hash = '/notification/' + ownerId + '/mock-saved-messages';
  await notificationTab.goto(switchChat.href);
  await notificationTab.locator('[data-chat-id="mock-saved-messages"][aria-current="page"]').waitFor();
  assert.ok(await notificationTab.evaluate(() => window.__keptChatWindow));
  assert.equal(notificationTab.url(), start);
  await notificationTab.close();
  console.log('PASS offline cold notification opens its local recipient chat without caching query routes');

  // If the device evicted the fallback, keep the real error response, not a synthetic success.
  await latest.evaluate(async () => {
    const cache = await caches.open((await caches.keys())[0]);
    const document = (await cache.keys()).find(r => new URL(r.url).pathname.includes('/coiny-shell-'));
    if (!document || !await cache.delete(document)) throw Error('fixture snapshot was not removed');
  });
  disconnected = false; unavailable = 0;
  emptyReply = { type: 'text/html', status: 200 };
  const emptyLive = await latest.goto(start);
  assert.equal(emptyLive.status(), 200);
  assert.equal(emptyLive.headers()['x-empty-live'], 'yes', 'without a snapshot preserve the empty network response');
  holdNextStart = true; releaseStart = null;
  let loaded = false;
  const delayed = latest.goto(start).then(response => { loaded = true; return response; });
  try {
    await new Promise(resolve => setTimeout(resolve, 5000));
    assert.equal(holdNextStart, false);
    assert.equal(loaded, false, 'evicted fallback must keep the original request pending');
  } finally { releaseStart?.(); }
  assert.equal((await delayed).headers()['x-fixture-live-document'], 'yes');
  nextBody = 'stalled'; releaseBody = null;
  try {
    const partial = await latest.goto(start, { waitUntil: 'commit', timeout: 10000 });
    assert.equal(partial.headers()['x-fixture-live-document'], 'yes', 'eviction must keep the original live stream');
    assert.equal(nextBody, null);
  } finally { releaseBody?.(); }
  unavailable = 503;
  assert.equal((await latest.goto(start)).status(), 503);
  console.log('PASS evicted shell preserves original service-unavailable response');

} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(directory,{force:true,recursive:true});
}
