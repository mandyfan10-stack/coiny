import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// A successful gh-pages push only updates a branch. The separate Pages build
// can still be queued or fail. Compare the user's entry page, not just HTTP 200.
export async function verifyPublishedPage(site, expected, { timeoutMs = 1_200_000, intervalMs = 10_000 } = {}) {
  const url = new URL(site);
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !local) || url.username || url.password) throw new Error('Expected a public HTTPS Pages URL');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  if (!expected.length) throw new Error('Empty staged Pages entry');
  const deadline = Date.now() + timeoutMs;
  let last = 'not fetched';
  do {
    url.searchParams.set('coiny-deploy-check', `${Date.now()}`);
    try {
      const res = await fetch(url, { credentials: 'omit', cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(Math.max(1, Math.min(10_000, deadline - Date.now()))) });
      if (res.status === 200) {
        if (Buffer.from(await res.arrayBuffer()).equals(expected)) return;
        last = 'served a different entry page';
      } else {
        await res.body?.cancel();
        last = `HTTP ${res.status}`;
      }
    } catch { last = 'request failed'; }
    const remaining = deadline - Date.now();
    if (remaining > 0) await sleep(Math.min(intervalMs, remaining));
  } while (Date.now() < deadline);
  throw new Error(`Public Pages did not serve this staged release in time (${last}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await verifyPublishedPage(process.argv[2], await readFile('dist-pages/index.html'));
  console.log('Verified the staged release is served at the public Pages entry point.');
}
