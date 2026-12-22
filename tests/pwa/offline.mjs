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
let release = 'A', disconnected = false, corrupt = false;
const server = createServer(async (req, res) => {
  if (disconnected) return req.socket.destroy();
  const url = new URL(req.url, 'http://127.0.0.1');
  const rel = url.pathname.substring('/Coiny/'.length) || 'index.html';
  const reply = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
  if (url.pathname === '/health' || url.search || url.pathname === '/Coiny/private-message' || url.pathname === '/Coiny/media/photo') return reply(200, 'text/plain', 'synthetic-only');
  if (!url.pathname.startsWith('/Coiny/') || rel.split('/').includes('..')) return reply(404, 'text/plain', '');
  try {
    let data = await readFile(join(directory,release,rel));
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

} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(directory,{force:true,recursive:true});
}
