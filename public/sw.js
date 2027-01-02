// Notifications carry only identifiers. Chat access is checked again by the app.
const identifier = /^[a-zA-Z0-9_-]{1,128}$/;

function notificationTarget(value) {
  if (!value || typeof value !== 'object'
    || typeof value.chatId !== 'string' || !identifier.test(value.chatId)
    || typeof value.ownerId !== 'string' || !identifier.test(value.ownerId)) return null;
  return { chatId: value.chatId, ownerId: value.ownerId };
}

function belongsToRecipient(client, target) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = accepted => { clearTimeout(timer); channel.port1.close(); resolve(accepted); };
    const timer = setTimeout(() => finish(false), 750);
    channel.port1.onmessage = event => finish(event.data?.accepted === true);
    try { client.postMessage({ type: 'coiny:notification-probe', target }, [channel.port2]); }
    catch { finish(false); }
  });
}

// Replaced only in production output. Dev and an unbuilt checkout stay push-only.
const shell = /* COINY_OFFLINE_SHELL */ null;
if (shell) {
  const scope = self.registration.scope;
  const prefix = 'coiny-shell:' + encodeURIComponent(scope) + ':';
  const cacheName = prefix + shell.revision;
  const urlOf = path => new URL(path, scope).href;
  const snapshot = urlOf(shell.document);
  const readInstalled = () => caches.match(snapshot, { cacheName }).catch(() => undefined);
  const assets = new Set(shell.files.map(([path]) => urlOf(path)));
  assets.delete(snapshot);

  // A fetch resolves at the headers. For Coiny's small public entry document, verify
  // its body finishes under the same deadline before exposing it as the navigation.
  // Read only a bounded prefix on a clone; preserve the browser's original response,
  // headers and URL. Large streaming documents, non-HTML and redirects pass through.
  const checkLaunchBody = async response => {
    // The installed entry is ~3.2 KiB. Stop after the first page-sized prefix:
    // some mobile engines buffer later network chunks while a response is teed.
    const maxBytes = 4 * 1024;
    if (response.status !== 200 || response.redirected
      || !/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') || '')
      || Number(response.headers.get('content-length')) > maxBytes) return response;
    // A zero-byte 200 HTML response cannot boot Coiny. Keep nonempty (even tiny)
    // live HTML intact, and preserve the original response if the shell was evicted.
    if (!response.body) return await readInstalled() || response;
    const reader = response.clone().body.getReader();
    try {
      let bytes = 0;
      while (bytes < maxBytes) {
        const { done, value } = await reader.read();
        if (done) return bytes ? response : (await readInstalled() || response);
        bytes += value.byteLength;
      }
      // Never await tee cancellation: the other branch belongs to the navigation.
      void reader.cancel().catch(() => {});
      return response;
    } finally { reader.releaseLock(); }
  };

  self.addEventListener('install', event => {
    // All-or-nothing. The public, content-addressed shell is never an authenticated
    // fetch of the current user's page. Reject redirects or mismatched deployments.
    const requests = shell.files.map(([path, integrity]) => new Request(urlOf(path), {
      integrity, credentials: 'omit', cache: 'reload', mode: 'same-origin', redirect: 'error'
    }));
    event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(requests)));
    // No skipWaiting: an older running tab must not lose its matching shell.
  });
  self.addEventListener('activate', event => {
    event.waitUntil((async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
      }
      await self.clients.claim();
    })());
  });

  self.addEventListener('fetch', event => {
    const req = event.request;
    if (req.method !== 'GET' || req.headers.has('authorization') || req.headers.has('range')) return;
    if (req.mode === 'navigate') {
      // Only the plain start page. Query-bearing callbacks and subroutes stay on the network.
      // Chromium can retain a fragment on the ServiceWorker request. Only the worker's
      // exact recipient route is another spelling of the public, query-free launch URL.
      const launch = new URL(req.url);
      if (/^#\/notification\/[a-zA-Z0-9_-]{1,128}\/[a-zA-Z0-9_-]{1,128}$/.test(launch.hash)) launch.hash = '';
      if (launch.href !== scope && launch.href !== urlOf('index.html')) return;
      event.respondWith((async () => {
        // A gateway can keep the connection open without ever returning headers.
        // Race only the public launch document, not navigation to other URLs.
        const abort = new AbortController();
        const cancel = () => abort.abort();
        req.signal.addEventListener('abort', cancel, { once: true });
        if (req.signal.aborted) cancel();
        let timer, response;
        const network = fetch(req, { signal: abort.signal });
        const live = network.then(checkLaunchBody);
        try {
          const deadline = new Promise(resolve => {
            timer = setTimeout(async () => {
              const cached = await readInstalled();
              // When evicted, release the original request/stream even if body
              // inspection hasn't finished. Never issue a second navigation fetch.
              resolve(cached ? { cached } : network);
            }, 4000);
          });
          const first = await Promise.race([live, deadline]);
          if (first.cached) {
            cancel();
            return first.cached;
          }
          response = first;
        } catch (err) {
          if (req.signal.aborted) throw err;
          const cached = await readInstalled();
          if (cached) return cached;
          throw err;
        } finally {
          clearTimeout(timer);
          req.signal.removeEventListener('abort', cancel);
        }
        // A temporary hosting outage can still return a valid HTTP response.
        // Never replace a redirect, access denial, removed page or successful release.
        if (!response.redirected && [500, 502, 503, 504].includes(response.status)) {
          return await readInstalled() || response;
        }
        return response;
      })());
    } else if (assets.has(req.url)) {
      // No runtime writes; only immutable files installed by this exact worker.
      event.respondWith(caches.match(req.url, { cacheName }).catch(() => undefined).then(response => response || fetch(req)));
    }
  });
} else {
  self.addEventListener('install', () => { self.skipWaiting(); });
  self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()); });
}

self.addEventListener('push', event => {
  if (!event.data) return;
  event.waitUntil((async () => {
    let payload;
    try { payload = event.data.json(); } catch { payload = {}; }
    const target = notificationTarget(payload?.data);
    const base = new URL(self.registration.scope);
    await self.registration.showNotification('Coiny', {
      // Never put message plaintext or ciphertext into background notifications.
      body: 'Новое сообщение',
      icon: new URL('favicon.svg', base).href,
      badge: new URL('favicon.svg', base).href,
      tag: target ? `coiny:${target.ownerId}:${target.chatId}` : 'coiny-message',
      data: target
    });
  })());
});

// Old probes can resolve after a newer notification click. Only coalesce
// unresolved navigation for the same recipient, not another signed-in user.
const notificationClicks = new Map();
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = notificationTarget(event.notification.data);
  const token = {};
  if (target) notificationClicks.set(target.ownerId, token);
  const isCurrent = () => !target || notificationClicks.get(target.ownerId) === token;
  event.waitUntil((async () => {
    const scope = new URL(self.registration.scope);
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const candidates = windows.filter(candidate => {
      const url = new URL(candidate.url);
      return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
    });
    const matches = target ? await Promise.all(candidates.map(candidate => belongsToRecipient(candidate, target))) : [];
    const recipients = target ? candidates.filter((_, i) => matches[i]) : candidates;
    for (const client of recipients) {
      if (!isCurrent()) return;
      try {
        // Do not reload an active call or discard a composed message.
        if (target) client.postMessage({ type: 'coiny:open-chat', target });
        await client.focus();
        return;
      } catch (error) {
        // Another window's probe or the focus itself may outlive this tab.
        // Fall through only for a departed client; a live tab can reject
        // focus for other reasons and must not also open a duplicate window.
        if (await self.clients.get(client.id)) throw error;
      }
    }
    if (!isCurrent()) return;
    if (target) {
      // Fragment routing keeps the HTTP request on the exact offline start page.
      // Both components are restricted to URL-safe identifiers by notificationTarget.
      scope.hash = '/notification/' + target.ownerId + '/' + target.chatId;
    }
    await self.clients.openWindow(scope.href);
  })().finally(() => {
    if (target && isCurrent()) notificationClicks.delete(target.ownerId);
  }));
});
