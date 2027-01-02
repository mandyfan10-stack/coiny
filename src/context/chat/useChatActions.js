import { useCallback, useRef } from 'react';
import { dataService } from '../../services/dataLayer';
import {
  importPublicKey,
  deriveSymmetricKey,
  encryptMessage,
  requireE2EEKey
} from '../../utils/e2eeHelper';
import {
  saveOfflineAttachment,
  deleteOfflineAttachment,
  saveCachedMessage,
  cacheConfirmedEdit,
  ownsOptimisticReaction,
  deleteCachedMessage,
  updateCachedMessageFields
} from '../../utils/indexedDbHelper';
import { createManagedObjectUrl, revokeManagedObjectUrl } from '../../utils/objectUrlRegistry';
import {
  isAllowedReactionEmoji,
  normalizeReactions,
  toggleUserReaction,
} from '../../utils/reactionUtils';
import { playSound } from '../../utils/sounds';
import { createOfflineQueueItem, isNetworkError } from '../../services/offlineQueueCore.js';
import { resolveSharedKey } from './decryptHelpers';
import { canEditMessage, hasNewerMessageRevision, preferMessageBody } from '../../utils/messageContent.ts';
import { prepareForwardMedia } from '../../services/forwardMedia';
import { isSavedMessagesChat, requiresPersonalE2EE } from '../../utils/savedMessages';
import { canMarkVisibleChat, isUnreadIncoming, sameViewerUnreadState } from '../../utils/chatReadState.js';
import { compareMessages, replaceMessageInOrder } from '../../utils/messageCursor.ts';

/**
 * Chat mutations: create/delete, send, reactions, members, settings.
 */
export function useChatActions({
  currentUser,
  chats,
  setChats,
  activeChatId,
  setActiveChatId,
  fetchChats,
  noteConfirmedDelete,
  watchConfirmedDelete,
  enqueueOfflineMessage,
  e2eePrivateKeyRef,
  sharedKeysCacheRef,
  setSharedKeysCache
}) {
  // A logout invalidates old operations even when the same account signs in again.
  const sessionRef = useRef(null);
  if (!sessionRef.current || sessionRef.current.userId !== currentUser?.id) {
    sessionRef.current = { userId: currentUser?.id, sends: new Set(), edits: new Set() };
  }
  const session = sessionRef.current;
  const isCurrentSession = useCallback(() => sessionRef.current === session, [session]);
  // Only watch active requests. The same row can arrive by Realtime before
  // its HTTP reply, even if the chat window has since evicted that bubble.
  const noteSendReceipt = useCallback((row) => {
    if (!isCurrentSession() || !row?.id || row.sender_id !== session.userId) return;
    for (const attempt of session.sends) {
      if (attempt.id === row.id && attempt.chatId === row.chat_id) attempt.confirmed = true;
    }
  }, [session, isCurrentSession]);
  // An UPDATE may prove the desired revision even when the HTTP response is
  // lost. Compare the exact wire body (including opaque encrypted text) and
  // track subsequent edits, without retaining any completed requests.
  const noteEditReceipt = useCallback((row) => {
    if (!isCurrentSession() || !row?.edited_at || row.sender_id !== session.userId) return;
    for (const edit of session.edits) {
      if (edit.id !== row.id || edit.chatId !== row.chat_id ||
          !hasNewerMessageRevision({ editedAt: row.edited_at }, edit)) continue;
      edit.editedAt = row.edited_at;
      edit.matches = row.text === edit.wireText;
    }
  }, [session, isCurrentSession]);
  const lastReadRequestRef = useRef(new Map());
  const markMessagesAsRead = useCallback(async (chatId, anchor) => {
    if (!currentUser || !chatId || !anchor?.id || !canMarkVisibleChat() || !isCurrentSession()) return;
    const previous = lastReadRequestRef.current.get(chatId);
    if (previous?.session === session && compareMessages(previous.anchor, anchor) >= 0) return;
    const request = { session, anchor };
    lastReadRequestRef.current.set(chatId, request);
    try {
      const result = await dataService.markMessagesAsRead(chatId, currentUser.id, anchor.id);
      if (result === false) {
        if (lastReadRequestRef.current.get(chatId) === request) lastReadRequestRef.current.delete(chatId);
        return;
      }
      if (!isCurrentSession()) return;
      // Reconcile only the snapshot we acknowledged. A newer realtime insert,
      // delete or receipt can reach the sidebar while the total is in flight.
      // Record the result in queue order, not a stale render-time closure.
      let acknowledged;
      setChats((prevChats) => prevChats.map((chat) => {
        if (chat.id !== chatId) return chat;
        let newlyRead = 0;
        const messages = chat.messages.map((message) => {
          if (compareMessages(message, anchor) > 0 || !isUnreadIncoming(message, currentUser.id)) return message;
          newlyRead += 1;
          const fields = { readForViewer: true, reads: [...new Set([...(message.reads || []), currentUser.id])] };
          void updateCachedMessageFields(message.id, fields, { chatId, userId: currentUser.id });
          return { ...message, ...fields };
        });
        if (!newlyRead && typeof chat.unread_count !== 'number') {
          acknowledged = chat;
          return chat;
        }
        // Own realtime receipts may arrive before this RPC resolves. Only
        // decrement rows not yet acknowledged locally; then reconcile the total.
        const remaining = typeof chat.unread_count === 'number'
          ? Math.max(0, chat.unread_count - newlyRead) : undefined;
        const next = { ...chat, messages, unread_count: remaining };
        acknowledged = next;
        return next;
      }));
      if (dataService.isLive()) {
        const counts = await dataService.fetchUnreadChatCounts([chatId]).catch(() => null);
        const exact = counts?.get(chatId);
        if (Number.isSafeInteger(exact) && isCurrentSession() && lastReadRequestRef.current.get(chatId) === request) {
          setChats((previousChats) => previousChats.map((chat) => chat.id === chatId
            && isCurrentSession() && lastReadRequestRef.current.get(chatId) === request
            && sameViewerUnreadState(acknowledged, chat, currentUser.id)
            ? { ...chat, unread_count: exact } : chat));
        }
      }
    } catch (error) {
      if (lastReadRequestRef.current.get(chatId) === request) lastReadRequestRef.current.delete(chatId);
      console.error('Failed to mark messages as read:', error);
    }
  }, [currentUser, session, isCurrentSession, setChats]);

  const createChat = useCallback(async (target, type = 'personal', initialMembers = [], options = {}) => {
    if (!currentUser) return null;
    try {
      const newChat = await dataService.createChat(currentUser.id, target, type, initialMembers);
      if (!isCurrentSession()) return null;
      if (newChat) {
        let createdChat = newChat;
        if (!dataService.isLive()) {
          setChats((prev) => [newChat, ...prev]);
        } else if (type === 'personal') {
          const targetProfile = (typeof target === 'object' && target?.id)
            ? target
            : {
                id: newChat.targetUserId || newChat.target_profile_id,
                name: newChat.name,
                username: newChat.username,
                avatar: newChat.avatar,
                avatarColor: newChat.avatarColor,
                bio: newChat.bio,
                banner: newChat.banner
              };
          createdChat = {
            ...newChat,
            name: newChat.name || targetProfile.display_name || targetProfile.username || targetProfile.name || String(target),
            avatar: newChat.avatar || targetProfile.avatar || '👤',
            avatarColor: newChat.avatarColor || targetProfile.avatar_color || targetProfile.avatarColor,
            username: newChat.username || targetProfile.username || '',
            bio: newChat.bio || targetProfile.bio || '',
            banner: newChat.banner || targetProfile.banner || null,
            createdBy: currentUser.id,
            pinned: false,
            notifications: true,
            messages: [],
            members: [{
              id: currentUser.id,
              name: currentUser.name || currentUser.username || 'Вы',
              username: currentUser.username,
              avatar: currentUser.avatar || '👤',
              avatarColor: currentUser.avatarColor,
              bio: currentUser.bio || '',
              banner: currentUser.banner || null,
              role: 'member'
            }, {
              id: targetProfile.id,
              name: targetProfile.display_name || targetProfile.username || targetProfile.name || newChat.name,
              username: targetProfile.username || newChat.username,
              avatar: targetProfile.avatar || newChat.avatar || '👤',
              avatarColor: targetProfile.avatar_color || targetProfile.avatarColor || newChat.avatarColor,
              bio: targetProfile.bio || newChat.bio || '',
              banner: targetProfile.banner || newChat.banner || null,
              publicKey: targetProfile.public_key || targetProfile.publicKey || null,
              hasE2ee: targetProfile.has_e2ee || targetProfile.hasE2ee || false,
              role: 'member'
            }].filter((member) => member.id),
            settings: {
              only_admins_can_post: false,
              allow_media: true,
              allow_add_members: false,
              allow_pin_messages: true
            }
          };
          setChats((previous) => {
            const existingIndex = previous.findIndex((chat) => chat.id === createdChat.id);
            if (existingIndex === -1) return [createdChat, ...previous];
            return previous.map((chat) => (chat.id === createdChat.id ? { ...createdChat, ...chat } : chat));
          });
          fetchChats().catch((error) => console.error('Failed to refresh chats after opening personal chat:', error));
        } else {
          const memberProfiles = (Array.isArray(initialMembers) ? initialMembers : [])
            .filter((member) => member && member.id && member.id !== currentUser.id)
            .map((member) => ({
              id: member.id,
              name: member.display_name || member.name || member.username || 'Пользователь',
              username: member.username,
              avatar: member.avatar || '👤',
              avatarColor: member.avatar_color || member.avatarColor,
              role: 'member'
            }));
          createdChat = {
            ...newChat,
            name: newChat.name || target,
            type,
            avatar: newChat.avatar || (type === 'channel' ? '📢' : '👥'),
            avatarColor: newChat.avatarColor || (type === 'channel'
              ? 'linear-gradient(135deg, #fbc2eb 0%, #a6c1ee 100%)'
              : 'linear-gradient(135deg, #a1c4fd 0%, #c2e9fb 100%)'),
            createdBy: currentUser.id,
            pinned: false,
            notifications: true,
            messages: [],
            members: [{
              id: currentUser.id,
              name: currentUser.name || currentUser.username || 'Вы',
              username: currentUser.username,
              avatar: currentUser.avatar || '🪙',
              avatarColor: currentUser.avatarColor,
              role: 'admin'
            }, ...memberProfiles],
            settings: {
              only_admins_can_post: type === 'channel',
              allow_media: true,
              allow_add_members: true,
              allow_pin_messages: true
            }
          };
          setChats((previous) => (
            previous.some((chat) => chat.id === createdChat.id) ? previous : [createdChat, ...previous]
          ));
          fetchChats().catch((error) => console.error('Failed to refresh chats after creation:', error));
        }
        if (options.activate !== false) setActiveChatId(createdChat.id);
        return createdChat;
      }
      return null;
    } catch (e) {
      if (options.throwOnError) throw e;
      alert(e.message);
      return null;
    }
  }, [currentUser, isCurrentSession, fetchChats, setChats, setActiveChatId]);

  const deleteChat = useCallback(async (chatId) => {
    if (!currentUser || !chatId) return false;
    const chatToDelete = chats.find((c) => c.id === chatId);
    if (!chatToDelete) return false;
    try {
      await dataService.deleteChat(currentUser.id, chatId, chatToDelete.type, chatToDelete.createdBy);
      if (!isCurrentSession()) return false;
      setChats((prev) => prev.filter((c) => c.id !== chatId));
      setActiveChatId((active) => active === chatId ? null : active);
      return true;
    } catch (e) {
      console.error(e);
      if (isCurrentSession()) alert(`Не удалось удалить чат: ${e.message}`);
      return false;
    }
  }, [currentUser, chats, isCurrentSession, setChats, setActiveChatId]);

  const clearChatMessages = useCallback(async (chatId) => {
    try {
      await dataService.clearChatMessages(chatId);
      if (dataService.isLive()) {
        await fetchChats();
      } else {
        setChats((prevChats) => prevChats.map((c) => (c.id === chatId ? { ...c, messages: [] } : c)));
      }
      return true;
    } catch (e) {
      console.error(e);
      alert(`Не удалось очистить историю: ${e.message}`);
      return false;
    }
  }, [fetchChats, setChats]);

  const sendMessage = useCallback(async (text, replyToId = null, media = null, offlineMediaBlob = null, offlineMediaType = null, customMessageId = null, options = {}) => {
    const targetChatId = options.chatId || activeChatId;
    const sendingChat = chats.find(chat => chat.id === targetChatId)
      || (options.chat?.id === targetChatId ? options.chat : null);
    if (!sendingChat || sendingChat.requiresUpdate) return false;
    const wireText = text || '';
    const cleanText = typeof text === 'string' ? text.trim() : '';
    if (!cleanText && !media && !offlineMediaBlob) return;
    if (!currentUser || !targetChatId || !isCurrentSession()) return false;
    if (options.requireConfirmation && !navigator.onLine) return false;

    const messageId = customMessageId || crypto.randomUUID();

    const optimisticMsg = {
      id: messageId,
      senderId: currentUser.id,
      senderName: currentUser.name || 'Вы',
      forwardedFrom: options.forwardedFrom || null,
      text: typeof text === 'string' ? text : '',
      media: media,
      replyTo: replyToId,
      read: false,
      timestamp: new Date(),
      isOptimistic: true,
      isPending: !navigator.onLine
    };

    let hasOfflineMedia = false;
    let tempMediaUrl = media;

    if (offlineMediaBlob) {
      try {
        await saveOfflineAttachment(messageId, offlineMediaBlob, currentUser.id);
        if (!isCurrentSession()) return false;
        tempMediaUrl = createManagedObjectUrl(`offline:${messageId}`, offlineMediaBlob);
        optimisticMsg.media = tempMediaUrl;
        hasOfflineMedia = true;
        optimisticMsg.isPending = true;
      } catch (e) {
        if (!isCurrentSession()) return false;
        console.error('Offline media cache failed:', e);
        if (!options.requireConfirmation) alert('Не удалось сохранить вложение на устройстве. Попробуйте отправить его ещё раз.');
        return false;
      }
    }

    const addOptimistic = () => setChats((prevChats) => prevChats.map((chat) => (
      chat.id === targetChatId && !chat.messages.some((message) => message.id === messageId)
        ? { ...chat, messages: [...chat.messages, optimisticMsg] } : chat
    )));
    const makeQueueEntry = () => createOfflineQueueItem({
      chatId: targetChatId, senderId: currentUser.id, text: wireText,
      forwardedFrom: options.forwardedFrom, replyToId, media: tempMediaUrl,
      optimisticId: messageId, hasOfflineMedia, mediaType: offlineMediaType
    });
    if (dataService.isLive() && (!navigator.onLine || hasOfflineMedia)) {
      try {
        if (!(await enqueueOfflineMessage(makeQueueEntry(), optimisticMsg))) return false;
        addOptimistic();
        playSound('outgoing');
        return messageId;
      } catch (error) {
        revokeManagedObjectUrl(`offline:${messageId}`);
        if (hasOfflineMedia) await deleteOfflineAttachment(messageId).catch(() => {});
        if (isCurrentSession() && !options.requireConfirmation) alert('Не удалось сохранить сообщение на устройстве. Черновик остался на месте.');
        console.error('Failed to enqueue outgoing message:', error);
        return false;
      }
    }

    addOptimistic();
    await saveCachedMessage(optimisticMsg, targetChatId, currentUser.id);
    if (!isCurrentSession()) return false;
    playSound('outgoing');

    if (!dataService.isLive() && sendingChat) {
      const isEchoBot = sendingChat.id === 'echo_bot' || sendingChat.username === 'echo_bot' || sendingChat.name === 'echo_bot';
      const isWeatherBot = sendingChat.id === 'weather_bot' || sendingChat.username === 'weather_bot' || sendingChat.name === 'weather_bot';
      const isQuizBot = sendingChat.id === 'quiz_bot' || sendingChat.username === 'quiz_bot' || sendingChat.name === 'quiz_bot';

      let botResponse = '';
      let botId = '';
      let botName = '';

      if (isEchoBot) {
        botResponse = `🤖 Эхо: ${text || 'Медиа'} ✨`;
        botId = 'echo_bot';
        botName = 'Эхо Бот';
      } else if (isWeatherBot) {
        botResponse = `🌤️ Прогноз погоды для ${text || 'города'}: +22°C, Ясно, ветер 4 м/с. Влажность 52%.`;
        botId = 'weather_bot';
        botName = 'Погода Бот';
      } else if (isQuizBot) {
        botResponse = '🧠 Викторина: Отличный выбор! Вопрос 1/5: Какая криптовалюта была создана первой?\n1. Ethereum\n2. Bitcoin\n3. Solana';
        botId = 'quiz_bot';
        botName = 'Викторина Бот';
      }

      if (botResponse) {
        setTimeout(() => {
          const botMsg = {
            id: crypto.randomUUID(),
            senderId: botId,
            senderName: botName,
            text: botResponse,
            media: null,
            replyTo: replyToId,
            read: false,
            timestamp: new Date(),
            isOptimistic: false,
            isPending: false
          };
          setChats((prev) => prev.map((c) => (c.id === targetChatId ? { ...c, messages: [...c.messages, botMsg] } : c)));
          playSound('incoming');
        }, 1000);
      }
    }

    return (async () => {
      const attempt = { id: messageId, chatId: targetChatId, confirmed: false };
      try {
        let textToSend = wireText;
        let mediaToSend = media;
        let forwardedFromToSend = options.forwardedFrom ? JSON.stringify({ name: options.forwardedFrom.name.slice(0, 128) }) : null;

        const requiresE2EE = requiresPersonalE2EE(sendingChat, currentUser.id);
        if (requiresE2EE) {
          const otherMember = sendingChat.members?.find((m) => m.id !== currentUser.id);
          let sharedKey = sharedKeysCacheRef.current[targetChatId];

          if (!sharedKey) {
            if (!e2eePrivateKeyRef.current || !otherMember?.publicKey) {
              requireE2EEKey(null);
            }
            const otherPublicKeyObj = await importPublicKey(otherMember.publicKey);
            if (!isCurrentSession()) return false;
            sharedKey = await deriveSymmetricKey(e2eePrivateKeyRef.current, otherPublicKeyObj);
            if (!isCurrentSession()) return false;
            setSharedKeysCache((prev) => ({ ...prev, [targetChatId]: sharedKey }));
          }

          requireE2EEKey(sharedKey);
          if (wireText) {
            const encryptedText = await encryptMessage(wireText, sharedKey);
            textToSend = `e2ee:aes-gcm:${encryptedText.ciphertext}:${encryptedText.iv}`;
          }
          if (forwardedFromToSend) {
            const encrypted = await encryptMessage(forwardedFromToSend, sharedKey);
            forwardedFromToSend = `e2ee:aes-gcm:${encrypted.ciphertext}:${encrypted.iv}`;
          }
          if (media) {
            const encryptedMedia = await encryptMessage(media, sharedKey);
            mediaToSend = `e2ee:aes-gcm:${encryptedMedia.ciphertext}:${encryptedMedia.iv}`;
          }
        }

        if (!isCurrentSession()) return false;
        session.sends.add(attempt);
        const sent = await dataService.sendMessage(targetChatId, currentUser.id, textToSend, replyToId, mediaToSend, messageId, {
          forwardedFrom: forwardedFromToSend,
          ...(customMessageId && options.recoverRecordingReceipt === true ? { recoverRecordingReceipt: true } : {})
        });
        if (!isCurrentSession()) return false;
        if (dataService.isLive() && !sent?.id) throw new Error('Сервер не подтвердил отправку сообщения.');
        // An INSERT response can be the only receipt if Realtime is delayed or
        // disconnected. Keep the server's full-precision ordering key, not the
        // optimistic device clock. Older/mock responses may omit created_at.
        const time = typeof sent?.created_at === 'string' ? new Date(sent.created_at) : null;
        const confirmation = { isOptimistic: false, isPending: false,
          ...(time && Number.isFinite(time.getTime()) ? { createdAt: sent.created_at, timestamp: time, timestampIso: time.toISOString() } : {}) };
        void updateCachedMessageFields(messageId, confirmation, { chatId: targetChatId, userId: currentUser.id });

        // Confirm delivery locally even if the INSERT realtime event is coalesced
        // with an existing optimistic bubble.
        setChats((prevChats) => prevChats.map((c) => {
          if (c.id !== targetChatId) return c;
          const i = c.messages.findIndex(m => m.id === messageId);
          return i === -1 ? c : { ...c, messages: replaceMessageInOrder(c.messages, i, { ...c.messages[i], ...confirmation }) };
        }));
        return messageId;
      } catch (error) {
        if (!isCurrentSession()) return false;
        // A matching server INSERT is already a receipt. Do not retry a
        // committed send, roll back its durable copy or retain its draft.
        if (attempt.confirmed) return messageId;
        console.error('Send failed:', error);
        const isNetwork = isNetworkError(error);
        if (isNetwork && !options.requireConfirmation && dataService.isLive()) {
          try {
            if (!(await enqueueOfflineMessage(makeQueueEntry(), { ...optimisticMsg, isPending: true }))) return false;
            setChats((prevChats) => prevChats.map((chat) => chat.id === targetChatId ? {
              ...chat, messages: chat.messages.map((message) => message.id === messageId && message.isOptimistic
                ? { ...message, isPending: true } : message)
            } : chat));
            return messageId;
          } catch (queueError) {
            console.error('Failed to enqueue outgoing message:', queueError);
          }
        }
        if (!isCurrentSession()) return false;
        deleteCachedMessage(messageId, targetChatId, currentUser.id);
        setChats((prevChats) => prevChats.map((chat) => chat.id === targetChatId ? {
          ...chat, messages: chat.messages.filter((message) => message.id !== messageId || !message.isOptimistic)
        } : chat));
        if (!options.requireConfirmation) alert(`Не удалось отправить сообщение: ${error.message}`);
        return false;
      } finally {
        session.sends.delete(attempt);
      }
    })();
  }, [chats, activeChatId, currentUser, session, isCurrentSession, setSharedKeysCache, setChats, enqueueOfflineMessage, e2eePrivateKeyRef, sharedKeysCacheRef]);

  const sendStoryReply = useCallback(async (story, text) => {
    const body = typeof text === 'string' ? text.trim() : '';
    if (!currentUser || !story?.userId || story.userId === currentUser.id || !body) {
      throw new Error('Не удалось определить получателя ответа.');
    }
    const ensureOwner = () => {
      if (!isCurrentSession()) throw new Error('Аккаунт изменился.');
    };
    let targetChat = chats.find(chat => chat.type === 'personal'
      && chat.members?.some(member => member.id === currentUser.id)
      && chat.members?.some(member => member.id === story.userId));
    if (!targetChat) {
      const profile = dataService.isLive() ? await dataService.fetchProfile(story.userId)
        : { id: story.userId, name: story.userName, avatar: story.userAvatar };
      ensureOwner();
      if (!profile || profile.id !== story.userId) throw new Error('Профиль автора истории недоступен.');
      targetChat = await createChat(profile, 'personal', [], { activate: false, throwOnError: true });
    }
    ensureOwner();
    if (!targetChat) throw new Error('Не удалось открыть личный чат.');
    // A just-created chat may not have reached the next render yet. Carry its
    // verified destination and keys explicitly instead of using the active chat.
    const result = await sendMessage(`Ответ на историю: ${body}`, null, null, null, null, null,
      { chatId: targetChat.id, chat: targetChat, requireConfirmation: true });
    ensureOwner();
    if (!result) throw new Error('Не удалось отправить ответ. Текст сохранён.');
    return result;
  }, [currentUser, isCurrentSession, chats, createChat, sendMessage]);

  const editMessage = useCallback(async (chatId, message, text) => {
    if (!currentUser || !canEditMessage(message, currentUser.id)) throw new Error('Это сообщение нельзя изменить.');
    if (message.media && !canEditMessage({ ...message, text }, currentUser.id)) throw new Error('Используйте обычный текст для подписи вложения.');
    if (!navigator.onLine) throw new Error('Для изменения сообщения подключитесь к интернету.');
    const chat = chats.find(item => item.id === chatId);
    if (!chat || chat.requiresUpdate) throw new Error('Чат недоступен.');
    let wireText = text;
    if (requiresPersonalE2EE(chat, currentUser.id)) {
      const key = await resolveSharedKey({ chatId, chat, currentUserId: currentUser.id,
        e2eePrivateKey: e2eePrivateKeyRef.current, sharedKeysCache: sharedKeysCacheRef.current, setSharedKeysCache });
      requireE2EEKey(key);
      const encrypted = await encryptMessage(wireText, key);
      wireText = `e2ee:aes-gcm:${encrypted.ciphertext}:${encrypted.iv}`;
    }
    if (!isCurrentSession()) throw new Error('Аккаунт изменился.');
    const edit = { id: message.id, chatId, wireText, editedAt: message.editedAt || null, matches: false };
    const wasDeleted = watchConfirmedDelete?.(chatId, message.id);
    session.edits.add(edit);
    let edited;
    try {
      edited = await dataService.editMessage(message.id, wireText, edit.editedAt);
    } catch (error) {
      if (!isCurrentSession()) return false;
      if (!isNetworkError(error, { allowOfflineHint: false }) || !edit.matches || wasDeleted?.()) throw error;
      edited = { edited_at: edit.editedAt };
    } finally {
      session.edits.delete(edit);
    }
    if (!isCurrentSession()) return false;
    const fields = { text, editedAt: edited.edited_at };
    void cacheConfirmedEdit(chatId, currentUser.id, message.id, fields);
    setChats(previous => previous.map(item => item.id === chatId ? { ...item,
      messages: item.messages.map(old => {
        if (old.id !== message.id) return old;
        return preferMessageBody(old, { ...old, ...fields });
      }) } : item));
    return true;
  }, [currentUser, session, isCurrentSession, chats, setChats, watchConfirmedDelete, e2eePrivateKeyRef, sharedKeysCacheRef, setSharedKeysCache]);

  const forwardMessages = useCallback(async (sourceChatId, targetChatId, messages, comment = '', onSent = () => {}) => {
    if (!currentUser || !navigator.onLine) throw new Error('Для пересылки подключитесь к интернету.');
    const source = chats.find(chat => chat.id === sourceChatId);
    const target = chats.find(chat => chat.id === targetChatId);
    if (!source || !target || target.requiresUpdate) throw new Error('Чат недоступен.');
    const own = target.createdBy === currentUser.id || target.members?.some(member => member.id === currentUser.id && member.role === 'admin');
    if (target.type === 'channel' && !own || target.settings?.only_admins_can_post && !own) throw new Error('В этот чат могут писать только администраторы.');
    if (messages.some(message => message.cryptoVersion === 2 || message.isLocked || message.requiresUpdate || message.isPending || message.isOptimistic || message.isFailed)) throw new Error('Одно из сообщений пока недоступно для пересылки.');
    if (target.type !== 'personal' && messages.some(message => message.media) && target.settings?.allow_media === false && !own) throw new Error('В этом чате запрещена отправка медиа.');
    const guard = () => { if (!isCurrentSession()) throw new Error('Аккаунт изменился.'); };
    if (comment.trim()) {
      guard();
      if (!await sendMessage(comment, null, null, null, null, null, { chatId: targetChatId })) throw new Error('Не удалось отправить комментарий.');
      onSent(null);
    }
    for (const message of messages) {
      guard();
      const id = crypto.randomUUID();
      const media = await prepareForwardMedia(message, source, target, currentUser.id, id, {
        e2eePrivateKey: e2eePrivateKeyRef.current, sharedKeysCache: sharedKeysCacheRef.current, setSharedKeysCache, guard
      });
      guard();
      const name = message.forwardedFrom?.name || message.senderName || source.members?.find(member => member.id === message.senderId)?.name || 'Пользователь';
      if (!await sendMessage(message.text || '', null, media, null, null, id, { chatId: targetChatId, forwardedFrom: { name } })) throw new Error('Не удалось переслать сообщение. Уже отправленные сообщения сохранены.');
      onSent(message.id);
    }
    return true;
  }, [currentUser, isCurrentSession, chats, sendMessage, e2eePrivateKeyRef, sharedKeysCacheRef, setSharedKeysCache]);

  const deleteMessage = useCallback(async (chatId, messageId) => {
    if (!currentUser || !chatId || !messageId || !isCurrentSession()) return;
    await dataService.deleteMessage(messageId);
    if (!isCurrentSession()) return;
    noteConfirmedDelete?.(chatId, messageId);
    // Mark the confirmed removal in memory before yielding to IndexedDB: a
    // delayed history response must not enqueue another cache write for it.
    setChats(previous => !isCurrentSession() ? previous : previous.map(chat => chat.id === chatId
      ? { ...chat, messages: chat.messages.filter(message => message.id !== messageId) }
      : chat));
    await deleteCachedMessage(messageId, chatId, currentUser.id, { confirmedDelete: true });
  }, [currentUser, isCurrentSession, setChats, noteConfirmedDelete]);

  const reactionQueues = useRef(new Map());
  const toggleReaction = useCallback(async (chatId, messageId, emoji) => {
    if (!isCurrentSession() || !isAllowedReactionEmoji(emoji)) return;
    const queue = reactionQueues.current;
    const preceding = queue.get(messageId);
    const userKey = currentUser ? currentUser.id : 'current';
    const cacheScope = { chatId, userId: currentUser?.id };
    const operation = (async () => {
      // The RPC toggles, not sets. Run clicks for one row in order, while other
      // messages and a new signed-in session remain independent.
      if (preceding?.session === session) await preceding.operation;
      if (!isCurrentSession()) return;
      let original, previousReactions, optimistic;
      const live = dataService.isLive();
      const token = live ? crypto.randomUUID() : null;
      const applyToRow = (chats, getNext) => chats.map(chat => chat.id !== chatId ? chat : {
        ...chat, messages: chat.messages.map(row => {
          if (row.id !== messageId) return row;
          const reactions = getNext(row.reactions);
          return reactions ? { ...row, reactions } : row;
        })
      });
      setChats(previous => !isCurrentSession() ? previous : applyToRow(previous, reactions => {
        if (!optimistic || original !== reactions) {
          original = reactions;
          previousReactions = normalizeReactions(reactions);
          optimistic = toggleUserReaction(previousReactions, emoji, userKey);
        }
        void updateCachedMessageFields(messageId, { reactions: optimistic }, { ...cacheScope, reactionToken: token });
        return optimistic;
      }));
      if (!live) return;

      const settle = server => {
        const settleCache = () => {
          const reactions = server ?? previousReactions;
          // Rendering/eviction and IndexedDB are independent. Compare ownership
          // of the optimistic write in each store, even if the row is gone from
          // RAM. An account switch must never write the new viewer's history.
          if (optimistic && reactions) void updateCachedMessageFields(messageId, { reactions }, {
            ...cacheScope, expectedReactionToken: token, expectedReactions: optimistic
          });
          return reactions;
        };
        if (!isCurrentSession()) { settleCache(); return; }
        setChats(previous => {
          const next = settleCache();
          return !next || !isCurrentSession() ? previous : applyToRow(previous,
            reactions => ownsOptimisticReaction(reactions, token) ? next : null);
        });
      };
      try {
        const serverReactions = await dataService.toggleReaction(messageId, emoji);
        if (Array.isArray(serverReactions)) settle(normalizeReactions(serverReactions));
      } catch (err) {
        console.error(err);
        settle(null);
      }
    })();
    const entry = { session, operation };
    queue.set(messageId, entry);
    try { await operation; }
    finally { if (queue.get(messageId) === entry) queue.delete(messageId); }
  }, [currentUser, session, isCurrentSession, setChats]);

  const updateChatAvatar = useCallback(async (chatId, base64Avatar) => {
    if (!currentUser || !chatId) return;
    try {
      await dataService.updateChatAvatar(chatId, base64Avatar);
      setChats((prev) => prev.map((c) => (c.id === chatId ? { ...c, avatar: base64Avatar } : c)));
    } catch (e) {
      console.error(e);
      alert(e.message);
    }
  }, [currentUser, setChats]);

  const settingsQueueRef = useRef(new Map());
  const updateChatSettings = useCallback(async (chatId, field, checked) => {
    if (!currentUser || !chatId || !isCurrentSession()) return false;
    const queue = settingsQueueRef.current;
    const previous = queue.get(chatId);
    const operation = (async () => {
      if (previous?.session === session) await previous.operation;
      if (!isCurrentSession()) return false;
      try {
        const saved = await dataService.updateChatSettings(chatId, field, checked, isCurrentSession);
        if (!saved || !isCurrentSession()) return false;
        setChats((prev) => prev.map((c) => c.id === chatId
          ? { ...c, settings: { ...c.settings, ...saved } } : c));
        return true;
      } catch (e) {
        console.error('Group preference not saved:', e);
        return false;
      }
    })();
    const entry = { session, operation };
    queue.set(chatId, entry);
    try { return await operation; }
    finally { if (queue.get(chatId) === entry) queue.delete(chatId); }
  }, [currentUser, isCurrentSession, session, setChats]);

  const toggleMemberRole = useCallback(async (chatId, profileId, currentRole) => {
    if (!currentUser || !chatId || !profileId) return false;
    const targetRole = currentRole === 'admin' ? 'member' : 'admin';
    try {
      await dataService.toggleMemberRole(chatId, profileId, targetRole);
      setChats((prev) => prev.map((c) => {
        if (c.id === chatId) {
          return {
            ...c,
            members: c.members.map((m) => (m.id === profileId ? { ...m, role: targetRole } : m))
          };
        }
        return c;
      }));
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  }, [currentUser, setChats]);

  const addMemberToChat = useCallback(async (chatId, username) => {
    if (!currentUser || !chatId || !username.trim() || !isCurrentSession()) return { error: 'Неверные данные' };
    try {
      const newMember = await dataService.addMemberToChat(chatId, username);
      if (!isCurrentSession()) return { error: 'Сессия изменилась' };
      setChats((prev) => !isCurrentSession() ? prev : prev.map((c) => {
        if (c.id === chatId) {
          if (c.members.some((m) => m.id === newMember.id)) return c;
          return { ...c, members: [...c.members, newMember] };
        }
        return c;
      }));
      return { success: true, profile: newMember };
    } catch (e) {
      return { error: e.message };
    }
  }, [currentUser, setChats, isCurrentSession]);

  const openSavedMessages = useCallback(async (options = {}) => {
    if (!currentUser || !isCurrentSession()) return null;
    const existing = chats.find((c) => isSavedMessagesChat(c, currentUser.id));
    if (existing) {
      if (options.activate !== false) setActiveChatId(existing.id);
      return existing;
    }

    if (dataService.isLive()) {
      try {
        const { supabase } = await import('../../supabaseClient');
        if (!isCurrentSession()) return null;
        const { data: savedChatId, error: savedErr } = await supabase
          .rpc('ensure_saved_messages_chat');
        if (!isCurrentSession()) return null;
        if (savedErr) throw savedErr;
        if (!savedChatId) throw new Error('Saved messages ID is missing');
        const refreshed = await fetchChats?.();
        if (!isCurrentSession()) return null;
        const saved = refreshed?.find((chat) => chat.id === savedChatId && isSavedMessagesChat(chat, currentUser.id));
        if (!saved) throw new Error('Saved messages could not be loaded');
        if (options.activate !== false) setActiveChatId(saved.id);
        return saved;
      } catch (err) {
        if (isCurrentSession()) console.error('Failed to open saved messages:', err);
        return null;
      }
    } else {
      const savedMock = {
        id: `chat-saved-${currentUser.id}`,
        name: 'Избранное',
        type: 'personal',
        avatar: '🔖',
        pinned: true,
        createdBy: currentUser.id,
        savedMessagesOwnerId: currentUser.id,
        members: [{ id: currentUser.id, name: currentUser.name || 'Вы' }],
        messages: []
      };
      setChats((prev) => [savedMock, ...prev.filter((c) => c.id !== savedMock.id)]);
      if (options.activate !== false) setActiveChatId(savedMock.id);
      return savedMock;
    }
  }, [currentUser, chats, fetchChats, setActiveChatId, setChats, isCurrentSession]);

  const joinChatByInvite = useCallback(async (invite) => {
    if (!currentUser || !isCurrentSession()) return null;
    try {
      const res = await dataService.joinChatByInvite(currentUser.id, invite);
      if (!isCurrentSession()) return null;
      if (!res?.id) throw new Error('Invite did not return a chat');
      const refreshed = await fetchChats?.();
      if (!isCurrentSession()) return null;
      const chat = refreshed?.find((item) => item.id === res.id);
      if (!chat) throw new Error('Не удалось загрузить чат по ссылке.');
      return chat;
    } catch (err) {
      if (!isCurrentSession()) return null;
      console.error('Failed to join chat by invite:', err);
      throw err;
    }
  }, [currentUser, fetchChats, isCurrentSession]);

  return {
    noteSendReceipt,
    noteEditReceipt,
    markMessagesAsRead,
    createChat,
    joinChatByInvite,
    openSavedMessages,
    deleteChat,
    clearChatMessages,
    sendMessage,
    sendStoryReply,
    deleteMessage,
    editMessage,
    forwardMessages,
    toggleReaction,
    updateChatAvatar,
    updateChatSettings,
    toggleMemberRole,
    addMemberToChat
  };
}
