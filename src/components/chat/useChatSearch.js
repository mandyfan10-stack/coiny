import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clampMatchIndex, cycleMatchIndex, findMessageMatches, isFindShortcut } from './chatAreaModel.ts';

/**
 * In-chat message search: query, match navigation and the Ctrl/Cmd+F / Escape
 * hotkeys. `scrollToMessage` brings the current match into view.
 */
export default function useChatSearch({ activeChat, scrollToMessage }) {
  const activeChatId = activeChat?.id;
  const triggerRef = useRef(null);
  const inputRef = useRef(null);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);

  const matchedMessages = useMemo(
    () => findMessageMatches(activeChat?.messages, searchQuery),
    [searchQuery, activeChat?.messages],
  );

  useEffect(() => {
    const clamped = clampMatchIndex(currentMatchIndex, matchedMessages.length);
    if (clamped !== currentMatchIndex) setCurrentMatchIndex(clamped);
  }, [matchedMessages.length, currentMatchIndex]);

  const resetSearch = useCallback(() => {
    setIsSearchOpen(false);
    setSearchQuery('');
    setCurrentMatchIndex(0);
  }, []);

  useEffect(() => { resetSearch(); }, [activeChatId, resetSearch]);

  const closeSearch = useCallback(() => {
    resetSearch();
    triggerRef.current?.focus({ preventScroll: true });
  }, [resetSearch]);

  const goToMatch = useCallback((step) => {
    if (matchedMessages.length === 0) return;
    const nextIndex = cycleMatchIndex(currentMatchIndex, matchedMessages.length, step);
    setCurrentMatchIndex(nextIndex);
    scrollToMessage(matchedMessages[nextIndex]?.id);
  }, [matchedMessages, currentMatchIndex, scrollToMessage]);

  const handleNextMatch = useCallback(() => goToMatch(1), [goToMatch]);
  const handlePrevMatch = useCallback(() => goToMatch(-1), [goToMatch]);

  const handleSearchChange = useCallback((nextQuery) => {
    setSearchQuery(nextQuery);
    setCurrentMatchIndex(0);
  }, []);

  const handleToggleSearch = useCallback(() => {
    setIsSearchOpen((previous) => {
      const next = !previous;
      if (!next) {
        setSearchQuery('');
        setCurrentMatchIndex(0);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (isSearchOpen && matchedMessages[currentMatchIndex]) {
      scrollToMessage(matchedMessages[currentMatchIndex].id);
    }
  }, [isSearchOpen, currentMatchIndex, matchedMessages, scrollToMessage]);

  useEffect(() => {
    const handleGlobalKeyDown = (event) => {
      const find = isFindShortcut(event);
      if ((!find && (event.key !== 'Escape' || !isSearchOpen)) || event.defaultPrevented || event.isComposing) return;
      // These shortcuts belong to the chat, not a foreground dialog. Some
      // dialogs defer initial focus and some stay mounted (inert) on exit.
      const modalOpen = [...document.querySelectorAll('[aria-modal="true"]')].some(dialog =>
        !dialog.closest('[hidden], [inert], [aria-hidden="true"]') && dialog.getClientRects().length &&
        window.getComputedStyle(dialog).visibility === 'visible');
      if (modalOpen) return;
      if (find) {
        if (activeChatId) {
          event.preventDefault();
          // The bar may already be open while the user is drafting a message.
          // Repeated Find must move subsequent typing out of the composer.
          if (inputRef.current) {
            inputRef.current.focus({ preventScroll: true });
            inputRef.current.select();
          } else {
            setIsSearchOpen(true);
          }
        }
      } else {
        event.preventDefault();
        closeSearch();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [activeChatId, isSearchOpen, closeSearch]);

  const currentMatchId = isSearchOpen ? matchedMessages[currentMatchIndex]?.id ?? null : null;

  return {
    isSearchOpen,
    searchQuery,
    currentMatchIndex,
    matchCount: matchedMessages.length,
    currentMatchId,
    handleSearchChange,
    handleNextMatch,
    handlePrevMatch,
    triggerRef,
    inputRef,
    handleCloseSearch: closeSearch,
    handleToggleSearch,
  };
}
