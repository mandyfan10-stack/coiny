import { hasNewerMessageRevision, preferMessageBody, preserveMessageRevisions } from '../../utils/messageContent.ts';
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { dataService } from '../../services/dataLayer';
import {
  getOfflineAttachment,
  getCachedMessages,
  saveCachedMessages,
  saveCachedMessagesBatch,
  getCachedMessagesForChat,
  getCachedMessagesBeforeTimestamp,
  saveCachedChatList,
  getCachedChatList
} from '../../utils/indexedDbHelper';
import { loadOfflineQueue } from '../../services/offlineQueue';
import { createManagedObjectUrl } from '../../utils/objectUrlRegistry';
import { decryptMessageFields, resolveSharedKey } from './decryptHelpers';
import { compareMessages, getMessageCursor } from '../../utils/messageCursor.ts';
import { createDeletionJournal, excludeDeleted } from '../../utils/messageDeletionJournal.js';
import { createHistorySnapshot, retainCachedMessage, staleArchiveIds } from '../../utils/messageHistory.js';

const PAGE_SIZE = 100;
const MAX_RECONNECT_PAGES = 20;
const isLocalPending = (message) => message.isPending || message.isOptimistic || message.isFailed;

// Only a local toggle or a realtime event is a concurrent edit. Rows filled
// in from disk or an earlier list response aren't authoritative over the server.
function markSnapshot(messages, reactionArrays) {
  for (const m of messages || []) if (Array.isArray(m.reactions)) reactionArrays.add(m.reactions);
}

function readStateForViewer(message, viewerId, live) {
  return live ? { ...message, readForViewer: Boolean(message.readForViewer || message.reads?.includes(viewerId)) } : message;
}

function reconcileConfirmed(existing, incoming, keepReactions = false) {
  const confirmed = { ...incoming, isPending: false, isOptimistic: false, isFailed: false };
  if (!existing) return confirmed;
  const keepLocalBody = (!existing.isLocked || incoming.isLocked) && !hasNewerMessageRevision(incoming, existing);
  return {
    ...existing,
    ...confirmed,
    text: keepLocalBody ? existing.text : incoming.text,
    editedAt: keepLocalBody ? existing.editedAt : incoming.editedAt,
    forwardedFrom: keepLocalBody ? existing.forwardedFrom : incoming.forwardedFrom,
    media: keepLocalBody ? existing.media : incoming.media,
    isLocked: keepLocalBody ? existing.isLocked : incoming.isLocked,
    read: Boolean(existing.read || incoming.read),
    readForViewer: existing.readForViewer || incoming.readForViewer,
    reads: [...new Set([...(existing.reads || []), ...(incoming.reads || [])])],
    reactions: keepReactions ? existing.reactions : incoming.reactions ?? existing.reactions
  };
}

/**
 * Load / paginate chat list and message history with E2EE decrypt.
 */
export function useChatLoader({
  currentUser,
  setChats,
  chatsRef,
  e2eePrivateKeyRef,
  sharedKeysCacheRef,
  setSharedKeysCache,
  activeChatId,
  e2eePrivateKey,
  readCachedMessages = getCachedMessagesForChat
}) {
  const [messagePagination, setMessagePagination] = useState({});
  const [isChatLoading, setIsChatLoading] = useState({});
  const [isSyncing, setIsSyncing] = useState({});
  const [historyLoadStatus, setHistoryLoadStatus] = useState({});
  const loadRequestsRef = useRef(new Map());
  const historySnapshotsRef = useRef(new Map());
  const listSequence = useRef(0);
  const appliedList = useRef(0);
  const snapshotReactionArrays = useRef(new WeakSet());
  const [pendingWrites, setPendingWrites] = useState([]);
  const currentUserId = currentUser?.id;
  const sessionRef = useRef({ userId: currentUserId, active: true });
  if (sessionRef.current.userId !== currentUserId) {
    sessionRef.current = { userId: currentUserId, active: true };
  }
  const session = sessionRef.current;
  const deletions = useMemo(createDeletionJournal, [session]);
  const isCurrentSession = useCallback(() => sessionRef.current === session && session.active, [session]);
  const setSessionSharedKeys = useCallback((updater) => {
    if (!isCurrentSession()) return;
    setSharedKeysCache((previous) => {
      if (!isCurrentSession()) return previous;
      return typeof updater === 'function' ? updater(previous) : updater;
    });
  }, [isCurrentSession, setSharedKeysCache]);

  useEffect(() => {
    session.active = true;
    return () => { session.active = false; };
  }, [session]);

  const activeChatIdRef = useRef(activeChatId);
  useEffect(() => {
    activeChatIdRef.current = activeChatId;
  }, [activeChatId]);

  useEffect(() => {
    const requests = loadRequestsRef.current;
    requests.clear();
    historySnapshotsRef.current.clear();
    setMessagePagination({});
    setHistoryLoadStatus({});
    setIsChatLoading({});
    setIsSyncing({});
    return () => { requests.clear(); };
  }, [session]);

  // Only persist IDs from the accepted preview, but reflect the edits and
  // receipts actually committed while the list response was in flight.
  useEffect(() => {
    if (!pendingWrites.length) return;
    const visible = new Map(chatsRef.current.map(chat => [chat.id, chat]));
    for (const write of pendingWrites) {
      if (write.request !== appliedList.current || write.session !== session || !isCurrentSession()) continue;
      if (write.previews) {
        const updatedChats = write.previews.map(chat => {
          const committed = visible.get(chat.id);
          const current = new Map((committed?.messages || []).map(m => [m.id, m]));
          const messages = chat.messages.flatMap(row => {
            const latest = current.get(row.id);
            if (!latest) return [];
            const body = isLocalPending(latest) ? row : preferMessageBody(latest, row);
            // Do not turn a transient local preview into the durable attachment.
            const media = typeof body.media === 'string' && body.media.startsWith('blob:') ? row.media : body.media;
            return [{ ...body, media, read: latest.read, readForViewer: latest.readForViewer,
              reads: latest.reads, reactions: latest.reactions }];
          });
          return { ...chat, unread_count: committed?.unread_count ?? chat.unread_count, messages };
        });
        void saveCachedChatList(updatedChats, currentUserId);
      } else {
        const current = visible.get(write.chatId)?.messages || [];
        // An open chat may now have a longer history or a different preview.
        // Never replace that cache with a partial intersection from prewarm.
        if (current.length === write.ids.size && current.every(m => write.ids.has(m.id) && !isLocalPending(m))) {
          void saveCachedMessages(write.chatId, current, currentUserId);
        }
      }
    }
    // Drop processed snapshots (including stale sessions) without discarding
    // writes queued between this commit and the cleanup state update.
    setPendingWrites(next => next.filter(write => !pendingWrites.includes(write)));
  }, [pendingWrites, session, isCurrentSession, currentUserId, chatsRef]);

  // Instant 0ms Chat List Hydration from IndexedDB
  useEffect(() => {
    if (!currentUserId) return;
    let active = true;
    const hydrate = async () => {
      const cursor = deletions.checkpoint();
      const cached = await getCachedChatList(currentUserId);
      if (!active || !isCurrentSession() || !Array.isArray(cached) || !cached.length) return;
      const chats = cached.map(chat => {
        markSnapshot(chat.messages, snapshotReactionArrays.current);
        return { ...chat, messages: excludeDeleted(chat.messages || [], chat.id, cursor) };
      });
      setChats(prev => active && isCurrentSession() && !prev?.length ? chats : prev);
    };
    void hydrate().catch(() => {});
    return () => { active = false; };
  }, [currentUserId, isCurrentSession, setChats, deletions]);

  const prewarmTopChats = useCallback((chatList, request) => {
    const current = () => isCurrentSession() && appliedList.current === request;
    if (!Array.isArray(chatList) || chatList.length === 0 || !currentUser || !current()) return;
    const topChats = chatList.slice(0, 5);

    const runPrewarm = async () => {
      for (const chat of topChats) {
        if (!current()) return;
        if (!chat || chat.id === activeChatIdRef.current) continue;
        try {
          const cursor = deletions.checkpoint();
          const baseline = new Map((chatsRef.current.find(c => c.id === chat.id)?.messages || [])
            .map(message => [message.id, message.reactions]));
          const stored = await getCachedMessages(chat.id, currentUserId);
          const cached = excludeDeleted(stored || [], chat.id, cursor).filter((message) => !isLocalPending(message));
          if (!current()) return;
          if (cached && cached.length > 1) {
            markSnapshot(cached, snapshotReactionArrays.current);
            setChats((prev) => (Array.isArray(prev) ? prev : []).map((c) => {
              if (current() && c.id === chat.id && (!c.messages?.length
                || (c.messages.length === 1 && cached.some((message) => message.id === c.messages[0].id)))) {
                const preview = c.messages?.[0];
                // Disk cannot acknowledge an in-flight send or replace an edit/read
                // already delivered through the sidebar or realtime.
                if (preview && isLocalPending(preview)) return c;
                return { ...c, messages: cached.map(message => {
                  const row = Array.isArray(message.reads)
                    ? readStateForViewer(message, currentUserId, dataService.isLive()) : message;
                  return row.id === preview?.id ? reconcileConfirmed(preview, row, preview.reactions != null) : row;
                }) };
              }
              return c;
            }));
            continue;
          }

          const msgsRaw = await dataService.loadChatMessages(chat.id, 50);
          if (!current()) return;
          const msgs = Array.isArray(msgsRaw) ? msgsRaw : [];
          if (msgs.length === 0) continue;

          const sharedKey = await resolveSharedKey({
            chatId: chat.id,
            chat,
            currentUserId: currentUser.id,
            e2eePrivateKey: e2eePrivateKeyRef.current,
            sharedKeysCache: sharedKeysCacheRef.current,
            setSharedKeysCache: setSessionSharedKeys
          });

          const decrypted = excludeDeleted(await Promise.all(
            msgs.map((m) => decryptMessageFields(readStateForViewer(m, currentUserId, dataService.isLive()), sharedKey, chat.type === 'personal'))
          ), chat.id, cursor);
          if (!current()) return;
          markSnapshot(decrypted, snapshotReactionArrays.current);

          setChats((prev) => (Array.isArray(prev) ? prev : []).map((c) => {
            if (current() && c.id === chat.id && (!c.messages || c.messages.length <= 1)) {
              const preview = c.messages?.[0];
              // This background read cannot disprove a newer live arrival.
              // Leave the visible row and its cache alone rather than replace
              // them with an incomplete page.
              if (preview && (isLocalPending(preview) || !baseline.has(preview.id))
                && !decrypted.some(m => m.id === preview.id)) return c;
              const messages = preview ? decrypted.map(m => m.id === preview.id && !isLocalPending(preview)
                ? reconcileConfirmed(preview, m, baseline.get(preview.id) !== preview.reactions) : m) : decrypted;
              return { ...c, messages };
            }
            return c;
          }));
          const ids = new Set(decrypted.map(m => m.id));
          setPendingWrites(next => [...next, { request, session, chatId: chat.id, ids }]);
        } catch {
          // Prewarm runs silently without interrupting UI
        }
      }
    };

    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => runPrewarm(), { timeout: 3000 });
    } else {
      setTimeout(runPrewarm, 500);
    }
  }, [currentUser, currentUserId, isCurrentSession, session, deletions, chatsRef, setChats, setSessionSharedKeys, e2eePrivateKeyRef, sharedKeysCacheRef]);

  const fetchChats = useCallback(async ({ prewarm = true } = {}) => {
    if (!currentUserId || !isCurrentSession()) return;
    const request = ++listSequence.current;
    const cursor = deletions.checkpoint();
    // A newer failed request cannot invalidate an older successful one. Only
    // a fully formatted, accepted response advances the publication watermark.
    const current = () => isCurrentSession() && request >= appliedList.current;
    const baseline = new Map(chatsRef.current.map(c => [c.id, c.messages]));
    try {
      const data = await dataService.fetchChats(currentUserId);
      if (!current()) return;
      // A malformed list is not proof of missing membership. Do not publish,
      // advance the success watermark, or consume a pending notification.
      if (!Array.isArray(data) || data.some(chat => typeof chat?.id !== 'string' || !chat.id.trim())) return;
      const list = data;
      // Guard the entire await chain through the deferred React commit. Object
      // identity also detects a count that changed twice back to its old value.
      const countBaseline = new Map(chatsRef.current.map(chat => [chat.id, chat]));
      const live = dataService.isLive();
      const counts = live
        ? await dataService.fetchUnreadChatCounts(list.map((chat) => chat.id)).catch((error) => {
            console.error('Failed to load unread counts:', error);
            return null;
          }) : null;
      if (!current()) return;

      const formattedChats = await Promise.all(list.map(async (chat) => {
        const members = Array.isArray(chat?.members) ? chat.members : [];
        const rawMessages = Array.isArray(chat?.messages) ? chat.messages : [];
        const otherMember = chat.type === 'personal'
          ? members.find((m) => m.id !== currentUserId)
          : null;

        let sharedKey = null;
        if (chat.type === 'personal' && otherMember && e2eePrivateKeyRef.current) {
          sharedKey = sharedKeysCacheRef.current[chat.id];
          if (!sharedKey && otherMember.publicKey) {
            sharedKey = await resolveSharedKey({
              chatId: chat.id,
              chat: { ...chat, members },
              currentUserId,
              e2eePrivateKey: e2eePrivateKeyRef.current,
              sharedKeysCache: sharedKeysCacheRef.current,
              setSharedKeysCache: setSessionSharedKeys
            });
          }
        }

        const messages = await Promise.all(
          rawMessages.map((m) => decryptMessageFields(readStateForViewer(m, currentUserId, live), sharedKey, chat.type === 'personal'))
        );

        const count = counts?.get(chat.id);
        return { ...chat, members, messages, ...(Number.isSafeInteger(count) ? { unread_count: count } : {}) };
      }));
      if (!current()) return;

      const parsed = await loadOfflineQueue(currentUserId).catch(() => []);
      if (!current()) return;
      const localQueue = Array.isArray(parsed) ? parsed : [];

      for (const q of localQueue) {
        if (q?.hasOfflineMedia && q.optimisticId) {
          try {
            const blob = await getOfflineAttachment(q.optimisticId, currentUserId);
            if (!current()) return;
            if (blob) q.media = createManagedObjectUrl(`offline:${q.optimisticId}`, blob);
          } catch (e) {
            console.error(e);
          }
        }
      }

      const updatedChats = formattedChats.map((c) => {
        const baseMessages = excludeDeleted(Array.isArray(c.messages) ? c.messages : [], c.id, cursor);
        const confirmedIds = new Set(baseMessages.map((message) => message.id));
        const pendingMsgs = localQueue
          .filter((q) => q && q.chatId === c.id && !confirmedIds.has(q.optimisticId))
          .map((q) => ({
            id: q.optimisticId,
            senderId: currentUserId,
            senderName: currentUser?.name || 'Вы',
            text: q.text,
            media: q.media,
            replyTo: q.replyToId,
            read: false,
            timestamp: new Date(q.queuedAt || Date.now()),
            isPending: !q.isFailed,
            isFailed: !!q.isFailed,
            isOptimistic: true
          }));

        return pendingMsgs.length > 0
          ? { ...c, messages: [...baseMessages, ...excludeDeleted(pendingMsgs, c.id, cursor)] }
          : { ...c, messages: baseMessages };
      });

      if (!current()) return;
      appliedList.current = request;
      for (const chat of updatedChats) markSnapshot(chat.messages, snapshotReactionArrays.current);
      setChats((previousChats) => {
        if (!current()) return previousChats;
        const prev = Array.isArray(previousChats) ? previousChats : [];
        return updatedChats.map((nextChat) => {
          const existingChat = prev.find((chat) => chat.id === nextChat.id);
          const nextMessages = Array.isArray(nextChat.messages) ? nextChat.messages : [];
          const unread = existingChat && Number.isSafeInteger(existingChat.unread_count)
            && countBaseline.get(nextChat.id) !== existingChat
            ? existingChat.unread_count : nextChat.unread_count ?? existingChat?.unread_count;
          if (!existingChat?.messages?.length) {
            return { ...nextChat, unread_count: unread, messages: nextMessages };
          }

          const original = new Map((baseline.get(nextChat.id) || []).map(m => [m.id, m.reactions]));
          const existingList = Array.isArray(existingChat.messages) ? existingChat.messages : [];
          const refreshedById = new Map(nextMessages.map((message) => [message.id, message]));
          const existingMessages = existingList.map((message) => {
            const refreshed = refreshedById.get(message.id);
            if (!refreshed) return message;

            // Prefer decrypted local plaintext when already unlocked; always take
            // server receipts. A live reaction received since this SELECT wins;
            // a cache hydration is older than the server, not a live change.
            const keepLocalBody = (!message.isLocked || refreshed.isLocked) && !hasNewerMessageRevision(refreshed, message);
            return {
              ...message,
              ...refreshed,
              text: keepLocalBody ? message.text : refreshed.text,
              editedAt: keepLocalBody ? message.editedAt : refreshed.editedAt,
              forwardedFrom: keepLocalBody ? message.forwardedFrom : refreshed.forwardedFrom,
              media: keepLocalBody ? message.media : refreshed.media,
              isLocked: keepLocalBody ? message.isLocked : refreshed.isLocked,
              read: Boolean(message.read || refreshed.read),
              readForViewer: message.readForViewer || refreshed.readForViewer,
              reads: [...new Set([...(message.reads || []), ...(refreshed.reads || [])])],
              reactions: original.get(message.id) !== message.reactions && !snapshotReactionArrays.current.has(message.reactions)
                ? message.reactions : refreshed.reactions ?? message.reactions
            };
          });

          const knownMessageIds = new Set(existingMessages.map((message) => message.id));
          const missingPreviewMessages = nextMessages.filter(
            (message) => !knownMessageIds.has(message.id)
          );

          return {
            ...nextChat,
            unread_count: unread,
            messages: [...existingMessages, ...missingPreviewMessages].sort(
              (left, right) => new Date(left.timestamp) - new Date(right.timestamp)
            )
          };
        });
      });

      // Smart Pre-warming: quietly cache top chats in idle moments
      if (prewarm) prewarmTopChats(updatedChats, request);
      setPendingWrites(next => [...next, { request, session, previews: updatedChats }]);
      return updatedChats;
    } catch (e) {
      if (current()) console.error('Failed to load chats', e);
    }
  }, [currentUserId, currentUser?.name, isCurrentSession, session, deletions, chatsRef, setSessionSharedKeys, setChats, e2eePrivateKeyRef, sharedKeysCacheRef, prewarmTopChats]);

  const loadActiveChatMessages = useCallback(async (chatId, { reconcile = false } = {}) => {
    if (!chatId || !currentUser || !isCurrentSession()) return;
    const deleteCursor = deletions.checkpoint();
    const existingChat = chatsRef.current.find((chat) => chat.id === chatId);
    const initialMessages = existingChat?.messages || [];
    const request = {
      loadingHistory: true,
      baselineReactions: new Map(initialMessages.map((message) => [message.id, message.reactions])),
      pendingIds: new Set(initialMessages.filter((message) => message.isPending || message.isOptimistic || message.isFailed).map((message) => message.id))
    };
    loadRequestsRef.current.set(chatId, request);
    const isCurrentRequest = () => isCurrentSession()
      && loadRequestsRef.current.get(chatId) === request;
    setIsChatLoading((prev) => ({ ...prev, [chatId]: !existingChat?.messages?.length }));
    setIsSyncing((prev) => ({ ...prev, [chatId]: true }));
    setHistoryLoadStatus((prev) => ({ ...prev, [chatId]: 'loading' }));
    try {
      const msgsRaw = await dataService.loadChatMessages(chatId, PAGE_SIZE);
      if (!isCurrentRequest()) return;
      if (!Array.isArray(msgsRaw)) throw new Error('Некорректный ответ сервера при загрузке истории.');
      const oldestPreviouslyLoaded = reconcile
        ? initialMessages.filter((message) => !isLocalPending(message)).sort(compareMessages)[0] : null;
      let page = msgsRaw;
      let msgs = msgsRaw;
      for (let pages = 1; oldestPreviouslyLoaded && page.length === PAGE_SIZE && pages < MAX_RECONNECT_PAGES; pages += 1) {
        const cursor = getMessageCursor(page[0]);
        if (!cursor || compareMessages(cursor, oldestPreviouslyLoaded) <= 0) break;
        page = await dataService.loadChatMessages(chatId, PAGE_SIZE, cursor);
        if (!isCurrentRequest()) return;
        if (!Array.isArray(page)) throw new Error('Некорректный ответ сервера при загрузке истории.');
        const nextCursor = getMessageCursor(page[0]);
        if (nextCursor && compareMessages(nextCursor, cursor) >= 0) break;
        msgs = [...page, ...msgs];
      }
      const chat = chatsRef.current.find((c) => c.id === chatId);
      if (!chat) return;

      const sharedKey = await resolveSharedKey({
        chatId,
        chat,
        currentUserId: currentUser.id,
        e2eePrivateKey: e2eePrivateKeyRef.current,
        sharedKeysCache: sharedKeysCacheRef.current,
        setSharedKeysCache: setSessionSharedKeys
      });

      const decryptedMsgs = await Promise.all(
        msgs.map((m) => decryptMessageFields(readStateForViewer(m, currentUserId, dataService.isLive()), sharedKey, chat.type === 'personal'))
      );
      if (!isCurrentRequest()) return;
      const snapshot = createHistorySnapshot(decryptedMsgs, page.length === PAGE_SIZE ? PAGE_SIZE : decryptedMsgs.length + 1);
      // Even a row first seen after this request started can be deleted.
      // Keep pagination based on the original page, not the filtered rows.
      const accepted = excludeDeleted(decryptedMsgs, chatId, deleteCursor);
      if (accepted !== decryptedMsgs) snapshot.ids = new Set(accepted.map(m => m.id));
      historySnapshotsRef.current.set(chatId, snapshot);

      // Seamless Merge: preserve local optimistic & unlocked bodies without visual jumps
      setChats((prev) => (Array.isArray(prev) ? prev : []).map((c) => {
        if (c.id !== chatId || !isCurrentRequest()) return c;
        const existingMessages = Array.isArray(c.messages) ? c.messages : [];
        const existingById = new Map(existingMessages.map((m) => [m.id, m]));

        // This response cannot establish the continued existence of a known
        // row removed while its SELECT was in flight. Keep the server cursor
        // from the unfiltered page so a removal never skips the next page.
        const merged = accepted.flatMap(incoming => {
          const existing = existingById.get(incoming.id);
          if (!existing && request.baselineReactions.has(incoming.id) && !request.pendingIds.has(incoming.id)) {
            snapshot.ids.delete(incoming.id);
            return [];
          }
          // A local toggle or realtime update replaces the reactions array. A
          // slower history snapshot must not undo that change in UI or cache.
          // A row that first arrived live during the request has no baseline;
          // prefer its explicit live reaction state, including an empty array.
          const keepReactions = existing && request.baselineReactions.get(incoming.id) !== existing.reactions;
          return [reconcileConfirmed(existing, incoming, keepReactions)];
        });
        const incomingIds = new Set(merged.map((m) => m.id));

        // Seamless Merge: preserve older history already in memory so SWR doesn't truncate chat
        const olderHistory = existingMessages.filter(
          (m) => !incomingIds.has(m.id) && !m.isPending && !m.isOptimistic && !m.isFailed
            && snapshot.oldestCursor && compareMessages(m, snapshot.oldestCursor) < 0
        );

        // Retain optimistic / pending messages not yet reflected on server
        const pending = existingMessages.filter(
          (m) => (m.isPending || m.isOptimistic || m.isFailed) && !incomingIds.has(m.id)
        );
        // A SELECT started before a new INSERT cannot establish its deletion.
        // Protect arrivals and pending sends that became confirmed meanwhile,
        // only for this snapshot; a later refresh can reconcile real deletions.
        const retainedIds = new Set([...olderHistory, ...pending].map((message) => message.id));
        const concurrent = existingMessages.filter((message) => !incomingIds.has(message.id)
          && !retainedIds.has(message.id)
          && (!request.baselineReactions.has(message.id) || request.pendingIds.has(message.id)));
        for (const message of [...concurrent, ...pending]) snapshot.ids.add(message.id);
        const candidates = [...olderHistory, ...merged, ...pending, ...concurrent].sort(
          compareMessages
        );
        const finalMessages = preserveMessageRevisions(c.messages || [], candidates);

        saveCachedMessagesBatch(chatId, finalMessages, currentUserId, snapshot);
        return { ...c, messages: finalMessages };
      }));

      setMessagePagination((prev) => ({ ...prev, [chatId]: {
        loading: false, hasMore: snapshot.hasMore, cursor: getMessageCursor(decryptedMsgs[0])
      } }));
      setHistoryLoadStatus((prev) => ({ ...prev, [chatId]: 'loaded' }));
    } catch (e) {
      if (isCurrentRequest()) {
        console.error('Failed to load chat history', e);
        setHistoryLoadStatus((prev) => ({ ...prev, [chatId]: 'error' }));
      }
    } finally {
      request.loadingHistory = false;
      if (isCurrentRequest()) {
        setIsSyncing((prev) => ({ ...prev, [chatId]: false }));
        setIsChatLoading((prev) => ({ ...prev, [chatId]: false }));
      }
    }
  }, [currentUser, currentUserId, isCurrentSession, deletions, setSessionSharedKeys, setChats, chatsRef, e2eePrivateKeyRef, sharedKeysCacheRef]);

  const loadOlderMessages = useCallback(async (chatId) => {
    if (!currentUser || !isCurrentSession()) return 0;
    const chat = chatsRef.current.find((c) => c.id === chatId);
    const pagination = messagePagination[chatId];
    if (!chat || pagination?.loading || pagination?.hasMore === false || !chat.messages?.length) return 0;

    // A successful foreground refresh owns both the authoritative range and
    // its next cursor. An archive page already in flight belongs to the old
    // snapshot; a failed refresh, however, must not invalidate useful work.
    const headSnapshot = historySnapshotsRef.current.get(chatId);
    const isCurrentArchive = () => isCurrentSession() && historySnapshotsRef.current.get(chatId) === headSnapshot;
    const updateArchivePage = (fields) => setMessagePagination(prev => isCurrentArchive()
      ? { ...prev, [chatId]: { ...prev[chatId], ...fields } } : prev);
    const markHistorical = (row) => {
      // Hydrating an old row during a foreground request is not a new INSERT.
      // Let that snapshot reconcile it while preserving actual live arrivals.
      const request = loadRequestsRef.current.get(chatId);
      if (request?.loadingHistory && !isLocalPending(row) && !request.baselineReactions.has(row.id)) {
        request.baselineReactions.set(row.id, row.reactions);
      }
    };
    const deleteCursor = deletions.checkpoint();
    updateArchivePage({ loading: true });
    try {
      // Pending messages never become history cursors. Keep the server cursor
      // separate from cached history so cache gaps cannot skip server rows.
      const oldestConfirmed = [...chat.messages]
        .filter((message) => !message.isPending && !message.isOptimistic && !message.isFailed)
        .sort(compareMessages)[0];
      const oldestCursor = navigator.onLine
        ? pagination?.cursor || getMessageCursor(oldestConfirmed)
        : getMessageCursor(oldestConfirmed);
      if (!oldestCursor) {
        updateArchivePage({ loading: false });
        return 0;
      }

      // 1. Instant 0ms pagination from local IndexedDB cache
      const cachedOlder = await getCachedMessagesBeforeTimestamp(chatId, oldestCursor, 30, currentUserId);
      if (!isCurrentArchive()) return 0;
      const knownIds = new Set(chat.messages.map((message) => message.id));
      const unseenCached = excludeDeleted(cachedOlder, chatId, deleteCursor).filter((message) => !knownIds.has(message.id));
      if (unseenCached.length > 0) {
        markSnapshot(unseenCached, snapshotReactionArrays.current);
        setChats((prev) => (Array.isArray(prev) ? prev : []).map((c) => {
          if (c.id !== chatId || !isCurrentArchive()) return c;
          const currentMessages = Array.isArray(c.messages) ? c.messages : [];
          const known = new Set(currentMessages.map((message) => message.id));
          const added = excludeDeleted(unseenCached, chatId, deleteCursor).filter(message => !known.has(message.id));
          added.forEach(markHistorical);
          const candidates = [...added, ...currentMessages].sort(compareMessages);
          const finalMessages = preserveMessageRevisions(c.messages || [], candidates);
          return { ...c, messages: finalMessages };
        }));
        updateArchivePage({ loading: false, hasMore: true });
        return unseenCached.length;
      }

      // 2. If local cache is exhausted or offline, handle network
      if (!navigator.onLine) {
        updateArchivePage({ loading: false });
        return 0;
      }

      const baseline = new Map(chat.messages.map(message => [message.id, message]));
      const olderRaw = await dataService.loadChatMessages(chatId, 30, oldestCursor);
      if (!isCurrentArchive()) return 0;
      if (!Array.isArray(olderRaw)) throw new Error('Некорректный ответ сервера при загрузке истории.');
      const older = olderRaw;

      const sharedKey = await resolveSharedKey({
        chatId,
        chat,
        currentUserId: currentUser.id,
        e2eePrivateKey: e2eePrivateKeyRef.current,
        sharedKeysCache: sharedKeysCacheRef.current,
        setSharedKeysCache: setSessionSharedKeys
      });

      const decrypted = await Promise.all(
        older.map((message) => decryptMessageFields(readStateForViewer(message, currentUserId, dataService.isLive()), sharedKey, chat.type === 'personal'))
      );
      if (!isCurrentArchive()) return 0;

      // A stale opening read may still hold these exact deleted rows even
      // after the archive's authoritative SELECT has resolved. Invalidate
      // already-running reads; do not make a permanent session tombstone.
      const currentAtResponse = chatsRef.current.find(c => c.id === chatId)?.messages || [];
      for (const id of staleArchiveIds(currentAtResponse, baseline, decrypted, oldestCursor, 30)) {
        deletions.confirm(chatId, id);
      }
      setChats((prev) => (Array.isArray(prev) ? prev : []).map((c) => {
        if (c.id !== chatId || !isCurrentArchive()) return c;
        const currentMessages = Array.isArray(c.messages) ? c.messages : [];
        const byId = new Map(currentMessages.map(message => [message.id, message]));
        const prunedIds = staleArchiveIds(currentMessages, baseline, decrypted, oldestCursor, 30);
        for (const id of prunedIds) byId.delete(id);
        for (const incoming of excludeDeleted(decrypted, chatId, deleteCursor)) {
          const existing = byId.get(incoming.id);
          // Don't resurrect a row removed, or roll back reactions received, while the page was in flight.
          if (!existing && baseline.has(incoming.id)) continue;
          const confirmed = reconcileConfirmed(existing, incoming, existing && baseline.get(incoming.id)?.reactions !== existing.reactions);
          if (!existing) markHistorical(confirmed);
          byId.set(incoming.id, confirmed);
        }
        const finalMessages = preserveMessageRevisions(currentMessages, [...byId.values()].sort(compareMessages));
        // Both relational and legacy stores reconcile in the same transaction.
        saveCachedMessagesBatch(chatId, finalMessages, currentUserId, prunedIds.size ? { prunedIds } : null);
        return { ...c, messages: finalMessages };
      }));
      // The next page starts before the raw server page, even if its first row was deleted.
      updateArchivePage({ loading: false, hasMore: older.length === 30, cursor: getMessageCursor(decrypted[0]) || oldestCursor });
      // A full, now-deleted page still made progress; saved-position restore must keep paging.
      return decrypted.length;
    } catch (error) {
      if (!isCurrentArchive()) return 0;
      console.error('Failed to load older messages', error);
      updateArchivePage({ loading: false });
      return 0;
    }
  }, [currentUser, currentUserId, isCurrentSession, deletions, messagePagination, setSessionSharedKeys, setChats, chatsRef, e2eePrivateKeyRef, sharedKeysCacheRef]);

  // Stale-While-Revalidate: Telegram-style instant 0ms history hydration on chat selection
  useEffect(() => {
    if (!activeChatId || !currentUserId || !isCurrentSession()) return;

    let isMounted = true;
    const currentChat = chatsRef.current.find((c) => c.id === activeChatId);
    const inMemoryCount = currentChat?.messages?.length || 0;

    // Do not show full-page loading spinner if we already have some messages in memory
    if (inMemoryCount > 0) {
      setIsChatLoading((prev) => ({ ...prev, [activeChatId]: false }));
    }

    // Always hydrate from IndexedDB to show full cached history (not just preview messages)
    const deleteCursor = deletions.checkpoint();
    readCachedMessages(activeChatId, currentUserId).then(async (cached) => {
      if (!isMounted || !isCurrentSession()) return;
      if (Array.isArray(cached) && cached.length > 0) {
        const durable = cached.some(isLocalPending)
          ? await loadOfflineQueue(currentUserId).catch(() => []) : [];
        if (!isMounted || !isCurrentSession()) return;
        const queuedById = new Map(durable.map((entry) => [entry.optimisticId, entry]));
        // A canceled send may remain in an older cached page. A pending
        // message can be restored only if its durable outbox entry exists.
        const durableCache = cached.flatMap((message) => {
          if (!isLocalPending(message)) return [message];
          const entry = queuedById.get(message.id);
          return entry ? [{ ...message, isPending: !entry.isFailed, isFailed: Boolean(entry.isFailed) }] : [];
        });
        const snapshot = historySnapshotsRef.current.get(activeChatId);
        markSnapshot(durableCache, snapshotReactionArrays.current);
        const coveredCache = snapshot ? durableCache.filter((message) => retainCachedMessage(message, snapshot)) : durableCache;
        setChats((prev) => (Array.isArray(prev) ? prev : []).map((c) => {
          if (c.id !== activeChatId || !isMounted || !isCurrentSession()) return c;
          const currentMsgs = Array.isArray(c.messages) ? c.messages : [];

          // The disk read may predate a confirmed removal, including outside the latest server page.
          const eligibleCache = excludeDeleted(coveredCache, activeChatId, deleteCursor);
          // Late cache hydration must not overwrite newer bodies, receipts or reactions.
          const currentById = new Map(currentMsgs.map((message) => [message.id, message]));
          const request = loadRequestsRef.current.get(activeChatId);
          // Cache hydration is old history, not a new live arrival. Do not
          // classify messages already added in memory during the request as old.
          if (request) for (const message of eligibleCache) {
            if (message.isPending || message.isOptimistic || message.isFailed) request.pendingIds.add(message.id);
            else if (!currentById.has(message.id) && !request.baselineReactions.has(message.id)) {
              request.baselineReactions.set(message.id, message.reactions);
            }
          }
          const cachedIds = new Set(eligibleCache.map((m) => m.id));
          const merged = eligibleCache.map((message) => {
            const current = currentById.get(message.id);
            if (!current) return message;
            const keepCurrentBody = (!current.isLocked || message.isLocked) && !hasNewerMessageRevision(message, current);
            return {
              ...message, ...current,
              text: keepCurrentBody ? current.text : message.text,
              editedAt: keepCurrentBody ? current.editedAt : message.editedAt,
              forwardedFrom: keepCurrentBody ? current.forwardedFrom : message.forwardedFrom,
              media: keepCurrentBody ? current.media : message.media,
              isLocked: keepCurrentBody ? current.isLocked : message.isLocked,
              read: Boolean(current.read || message.read),
              readForViewer: current.readForViewer || message.readForViewer,
              reads: [...new Set([...(current.reads || []), ...(message.reads || [])])]
            };
          });
          const additional = currentMsgs.filter((message) => !cachedIds.has(message.id));
          const candidates = [...merged, ...additional].sort(compareMessages);
          const finalMessages = preserveMessageRevisions(c.messages || [], candidates);
          if (snapshot) saveCachedMessagesBatch(activeChatId, finalMessages, currentUserId, snapshot);
          return { ...c, messages: finalMessages };
        }));
        setIsChatLoading((prev) => ({ ...prev, [activeChatId]: false }));
      }
    }).catch(() => { /* A cache miss/error cannot change the network loading state. */ });

    return () => {
      isMounted = false;
    };
  }, [activeChatId, currentUserId, isCurrentSession, deletions, setChats, chatsRef, readCachedMessages]);

  // Contract: active encrypted chat reloads after the private key becomes available
  useEffect(() => {
    const requests = loadRequestsRef.current;
    if (activeChatId) {
      loadActiveChatMessages(activeChatId);
    }
    return () => {
      if (!activeChatId) return;
      if (!isCurrentSession()) return;
      requests.delete(activeChatId);
      setIsSyncing((prev) => ({ ...prev, [activeChatId]: false }));
      setIsChatLoading((prev) => ({ ...prev, [activeChatId]: false }));
    };
  }, [activeChatId, e2eePrivateKey, isCurrentSession, loadActiveChatMessages]);

  return {
    noteConfirmedDelete: deletions.confirm,
    watchConfirmedDelete: deletions.watch,
    messagePagination,
    isChatLoading,
    isSyncing,
    historyLoadStatus,
    fetchChats,
    loadActiveChatMessages,
    loadOlderMessages
  };
}
