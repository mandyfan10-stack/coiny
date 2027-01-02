import { useState, useEffect, useCallback, useRef } from 'react';
import { dataService } from '../../services/dataLayer';
import { loadOfflineQueue, processOfflineQueueItem, isNetworkError } from '../../services/offlineQueue';
import { getOfflineQueueEntry, putOfflineQueueEntry, readCachedOutboxConfirmation, settleOfflineQueueEntry } from '../../utils/indexedDbHelper';
import { revokeManagedObjectUrl } from '../../utils/objectUrlRegistry';
import { canResolveUploadedMedia, OUTBOX_DELETE_CHANNEL, QUEUE_CHANGE_KEY, signalQueueChange } from '../../services/offlineQueueCore.js';
import { compareMessages, replaceMessageInOrder } from '../../utils/messageCursor.ts';

function withQueueEntryLock(userId, queueId, callback) {
  if (typeof navigator.locks?.request === 'function') {
    return navigator.locks.request(`coiny-offline:${userId}:${queueId}`, callback);
  }
  // Message IDs and attachment paths are already idempotent on the server.
  // Browsers without Web Locks still re-read the item before changing it.
  return callback();
}

function applyQueueStatus(chats, chatId, optimisticId, nextMessage, uploadedItem) {
  return chats.map((chat) => {
    if (chat.id !== chatId) return chat;
    const index = chat.messages.findIndex((item) => item.id === optimisticId);
    const message = chat.messages[index];
    if (!message) return nextMessage && !nextMessage.isOptimistic
      ? { ...chat, messages: [...chat.messages, nextMessage].sort(compareMessages) }
      : chat;
    // Do not turn a realtime-confirmed row back into a pending/failed bubble.
    if (!message.isPending && !message.isOptimistic && !message.isFailed) {
      // The sender's Realtime echo retains its pending preview. Before that
      // blob URL is revoked, adopt only the stable upload reference; do not
      // reapply the old outbox caption, read state, metadata or ordering.
      if (!uploadedItem?.hasOfflineMedia || nextMessage?.id !== optimisticId
        || message.senderId !== uploadedItem.senderId || nextMessage.senderId !== uploadedItem.senderId
        || !canResolveUploadedMedia(message.media, nextMessage.media)) return chat;
      const messages = chat.messages.slice();
      messages[index] = { ...message, media: nextMessage.media };
      return { ...chat, messages };
    }
    return {
      ...chat,
      messages: nextMessage
        ? replaceMessageInOrder(chat.messages, index, { ...message, ...nextMessage })
        : chat.messages.filter((item) => item.id !== optimisticId)
    };
  });
}

/** An encrypted durable outbox. The in-memory array is a view, not a save payload. */
export function useOfflineSync({
  currentUser,
  watchConfirmedDelete,
  noteConfirmedDelete,
  chats,
  setChats,
  e2eePrivateKeyRef,
  sharedKeysCacheRef,
  setSharedKeysCache
}) {
  const [isOnline, setOnlineState] = useState(() => navigator.onLine);
  // A queued effect can still see the previous render after a transport failure.
  // Pause drains synchronously as well as updating the connectivity indicator.
  const onlineRef = useRef(isOnline);
  const setIsOnline = useCallback((connected) => {
    onlineRef.current = connected;
    setOnlineState(connected);
  }, []);
  const [offlineQueue, setOfflineQueue] = useState([]);
  const [queueOwnerId, setQueueOwnerId] = useState(null);
  const queueRef = useRef([]);
  const chatsRef = useRef(chats);
  const userRef = useRef(currentUser);
  const syncRef = useRef(null);
  const runAgainRef = useRef(false);
  const latestSyncRef = useRef(null);
  const mountedRef = useRef(true);
  const queueVersion = useRef(0);
  const sessionRef = useRef({ userId: currentUser?.id ?? null });
  const userId = currentUser?.id ?? null;
  if (sessionRef.current.userId !== userId) {
    sessionRef.current = { userId };
    queueRef.current = [];
  }
  const session = sessionRef.current;
  chatsRef.current = chats;
  userRef.current = currentUser;
  const isCurrentSession = useCallback(() => mountedRef.current && sessionRef.current === session, [session]);

  const updateQueue = useCallback((updater) => {
    if (!isCurrentSession()) return;
    queueVersion.current += 1;
    queueRef.current = updater(queueRef.current);
    setOfflineQueue(queueRef.current);
  }, [isCurrentSession]);

  const refreshQueue = useCallback(async () => {
    if (!userId || !isCurrentSession()) return;
    const version = queueVersion.current;
    const previous = queueRef.current;
    const deleted = new Map(previous.map(item => [item.queueId, watchConfirmedDelete?.(item.chatId, item.optimisticId)]));
    try {
      const entries = await loadOfflineQueue(userId);
      if (!isCurrentSession()) return;
      if (version !== queueVersion.current) return refreshQueue();
      const byId = new Map(entries.map((item) => [item.queueId, item]));
      const confirmed = new Map(await Promise.all(previous
        .filter((item) => !byId.has(item.queueId))
        .map(async (item) => [item.queueId, await readCachedOutboxConfirmation(userId, item)])));
      if (!isCurrentSession()) return;
      if (version !== queueVersion.current) return refreshQueue();
      setChats((oldChats) => {
        if (!isCurrentSession()) return oldChats;
        return previous.reduce((nextChats, item) => {
          if (deleted.get(item.queueId)?.()) return nextChats;
          const persisted = byId.get(item.queueId);
          if (!persisted) return applyQueueStatus(nextChats, item.chatId, item.optimisticId, confirmed.get(item.queueId), item);
          if (persisted.isFailed === item.isFailed) return nextChats;
          return applyQueueStatus(nextChats, item.chatId, item.optimisticId, {
            isFailed: Boolean(persisted.isFailed), isPending: !persisted.isFailed, isOptimistic: true
          });
        }, oldChats);
      });
      for (const item of previous) {
        if (item.hasOfflineMedia && !byId.has(item.queueId)
            && (confirmed.get(item.queueId)?.media || !chatsRef.current.find(chat => chat.id === item.chatId)?.messages.some(m =>
              m.id === item.optimisticId && !m.isOptimistic && m.media?.startsWith('blob:')))) revokeManagedObjectUrl(`offline:${item.optimisticId}`);
      }
      updateQueue(() => entries);
    } catch (error) {
      console.error('Failed to load encrypted offline queue:', error);
    }
  }, [userId, isCurrentSession, setChats, updateQueue, watchConfirmedDelete]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    updateQueue(() => []);
    setQueueOwnerId(null);
    if (!userId) return;
    void refreshQueue().then(() => { if (isCurrentSession()) setQueueOwnerId(userId); });
    const handleStorage = (event) => {
      if (event.key === QUEUE_CHANGE_KEY) void refreshQueue();
    };
    const handleConnectivity = () => {
      const connected = navigator.onLine;
      setIsOnline(connected);
      if (connected) void refreshQueue();
    };
    let notices;
    try {
      notices = new BroadcastChannel(OUTBOX_DELETE_CHANNEL);
      notices.onmessage = ({ data }) => {
        if (!isCurrentSession() || data?.userId !== userId || !data.chatId || !data.id) return;
        noteConfirmedDelete?.(data.chatId, data.id);
        setChats(previous => !isCurrentSession() ? previous : previous.map(chat => chat.id === data.chatId
          ? { ...chat, messages: chat.messages.filter(row => row.id !== data.id || row.senderId !== userId) } : chat));
        revokeManagedObjectUrl(`offline:${data.id}`);
        void refreshQueue();
      };
    } catch { /* optional on older browsers */ }
    const queueChanged = () => { void refreshQueue(); };
    window.addEventListener(QUEUE_CHANGE_KEY, queueChanged);
    window.addEventListener('storage', handleStorage);
    window.addEventListener('online', handleConnectivity);
    window.addEventListener('offline', handleConnectivity);
    // Recover transitions between first render (or sign-in) and subscription.
    setIsOnline(navigator.onLine);
    return () => {
      notices?.close();
      window.removeEventListener(QUEUE_CHANGE_KEY, queueChanged);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('online', handleConnectivity);
      window.removeEventListener('offline', handleConnectivity);
    };
  }, [userId, isCurrentSession, refreshQueue, updateQueue, setIsOnline, noteConfirmedDelete, setChats]);

  const enqueueOfflineMessage = useCallback(async (item, message) => {
    if (!userId || !isCurrentSession()) return false;
    await putOfflineQueueEntry(userId, item, message);
    signalQueueChange();
    if (!isCurrentSession()) return false;
    updateQueue((previous) => [...previous.filter((queued) => queued.queueId !== item.queueId), item]);
    return true;
  }, [userId, isCurrentSession, updateQueue]);

  const syncOfflineMessages = useCallback(() => {
    if (!userId || !isCurrentSession() || !dataService.isLive()) return Promise.resolve();
    // A render or an online event may lag the browser's current snapshot.
    if (!navigator.onLine) {
      setIsOnline(false);
      return Promise.resolve();
    }
    if (!onlineRef.current) return Promise.resolve();
    if (syncRef.current) {
      runAgainRef.current = true;
      return syncRef.current;
    }
    runAgainRef.current = false;
    const sync = (async () => {
      const deferred = new Set();
      while (isCurrentSession()) {
        const queued = queueRef.current.find((item) => !item.isFailed && !deferred.has(item.queueId));
        if (!queued) break;
        deferred.add(queued.queueId);
        if (!chatsRef.current.some((chat) => chat.id === queued.chatId)) continue;
        const deleted = watchConfirmedDelete?.(queued.chatId, queued.optimisticId);
        const stop = await withQueueEntryLock(userId, queued.queueId, async () => {
          if (!isCurrentSession()) return true;
          const item = await getOfflineQueueEntry(userId, queued.queueId);
          const chat = item && chatsRef.current.find((candidate) => candidate.id === item.chatId);
          if (!isCurrentSession() || userRef.current?.id !== userId) return true;
          if (!item) {
            await refreshQueue();
            return false;
          }
          if (item.isFailed || !chat) return false;
          // Connectivity can also change while waiting for IndexedDB or a tab's lock.
          if (!navigator.onLine) {
            setIsOnline(false);
            return true;
          }
          if (!onlineRef.current) return true;
          let delivered;
          try {
            delivered = await processOfflineQueueItem(item, {
              chat, currentUser: userRef.current, e2eePrivateKey: e2eePrivateKeyRef.current,
              sharedKey: sharedKeysCacheRef.current[item.chatId] || null,
              onSharedKey: (sharedKey) => {
                if (isCurrentSession()) setSharedKeysCache((prev) => ({ ...prev, [chat.id]: sharedKey }));
              },
              // Clear the stored blob in the same commit as the durable queue.
              deleteAttachment: async () => {}
            });
            if (!delivered.data) throw new Error('Сервер не подтвердил отправку сообщения.');
          } catch (error) {
            if (!isCurrentSession()) return true;
            if (isNetworkError(error)) {
              runAgainRef.current = false;
              setIsOnline(false);
              return true;
            }
            const failed = { ...item, isFailed: true, isPending: false };
            if (await putOfflineQueueEntry(userId, failed, null, { update: true }) && isCurrentSession()) {
              updateQueue((previous) => previous.map((entry) => entry.queueId === item.queueId ? failed : entry));
              setChats((previous) => applyQueueStatus(previous, item.chatId, item.optimisticId, {
                isFailed: true, isPending: false, isOptimistic: true
              }));
              signalQueueChange();
            }
            return false;
          }
          if (!isCurrentSession()) return true;
          const { data, finalMediaUrl } = delivered;
          const confirmed = {
            id: data.id, senderId: userId, text: item.text, forwardedFrom: item.forwardedFrom || null,
            media: finalMediaUrl, replyTo: item.replyToId,
            createdAt: data.created_at, timestamp: new Date(data.created_at || Date.now()),
            isFailed: false, isPending: false, isOptimistic: false
          };
          // Failed cache writes after a successful send leave the item retryable;
          // the deterministic message ID prevents sending it twice.
          const committed = deleted?.() ? await settleOfflineQueueEntry(userId, item) : await settleOfflineQueueEntry(userId, item, confirmed);
          if (!committed) { await refreshQueue(); return false; }
          signalQueueChange();
          if (!isCurrentSession()) return true;
          updateQueue((previous) => previous.filter((entry) => entry.queueId !== item.queueId));
          setChats((previous) => !isCurrentSession() || deleted?.() ? previous : applyQueueStatus(previous, item.chatId, item.optimisticId, confirmed, item));
          revokeManagedObjectUrl(`offline:${item.optimisticId}`);
          return false;
        });
        if (stop) break;
      }
    })().catch((error) => {
      console.error('Failed to access the offline queue:', error);
      if (isCurrentSession()) {
        runAgainRef.current = false;
        setIsOnline(false);
      }
    });
    syncRef.current = sync;
    void sync.then(() => {
      if (syncRef.current !== sync) return;
      syncRef.current = null;
      if (mountedRef.current && runAgainRef.current) {
        runAgainRef.current = false;
        queueMicrotask(() => { if (navigator.onLine) void latestSyncRef.current?.(); });
      }
    });
    return sync;
  }, [userId, isCurrentSession, refreshQueue, updateQueue, setChats, e2eePrivateKeyRef, sharedKeysCacheRef, setSharedKeysCache, setIsOnline, watchConfirmedDelete]);

  latestSyncRef.current = syncOfflineMessages;

  const retrySendMessage = useCallback(async (optimisticId) => {
    const queued = queueRef.current.find((item) => item.optimisticId === optimisticId);
    if (!queued || !isCurrentSession()) return;
    try {
      await withQueueEntryLock(userId, queued.queueId, async () => {
        const item = await getOfflineQueueEntry(userId, queued.queueId);
        if (!item || !isCurrentSession()) return;
        const retry = { ...item, isFailed: false, isPending: true };
        if (!(await putOfflineQueueEntry(userId, retry, null, { update: true })) || !isCurrentSession()) return;
        updateQueue((previous) => previous.map((entry) => entry.queueId === item.queueId ? retry : entry));
        setChats((previous) => applyQueueStatus(previous, item.chatId, optimisticId, {
          isFailed: false, isPending: true, isOptimistic: true
        }));
        signalQueueChange();
      });
      if (navigator.onLine && isCurrentSession()) {
        setIsOnline(true);
        void syncOfflineMessages();
      }
    } catch (error) { console.error('Failed to retry the queued message:', error); }
  }, [userId, isCurrentSession, syncOfflineMessages, setChats, updateQueue, setIsOnline]);

  const deleteFailedMessage = useCallback(async (optimisticId) => {
    const queued = queueRef.current.find((item) => item.optimisticId === optimisticId);
    if (!queued || !isCurrentSession()) return;
    try {
      await withQueueEntryLock(userId, queued.queueId, async () => {
        const item = await getOfflineQueueEntry(userId, queued.queueId);
        if (!item || !isCurrentSession()) return;
        await settleOfflineQueueEntry(userId, item);
        signalQueueChange();
        if (!isCurrentSession()) return;
        setChats((previous) => applyQueueStatus(previous, item.chatId, optimisticId, null));
        updateQueue((previous) => previous.filter((entry) => entry.queueId !== item.queueId));
        revokeManagedObjectUrl(`offline:${optimisticId}`);
      });
    } catch (error) { console.error('Failed to remove the queued message:', error); }
  }, [userId, isCurrentSession, setChats, updateQueue]);

  const hasPending = Boolean(userId) && queueOwnerId === userId && offlineQueue.some(item => !item.isFailed);

  // Revisit deferred entries when their chat metadata becomes available.
  useEffect(() => {
    if (hasPending && isOnline) void syncOfflineMessages();
  }, [chats, offlineQueue, hasPending, isOnline, syncOfflineMessages]);

  // Renders also observe a missed browser event (for example on tab resume).
  const browserOnline = navigator.onLine;
  // A transport failure can leave the browser online without another event.
  // Keep the five-second deadline stable while chats and queue contents update.
  useEffect(() => {
    if (!hasPending || isOnline || !browserOnline) return;
    const timer = setTimeout(() => {
      if (isCurrentSession() && navigator.onLine) setIsOnline(true);
    }, 5000);
    return () => clearTimeout(timer);
  }, [hasPending, isOnline, browserOnline, isCurrentSession, setIsOnline]);

  return {
    isOnline, setIsOnline, offlineQueue, enqueueOfflineMessage,
    syncOfflineMessages, retrySendMessage, deleteFailedMessage
  };
}
