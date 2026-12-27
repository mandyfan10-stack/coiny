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
const shell = {"document":"coiny-shell-7251b876354fdf67a05321d71c89a72435c8b74db73c4fa31d8e802b711a346d.html","files":[["assets/CallOverlay-C3F5Yo7x.css","sha256-TfaL67ZhSKyVJecW5s/AQt8SqlR7vzIvohgWC9P5Gq4="],["assets/CallOverlay-CJdIZeMs.js","sha256-6Nzo8uNxqFeNI1JvGhdMxXcVNquUTfa0NwyJ+xpJR1c="],["assets/SettingsModal-BoOZicKR.css","sha256-B2mE1K2JYVmv2lwpTpg2DqK7ZkMYuY040k9LaBRT8uQ="],["assets/SettingsModal-C5NJbd75.js","sha256-ttuvguXkS7Nxao3w0kE9peLipZhtN3uS3jA/a8SUDbs="],["assets/StickersTab-akE1iina.js","sha256-oSbbVBpAqP5SINLYrMY72WrgNBh8z97yhkWfqE3qpeU="],["assets/dataLayer-DP6C-Fpy.js","sha256-JccrC1BvaeZF1/Ayo4xTJd6ucKnDO9JX33lP3/fYxMU="],["assets/e2eeHelper-xG_NQqZI.js","sha256-6XY2Sd3nz2OUZbUEFjjXywse3if2B6EG3oAxm3sbRJk="],["assets/icons-DAayqRkc.js","sha256-+bDOKj4l6FtPMCBSRkGikqXgRRFVV+jj4uW5AIlHrG8="],["assets/index-D9ZKNcaV.js","sha256-M2KW+ZTLyfNCP/Ek3ZSryIpy3PHSBkRA/UmnPSsRrL8="],["assets/index-DjJw2owc.css","sha256-kMMRQQPuVcURyd9XGsYgkuwJ3GxBWyTijdMRtgBrDXA="],["assets/indexedDbHelper-BkB5djQh.js","sha256-LC09kHgeNU4pRp/kAPfTNYcaWi+ytonnqjfPaeBLhP8="],["assets/logo-Chh2x2Y5.png","sha256-NfvQ0dCjm521LlmZaY0PZX8Gk7WDwaxUghuVCEh9csk="],["assets/messageCursor-jO5QwziA.js","sha256-+Fm8kvkwDN8970KbTNI5zfdCT/HH67hfRGcCXGPM5c0="],["assets/mls.worker-BTyBA9TX.js","sha256-AUdK0KGNniUELhyb58+E52YgUYXqAuzmd6fZA6iLuLI="],["assets/noiseGate.worklet-DKdTCV05.js","sha256-8vRS/vyHtO/pqjw3fOFYdgzlgDoKrL9/SdCEuEm6FuQ="],["assets/react-vendor-DVj2kwTI.js","sha256-MQXkH+0kJW9/VRX9U9SwMaDAbjEqsxcjvV9sZBDRxLI="],["assets/rolldown-runtime-XKyaHtl9.js","sha256-VI0dvzIefSroBPzBWLWIcGp8UvjKF13hSQxsy02+Vbc="],["assets/supabase-C0Vc4opH.js","sha256-wrnd8LZNlMIUr8v1XVIf5EHcAh9ALgEKL6Pj5zatxd8="],["assets/supabaseClient-DvQ1Yo6G.js","sha256-gACpJK7ok1wdcjkuWRs/nLRGymyhR+LmEacCmdvDQT4="],["assets/urlSecurity-CfKs62TQ.js","sha256-vPljZ18trmgCJFxO5ssHUVpjvnNlsgVZKCwzb0j6cqI="],["assets/vendor-DoF7EZ5w.js","sha256-Ge8wPsa4ZmZ2v+dMHQ8AT/dxfOYHZ3iwrJqrlUD//6Y="],["coiny-shell-7251b876354fdf67a05321d71c89a72435c8b74db73c4fa31d8e802b711a346d.html","sha256-clG4djVP32egUyHXHImnJDXIt023PE+jHY6AK3EaNG0="]],"revision":"f2e603c0ca4189ef4ce5be86153ef0b270a42374a2499f3bcc9ed58c2aee3ea8"};
if (shell) {
  const scope = self.registration.scope;
  const prefix = 'coiny-shell:' + encodeURIComponent(scope) + ':';
  const cacheName = prefix + shell.revision;
  const urlOf = path => new URL(path, scope).href;
  const snapshot = urlOf(shell.document);
  const assets = new Set(shell.files.map(([path]) => urlOf(path)));
  assets.delete(snapshot);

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
      if (req.url !== scope && req.url !== urlOf('index.html')) return;
      event.respondWith((async () => {
        // A gateway can keep the connection open without ever returning headers.
        // Race only the public launch document, not navigation to other URLs.
        const abort = new AbortController();
        const cancel = () => abort.abort();
        req.signal.addEventListener('abort', cancel, { once: true });
        if (req.signal.aborted) cancel();
        let timer, response;
        const readInstalled = () => caches.match(snapshot, { cacheName }).catch(() => undefined);
        const live = fetch(req, { signal: abort.signal });
        try {
          const deadline = new Promise(resolve => {
            timer = setTimeout(async () => {
              const cached = await readInstalled();
              // When evicted, keep waiting for the original request (no second fetch).
              resolve(cached ? { cached } : live);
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
          return await caches.match(snapshot, { cacheName }).catch(() => undefined) || response;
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

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = notificationTarget(event.notification.data);
    const scope = new URL(self.registration.scope);
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const candidates = windows.filter(candidate => {
      const url = new URL(candidate.url);
      return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
    });
    const matches = target ? await Promise.all(candidates.map(candidate => belongsToRecipient(candidate, target))) : [];
    const client = target ? candidates[matches.findIndex(Boolean)] : candidates[0];
    if (client) {
      // Do not reload an active call or discard a composed message.
      if (target) client.postMessage({ type: 'coiny:open-chat', target });
      await client.focus();
      return;
    }
    if (target) {
      scope.searchParams.set('notificationChat', target.chatId);
      scope.searchParams.set('notificationOwner', target.ownerId);
    }
    await self.clients.openWindow(scope.href);
  })());
});
