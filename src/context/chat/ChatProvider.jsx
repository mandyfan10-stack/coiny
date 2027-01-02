import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../AuthContext';
import { useE2EE } from '../E2EEContext';
import { dataService } from '../../services/dataLayer';
import { formatLastSeen } from '../../utils/formatLastSeen';
import { renderAvatar as renderAvatarView } from './renderAvatar';
import { useChatUiState } from './useChatUiState';
import { useOfflineSync } from './useOfflineSync';
import { useStickers } from './useStickers';
import { useStories } from './useStories';
import { usePresence } from './usePresence';
import { useTyping } from './useTyping';
import { useChatLoader } from './useChatLoader';
import { useChatActions } from './useChatActions';
import { useChatRealtime } from './useChatRealtime';
import { useChatDrafts } from './useChatDrafts';
import { useChatNotifications } from './useChatNotifications';

const ChatContext = createContext();
const EMPTY_CHATS = [];

export { formatLastSeen };
export { ChatContext };

export const ChatProvider = ({ children }) => {
  const { currentUser } = useAuth();
  const { e2eePrivateKey, sharedKeysCache, setSharedKeysCache } = useE2EE();

  const userId = currentUser?.id ?? null;
  const chatSessionRef = useRef({ userId });
  if (chatSessionRef.current.userId !== userId) chatSessionRef.current = { userId };
  const chatSession = chatSessionRef.current;
  const isCurrentSession = useCallback(() => chatSessionRef.current === chatSession, [chatSession]);
  const [chatState, setChatState] = useState(() => ({ session: chatSession, values: [] }));
  // A new session must never render the previous account's chats, even before
  // effects run or its first chat-list request completes.
  const chats = chatState.session === chatSession ? chatState.values : EMPTY_CHATS;
  const setChats = useCallback((updater) => {
    if (chatSessionRef.current !== chatSession) return;
    setChatState((previous) => {
      if (chatSessionRef.current !== chatSession) return previous;
      const values = previous.session === chatSession ? previous.values : EMPTY_CHATS;
      const next = typeof updater === 'function' ? updater(values) : updater;
      return previous.session === chatSession && next === values
        ? previous : { session: chatSession, values: next };
    });
  }, [chatSession]);
  const setChatNotifications = useChatNotifications({ currentUserId: userId, isCurrentSession, setChats });
  const drafts = useChatDrafts(currentUser?.id);
  const ui = useChatUiState(currentUser);
  const { activeChatId, setActiveChatId } = ui;
  const activeChat = chats.find((c) => c.id === activeChatId);

  useEffect(() => {
    setChats([]);
    setActiveChatId(null);
  }, [chatSession, setChats, setActiveChatId]);

  const chatsRef = useRef(chats);
  const sharedKeysCacheRef = useRef(sharedKeysCache);
  const e2eePrivateKeyRef = useRef(e2eePrivateKey);
  const activeChatIdRef = useRef(activeChatId);

  useEffect(() => { chatsRef.current = chats; }, [chats]);
  useEffect(() => { sharedKeysCacheRef.current = sharedKeysCache; }, [sharedKeysCache]);
  useEffect(() => { e2eePrivateKeyRef.current = e2eePrivateKey; }, [e2eePrivateKey]);
  useEffect(() => { activeChatIdRef.current = activeChatId; }, [activeChatId]);

  const stickers = useStickers(currentUser);
  const stories = useStories(currentUser);
  const presence = usePresence(currentUser);
  const typing = useTyping(currentUser);

  const loader = useChatLoader({
    currentUser,
    setChats,
    chatsRef,
    e2eePrivateKeyRef,
    sharedKeysCacheRef,
    setSharedKeysCache,
    activeChatId,
    e2eePrivateKey
  });

  const offline = useOfflineSync({
    currentUser,
    watchConfirmedDelete: loader.watchConfirmedDelete,
    noteConfirmedDelete: loader.noteConfirmedDelete,
    chats,
    setChats,
    e2eePrivateKeyRef,
    sharedKeysCacheRef,
    setSharedKeysCache
  });

  const actions = useChatActions({
    currentUser,
    chats,
    setChats,
    activeChatId,
    setActiveChatId,
    activeChat,
    fetchChats: loader.fetchChats,
    noteConfirmedDelete: loader.noteConfirmedDelete,
    watchConfirmedDelete: loader.watchConfirmedDelete,
    enqueueOfflineMessage: offline.enqueueOfflineMessage,
    e2eePrivateKeyRef,
    sharedKeysCacheRef,
    setSharedKeysCache
  });

  useChatRealtime({
    currentUser,
    chats,
    realtimeChatIds: chats.map((chat) => chat.id).sort().join(','),
    setChats,
    fetchChats: loader.fetchChats,
    noteConfirmedDelete: loader.noteConfirmedDelete,
    watchConfirmedDelete: loader.watchConfirmedDelete,
    noteSendReceipt: actions.noteSendReceipt,
    noteEditReceipt: actions.noteEditReceipt,
    fetchStories: stories.fetchStories,
    loadActiveChatMessages: loader.loadActiveChatMessages,
    setSharedKeysCache,
    e2eePrivateKeyRef,
    sharedKeysCacheRef,
    activeChatIdRef,
    setActiveChatId,
    setOnlineUsers: presence.setOnlineUsers,
    setTypingStatuses: typing.setTypingStatuses,
    typingChannelRef: typing.typingChannelRef,
    typingTimeoutsRef: typing.typingTimeoutsRef
  });

  // Persist mock chats
  useEffect(() => {
    if (!dataService.isLive() && currentUser && chats.length > 0) {
      localStorage.setItem('tg-chats-mock', JSON.stringify(chats));
    }
  }, [chats, currentUser]);

  const renderAvatar = useCallback((avatar, fallback = '👤') => renderAvatarView(avatar, fallback), []);

  const openUserProfile = useCallback(async (userProfile) => {
    if (!userProfile) return null;
    const profileId = userProfile.id || userProfile.profile_id;
    if (!profileId || profileId === currentUser?.id || profileId === 'current') {
      ui.openSettings('profile');
      return null;
    }
    const chat = await actions.createChat(userProfile, 'personal');
    if (chat) {
      ui.setIsInfoOpen(true);
    }
    return chat;
  }, [actions, currentUser, ui]);

  return (
    <ChatContext.Provider value={{
      getChatStatus: presence.getChatStatus,
      onlineUsers: presence.onlineUsers,
      currentUser,
      chats,
      setChats,
      fetchChats: loader.fetchChats,
      setChatNotifications,
      activeChatId,
      setActiveChatId,
      activeChat,
      sendMessage: actions.sendMessage,
      sendStoryReply: actions.sendStoryReply,
      editMessage: actions.editMessage,
      forwardMessages: actions.forwardMessages,
      ...drafts,
      createChat: actions.createChat,
      joinChatByInvite: actions.joinChatByInvite,
      openSavedMessages: actions.openSavedMessages,
      openUserProfile,
      deleteMessage: actions.deleteMessage,
      toggleReaction: actions.toggleReaction,
      stories: stories.stories,
      activeStoryId: stories.activeStoryId,
      setActiveStoryId: stories.setActiveStoryId,
      viewStory: stories.viewStory,
      publishStory: stories.publishStory,
      deleteStory: stories.deleteStory,
      searchQuery: ui.searchQuery,
      setSearchQuery: ui.setSearchQuery,
      isChatListSearchOpen: ui.isChatListSearchOpen,
      setIsChatListSearchOpen: ui.setIsChatListSearchOpen,
      activeFolder: ui.activeFolder,
      setActiveFolder: ui.setActiveFolder,
      isSettingsOpen: ui.isSettingsOpen,
      setIsSettingsOpen: ui.setIsSettingsOpen,
      openSettings: ui.openSettings,
      registerSettingsBackHandler: ui.registerSettingsBackHandler,
      isInfoOpen: ui.isInfoOpen,
      setIsInfoOpen: ui.setIsInfoOpen,
      isNewChatOpen: ui.isNewChatOpen,
      setIsNewChatOpen: ui.setIsNewChatOpen,
      isCreateStoryOpen: ui.isCreateStoryOpen,
      setIsCreateStoryOpen: ui.setIsCreateStoryOpen,
      isDrawerOpen: ui.isDrawerOpen,
      setIsDrawerOpen: ui.setIsDrawerOpen,
      isDarkMode: ui.isDarkMode,
      setIsDarkMode: ui.setIsDarkMode,
      settingsTab: ui.settingsTab,
      setSettingsTab: ui.setSettingsTab,
      newChatModalTab: ui.newChatModalTab,
      setNewChatModalTab: ui.setNewChatModalTab,
      renderAvatar,
      theme: ui.theme,
      setTheme: ui.setTheme,
      wallpaper: ui.wallpaper,
      setWallpaper: ui.setWallpaper,
      updateChatAvatar: actions.updateChatAvatar,
      updateChatSettings: actions.updateChatSettings,
      typingStatuses: typing.typingStatuses,
      sendTypingStatus: typing.sendTypingStatus,
      markMessagesAsRead: actions.markMessagesAsRead,
      deleteChat: actions.deleteChat,
      clearChatMessages: actions.clearChatMessages,
      installedStickers: stickers.installedStickers,
      importStickerPack: stickers.importStickerPack,
      addMemberToChat: actions.addMemberToChat,
      toggleMemberRole: actions.toggleMemberRole,
      isOnline: offline.isOnline,
      retrySendMessage: offline.retrySendMessage,
      deleteFailedMessage: offline.deleteFailedMessage,
      loadActiveChatMessages: loader.loadActiveChatMessages,
      loadOlderMessages: loader.loadOlderMessages,
      messagePagination: loader.messagePagination,
      isChatLoading: loader.isChatLoading,
      historyLoadStatus: loader.historyLoadStatus,
      isSyncing: loader.isSyncing
    }}>
      {children}
    </ChatContext.Provider>
  );
};

export const useChat = () => useContext(ChatContext);
