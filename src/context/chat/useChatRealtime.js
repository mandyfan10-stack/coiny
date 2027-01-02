import { useEffect, useRef } from 'react';
import { supabase } from '../../supabaseClient';
import { dataService } from '../../services/dataLayer';
import {
  importPublicKey,
  deriveSymmetricKey,
  decryptMessage
} from '../../utils/e2eeHelper';
import { decodeMessageContent, preferMessageBody } from '../../utils/messageContent.ts';
import { decryptMessageFields, resolveSharedKey } from './decryptHelpers';
import { playSound } from '../../utils/sounds';
import { showIncomingNotification } from '../../services/notificationService';
import { createRecentReaders, isUnreadIncoming, mergeRealtimeReadState } from '../../utils/chatReadState.js';
import { compareMessages, replaceMessageInOrder } from '../../utils/messageCursor.ts';
import {
  saveCachedMessage,
  cacheConfirmedEdit,
  deleteCachedMessage,
  updateCachedMessageFields
} from '../../utils/indexedDbHelper';

/**
 * Supabase realtime: messages, members, presence, typing, stories; mock bootstrap.
 */
export function useChatRealtime({
  currentUser,
  chats,
  realtimeChatIds,
  setChats,
  fetchChats,
  noteConfirmedDelete,
  noteSendReceipt,
  noteEditReceipt,
  watchConfirmedDelete,
  fetchStories,
  loadActiveChatMessages,
  setSharedKeysCache,
  e2eePrivateKeyRef,
  sharedKeysCacheRef,
  activeChatIdRef,
  setActiveChatId,
  setOnlineUsers,
  setTypingStatuses,
  typingChannelRef,
  typingTimeoutsRef
}) {
  const currentUserId = currentUser?.id;
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  // Load the sidebar once per signed-in user. Do not tie this to
  // realtimeChatIds — that string changes after the first fetch and would
  // refetch + tear down every realtime channel on startup.
  useEffect(() => {
    if (!currentUserId) return undefined;
    fetchChats();
    if (dataService.isLive()) fetchStories();
    return undefined;
  }, [currentUserId, fetchChats, fetchStories]);

  useEffect(() => {
    let disposed = false;
    if (dataService.isLive()) {
      if (currentUser) {
        let refreshTimer;
        let refreshRunning = false;
        let refreshAgain = false;
        let unreadTimer;
        let unreadGeneration = 0;
        let subscribed = false;
        let lastRefresh = 0;
        const viewerReceipts = new Set();
        const peerReceipts = createRecentReaders();
        const queueUnreadRefresh = () => {
          const generation = ++unreadGeneration;
          window.clearTimeout(unreadTimer);
          unreadTimer = window.setTimeout(async () => {
            if (disposed || !navigator.onLine) return;
            try {
              const baseline = new Map(chatsRef.current.map(chat => [chat.id, chat.unread_count]));
              const counts = await dataService.fetchUnreadChatCounts([...baseline.keys()]);
              if (disposed || generation !== unreadGeneration || !counts) return;
              // A newer refresh, local read, or incoming INSERT must win,
              // including when React defers this updater past the response.
              setChats(previous => disposed || generation !== unreadGeneration ? previous : previous.map(chat =>
                counts.has(chat.id) && baseline.has(chat.id) && chat.unread_count === baseline.get(chat.id)
                  ? { ...chat, unread_count: counts.get(chat.id) } : chat));
            } catch (error) {
              console.error('Failed to refresh unread counts:', error);
            }
          }, 300);
        };
        const refreshAfterGap = async () => {
          if (disposed || !navigator.onLine) return;
          if (refreshRunning) { refreshAgain = true; return; }
          refreshRunning = true;
          try {
            await fetchChats({ prewarm: false });
            if (disposed) return;
            const active = activeChatIdRef.current;
            if (active) await loadActiveChatMessages(active, { reconcile: true });
            lastRefresh = Date.now();
          } finally {
            refreshRunning = false;
            if (refreshAgain && !disposed) {
              refreshAgain = false;
              queueRefresh();
            }
          }
        };
        // Coalesce a reconnect + online/visible events, and also reconcile the
        // small window between the initial fetch and Realtime subscription.
        const queueRefresh = () => {
          window.clearTimeout(refreshTimer);
          refreshTimer = window.setTimeout(() => { void refreshAfterGap(); }, 120);
        };
        const onVisible = () => {
          if (document.visibilityState === 'visible' && Date.now() - lastRefresh > 2000) queueRefresh();
        };
        window.addEventListener('online', queueRefresh);
        document.addEventListener('visibilitychange', onVisible);

        const msgChannel = supabase
          .channel('db-messages')
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, async (payload) => {
            if (disposed) return;
            const newMsg = payload.new;
            noteSendReceipt?.(newMsg);

            const deletedSinceInsert = watchConfirmedDelete?.(newMsg.chat_id, newMsg.id);
            const isMe = newMsg.sender_id === currentUser.id;
            const knownChat = chatsRef.current.find((chat) => chat.id === newMsg.chat_id);
            if (!knownChat) {
              queueRefresh();
              return;
            }
            if (!isMe && currentUser?.notificationsEnabled !== false && knownChat.notifications !== false) {
              playSound('incoming');
            }

            let decryptedText = newMsg.text;
            let decryptedMedia = newMsg.media;
            let isDecrypted = true;
            let originKey = sharedKeysCacheRef.current[newMsg.chat_id];

            if (newMsg.text?.startsWith('e2ee:aes-gcm:') || newMsg.media?.startsWith('e2ee:aes-gcm:') || newMsg.forwarded_from?.startsWith('e2ee:aes-gcm:')) {
              let sharedKey = sharedKeysCacheRef.current[newMsg.chat_id];
              if (!sharedKey && e2eePrivateKeyRef.current) {
                try {
                  const { data: membersRaw } = await supabase
                    .from('chat_members')
                    .select('profile_id, profiles(public_key, has_e2ee)')
                    .eq('chat_id', newMsg.chat_id);

                  const otherMember = membersRaw?.find((m) => m.profile_id !== currentUser.id);
                  if (otherMember?.profiles?.public_key) {
                    const otherPublicKeyObj = await importPublicKey(otherMember.profiles.public_key);
                    sharedKey = await deriveSymmetricKey(e2eePrivateKeyRef.current, otherPublicKeyObj);
                    setSharedKeysCache((prev) => ({ ...prev, [newMsg.chat_id]: sharedKey }));
                  }
                } catch (err) {
                  console.error(err);
                }
              }

              originKey = sharedKey;
              if (sharedKey) {
                if (newMsg.text?.startsWith('e2ee:aes-gcm:')) {
                  try {
                    const parts = newMsg.text.replace('e2ee:aes-gcm:', '').split(':');
                    decryptedText = await decryptMessage(parts[0], parts[1], sharedKey);
                  } catch {
                    decryptedText = 'Зашифрованное сообщение';
                    isDecrypted = false;
                  }
                }
                if (newMsg.media?.startsWith('e2ee:aes-gcm:') && isDecrypted) {
                  try {
                    const parts = newMsg.media.replace('e2ee:aes-gcm:', '').split(':');
                    decryptedMedia = await decryptMessage(parts[0], parts[1], sharedKey);
                  } catch {
                    decryptedMedia = null;
                  }
                }
              } else {
                decryptedText = 'Зашифрованное сообщение';
                isDecrypted = false;
                decryptedMedia = null;
              }
            }

            const origin = await decryptMessageFields({ text: null, media: null, forwardedFromRaw: newMsg.forwarded_from }, originKey, true);
            if (disposed || deletedSinceInsert?.()) return;
            setChats((prevChats) => {
              if (disposed || deletedSinceInsert?.()) return prevChats;
              const chat = prevChats.find((c) => c.id === newMsg.chat_id);
              if (!chat) return prevChats;

              const senderName = chat.members.find((m) => m.id === newMsg.sender_id)?.name || 'Пользователь';

              const existingReadState = chat.messages.find((m) => m.id === newMsg.id);
              const readState = mergeRealtimeReadState(existingReadState, newMsg.read, currentUser.id,
                viewerReceipts.has(newMsg.id), peerReceipts.get(newMsg.id));

              const formattedMsg = decodeMessageContent({
                id: newMsg.id,
                senderId: newMsg.sender_id,
                senderName,
                text: decryptedText,
                media: decryptedMedia,
                replyTo: newMsg.reply_to,
                // Preserve local read receipts already applied via message_reads realtime
                ...readState,
                reactions: newMsg.reactions || [],
                createdAt: newMsg.created_at,
                editedAt: newMsg.edited_at,
                forwardedFrom: origin.forwardedFrom,
                cryptoVersion: newMsg.crypto_version || 1,
                timestamp: new Date(newMsg.created_at),
                isLocked: !isDecrypted,
                isOptimistic: false,
                isPending: false
              });

              const existingIndex = chat.messages.findIndex((m) => m.id === newMsg.id);
              if (existingIndex !== -1) {
                // Own optimistic bubble (same client id) or a race with message_reads:
                // update local IndexedDB cache with confirmed status and merge into state
                updateCachedMessageFields(newMsg.id, {
                  isOptimistic: false,
                  isPending: false,
                  read: formattedMsg.read,
                  reads: formattedMsg.reads,
                  readForViewer: formattedMsg.readForViewer,
                  createdAt: newMsg.created_at,
                  timestamp: formattedMsg.timestamp,
                  timestampIso: formattedMsg.timestamp.toISOString()
                }, { chatId: chat.id, userId: currentUser.id });
                const previous = chat.messages[existingIndex];
                const confirmed = preferMessageBody(previous, {
                  ...formattedMsg,
                  // Keep decrypted plaintext the sender already shows.
                  text: isMe && previous.text && !String(previous.text).startsWith('e2ee:') ? previous.text : formattedMsg.text,
                  media: isMe && previous.media && !String(previous.media).startsWith('e2ee:') ? previous.media : formattedMsg.media,
                  read: previous.read || formattedMsg.read,
                  reads: formattedMsg.reads,
                  readForViewer: previous.readForViewer || formattedMsg.readForViewer
                });
                const nextMessages = replaceMessageInOrder(chat.messages, existingIndex, confirmed);
                return prevChats.map((c) => (
                  c.id === newMsg.chat_id ? { ...c, messages: nextMessages } : c
                ));
              }

              if (!isMe && currentUser?.notificationsEnabled !== false && chat.notifications !== false) {
                try {
                  showIncomingNotification({
                    data: { chatId: chat.id, ownerId: currentUser.id, messageId: newMsg.id },
                    onClick: () => {
                      if (!disposed && typeof setActiveChatId === 'function') {
                        setActiveChatId(chat.id);
                      }
                    }
                  });
                } catch {
                  /* ignore notification dispatch errors */
                }
              }

              saveCachedMessage(formattedMsg, newMsg.chat_id, currentUser.id);

              return prevChats.map((c) => {
                if (c.id === newMsg.chat_id) {
                  return {
                    ...c,
                    unread_count: typeof c.unread_count === 'number' && isUnreadIncoming(formattedMsg, currentUser.id)
                      ? c.unread_count + 1 : c.unread_count,
                    messages: [...c.messages, formattedMsg].sort(compareMessages)
                  };
                }
                return c;
              });
            });
          })
          .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, (payload) => {
            if (disposed) return;
            const deletedMsgId = payload.old.id;
            const chatId = payload.old.chat_id || chatsRef.current.find(chat =>
              chat.messages.some(message => message.id === deletedMsgId))?.id;
            noteConfirmedDelete?.(chatId, deletedMsgId);
            void deleteCachedMessage(deletedMsgId, chatId, currentUser.id, { confirmedDelete: true });
            setChats((prevChats) => prevChats.map((chat) => {
              const removed = chat.messages.find((message) => message.id === deletedMsgId);
              if (!removed) return chat;
              const unread_count = typeof chat.unread_count === 'number' && isUnreadIncoming(removed, currentUser.id)
                ? Math.max(0, chat.unread_count - 1) : chat.unread_count;
              return { ...chat, unread_count, messages: chat.messages.filter((message) => message.id !== deletedMsgId) };
            }));
            queueUnreadRefresh();
          })
          .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, async (payload) => {
            if (disposed) return;
            const row = payload.new;
            noteEditReceipt?.(row);
            const chat = chatsRef.current.find(item => item.id === row.chat_id);
            if (!chat) return;
            const existing = chat.messages.find(message => message.id === row.id);
            if (!existing) return;
            // Apply delivery state in event order, before decryption can yield.
            // A slow edit must not undo a newer reaction or read receipt.
            setChats(previous => previous.map(item => item.id === row.chat_id ? { ...item,
              messages: item.messages.map(message => {
                if (message.id !== row.id) return message;
                const fields = { replyTo: row.reply_to ?? null, read: message.read || row.read, reactions: row.reactions || [] };
                updateCachedMessageFields(row.id, fields, { chatId: item.id, userId: currentUser.id });
                return { ...message, ...fields };
              }) } : item));
            if (row.edited_at && row.edited_at !== existing.editedAt) {
              const key = await resolveSharedKey({ chatId: row.chat_id, chat, currentUserId: currentUser.id,
                e2eePrivateKey: e2eePrivateKeyRef.current, sharedKeysCache: sharedKeysCacheRef.current, setSharedKeysCache });
              const decoded = await decryptMessageFields({ ...existing, text: row.text, media: row.media,
                replyTo: row.reply_to, forwardedFromRaw: row.forwarded_from, editedAt: row.edited_at }, key, chat.type === 'personal');
              const fields = { text: decoded.text, media: decoded.media, isLocked: decoded.isLocked,
                forwardedFrom: decoded.forwardedFrom, editedAt: row.edited_at };
              if (disposed) return;
              void cacheConfirmedEdit(row.chat_id, currentUser.id, row.id, fields);
              setChats(previous => previous.map(item => item.id === row.chat_id ? { ...item,
                messages: item.messages.map(message => {
                  if (message.id !== row.id) return message;
                  return preferMessageBody(message, { ...message, ...fields });
                }) } : item));
            }
          })
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'message_reads' }, (payload) => {
            if (disposed) return;
            const receipt = payload.new;
            const isViewer = receipt.profile_id === currentUser.id;
            if (isViewer) {
              viewerReceipts.add(receipt.message_id);
              if (viewerReceipts.size > 500) viewerReceipts.delete(viewerReceipts.values().next().value);
              queueUnreadRefresh();
            } else {
              peerReceipts.add(receipt.message_id, receipt.profile_id);
            }
            setChats((prevChats) => disposed ? prevChats : prevChats.map((chat) => {
              const existing = chat.messages.find((message) => message.id === receipt.message_id);
              if (!existing) return chat;
              const unread_count = typeof chat.unread_count === 'number' && isViewer && isUnreadIncoming(existing, currentUser.id)
                ? Math.max(0, chat.unread_count - 1) : chat.unread_count;
              const fields = {
                read: true, reads: [...new Set([...(existing.reads || []), receipt.profile_id])],
                ...(isViewer ? { readForViewer: true } : {})
              };
              updateCachedMessageFields(existing.id, fields, { chatId: chat.id, userId: currentUser.id });
              return { ...chat, unread_count,
                messages: chat.messages.map((message) => message.id === existing.id ? { ...message, ...fields } : message)
              };
            }));
          })
          .subscribe((status) => {
            if (disposed) return;
            if (status === 'SUBSCRIBED' && !subscribed) queueRefresh();
            subscribed = status === 'SUBSCRIBED';
          });

        const memberChannel = supabase
          .channel('db-members')
          .on('postgres_changes', {
            event: 'INSERT', schema: 'public', table: 'chat_members',
            filter: `profile_id=eq.${currentUser.id}`
          }, queueRefresh)
          .on('postgres_changes', {
            event: 'DELETE', schema: 'public', table: 'chat_members'
          }, (payload) => {
            // DELETE events cannot be filtered by Supabase. Reconcile only an
            // identifier already in this session's visible chat list.
            const known = chatsRef.current.some((chat) => chat.id === payload.old?.chat_id);
            if (known) queueRefresh();
          })
          .subscribe();


        const presenceChannel = supabase.channel('online-users', {
          config: {
            private: true,
            // Presence groups every connection using this key into one array.
            // That keeps the user online until their last device disconnects.
            presence: { key: currentUser.id }
          }
        });
        presenceChannel
          .on('presence', { event: 'sync' }, () => {
            const state = presenceChannel.presenceState();
            const onlineIds = Object.keys(state);

            setOnlineUsers((prevOnline) => {
              const nextOnline = new Set(onlineIds);
              const wentOffline = [...prevOnline].filter((id) => !nextOnline.has(id));

              if (wentOffline.length > 0) {
                setChats((prevChats) => prevChats.map((chat) => {
                  if (chat.type === 'personal') {
                    const other = chat.members?.find((m) => m.id !== currentUser.id);
                    if (other && wentOffline.includes(other.id)) {
                      const updatedMembers = chat.members.map((m) => (
                        m.id === other.id ? { ...m, lastSeen: new Date().toISOString() } : m
                      ));
                      return {
                        ...chat,
                        members: updatedMembers,
                        lastSeen: new Date().toISOString()
                      };
                    }
                  }
                  return chat;
                }));
              }
              return nextOnline;
            });
          })
          .subscribe(async (status) => {
            if (status === 'SUBSCRIBED') {
              await presenceChannel.track({
                id: currentUser.id,
                online_at: new Date().toISOString()
              });
            }
          });

        const handleTyping = (payload) => {
            if (disposed) return;
            const { userId, chatId, isTyping } = payload.payload || {};
            const chat = chatsRef.current.find((candidate) => candidate.id === chatId);
            const member = chat?.members?.find((candidate) => candidate.id === userId);
            if (!chat || !member || userId === currentUserId) return;
            const userName = member.name || member.username || 'Пользователь';
            const timeoutKey = `${chatId}:${userId}`;
            if (typingTimeoutsRef.current[timeoutKey]) {
              clearTimeout(typingTimeoutsRef.current[timeoutKey]);
              delete typingTimeoutsRef.current[timeoutKey];
            }
            if (isTyping) {
              setTypingStatuses((prev) => {
                const chatStatuses = { ...prev[chatId], [userId]: userName };
                return { ...prev, [chatId]: chatStatuses };
              });
              typingTimeoutsRef.current[timeoutKey] = setTimeout(() => {
                if (disposed) return;
                setTypingStatuses((prev) => {
                  const chatStatuses = { ...prev[chatId] };
                  delete chatStatuses[userId];
                  return { ...prev, [chatId]: chatStatuses };
                });
                delete typingTimeoutsRef.current[timeoutKey];
              }, 6000);
            } else {
              setTypingStatuses((prev) => {
                const chatStatuses = { ...prev[chatId] };
                delete chatStatuses[userId];
                return { ...prev, [chatId]: chatStatuses };
              });
            }
          };
        const typingChannels = new Map(
          String(realtimeChatIds || '').split(',').filter(Boolean).map((chatId) => {
            const channel = supabase.channel(`typing:chat:${chatId}`, { config: { private: true } });
            channel.on('broadcast', { event: 'typing' }, handleTyping).subscribe();
            return [chatId, channel];
          })
        );
        typingChannelRef.current = typingChannels;

        const storiesChannel = supabase
          .channel('db-stories')
          .on('postgres_changes', { event: '*', schema: 'public', table: 'stories' }, () => {
            fetchStories();
          })
          .subscribe();

        return () => {
          disposed = true;
          window.clearTimeout(refreshTimer);
          window.clearTimeout(unreadTimer);
          window.removeEventListener('online', queueRefresh);
          document.removeEventListener('visibilitychange', onVisible);
          for (const timeout of Object.values(typingTimeoutsRef.current)) clearTimeout(timeout);
          typingTimeoutsRef.current = {};
          // Canceled leases can never expire. Drop their old labels as well.
          setTypingStatuses(previous => Object.keys(previous).length ? {} : previous);
          msgChannel.unsubscribe();
          memberChannel.unsubscribe();
          presenceChannel.unsubscribe();
          for (const channel of typingChannels.values()) channel.unsubscribe();
          storiesChannel.unsubscribe();
          typingChannelRef.current = null;
        };
      }
    }
  }, [
    currentUser,
    currentUserId,
    realtimeChatIds,
    fetchChats,
    fetchStories,
    noteConfirmedDelete,
    noteSendReceipt,
    noteEditReceipt,
    watchConfirmedDelete,
    loadActiveChatMessages,
    setSharedKeysCache,
    setChats,
    setOnlineUsers,
    setTypingStatuses,
    e2eePrivateKeyRef,
    sharedKeysCacheRef,
    activeChatIdRef,
    setActiveChatId,
    typingChannelRef,
    typingTimeoutsRef
  ]);
}
