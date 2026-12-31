import { test, expect } from '@playwright/test';

const message = (id, text = id) => ({ id, text, senderId: 'peer', timestamp: '2026-10-18T10:00:00Z' });
const chat = (id, messages = []) => ({ id, name: id, type: 'group', members: [], messages });
const state = page => page.evaluate(() => ({
  user: window.__accountIsolation.auth.currentUser?.id,
  chats: window.__accountIsolation.chat.chats,
  active: window.__accountIsolation.chat.activeChatId,
  pagination: window.__accountIsolation.chat.messagePagination
}));
const requests = page => page.evaluate(() => window.__accountIsolation.requests.map(({ kind, owner, chatId, limit, done }) => ({ kind, owner, chatId, limit, done })));
async function login(page, id) {
  // Rendering the signed-out placeholder (including after a reload) can precede
  // AuthProvider installing its mock session subscription.
  await page.waitForFunction(() => typeof window.__accountIsolation?.authEvent === 'function');
  await page.evaluate(id => window.__accountIsolation.login(id, 'fixture-password'), id);
  await expect(page.getByTestId('owner')).toHaveText(id);
  await expect.poll(() => requests(page).then(rows => rows.some(row => row.kind === 'chats' && row.owner === id && !row.done))).toBe(true);
}
async function complete(page, index, rows) {
  await page.evaluate(({ index, rows }) => window.__accountIsolation.complete(index, rows), { index, rows });
}
test.beforeEach(async ({ page }) => {
  await page.routeWebSocket(/.*/, () => {});
  await page.goto('/tests/ui/account-isolation-fixture.html');
  await expect(page.getByTestId('owner')).toHaveText('signed-out');
});

test('logout hides chats immediately, and returning to the same account rejects old setters', async ({ page }) => {
  await login(page, 'old-owner');
  await complete(page, 0, [chat('private', [message('secret', 'Private old account text')])]);
  await expect.poll(() => state(page).then(value => value.chats.map(row => row.id))).toEqual(['private']);
  await page.evaluate(() => {
    window.__staleSetChats = window.__accountIsolation.chat.setChats;
    window.__accountIsolation.chat.setActiveChatId('private');
  });
  await page.evaluate(() => window.__accountIsolation.logout());
  await expect(page.getByTestId('owner')).toHaveText('signed-out');
  expect((await state(page)).chats).toEqual([]);
  await login(page, 'old-owner');
  await page.evaluate(() => window.__staleSetChats([{ id: 'stale-private', messages: [] }]));
  const current = await state(page);
  expect(current.chats).toEqual([]);
  expect(current.active).toBeNull();
});

test('a previous login cannot publish its delayed chat-list response in the next account', async ({ page }) => {
  await login(page, 'old-owner');
  await page.evaluate(() => window.__accountIsolation.logout());
  await login(page, 'new-owner');
  await complete(page, 0, [chat('old-private', [message('secret', 'Private old account text')])]);
  await complete(page, 1, [chat('new-private', [message('new-message')])]);
  await expect.poll(() => state(page).then(value => value.chats.map(row => row.id))).toEqual(['new-private']);
  expect((await state(page)).chats.flatMap(row => row.messages).some(row => row.id === 'secret')).toBe(false);
});

test('a delayed history page cannot enter a shared chat after account replacement', async ({ page }) => {
  await login(page, 'old-owner');
  await complete(page, 0, [chat('shared', [message('old-preview')])]);
  await expect.poll(() => state(page).then(value => value.chats.length)).toBe(1);
  await page.evaluate(() => { window.__oldPage = window.__accountIsolation.chat.loadOlderMessages('shared'); });
  await expect.poll(() => requests(page).then(rows => rows.some(row => row.kind === 'messages' && row.limit === 30))).toBe(true);
  const pageIndex = (await requests(page)).findIndex(row => row.kind === 'messages' && row.limit === 30);
  await page.evaluate(() => window.__accountIsolation.logout());
  await login(page, 'new-owner');
  const newIndex = (await requests(page)).findIndex(row => row.kind === 'chats' && row.owner === 'new-owner');
  await complete(page, newIndex, [chat('shared', [message('new-preview')])]);
  await expect.poll(() => state(page).then(value => value.chats[0]?.messages.map(row => row.id))).toEqual(['new-preview']);
  await complete(page, pageIndex, [message('old-secret', 'Private old history page')]);
  expect(await page.evaluate(() => window.__oldPage)).toBe(0);
  const current = await state(page);
  expect(current.chats[0].messages.map(row => row.id)).toEqual(['new-preview']);
  expect(current.pagination).toEqual({});
});

test('late background prewarming cannot add the previous account history', async ({ page }) => {
  await login(page, 'old-owner');
  await complete(page, 0, [chat('shared', [message('old-preview')])]);
  await expect.poll(() => requests(page).then(rows => rows.some(row => row.kind === 'messages' && row.limit === 50))).toBe(true);
  const prewarmIndex = (await requests(page)).findIndex(row => row.kind === 'messages' && row.limit === 50);
  await page.evaluate(() => window.__accountIsolation.logout());
  await login(page, 'new-owner');
  const newIndex = (await requests(page)).findIndex(row => row.kind === 'chats' && row.owner === 'new-owner');
  await complete(page, newIndex, [chat('shared')]);
  await expect.poll(() => state(page).then(value => value.chats[0]?.id)).toBe('shared');
  await complete(page, prewarmIndex, [message('old-secret', 'Private old prewarm text')]);
  // Resolve a newer request as a barrier through the same real loader, so a
  // stale background continuation has time to run without an arbitrary delay.
  await expect.poll(() => requests(page).then(rows => rows.some(row => row.kind === 'messages' && row.owner === 'new-owner' && row.limit === 50))).toBe(true);
  const newPrewarm = (await requests(page)).findIndex(row => row.kind === 'messages' && row.owner === 'new-owner' && row.limit === 50);
  await complete(page, newPrewarm, [message('new-history')]);
  await expect.poll(() => state(page).then(value => value.chats[0]?.messages.map(row => row.id))).toEqual(['new-history']);
});

test('cleanup waits through a native blocked event and rejects cache reopen attempts until deletion completes', async ({ page }) => {
  await page.evaluate(async () => {
    const storage = await import('/src/utils/indexedDbHelper.js');
    await storage.saveCachedMessagesBatch('private', [{ id: 'cached', text: 'Private cached text' }], 'old-owner');
    const holder = await new Promise((resolve, reject) => {
      const request = indexedDB.open('CoinyOfflineDB');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const nativeDelete = indexedDB.deleteDatabase.bind(indexedDB);
    indexedDB.deleteDatabase = (...args) => {
      const request = nativeDelete(...args);
      request.addEventListener('blocked', () => { window.__nativeCleanupBlocked = true; });
      return request;
    };
    window.__cleanupHolder = holder;
    window.__cleanupResult = storage.clearOfflineDatabase();
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.__nativeCleanupBlocked))).toBe(true);
  expect(await page.evaluate(async () => {
    const storage = await import('/src/utils/indexedDbHelper.js');
    let rejected = null;
    try { await storage.initOfflineDB(); } catch (error) { rejected = error.code; }
    return { rejected, cached: await storage.getCachedMessagesForChat('private', 'old-owner') };
  })).toEqual({ rejected: 'COINY_STORAGE_CLEARING', cached: [] });
  await page.evaluate(async () => { window.__cleanupHolder.close(); await window.__cleanupResult; });
  expect(await page.evaluate(async () => (await import('/src/utils/indexedDbHelper.js')).getCachedMessagesForChat('private', 'old-owner'))).toEqual([]);
});

test('a real cleanup blocker reports a bounded error and keeps storage closed until the blocker releases it', async ({ page }) => {
  await page.evaluate(async () => {
    const storage = await import('/src/utils/indexedDbHelper.js');
    await storage.initOfflineDB();
    window.__cleanupHolder = await new Promise((resolve, reject) => {
      const request = indexedDB.open('CoinyOfflineDB');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    window.__cleanupStarted = performance.now();
    window.__cleanupResult = storage.clearOfflineDatabase().then(() => null, error => error.message);
  });
  const result = await page.evaluate(async () => ({
    error: await window.__cleanupResult, elapsed: performance.now() - window.__cleanupStarted
  }));
  expect(result.error).toContain('закройте другие вкладки Coiny');
  expect(result.elapsed).toBeGreaterThanOrEqual(4500);
  expect(result.elapsed).toBeLessThan(10_000);
  await page.evaluate(async () => {
    const storage = await import('/src/utils/indexedDbHelper.js');
    try { await storage.initOfflineDB(); throw new Error('Cleanup unexpectedly reopened storage'); }
    catch (error) { if (error.code !== 'COINY_STORAGE_CLEARING') throw error; }
    window.__cleanupHolder.close();
    await storage.clearOfflineDatabase();
    await storage.initOfflineDB();
  });
});

test('queued draft encryption cannot recreate private data after a real logout', async ({ page }) => {
  await login(page, 'old-owner');
  await page.evaluate(() => {
    const originalEncrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    const gate = new Promise(resolve => { window.__releaseDraftEncryption = resolve; });
    crypto.subtle.encrypt = async (...args) => {
      if (new TextDecoder().decode(args[0].additionalData).startsWith('draft:')) {
        window.__draftEncryptionHeld = true;
        await gate;
        const result = await originalEncrypt(...args);
        window.__draftEncryptionCompleted = true;
        return result;
      }
      return originalEncrypt(...args);
    };
    window.__accountIsolation.chat.updateDraft('private', { text: 'Private draft one' });
    window.__accountIsolation.chat.updateDraft('private', { text: 'Private draft two' });
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.__draftEncryptionHeld))).toBe(true);
  await page.evaluate(() => window.__accountIsolation.logout());
  await page.evaluate(() => {
    const nativeOpen = indexedDB.open.bind(indexedDB);
    window.__opensAfterLogout = 0;
    indexedDB.open = (...args) => { window.__opensAfterLogout += 1; return nativeOpen(...args); };
    window.__releaseDraftEncryption();
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.__draftEncryptionCompleted))).toBe(true);
  expect(await page.evaluate(() => window.__opensAfterLogout)).toBe(0);
  expect(await page.evaluate(async () => (await import('/src/utils/indexedDbHelper.js')).loadChatDrafts('old-owner'))).toEqual({});
});

for (const destination of ['signed-out', 'new-owner', 'old-owner']) {
  for (const online of [false, true]) {
    test(`pending media preparation cannot outlive logout into ${destination} (${online ? 'online' : 'offline'})`, async ({ page }) => {
      await login(page, 'old-owner');
      await complete(page, 0, [chat('shared')]);
      await expect.poll(() => state(page).then(value => value.chats.length)).toBe(1);
      await page.evaluate(online => {
        const control = window.__accountIsolation;
        control.chat.setActiveChatId('shared');
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
        window.dispatchEvent(new Event(online ? 'online' : 'offline'));
        const original = crypto.subtle.encrypt.bind(crypto.subtle);
        crypto.subtle.encrypt = async (...args) => {
          if (new TextDecoder().decode(args[0].additionalData).startsWith('attachment:')) {
            window.__attachmentHeld = true;
            await new Promise(resolve => { window.__releaseAttachment = resolve; });
          }
          return original(...args);
        };
      }, online);
      await expect.poll(() => state(page).then(value => value.active)).toBe('shared');
      await page.evaluate(() => {
        const send = window.__accountIsolation.chat.sendMessage;
        window.__oldSend = send;
        window.__pendingSend = send('PRIVATE OLD CAPTION', null, null, new Blob(['private media'], { type: 'image/png' }), 'image');
      });
      await expect.poll(() => page.evaluate(() => Boolean(window.__attachmentHeld))).toBe(true);
      await page.evaluate(() => window.__accountIsolation.logout());
      await expect(page.getByTestId('owner')).toHaveText('signed-out');
      if (destination !== 'signed-out') {
        await login(page, destination);
        const index = (await requests(page)).findIndex(row => row.kind === 'chats' && row.owner === destination && !row.done);
        await complete(page, index, [chat('shared')]);
        await expect.poll(() => state(page).then(value => value.chats.length)).toBe(1);
      }
      expect(await page.evaluate(async () => { window.__releaseAttachment(); return window.__pendingSend; })).toBe(false);
      expect(await page.evaluate(() => window.__oldSend('STALE CALLBACK', null, null, null, null, null, { chatId: 'shared' }))).toBe(false);
      const result = await page.evaluate(async destination => {
        const storage = await import('/src/utils/indexedDbHelper.js');
        return { sent: window.__accountIsolation.sent, oldCache: await storage.getCachedMessagesForChat('shared', 'old-owner'),
          queue: await storage.loadEncryptedOfflineQueue(destination === 'signed-out' ? 'old-owner' : destination) };
      }, destination);
      expect(result).toEqual({ sent: [], oldCache: [], queue: [] });
    });
  }
}

test('temporary network failure retries the queue even when the browser remains online', async ({ page }) => {
  await login(page, 'owner');
  await complete(page, 0, [chat('shared')]);
  await expect.poll(() => state(page).then(value => value.chats.length)).toBe(1);
  await page.evaluate(async () => {
    window.__accountIsolation.chat.setActiveChatId('shared');
    const { dataService } = await import('/src/services/dataLayer.js');
    window.__sendAttempts = 0;
    dataService.sendMessage = async (chatId, senderId, text, reply, media, id) => {
      if (++window.__sendAttempts <= 2) throw new TypeError('Failed to fetch');
      return { id, chat_id: chatId, sender_id: senderId, created_at: new Date().toISOString() };
    };
  });
  await expect.poll(() => state(page).then(value => value.active)).toBe('shared');
  await page.evaluate(() => window.__accountIsolation.chat.sendMessage('retry me'));
  await expect.poll(() => page.evaluate(() => window.__sendAttempts)).toBe(2);
  expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__accountIsolation.chat.isOnline)).toBe(false);
  await expect.poll(() => page.evaluate(() => window.__sendAttempts), { timeout: 12000 }).toBe(3);
  await expect.poll(() => state(page).then(value => value.chats[0].messages[0]?.isPending)).toBe(false);
  expect(await page.evaluate(() => window.__accountIsolation.chat.isOnline)).toBe(true);
});

test('offline attachment storage failure reports an error and never queues a caption alone', async ({ page }) => {
  await login(page, 'owner');
  await complete(page, 0, [chat('shared')]);
  await expect.poll(() => state(page).then(value => value.chats.length)).toBe(1);
  await page.evaluate(() => {
    window.__accountIsolation.chat.setActiveChatId('shared');
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    window.dispatchEvent(new Event('offline'));
    const original = crypto.subtle.encrypt.bind(crypto.subtle);
    crypto.subtle.encrypt = async (...args) => {
      if (new TextDecoder().decode(args[0].additionalData).startsWith('attachment:')) throw new Error('storage failure');
      return original(...args);
    };
    window.__alerts = [];
    window.alert = message => window.__alerts.push(message);
  });
  await expect.poll(() => state(page).then(value => value.active)).toBe('shared');
  const result = await page.evaluate(() => window.__accountIsolation.chat.sendMessage('Изображение', null, null, new Blob(['media'], { type: 'image/png' }), 'image'));
  expect(result).toBe(false);
  expect(await page.evaluate(() => window.__alerts)).toEqual([expect.stringContaining('Не удалось сохранить вложение')]);
  expect((await state(page)).chats[0].messages).toEqual([]);
  expect(await page.evaluate(async () => (await import('/src/utils/indexedDbHelper.js')).loadEncryptedOfflineQueue('owner'))).toEqual([]);
});

test('chat list refresh preserves only concurrent reactions in the sidebar and cold cache', async ({ page }) => {
  const owner = 'preview-owner';
  const reaction = [{ emoji: '👍', count: 1, users: [owner] }];
  const item = (id, reactions) => ({ ...message(id), reactions });
  const rows = (first, second) => [chat('first', [item('a', first)]), chat('second', [item('b', second)])];
  const reactions = () => state(page).then(s => s.chats.map(c => c.messages[0].reactions));
  await login(page, owner);
  await complete(page, 0, rows(reaction, []));
  await expect.poll(reactions).toEqual([reaction, []]);

  await page.evaluate(() => { void window.__accountIsolation.chat.fetchChats({ prewarm: false }); });
  const refresh = (await requests(page)).findIndex(r => r.kind === 'chats' && !r.done);
  expect(refresh).toBeGreaterThan(0);
  await page.evaluate(async () => {
    const { dataService } = await import('/src/services/dataLayer.js');
    dataService.toggleReaction = async () => [];
    await window.__accountIsolation.chat.toggleReaction('first', 'a', '👍');
  });
  await expect.poll(reactions).toEqual([[], []]);
  await complete(page, refresh, rows(reaction, reaction));
  await expect.poll(reactions).toEqual([[], reaction]);
  await expect.poll(() => page.evaluate(async owner => {
    const { getCachedChatList } = await import('/src/utils/indexedDbHelper.js');
    return (await getCachedChatList(owner))?.map(c => c.messages[0].reactions);
  }, owner)).toEqual([[], reaction]);

  // A true remount reads IndexedDB before the new network response. The
  // restored cache isn't itself a live change and must yield to fresh data.
  await page.reload();
  await login(page, owner);
  await expect.poll(reactions).toEqual([[], reaction]);
  await complete(page, 0, rows(reaction, []));
  await expect.poll(reactions).toEqual([reaction, []]);
});

test('overlapping chat list requests publish the latest success, not the last reply', async ({ page }) => {
  await login(page, 'viewer');
  await page.evaluate(() => { window.__newerList = window.__accountIsolation.chat.fetchChats({ prewarm: false }); });
  const pending = (await requests(page)).flatMap((r, i) => r.kind === 'chats' && !r.done ? [i] : []);
  expect(pending).toHaveLength(2);
  await complete(page, pending[1], [chat('recent')]);
  await page.evaluate(() => window.__newerList);
  await expect.poll(() => state(page).then(s => s.chats.map(c => c.id))).toEqual(['recent']);
  await complete(page, pending[0], [chat('older')]);

  // A new successful request is not required for recovery: if a still newer
  // request fails, its older in-flight sibling can supply a valid list.
  await page.evaluate(async () => {
    const control = window.__accountIsolation;
    const { dataService } = await import('/src/services/dataLayer.js');
    window.__earlierList = control.chat.fetchChats({ prewarm: false });
    const fetch = dataService.fetchChats;
    dataService.fetchChats = async () => { throw new Error('test network error'); };
    try { await control.chat.fetchChats({ prewarm: false }); } finally { dataService.fetchChats = fetch; }
  });
  expect((await state(page)).chats.map(c => c.id)).toEqual(['recent']);
  const earlier = (await requests(page)).findIndex(r => r.kind === 'chats' && !r.done);
  await complete(page, earlier, [chat('recovered')]);
  await page.evaluate(() => window.__earlierList);
  await expect.poll(() => state(page).then(s => s.chats.map(c => c.id))).toEqual(['recovered']);
});

test('malformed membership evidence never publishes an empty list or confirms a missing notification target', async ({ page }) => {
  await login(page, 'viewer');
  await complete(page, 0, [chat('kept')]);
  await expect.poll(() => state(page).then(s => s.chats.map(c => c.id))).toEqual(['kept']);
  for (const invalid of [null, { error: 'invalid' }, [{}]]) {
    await page.evaluate(() => { window.__listEvidence = window.__accountIsolation.chat.fetchChats({ prewarm: false }); });
    const index = (await requests(page)).findIndex(r => r.kind === 'chats' && !r.done);
    await complete(page, index, invalid);
    expect(await page.evaluate(() => window.__listEvidence)).toBeUndefined();
    expect((await state(page)).chats.map(c => c.id)).toEqual(['kept']);
  }
  // An actually empty successful SELECT must still be authoritative.
  await page.evaluate(() => { window.__listEvidence = window.__accountIsolation.chat.fetchChats({ prewarm: false }); });
  const index = (await requests(page)).findIndex(r => r.kind === 'chats' && !r.done);
  await complete(page, index, []);
  expect(await page.evaluate(() => window.__listEvidence)).toEqual([]);
  await expect.poll(() => state(page).then(s => s.chats)).toEqual([]);
});

test('malformed live memberships and chat queries cannot become an authoritative empty service list', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { chatService } = await import('/src/services/chatService.js');
    const { supabase } = await import('/src/supabaseClient.js');
    const original = supabase.from;
    const cases = { memberships: null, memberRows: null, creatorRows: [{}] };
    const results = [];
    try {
      for (const [invalid, payload] of Object.entries(cases)) {
        supabase.from = table => {
          let kind = table === 'chat_members' ? 'memberships' : 'creatorRows';
          const q = { select: () => q, eq: () => q, in: () => { kind = 'memberRows'; return q; },
            then(resolve, reject) { return Promise.resolve({ data: kind === invalid ? payload
              : kind === 'memberships' ? [{ chat_id: 'existing' }] : [], error: null }).then(resolve, reject); } };
          return q;
        };
        try { await chatService.fetchChats('viewer'); results.push('accepted'); }
        catch (error) { results.push(error.message); }
      }
    } finally { supabase.from = original; }
    return results;
  });
  expect(result).toEqual(['Invalid chat memberships response', 'Invalid chats response', 'Invalid chats response']);
});

test('sidebar list count never undoes a concurrent read or incoming count in memory or IndexedDB', async ({ page }) => {
  const owner = 'viewer';
  const rows = [{ ...chat('read'), unread_count: 7 }, { ...chat('incoming', [message('initial')]), unread_count: 1 }];
  await login(page, owner);
  await complete(page, 0, rows);
  const counts = () => state(page).then(s => s.chats.map(c => c.unread_count));
  await expect.poll(counts).toEqual([7, 1]);
  await page.evaluate(async () => {
    const { dataService } = await import('/src/services/dataLayer.js');
    dataService.fetchUnreadChatCounts = () => new Promise(resolve => { window.__finishCounts = resolve; });
    window.__list = window.__accountIsolation.chat.fetchChats({ prewarm: false });
  });
  const next = (await requests(page)).findIndex(r => r.kind === 'chats' && !r.done);
  await complete(page, next, rows);
  await expect.poll(() => page.evaluate(() => typeof window.__finishCounts)).toBe('function');
  await page.evaluate(() => window.__accountIsolation.chat.setChats(prev => prev.map(chat =>
    ({ ...chat, unread_count: chat.id === 'read' ? 0 : 2 }))));
  await expect.poll(counts).toEqual([0, 2]);
  await page.evaluate(async () => {
    window.__finishCounts(new Map([['read', 7], ['incoming', 1]]));
    await window.__list;
  });
  await expect.poll(() => page.evaluate(async owner => {
    const { getCachedChatList } = await import('/src/utils/indexedDbHelper.js');
    return (await getCachedChatList(owner))?.map(c => c.unread_count);
  }, owner)).toEqual([0, 2]);
  expect(await counts()).toEqual([0, 2]);
});

for (const source of ['cache', 'network']) {
  test(`background ${source} history cannot undo the newer preview reaction`, async ({ page }) => {
    const owner = 'viewer';
    const old = { ...message('latest'), reactions: [{ emoji: '👍', count: 1, users: [owner] }] };
    const history = [{ ...message('earlier'), timestamp: '2026-10-17T10:00:00Z' }, old];
    if (source === 'cache') await page.evaluate(async ({ owner, history }) => {
      const storage = await import('/src/utils/indexedDbHelper.js');
      await storage.saveCachedMessages('group', history, owner);
    }, { owner, history });
    await login(page, owner);
    await complete(page, 0, [chat('group', [source === 'cache' ? { ...old, reactions: [] } : old])]);
    if (source === 'network') {
      await expect.poll(() => requests(page).then(rs => rs.some(r => r.kind === 'messages' && r.limit === 50))).toBe(true);
      await page.evaluate(async () => {
        const { dataService } = await import('/src/services/dataLayer.js');
        dataService.toggleReaction = async () => [];
        await window.__accountIsolation.chat.toggleReaction('group', 'latest', '👍');
      });
      await expect.poll(() => state(page).then(s => s.chats[0].messages[0].reactions)).toEqual([]);
      const i = (await requests(page)).findIndex(r => r.kind === 'messages' && r.limit === 50);
      await complete(page, i, history);
    }
    await expect.poll(() => state(page).then(s => s.chats[0]?.messages.map(m => m.id))).toEqual(['earlier', 'latest']);
    expect((await state(page)).chats[0].messages[1].reactions).toEqual([]);
    if (source === 'network') await expect.poll(() => page.evaluate(async owner => {
      const storage = await import('/src/utils/indexedDbHelper.js');
      return (await storage.getCachedMessages('group', owner))?.find(m => m.id === 'latest')?.reactions;
    }, owner)).toEqual([]);
  });
}

for (const source of ['list', 'prewarm']) {
  test(`confirmed deletion survives a pending ${source} reply and cold reopen`, async ({ page }) => {
    const owner = 'delete-owner';
    const own = { ...message('removed'), senderId: owner };
    const ids = () => state(page).then(s => s.chats.find(c => c.id === 'group')?.messages.map(m => m.id));
    const disk = () => page.evaluate(async () => {
      const storage = await import('/src/utils/indexedDbHelper.js');
      return {
        preview: (await storage.getCachedChatList('delete-owner'))?.find(c => c.id === 'group')?.messages.map(m => m.id),
        history: (await storage.getCachedMessagesForChat('group', 'delete-owner'))?.map(m => m.id)
      };
    });
    await login(page, owner);
    await complete(page, 0, [chat('group', [own])]);
    await expect.poll(ids).toEqual(['removed']);
    await expect.poll(() => disk().then(s => s.preview)).toEqual(['removed']);
    const kind = source === 'list' ? 'chats' : 'messages';
    if (source === 'list') await page.evaluate(() => { void window.__accountIsolation.chat.fetchChats({ prewarm: false }); });
    const waiting = () => requests(page).then(rs => rs.findIndex(r => r.kind === kind && !r.done));
    await expect.poll(waiting).toBeGreaterThan(0);
    const index = await waiting();
    await page.evaluate(async () => {
      const { dataService } = await import('/src/services/dataLayer.js');
      dataService.deleteMessage = async () => true;
      await window.__accountIsolation.chat.deleteMessage('group', 'removed');
    });
    await expect.poll(ids).toEqual([]);
    const adjacent = message('adjacent');
    await complete(page, index, source === 'list' ? [chat('group', [own, adjacent])] : [own, adjacent]);
    await expect.poll(ids).toEqual(['adjacent']);
    const expectedPreview = source === 'list' ? ['adjacent'] : [];
    await expect.poll(() => disk().then(s => s.preview)).toEqual(expectedPreview);
    if (source === 'prewarm') await expect.poll(() => disk().then(s => s.history)).toEqual(['adjacent']);
    await page.reload();
    await login(page, owner);
    await expect.poll(ids).toEqual(expectedPreview);
  });
}

for (const source of ['sidebar', 'active history']) {
  test(`ID-only delete excludes an unloaded row from an in-flight ${source} snapshot only`, async ({ page }) => {
    await login(page, 'viewer');
    await complete(page, 0, [chat('group', [])]);
    await expect.poll(() => state(page).then(s => s.chats.length)).toBe(1);
    const control = () => requests(page).then(rs => rs.findIndex(r => !r.done &&
      (source === 'sidebar' ? r.kind === 'chats' : r.kind === 'messages' && r.limit === 100)));
    const refresh = () => page.evaluate(source => {
      const ctx = window.__accountIsolation.chat;
      if (source === 'sidebar') void ctx.fetchChats({ prewarm: false });
      else void ctx.loadActiveChatMessages('group');
    }, source);
    const ids = () => state(page).then(s => s.chats[0]?.messages.map(m => m.id));
    const messages = [message('deleted'), message('peer')];
    const rows = source === 'sidebar' ? [chat('group', messages)] : messages;
    await refresh();
    const i = await control();
    await page.evaluate(() => window.__accountIsolation.emitMessageDelete({ id: 'deleted' }));
    await complete(page, i, rows);
    await expect.poll(ids).toEqual(['peer']);
    // New requests remain authoritative; there is no permanent client blacklist.
    await refresh();
    await complete(page, await control(), rows);
    await expect.poll(ids).toEqual(expect.arrayContaining(['deleted', 'peer']));
  });
}

test('older prewarm cannot replace a live arrival following confirmed deletion', async ({ page }) => {
  await login(page, 'viewer');
  const removed = { ...message('removed'), senderId: 'viewer' };
  await complete(page, 0, [chat('group', [removed])]);
  const pending = () => requests(page).then(rs => rs.findIndex(r => r.kind === 'messages' && r.limit === 50 && !r.done));
  await expect.poll(pending).toBeGreaterThan(0);
  await page.evaluate(async (fresh) => {
    const { dataService } = await import('/src/services/dataLayer.js');
    dataService.deleteMessage = async () => true;
    const ctx = window.__accountIsolation.chat;
    await ctx.deleteMessage('group', 'removed');
    ctx.setChats(cs => cs.map(c => ({ ...c, messages: [...c.messages, fresh] })));
  }, message('fresh'));
  await complete(page, await pending(), [message('earlier'), removed]);
  // Wait for the provider commit after resolving the queued prewarm. The fresh
  // row must survive and the stale cache must not be written.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect((await state(page)).chats[0].messages.map(m => m.id)).toEqual(['fresh']);
});

for (const source of ['cache', 'network']) {
  test(`background ${source} history keeps the newest preview edit and combines viewer receipts`, async ({ page }) => {
    const owner = 'viewer';
    const old = { ...message('latest', 'before edit'), editedAt: '2026-10-18T10:01:00.123400Z',
      read: true, reads: ['peer-A'], reactions: [] };
    const revision = '2026-10-18T10:01:00.123499Z';
    const latest = { ...old, text: 'after edit', editedAt: revision, reads: [owner] };
    const earlier = { ...message('earlier'), timestamp: '2026-10-17T10:00:00Z' };
    const other = { ...message('other'), timestamp: '2026-10-17T09:00:00Z', read: true, reads: ['peer-B'] };
    const history = [other, earlier, old];
    if (source === 'cache') await page.evaluate(async ({ owner, history }) => {
      const storage = await import('/src/utils/indexedDbHelper.js');
      await storage.saveCachedMessages('group', history, owner);
    }, { owner, history });
    await login(page, owner);
    await complete(page, 0, [chat('group', [source === 'cache' ? latest : { ...old, reads: [] }])]);
    if (source === 'network') {
      const pending = () => requests(page).then(rows => rows.findIndex(r => r.kind === 'messages' && r.limit === 50 && !r.done));
      await expect.poll(pending).toBeGreaterThan(0);
      await page.evaluate(async ({ owner, revision }) => {
        const fixture = window.__accountIsolation;
        await fixture.emitMessageUpdate({ id: 'latest', chat_id: 'group', text: 'after edit', edited_at: revision,
          read: false, reactions: [] });
        fixture.emitRead({ message_id: 'latest', profile_id: owner });
      }, { owner, revision });
      await expect.poll(() => state(page).then(s => s.chats[0]?.messages[0]?.text)).toBe('after edit');
      await complete(page, await pending(), history);
    }
    const current = () => state(page).then(s => s.chats[0]?.messages || []);
    await expect.poll(() => current().then(rows => rows.map(m => m.id))).toEqual(['other', 'earlier', 'latest']);
    const check = (rows) => {
      const row = rows?.find(m => m.id === 'latest');
      return row && { text: row.text, editedAt: row.editedAt, read: row.read, readForViewer: row.readForViewer,
        reads: [...(row.reads || [])].sort() };
    };
    const expected = { text: 'after edit', editedAt: revision, read: true, readForViewer: true, reads: ['peer-A', owner] };
    expect(check(await current())).toEqual(expected);
    if (source === 'network') {
      // Never infer that our viewer read a row solely from somebody else's receipt.
      expect((await current())[0].readForViewer).toBe(false);
      await expect.poll(() => page.evaluate(async owner => {
        const storage = await import('/src/utils/indexedDbHelper.js');
        return storage.getCachedMessages('group', owner);
      }, owner).then(check)).toEqual(expected);
    }
  });
}

test('background network history accepts a later server revision and does not lose a pending preview', async ({ page }) => {
  const owner = 'viewer';
  const base = { ...message('latest', 'before edit'), editedAt: '2026-10-18T10:01:00.123400Z' };
  const draft = { ...message('queued'), senderId: owner, isPending: true, isOptimistic: true };
  await login(page, owner);
  await complete(page, 0, [chat('group', [base]), chat('pending'), chat('sent')]);
  const pending = chatId => requests(page).then(rows => rows.findIndex(r => r.kind === 'messages' && r.chatId === chatId && r.limit === 50 && !r.done));
  await expect.poll(() => pending('group')).toBeGreaterThan(0);
  // A local optimistic insert appears before the sequential prewarm reaches
  // the second chat. A server page without that ID cannot discard the draft.
  await page.evaluate(draft => window.__accountIsolation.chat.setChats(previous =>
    previous.map(c => c.id === 'pending' ? { ...c, messages: [draft] }
      : c.id === 'sent' ? { ...c, messages: [{ ...draft, id: 'acked' }] } : c)), draft);
  await complete(page, await pending('group'), [message('earlier'), { ...base, text: 'server edit', editedAt: '2026-10-18T10:01:00.123499Z' }]);
  await expect.poll(() => state(page).then(s => s.chats.find(c => c.id === 'group')?.messages[1]?.text)).toBe('server edit');
  await expect.poll(() => pending('pending')).toBeGreaterThan(0);
  await complete(page, await pending('pending'), [message('older')]);
  await expect.poll(() => pending('sent')).toBeGreaterThan(0);
  await complete(page, await pending('sent'), [{ ...message('acked', 'confirmed'), senderId: owner }]);
  await expect.poll(() => state(page).then(s => s.chats.find(c => c.id === 'sent')?.messages[0]?.text)).toBe('confirmed');
  const chats = (await state(page)).chats;
  expect(chats.find(c => c.id === 'pending')?.messages.map(m => [m.id, m.isPending])).toEqual([['queued', true]]);
  expect(chats.find(c => c.id === 'sent')?.messages[0]?.isOptimistic).toBeFalsy();
});

test('a late sidebar refresh does not write pre-edit or pre-read state back on cold reopen', async ({ page }) => {
  const owner = 'viewer';
  const media = '/files/immutable-attachment.png';
  const base = { ...message('latest', 'old wording'), media, read: false, reads: [], reactions: [] };
  const expected = { text: 'edited wording', read: true, readForViewer: true, reads: [owner] };
  await login(page, owner);
  await complete(page, 0, [chat('group', [base])]);
  await expect.poll(() => state(page).then(s => s.chats[0]?.messages[0]?.text)).toBe('old wording');
  await page.evaluate(() => { void window.__accountIsolation.chat.fetchChats({ prewarm: false }); });
  const held = (await requests(page)).findIndex(r => r.kind === 'chats' && !r.done);
  await page.evaluate(async () => {
    const ctl = window.__accountIsolation;
    await ctl.emitMessageUpdate({ id: 'latest', chat_id: 'group', text: 'edited wording',
      media: '/files/immutable-attachment.png', edited_at: '2026-10-18T10:01:00Z', reactions: [] });
    ctl.emitRead({ message_id: 'latest', profile_id: 'viewer' });
    // These are view-local fields; the accepted response already has the durable attachment.
    const preview = URL.createObjectURL(new Blob(['preview']));
    ctl.chat.setChats(previous => previous.map(c => ({ ...c, messages: c.messages.map(m => ({
      ...m, media: preview, fixtureTransient: true
    })) })));
  });
  const visible = () => state(page).then(s => s.chats[0]?.messages[0]);
  await expect.poll(visible).toMatchObject(expected);
  await complete(page, held, [{ ...chat('group', [base]), name: 'refreshed' }]);
  // Use the new list title as a persistence barrier, not a sleep.
  await expect.poll(() => page.evaluate(async owner => {
    const storage = await import('/src/utils/indexedDbHelper.js');
    return (await storage.getCachedChatList(owner))?.find(c => c.id === 'group')?.name;
  }, owner)).toBe('refreshed');
  expect(await visible()).toMatchObject(expected);
  await page.reload();
  await login(page, owner);
  await expect.poll(visible).toMatchObject({ ...expected, media });
  expect(await visible()).not.toHaveProperty('fixtureTransient');
});
