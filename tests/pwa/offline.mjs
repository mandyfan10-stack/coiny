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
let release = 'A', disconnected = false, corrupt = false, unavailable = 0;
const server = createServer(async (req, res) => {
  if (disconnected) return req.socket.destroy();
  const url = new URL(req.url, 'http://127.0.0.1');
  const rel = url.pathname.substring('/Coiny/'.length) || 'index.html';
  if (holdNextStart && (url.pathname === '/Coiny/' || url.pathname === '/Coiny/index.html') && !url.search) {
    holdNextStart = false;
    await new Promise(resolve => { releaseStart = resolve; res.once('close', resolve); });
    if (res.destroyed) return;
  }
  const reply = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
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
  disconnected = false; unavailable = 0; holdNextStart = true; releaseStart = null;
  let loaded = false;
  const delayed = latest.goto(start).then(response => { loaded = true; return response; });
  try {
    await new Promise(resolve => setTimeout(resolve, 5000));
    assert.equal(holdNextStart, false);
    assert.equal(loaded, false, 'evicted fallback must keep the original request pending');
  } finally { releaseStart?.(); }
  assert.equal((await delayed).headers()['x-fixture-live-document'], 'yes');
  unavailable = 503;
  assert.equal((await latest.goto(start)).status(), 503);
  console.log('PASS evicted shell preserves original service-unavailable response');

} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(directory,{force:true,recursive:true});
}
