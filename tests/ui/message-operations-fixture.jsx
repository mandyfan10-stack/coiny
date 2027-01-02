import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import Sidebar from '../../src/components/Sidebar';
import ChatArea from '../../src/components/ChatArea';
import StoryViewer from '../../src/components/StoryViewer';
import { AuthContext } from '../../src/context/AuthContext';
import { E2EEContext } from '../../src/context/E2EEContext';
import { ChatContext } from '../../src/context/ChatContext';
import { useOfflineSync } from '../../src/context/chat/useOfflineSync';
import { useChatActions } from '../../src/context/chat/useChatActions';
import { useChatDrafts } from '../../src/context/chat/useChatDrafts';
import { useChatUiState } from '../../src/context/chat/useChatUiState';
import { createDeletionJournal } from '../../src/utils/messageDeletionJournal.js';
import { useChatRealtime } from '../../src/context/chat/useChatRealtime';
import { dataService } from '../../src/services/dataLayer';
import { createMessageService } from '../../src/services/messageService';
import { PostgrestClient } from '@supabase/postgrest-js';
import { supabase } from '../../src/supabaseClient';
import { renderAvatar } from '../../src/context/chat/renderAvatar';
const self = { id: 'self', name: 'Алексей' };
const peer = { id: 'peer', name: 'Анна' };
const noop = () => {};
const liveOutbox = new URLSearchParams(location.search).has('outbox');
const initial = () => JSON.parse(localStorage.getItem('operations-messages') || 'null') || [
 { id: 'source', name: 'Разговор', type: 'group', createdBy: self.id, members: [self, peer], settings: {}, messages: [
 { id: 'one', senderId: self.id, senderName: self.name, text: 'Первое сообщение', timestamp: '2026-10-18T10:00:00Z' },
 { id: 'two', senderId: peer.id, senderName: peer.name, text: 'Сообщение Анны', timestamp: '2026-10-18T10:01:00Z' },
 { id: 'three', senderId: self.id, senderName: self.name, text: 'Ещё одно сообщение', timestamp: '2026-10-18T10:02:00Z' }
 ] },
 { id: 'target', name: 'Друзья', type: 'group', createdBy: self.id, members: [self, peer], settings: {}, messages: [] },
 { id: 'saved', name: 'Избранное', type: 'personal', savedMessagesOwnerId: self.id, createdBy: self.id, members: [self], settings: {}, messages: [] }
];
const control = { requests: [], acknowledged: 0, failSend: false, failEdit: false };
window.__messageOperations = control;
// Real edit RPC + SDK error serialization against a local, intercepted service.
control.useEditTransport = () => {
 const client = new PostgrestClient(location.origin + '/fixture-edit-api');
 dataService.editMessage = createMessageService({client, configured:true}).editMessage;
};
dataService.isLive = () => Boolean(control.realtimeEnabled || liveOutbox);
if (liveOutbox) {
 // Opening ChatArea can acknowledge its initial visible messages immediately.
 // Keep these incidental RPCs inside the fixture, including the first render.
 dataService.markMessagesAsRead = async () => true;
 dataService.fetchUnreadChatCounts = async () => new Map();
}
const channels = new Set();
supabase.channel = name => {
 const listeners = [];
 const channel = { on: (kind, filter, callback) => { listeners.push({ name, kind, filter, callback }); return channel; },
  subscribe: () => channel, unsubscribe: () => channels.delete(listeners) };
 channels.add(listeners); return channel;
};
control.emit = (table, event, row) => Promise.all([...channels].flat().filter(listener => listener.kind === 'postgres_changes' && listener.filter.table === table && listener.filter.event === event).map(listener => listener.callback(event === 'DELETE' ? { old: row } : { new: row })));
control.deliverTyping = events => {
 for (const [userId, chatId, isTyping] of events) {
  for (const listener of [...channels].flat()) {
   if (listener.name === `typing:chat:${chatId}` && listener.kind === 'broadcast' && listener.filter.event === 'typing') {
    listener.callback({ payload: { userId, chatId, isTyping } });
   }
  }
 }
};
control.listenerCount = () => [...channels].flat().filter(listener => listener.filter.table === 'messages').length;
dataService.sendMessage = async (chatId, senderId, text, replyTo, media, id) => {
 control.requests.push({ kind: 'send', chatId, senderId, text, replyTo, media, id });
 if (control.holdSend) await new Promise(resolve => { control.releaseSend = resolve; });
 if (control.failNetwork) throw new Error('failed to fetch');
 if (control.failSend || control.failSendAt === control.requests.filter(request => request.kind === 'send').length) throw new Error('Тестовая ошибка отправки');
 return { id, created_at: control.confirmedAt };
};
dataService.editMessage = async (id, text, revision) => {
 control.requests.push({ kind: 'edit', id, text, revision });
 if (control.failEdit) throw new Error('Тестовая ошибка редактирования');
 return { text, edited_at: new Date().toISOString() };
};
dataService.createChat = async (_userId, target) => {
 control.requests.push({ kind: 'create', target: target.id });
 if (control.failCreate) throw new Error('Тестовая ошибка создания чата');
 return { id: 'story-private', type: 'personal', name: peer.name, members: [self, peer], messages: [], settings: {} };
};
function Harness() {
 const [user, setUser] = useState(self);
 const [chats, setChats] = useState(initial);
 const [queue, setQueue] = useState([]);
 const [activeStoryId, setActiveStoryId] = useState(null);
 const stories = [{ id: 'story-peer', userId: peer.id, userName: peer.name, userAvatar: 'А', media: '/code_story.png', caption: 'Тестовая история' }];
 const ui = useChatUiState(user);
 const { setActiveChatId } = ui;
 const drafts = useChatDrafts(user.id);
 control.drafts = drafts.drafts;
 const key = useRef(null); const keys = useRef({});
 control.openStory = async (existing = true) => {
  const sharedKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  keys.current['story-private'] = sharedKey; control.storyKey = sharedKey;
  if (existing) setChats(previous => [...previous.filter(chat => chat.id !== 'story-private'),
   { id: 'story-private', type: 'personal', name: peer.name, members: [self, peer], messages: [], settings: {} }]);
  setActiveStoryId('story-peer');
 };
 const typingChannel = useRef(null); const typingTimeouts = useRef({});
 const activeId = useRef(ui.activeChatId); activeId.current = ui.activeChatId;
 const [realtimeEnabled, setRealtimeEnabled] = useState(liveOutbox);
 const [, setOnline] = useState(new Set()); const [typingStatuses, setTyping] = useState({});
 control.enableRealtime = (sharedKey, personal = true) => {
  keys.current.source = sharedKey; control.realtimeEnabled = true;
  if (personal) setChats(previous => previous.map(chat => chat.id === 'source' ? { ...chat, type: 'personal' } : chat));
  setRealtimeEnabled(true);
 };
 const deletions = React.useMemo(createDeletionJournal, [user.id]);
 React.useEffect(() => { control.realtimeOwner = user.id; }, [user.id]);
 const activeChat = chats.find(chat => chat.id === ui.activeChatId);
 const outbox = useOfflineSync({ currentUser: liveOutbox ? user : null, watchConfirmedDelete: deletions.watch, noteConfirmedDelete: deletions.confirm, chats, setChats,
  e2eePrivateKeyRef: key, sharedKeysCacheRef: keys, setSharedKeysCache: noop });
 const actions = useChatActions({ currentUser: user, chats, setChats, activeChatId: ui.activeChatId,
  noteConfirmedDelete: deletions.confirm, watchConfirmedDelete: deletions.watch,
  setActiveChatId: ui.setActiveChatId, fetchChats: noop, enqueueOfflineMessage: liveOutbox ? outbox.enqueueOfflineMessage : async (item) => { setQueue((previous) => [...previous, item]); return true; },
  e2eePrivateKeyRef: key, sharedKeysCacheRef: keys, setSharedKeysCache: noop });
 useChatRealtime({ currentUser: realtimeEnabled ? user : null, chats, realtimeChatIds: 'source', setChats,
  noteConfirmedDelete: deletions.confirm, watchConfirmedDelete: deletions.watch,
  noteEditReceipt: actions.noteEditReceipt, noteSendReceipt: actions.noteSendReceipt, fetchChats: noop, fetchStories: noop, loadActiveChatMessages: noop, markMessagesAsRead: noop, setSharedKeysCache: noop,
  e2eePrivateKeyRef: key, sharedKeysCacheRef: keys, activeChatIdRef: activeId, setActiveChatId,
  setOnlineUsers: setOnline, setTypingStatuses: setTyping, typingChannelRef: typingChannel, typingTimeoutsRef: typingTimeouts });
 React.useEffect(() => { setActiveChatId('source'); }, [setActiveChatId]);
 React.useEffect(() => { localStorage.setItem('operations-messages', JSON.stringify(chats)); }, [chats]);
 control.select = ui.setActiveChatId; control.setUser = setUser; control.chats = chats; control.queue = liveOutbox ? outbox.offlineQueue : queue;
 if (liveOutbox) control.sync = outbox.syncOfflineMessages;
 if (liveOutbox) control.sendAttachment = blob => actions.sendMessage('Подпись', null, null, blob, 'image');
 control.evictMessage = (chatId, id) => setChats(previous => previous.map(chat => chat.id !== chatId ? chat : {
  ...chat, messages: chat.messages.filter(row => row.id !== id)
 }));
 control.removeSaved = () => setChats(previous => previous.filter(chat => chat.id !== 'saved'));
 const value = { ...ui, ...actions, ...drafts, currentUser: user, chats, setChats, activeChat,
  toggleReaction: (...args) => { control.lastReaction = actions.toggleReaction(...args); return control.lastReaction; },
  openSavedMessages: async (...args) => {
   if (control.holdSaved) await new Promise(resolve => { control.releaseSaved = resolve; });
   return actions.openSavedMessages(...args);
  },
  acknowledgeDraft: async (...args) => { await drafts.acknowledgeDraft(...args); control.acknowledged++; },
  renderAvatar, getChatStatus: () => 'Группа', onlineUsers: new Set(), stories, activeStoryId, setActiveStoryId, typingStatuses,
  installedStickers: [{ id:'local', title:'Тест', name:'test', stickers:[
   {id:'star', emoji:'⭐', filePath:location.origin + '/code_story.png'}] }], sendTypingStatus: (chatId, typing) => (control.typingEvents ||= []).push([user.id, chatId, typing]), viewStory: noop, isOnline: true, isChatLoading: {},
  historyLoadStatus: {}, messagePagination: {}, loadOlderMessages: noop, isSyncing: {} };
 return <AuthContext.Provider value={{ currentUser: user }}><E2EEContext.Provider value={{ sharedKeysCache: {}, setSharedKeysCache: noop, e2eePrivateKey: null }}>
  <ChatContext.Provider value={value}><div className={`app-container${activeChat ? ' active-chat-selected' : ''}`}><Sidebar/><ChatArea/></div><StoryViewer/></ChatContext.Provider>
 </E2EEContext.Provider></AuthContext.Provider>;
}
createRoot(document.getElementById('root')).render(<Harness/>);
