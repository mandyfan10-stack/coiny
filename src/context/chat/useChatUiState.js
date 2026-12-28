import { useState, useEffect, useCallback, useRef } from 'react';
import { triggerHaptic } from '../../hooks/useMessageTouch.js';
import { normalizeSettingsSection } from '../../utils/settingsNavigation.js';

/**
 * UI chrome state: folders, modals, theme, wallpaper, dark mode.
 */
export function useChatUiState(currentUser) {
  const [activeChatId, setActiveChatId] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isChatListSearchOpen, setIsChatListSearchOpen] = useState(false);
  const [activeFolder, setActiveFolder] = useState('all');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isInfoOpen, setIsInfoOpen] = useState(false);
  const [isNewChatOpen, setIsNewChatOpen] = useState(false);
  const [isCreateStoryOpen, setIsCreateStoryOpen] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isDarkMode, setIsDarkMode] = useState(() => localStorage.getItem('coingram-dark-mode') !== 'false');
  const [theme, setTheme] = useState(() => {
    return localStorage.getItem('coingram-theme') || 'telegram-blue';
  });
  const [wallpaper, setWallpaper] = useState(() => {
    const saved = localStorage.getItem('coingram-wallpaper');
    const deprecatedPresets = ['cyber', 'sunset', 'space', 'mint', 'default'];
    return (saved && !deprecatedPresets.includes(saved)) ? saved : 'classic';
  });
  const [settingsTab, setSettingsTab] = useState(null);
  const settingsBackHandlerRef = useRef(null);
  const openSettings = useCallback((section) => {
    setSettingsTab(normalizeSettingsSection(section));
    setIsSettingsOpen(true);
  }, []);
  const registerSettingsBackHandler = useCallback((handler) => {
    settingsBackHandlerRef.current = handler;
    return () => { settingsBackHandlerRef.current = null; };
  }, []);
  const [newChatModalTab, setNewChatModalTab] = useState('personal');

  useEffect(() => {
    setIsChatListSearchOpen(false);
    setSearchQuery('');
  }, [currentUser?.id]);

  // Synchronize wallpaper and theme when currentUser profile updates/loads
  useEffect(() => {
    if (currentUser?.wallpaper) {
      const deprecatedPresets = ['cyber', 'sunset', 'space', 'mint', 'default'];
      const isDeprecated = deprecatedPresets.includes(currentUser.wallpaper);
      const safeWp = isDeprecated ? 'classic' : currentUser.wallpaper;
      if (isDeprecated) {
        setWallpaper('classic');
      } else {
        setWallpaper(currentUser.wallpaper);
      }
      localStorage.setItem('coingram-wallpaper', safeWp);
    }
  }, [currentUser?.wallpaper]);

  useEffect(() => {
    if (currentUser?.theme) {
      setTheme(currentUser.theme);
      localStorage.setItem('coingram-theme', currentUser.theme);
    }
  }, [currentUser?.theme]);

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.remove('theme-light');
    } else {
      document.documentElement.classList.add('theme-light');
    }
    localStorage.setItem('coingram-dark-mode', isDarkMode ? 'true' : 'false');
    localStorage.setItem('coingram-theme', theme);

    let classes = document.documentElement.className.split(' ').filter((c) => c === 'theme-light');
    classes.push(`theme-${theme}`);
    document.documentElement.className = classes.join(' ').trim();
  }, [theme, isDarkMode]);

  useEffect(() => {
    document.documentElement.setAttribute('data-wallpaper', wallpaper);
    localStorage.setItem('coingram-wallpaper', wallpaper);
  }, [wallpaper]);

  // Global Android / Browser back gesture handler
  useEffect(() => {
    if (typeof window === 'undefined') return;

    window.handleAndroidBackButton = () => {
      const forwardClose = document.querySelector('.forward-dialog button[aria-label="Закрыть пересылку"]');
      if (forwardClose instanceof HTMLElement) {
        forwardClose.click();
        return true;
      }
      // 1. Close open image preview / lightbox
      const activeImageViewerClose = document.querySelector('.chat-image-viewer-close, .image-viewer-close, .lightbox-close');
      if (activeImageViewerClose instanceof HTMLElement) {
        triggerHaptic(10);
        activeImageViewerClose.click();
        return true;
      }

      // StoryViewer remains mounted during its exit; only consume Back for the open viewer.
      const storyClose = document.querySelector('.story-viewer-overlay.open [data-story-close]');
      if (storyClose instanceof HTMLElement) {
        triggerHaptic(10);
        storyClose.click();
        return true;
      }

      // 2. Close settings modal
      if (isSettingsOpen) {
        triggerHaptic(10);
        if (settingsBackHandlerRef.current) settingsBackHandlerRef.current();
        else setIsSettingsOpen(false);
        return true;
      }

      // 3. Close side drawer / new chat / story modals
      if (isDrawerOpen) {
        triggerHaptic(10);
        setIsDrawerOpen(false);
        return true;
      }
      if (isNewChatOpen) {
        triggerHaptic(10);
        setIsNewChatOpen(false);
        return true;
      }
      if (isCreateStoryOpen) {
        triggerHaptic(10);
        setIsCreateStoryOpen(false);
        return true;
      }

      // 4. Close chat info pane
      if (isInfoOpen) {
        triggerHaptic(10);
        setIsInfoOpen(false);
        return true;
      }

      // 5. Close mobile action sheet / reaction drawer if open
      const actionSheetBackdrop = document.querySelector('.msg-actions-backdrop, .reaction-drawer-backdrop');
      if (actionSheetBackdrop instanceof HTMLElement) {
        triggerHaptic(10);
        actionSheetBackdrop.click();
        return true;
      }

      const messageOperation = document.querySelector('button[aria-label="Отменить редактирование"], .message-selection-bar button[aria-label="Отменить выбор"]');
      if (messageOperation instanceof HTMLElement) {
        messageOperation.click();
        return true;
      }

      // Dismiss the search layer without leaving the conversation or losing
      // the underlying chat-list search. The normal close action restores focus.
      const searchClose = document.querySelector('.chat-area .chat-search-close-btn');
      if (searchClose instanceof HTMLElement) {
        searchClose.click();
        return true;
      }

      // 6. Return from active chat to chat list
      if (activeChatId) {
        triggerHaptic(10);
        setActiveChatId(null);
        return true;
      }

      // 7. Mobile list search closes before Android exits the app. A search
      // underneath an active chat stays intact until we return to the list.
      if (isChatListSearchOpen && window.matchMedia('(max-width: 768px)').matches) {
        triggerHaptic(10);
        setSearchQuery('');
        setIsChatListSearchOpen(false);
        return true;
      }

      // 8. Already at root chat list -> let Android handle normal exit / minimize
      return false;
    };

    return () => {
      delete window.handleAndroidBackButton;
    };
  }, [
    isSettingsOpen,
    isDrawerOpen,
    isNewChatOpen,
    isCreateStoryOpen,
    isInfoOpen,
    activeChatId,
    isChatListSearchOpen
  ]);

  return {
    activeChatId,
    setActiveChatId,
    searchQuery,
    setSearchQuery,
    isChatListSearchOpen,
    setIsChatListSearchOpen,
    activeFolder,
    setActiveFolder,
    isSettingsOpen,
    setIsSettingsOpen,
    openSettings,
    registerSettingsBackHandler,
    isInfoOpen,
    setIsInfoOpen,
    isNewChatOpen,
    setIsNewChatOpen,
    isCreateStoryOpen,
    setIsCreateStoryOpen,
    isDrawerOpen,
    setIsDrawerOpen,
    isDarkMode,
    setIsDarkMode,
    theme,
    setTheme,
    wallpaper,
    setWallpaper,
    settingsTab,
    setSettingsTab,
    newChatModalTab,
    setNewChatModalTab
  };
}
