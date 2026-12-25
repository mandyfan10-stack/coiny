import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifyPublishedPage } from '../scripts/verify-pages-live.mjs';

const exec = promisify(execFile);
const expected = Buffer.from('<html>Coiny</html>\n<!-- deploy-timestamp: new -->\n');
async function fixture(t, respond) {
  const server = createServer(respond);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}/coiny/`;
}

test('actual tag verification CLI accepts exact public HTML from the project subpath', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'coiny-served-pages-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'dist-pages'));
  await writeFile(join(dir, 'dist-pages/index.html'), expected);
  const site = await fixture(t, (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    assert.equal(url.pathname, '/coiny/');
    assert.ok(url.searchParams.has('coiny-deploy-check'));
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    res.end(expected);
  });
  const script = fileURLToPath(new URL('../scripts/verify-pages-live.mjs', import.meta.url));
  const result = await exec(process.execPath, [script, site.replace(/\/$/, '')], { cwd: dir, timeout: 10_000 });
  assert.match(result.stdout, /Verified/);
});

test('publication waits through 503, 404 and stale 200, but persistent stale bytes fail closed', async t => {
  let count = 0;
  let publish = true;
  const site = await fixture(t, (_req, res) => {
    count++;
    res.statusCode = count === 1 ? 503 : count === 2 ? 404 : 200;
    res.end(publish && count >= 4 ? expected : 'previous release');
  });
  await verifyPublishedPage(site, expected, { timeoutMs: 3_000, intervalMs: 10 });
  assert.equal(count, 4);
  publish = false;
  await assert.rejects(verifyPublishedPage(site, expected, { timeoutMs: 150, intervalMs: 10 }), /did not serve this staged release/);
});
