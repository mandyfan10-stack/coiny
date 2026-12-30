import { isUnreadIncoming } from '../utils/chatReadState.js';
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { useChat } from '../context/ChatContext';
import { dataService } from '../services/dataLayer';
import { Menu, Search, ArrowLeft, Pencil, Pin, VolumeX, MessageSquarePlus, Eye, Plus, Lock, WifiOff } from 'lucide-react';
import { isSavedMessagesChat } from '../utils/savedMessages';
import { chatAvatarFallback, personAvatarFallback } from '../context/chat/avatarFallback';
import { triggerHaptic } from '../hooks/useMessageTouch';
import IconButton from './ui/IconButton';
import SearchField from './ui/SearchField';
import Avatar from './ui/Avatar';
import './Sidebar.css';


export default function Sidebar() {
  const {
    chats,
    drafts = {},
    onlineUsers,
    activeChatId,
    setActiveChatId,
    searchQuery,
    setSearchQuery,
    isChatListSearchOpen: isSearchOpen,
    setIsChatListSearchOpen: setIsSearchOpen,
    activeFolder,
    setActiveFolder,
    stories,
    viewStory,
    currentUser,
    setIsNewChatOpen,
    typingStatuses,
    setIsCreateStoryOpen,
    setIsDrawerOpen,
    setNewChatModalTab,
    renderAvatar,
    createChat,
    setIsInfoOpen,
    isOnline, isDrawerOpen, isSettingsOpen, isNewChatOpen, isInfoOpen, activeStoryId, isCreateStoryOpen
  } = useChat();

  const [globalResults, setGlobalResults] = useState([]);
  const [searchFailed, setSearchFailed] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [globalLoading, setGlobalLoading] = useState(false);
  const [showMyStoriesMenu, setShowMyStoriesMenu] = useState(false);
  const [openingProfileId, setOpeningProfileId] = useState(null);
  const [openFailed, setOpenFailed] = useState(false);
  const pendingProfile = useRef(null);
  // A → B → A changes navigation intent, not the identity of the in-flight create.
  // Never reuse another account visit's request.
  const profileOpensRef = useRef(new Map());
  useLayoutEffect(() => {
    return () => { profileOpensRef.current = new Map(); };
  }, [currentUser?.id]);
  const covered = Boolean(isDrawerOpen || isSettingsOpen || isNewChatOpen || isInfoOpen || activeStoryId || isCreateStoryOpen);
  useLayoutEffect(() => {
    setOpeningProfileId(null);
    setOpenFailed(false);
    return () => { pendingProfile.current = null; };
  }, [searchQuery, currentUser?.id, activeChatId, activeFolder, isSearchOpen, covered]);

  const selectLocalChat = useCallback(id => {
    pendingProfile.current = null; // Includes re-selecting the already active row.
    setOpeningProfileId(null);
    setOpenFailed(false);
    setActiveChatId(id);
  }, [setActiveChatId]);
  const wasSearchOpenRef = useRef(false);
  const searchInputRef = useRef(null);
  const searchToggleRef = useRef(null);
  const storiesTrayRef = useRef(null);

  useEffect(() => {
    const isMobile = window.matchMedia('(max-width: 768px)').matches;
    if (!isMobile || !activeChatId) {
      if (isSearchOpen) searchInputRef.current?.focus({ preventScroll: true });
      else if (wasSearchOpenRef.current && isMobile) searchToggleRef.current?.focus({ preventScroll: true });
    }
    wasSearchOpenRef.current = isSearchOpen;
  }, [isSearchOpen, activeChatId]);

  const closeSearch = () => {
    setSearchQuery('');
    setIsSearchOpen(false);
  };
  const openNewChat = () => {
    triggerHaptic(8);
    setNewChatModalTab('personal');
    setIsNewChatOpen(true);
  };

  // Translate vertical wheel scroll to horizontal scroll on stories tray
  useEffect(() => {
    const el = storiesTrayRef.current;
    if (!el) return;
    const handleWheel = (e) => {
      if (e.deltaY !== 0) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
    };
  }, []);

  useEffect(() => {
    const handleOutsideClick = () => {
      setShowMyStoriesMenu(false);
    };
    window.addEventListener('click', handleOutsideClick);
    return () => {
      window.removeEventListener('click', handleOutsideClick);
    };
  }, []);

  // Debounced global profile search
  useEffect(() => {
    const cleanQuery = searchQuery.trim().replace(/^@+/, '');
    setSearchFailed(false);
    if (!currentUser || cleanQuery.length < 2) {
      setGlobalResults([]);
      setGlobalLoading(false);
      return undefined;
    }

    const controller = new AbortController();
    let cancelled = false;
    setGlobalLoading(true);
    const delayDebounceFn = setTimeout(async () => {
      try {
        const profiles = await dataService.searchProfiles(cleanQuery, currentUser.id, 10, controller.signal);
        if (!cancelled) setGlobalResults(profiles);
      } catch (error) {
        if (!controller.signal.aborted) console.error('Global search failed:', error);
        if (!cancelled) { setGlobalResults([]); setSearchFailed(true); }
      } finally {
        if (!cancelled) setGlobalLoading(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(delayDebounceFn);
      controller.abort();
    };
  }, [searchQuery, currentUser, searchAttempt]);
  const handleSelectGlobalUser = async (user) => {
    if (pendingProfile.current?.profileId === user.id) return;
    const request = { profileId: user.id };
    pendingProfile.current = request;
    setOpenFailed(false);
    const existingChat = chats.find(chat => (
      chat.type === 'personal' && chat.members?.some(member => member.id === user.id)
    ));
    if (existingChat) {
      pendingProfile.current = null;
      setOpeningProfileId(null);
      setActiveChatId(existingChat.id);
      setIsInfoOpen(true);
      setSearchQuery('');
      setGlobalResults([]);
      return;
    }
    setOpeningProfileId(user.id);
    try {
      // The action keeps an accepted chat in the list. Only a current click may navigate.
      const profileOpens = profileOpensRef.current;
      let opening = profileOpens.get(user.id);
      if (!opening) {
        opening = createChat(user, 'personal', [], { activate: false, throwOnError: true })
          .finally(() => profileOpens.delete(user.id));
        profileOpens.set(user.id, opening);
      }
      const chat = await opening;
      if (pendingProfile.current !== request) return;
      if (chat) {
        setActiveChatId(chat.id);
        setIsInfoOpen(true);
        setSearchQuery('');
        setGlobalResults([]);
      } else setOpenFailed(true);
    } catch {
      if (pendingProfile.current === request) setOpenFailed(true);
    } finally {
      if (pendingProfile.current === request) {
        pendingProfile.current = null;
        setOpeningProfileId(null);
      }
    }
  };

  // Filter chats by folder and query
  const localQuery = searchQuery.trim().replace(/^@+/, '').toLowerCase();
  const sortedChats = React.useMemo(() => {
    const filtered = chats.filter(chat => {
      if (activeFolder === 'personal' && chat.type !== 'personal') return false;
      if (activeFolder === 'groups' && chat.type !== 'group') return false;
      if (activeFolder === 'channels' && chat.type !== 'channel') return false;
      return !localQuery || chat.name.toLowerCase().includes(localQuery)
        || chat.username?.toLowerCase().includes(localQuery)
        || chat.messages.some(m => typeof m.text === 'string' && m.text.toLowerCase().includes(localQuery));
    });
    return filtered.sort((a, b) => {
      if (a.pinned && !b.pinned) return -1;
      if (!a.pinned && b.pinned) return 1;
      const left = a.messages[a.messages.length - 1];
      const right = b.messages[b.messages.length - 1];
      if (!left || !right) return Number(Boolean(right)) - Number(Boolean(left));
      return new Date(right.timestamp) - new Date(left.timestamp);
    });
  }, [chats, activeFolder, localQuery]);

  // One formatter per render still follows the browser's current language and zone.
  const timeFormatter = sortedChats.length
    ? new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' }) : null;

  return (
    <aside className="sidebar" aria-label="Чаты">
      {/* Top Header */}
      <div className={`sidebar-header ${isSearchOpen ? 'searching' : ''}`}>
        <IconButton
          label="Настройки"
          className="menu-btn sidebar-menu-trigger"
          onClick={() => {
            triggerHaptic(8);
            setIsDrawerOpen(true);
          }}
        >
          <Menu size={22} />
        </IconButton>
        <IconButton label="Закрыть поиск чатов" className="sidebar-search-back" onClick={closeSearch}><ArrowLeft size={22} /></IconButton>
        <span className="sidebar-brand">Coiny</span>
        <SearchField
          label="Поиск чатов и сообщений"
          className="search-container sidebar-search"
          inputRef={searchInputRef}
          placeholder="Поиск"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') closeSearch(); }}
        />
        <IconButton ref={searchToggleRef} label="Поиск чатов" className="sidebar-search-toggle" onClick={() => setIsSearchOpen(true)} aria-expanded={isSearchOpen}><Search size={22} /></IconButton>
        <IconButton
          label="Новый чат"
          className="menu-btn sidebar-new-chat"
          onClick={openNewChat}
        >
          <MessageSquarePlus size={22} />
        </IconButton>
      </div>
      {!isOnline && (
        <div className="offline-banner" style={{ padding: '6px 12px', fontSize: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
          <WifiOff size={14} className="offline-banner-icon" />
          <span>Соединение потеряно...</span>
        </div>
      )}

      {/* Folders Navigation */}
      <div className="folders-nav">
        {[
          { id: 'all', name: 'Все' },
          { id: 'personal', name: 'Личные' },
          { id: 'groups', name: 'Группы' },
          { id: 'channels', name: 'Каналы' }
        ].map(folder => (
          <button
            type="button"
            key={folder.id}
            className={`folder-tab ${activeFolder === folder.id ? 'active' : ''}`}
            aria-pressed={activeFolder === folder.id}
            onClick={() => {
              triggerHaptic(6);
              setActiveFolder(folder.id);
            }}
          >
            <span>{folder.name}</span>
          </button>
        ))}
      </div>

      {/* Stories Tray */}
      <div className="stories-tray" ref={storiesTrayRef}>
        {(() => {
          const myStoriesList = stories.filter(s => s.userId === currentUser?.id);
          const hasMyStories = myStoriesList.length > 0;
          const hasUnviewedMyStories = myStoriesList.some(s => !s.viewed);

          return (
            <button
              type="button"
              className="story-item current-user-story"
              aria-label="Моя история"
              onClick={(e) => {
                e.stopPropagation();
                triggerHaptic(10);
                if (hasMyStories) {
                  setShowMyStoriesMenu(prev => !prev);
                } else {
                  setIsCreateStoryOpen(true);
                }
              }}
            >
              <span className={`story-avatar-wrapper ${hasMyStories ? (hasUnviewedMyStories ? 'unviewed' : 'viewed') : 'plus-icon'}`}>
                <span className="story-avatar-initials">{renderAvatar(currentUser?.avatar, personAvatarFallback(currentUser))}</span>
              </span>
              <span className="story-username">Моя история</span>
            </button>
          );
        })()}

        {(() => {
          const otherStories = stories.filter(s => s.userId !== currentUser?.id);
          const groupedStories = [];
          const seenUsers = new Set();

          for (const story of otherStories) {
            if (!seenUsers.has(story.userId)) {
              seenUsers.add(story.userId);
              const userStories = otherStories.filter(s => s.userId === story.userId);
              const hasUnviewed = userStories.some(s => !s.viewed);
              const storyToOpen = userStories.find(s => !s.viewed) || userStories[0];

              groupedStories.push({
                ...story,
                hasUnviewed,
                storyToOpenId: storyToOpen.id
              });
            }
          }

          return groupedStories.map(story => (
            <button
              type="button"
              key={story.userId}
              className={`story-item ${story.hasUnviewed ? 'unviewed' : 'viewed'}`}
              aria-label={`История ${story.userName}`}
              onClick={() => {
                triggerHaptic(8);
                viewStory(story.storyToOpenId);
              }}
            >
              <span className="story-avatar-wrapper">
                <span className="story-avatar-initials">{renderAvatar(story.userAvatar, personAvatarFallback(story))}</span>
              </span>
              <span className="story-username">{story.userName}</span>
            </button>
          ));
        })()}
      </div>

      {/* Chat List */}
      <div className="chat-list">
        {searchQuery.trim() !== '' && (
          <div className="search-section-header" style={{ padding: '8px 16px 4px 16px', fontSize: '11px', fontWeight: '600', color: 'var(--accent-color)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Чаты и контакты
          </div>
        )}

        {sortedChats.length === 0 ? (
          <div className="no-chats" style={{ padding: '20px 16px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '13px' }}>Ничего не найдено</div>
        ) : (
          sortedChats.map(chat => {
            const last = chat.messages[chat.messages.length - 1];
            const clock = last && new Date(last.timestamp);
            const timeLabel = !clock ? '' : Number.isNaN(clock.getTime()) ? clock.toString() : timeFormatter.format(clock);
            const peer = chat.type === 'personal' ? chat.members?.find(m => m.id !== currentUser?.id) : null;
            return <ChatListRow key={chat.id} chat={chat} viewerId={currentUser?.id}
              isActive={activeChatId === chat.id} isOnline={Boolean(peer && onlineUsers.has(peer.id))}
              draftText={drafts[chat.id]?.text} typingStatus={typingStatuses[chat.id]} timeLabel={timeLabel}
              renderAvatar={renderAvatar} setActiveChatId={selectLocalChat} />;
          })
        )}

        {searchQuery.trim() !== '' && (
          <>
            <div className="search-section-header" style={{ padding: '16px 16px 4px 16px', borderTop: '1px solid var(--border-color)', marginTop: '8px', fontSize: '11px', fontWeight: '600', color: 'var(--accent-color)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
              Глобальный поиск
            </div>

            {openFailed && <div className="search-status search-failure" role="alert">Не удалось открыть личный чат. Повторите попытку.</div>}
            {globalLoading ? (
              <div className="search-status" style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 16px', color: 'var(--text-secondary)', fontSize: '13px' }}>
                <div className="spinner" style={{ width: '16px', height: '16px', border: '2px solid var(--border-color)', borderTopColor: 'var(--accent-color)', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
                <span>Ищем в сети...</span>
              </div>
            ) : searchFailed ? (
              <div className="search-status search-failure">
                <span role="alert">Не удалось выполнить поиск.</span>
                <button type="button" onClick={() => setSearchAttempt(n => n + 1)}>Повторить поиск</button>
              </div>
            ) : globalResults.length === 0 ? (
              <div className="no-chats" style={{ padding: '12px 16px', color: 'var(--text-secondary)', fontSize: '13px' }}>
                {searchQuery.trim().replace(/^@+/, '').length < 2 ? 'Введите не менее 2 символов' : 'Пользователи не найдены'}
              </div>
            ) : (
              globalResults.map(user => (
                <button
                  type="button"
                  key={user.id}
                  className="chat-item global-search-result"
                  onClick={() => handleSelectGlobalUser(user)}
                  disabled={openingProfileId === user.id}
                >
                  <Avatar className="chat-avatar">{renderAvatar(user.avatar, personAvatarFallback(user))}</Avatar>
                  <div className="chat-info-block">
                    <div className="chat-info-header">
                      <span className="chat-name">{user.display_name || user.username}</span>
                    </div>
                    <div className="chat-info-body">
                      <p className="chat-last-message" style={{ color: 'var(--accent-color)' }}>
                        @{user.username}
                      </p>
                    </div>
                  </div>
                </button>
              ))
            )}
          </>
        )}
      </div>

      <IconButton label="Создать чат" variant="primary" className="sidebar-compose-button" onClick={openNewChat}><Pencil size={24} /></IconButton>

      {showMyStoriesMenu && (() => {
        const myStoriesList = stories.filter(s => s.userId === currentUser?.id);
        return (
          <div className="my-stories-dropdown" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="my-stories-dropdown-btn"
              onClick={() => {
                setShowMyStoriesMenu(false);
                const storyToOpen = myStoriesList.find(s => !s.viewed) || myStoriesList[0];
                if (storyToOpen) viewStory(storyToOpen.id);
              }}
            >
              <Eye size={16} /> Посмотреть
            </button>
            <button
              type="button"
              className="my-stories-dropdown-btn"
              onClick={() => {
                setShowMyStoriesMenu(false);
                setIsCreateStoryOpen(true);
              }}
            >
              <Plus size={16} /> Добавить
            </button>
          </div>
        );
      })()}
    </aside>
  );
}

// Keep unaffected rows mounted and skip their avatar, badges and message preview
// work on single-chat updates. Pass row-specific state, not the entire drafts or presence collection.
const ChatListRow = React.memo(function ChatListRow({
  chat, viewerId, isActive, isOnline, draftText, typingStatus, timeLabel, renderAvatar, setActiveChatId
}) {
  const lastMsg = chat.messages[chat.messages.length - 1];
  const unreadCount = typeof chat.unread_count === 'number'
    ? chat.unread_count
    : (Array.isArray(chat.messages) ? chat.messages : []).filter(
        m => isUnreadIncoming(m, viewerId)
      ).length;
  const typingUsers = typingStatus ? Object.values(typingStatus) : [];
  const isTypingText = typingUsers.length > 0
    ? `${typingUsers.join(', ')} ${typingUsers.length > 1 ? 'печатают' : 'печатает'}...`
    : null;
  return (
    <button
      type="button"
      className={`chat-item ${isActive ? 'active' : ''}`}
      aria-current={isActive ? 'page' : undefined}
      data-chat-id={chat.id}
      data-chat-username={chat.username || undefined}
      onClick={() => {
        triggerHaptic(8);
        setActiveChatId(chat.id);
      }}
    >
      {/* Avatar */}
      <Avatar className="chat-avatar">
        {renderAvatar(chat.avatar, chatAvatarFallback(chat))}
        {isOnline && <span className="online-badge" />}
      </Avatar>

      <div className="chat-info-block">
        <div className="chat-info-header">
          <span className="chat-name">
            <span className="chat-name-label">{chat.name}</span>
            {chat.type === 'personal' && !isSavedMessagesChat(chat, viewerId) && (
              <Lock size={12} className="e2ee-sidebar-lock-icon" aria-label="Сквозное шифрование" />
            )}
          </span>
          <span className="chat-time">
            {timeLabel}
          </span>
        </div>

        <div className="chat-info-body">
          <p className="chat-last-message">
            {draftText ? <span><span className="draft-label">Черновик: </span>{draftText}</span> : isTypingText ? (
              <span className="typing-indicator-sidebar">{isTypingText}</span>
            ) : lastMsg ? (
              <>
                {(lastMsg.senderId === viewerId || lastMsg.senderId === 'current') && <span className="you-prefix">Вы: </span>}
                {lastMsg.text}
              </>
            ) : (
              <span className="empty-chat-msg">Нет сообщений</span>
            )}
          </p>

          <div className="chat-badges">
            {!(isSavedMessagesChat(chat, viewerId) && !lastMsg) && !chat.notifications && (
              <VolumeX size={14} className="mute-icon" />
            )}
            {!(isSavedMessagesChat(chat, viewerId) && !lastMsg) && chat.pinned && (
              <Pin size={14} className="pinned-icon" />
            )}
            {unreadCount > 0 && (
              <span className="unread-badge">{unreadCount}</span>
            )}
          </div>
        </div>
      </div>
    </button>
  );
});
