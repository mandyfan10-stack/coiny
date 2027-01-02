import './Stories.css';
import React, { useEffect, useState, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { useChat } from '../context/ChatContext';
import {
  X,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Trash2,
  Plus,
  Send
} from 'lucide-react';
import useResolvedMedia from '../hooks/useResolvedMedia';
import useOverlayFocus from '../hooks/useOverlayFocus';
import { personAvatarFallback } from '../context/chat/avatarFallback';
import { triggerHaptic } from '../hooks/useMessageTouch';

function watchVisibility(notify) {
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
}
const isPageHidden = () => document.hidden;

export default function StoryViewer() {
  const {
    currentUser,
    sendStoryReply,
    stories,
    activeStoryId,
    setActiveStoryId,
    renderAvatar,
    viewStory,
    deleteStory,
    setIsCreateStoryOpen
  } = useChat();

  const [isManualPaused, setIsManualPaused] = useState(false);
  const [isHolding, setIsHolding] = useState(false);
  const [lastActiveStory, setLastActiveStory] = useState(null);
  const [mediaRetryKey, setMediaRetryKey] = useState(0);
  const [imageRenderError, setImageRenderError] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replySentFeedback, setReplySentFeedback] = useState(false);
  const [replySending, setReplySending] = useState(false);
  const [replyError, setReplyError] = useState('');
  const replyRequestRef = useRef(null);
  const replyFeedbackTimerRef = useRef(null);
  const replyScope = `${currentUser?.id}:${activeStoryId}`;
  const replyScopeRef = useRef(replyScope);
  replyScopeRef.current = replyScope;

  const pageHidden = useSyncExternalStore(watchVisibility, isPageHidden, () => false);
  const isPaused = pageHidden || isManualPaused || isHolding || replySending || Boolean(replyText);

  useEffect(() => {
    if (activeStoryId) {
      setLastActiveStory({ id: activeStoryId, owner: currentUser?.id });
    }
  }, [activeStoryId, currentUser?.id]);

  const displayStoryId = activeStoryId || (lastActiveStory?.owner === currentUser?.id ? lastActiveStory?.id : null);
  const displayStory = stories.find((s) => s.id === displayStoryId);
  const isOwnStory = displayStory?.userId === currentUser?.id;

  // Group stories by user while maintaining list order
  const groupedUsers = useMemo(() => {
    const userMap = new Map();
    for (const s of stories) {
      if (!userMap.has(s.userId)) {
        userMap.set(s.userId, []);
      }
      userMap.get(s.userId).push(s);
    }
    return Array.from(userMap.values());
  }, [stories]);

  const currentUserGroupIndex = useMemo(() => {
    if (!displayStory) return -1;
    return groupedUsers.findIndex((group) => group.some((s) => s.id === displayStory.id));
  }, [groupedUsers, displayStory]);

  const userStories = useMemo(() => {
    return displayStory ? stories.filter((s) => s.userId === displayStory.userId) : [];
  }, [displayStory, stories]);

  const activeIndexInUserStories = userStories.findIndex((s) => s.id === displayStoryId);

  const {
    url: storyMediaUrl,
    loading: storyMediaLoading,
    error: storyMediaError
  } = useResolvedMedia(displayStory?.media, null, 'image/jpeg', mediaRetryKey);

  useEffect(() => {
    setMediaRetryKey(0);
    setImageRenderError(false);
    setReplyText('');
    setReplySentFeedback(false);
    setReplySending(false);
    setReplyError('');
    replyRequestRef.current = null;
    clearTimeout(replyFeedbackTimerRef.current);
    return () => clearTimeout(replyFeedbackTimerRef.current);
  }, [displayStoryId, replyScope]);

  const retryMedia = () => {
    setImageRenderError(false);
    setMediaRetryKey((key) => key + 1);
  };

  const DURATION = 5000; // 5 seconds per story
  const timeoutRef = useRef(null);
  const startTimeRef = useRef(null);
  const remainingTimeRef = useRef(DURATION);
  const touchStartRef = useRef(null);
  const holdTimerRef = useRef(null);

  const resetTimer = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    remainingTimeRef.current = DURATION;
    startTimeRef.current = null;
  }, []);

  const handleClose = useCallback(() => {
    resetTimer();
    setIsHolding(false);
    setIsManualPaused(false);
    setActiveStoryId(null);
  }, [resetTimer, setActiveStoryId]);

  // Telegram cross-user story navigation
  const handleNext = useCallback(() => {
    triggerHaptic(6);
    if (activeIndexInUserStories < userStories.length - 1) {
      // Advance to next story of the same user
      resetTimer();
      setIsHolding(false);
      setActiveStoryId(userStories[activeIndexInUserStories + 1].id);
    } else if (currentUserGroupIndex >= 0 && currentUserGroupIndex < groupedUsers.length - 1) {
      // Advance to next user's first story
      const nextUserStories = groupedUsers[currentUserGroupIndex + 1];
      if (nextUserStories && nextUserStories.length > 0) {
        resetTimer();
        setIsHolding(false);
        const nextStory = nextUserStories.find((s) => !s.viewed) || nextUserStories[0];
        setActiveStoryId(nextStory.id);
      } else {
        handleClose();
      }
    } else {
      handleClose();
    }
  }, [
    activeIndexInUserStories,
    userStories,
    currentUserGroupIndex,
    groupedUsers,
    resetTimer,
    handleClose,
    setActiveStoryId
  ]);

  const handlePrev = useCallback(() => {
    triggerHaptic(6);
    if (activeIndexInUserStories > 0) {
      // Previous story of current user
      resetTimer();
      setIsHolding(false);
      setActiveStoryId(userStories[activeIndexInUserStories - 1].id);
    } else if (currentUserGroupIndex > 0) {
      // Previous user's last story
      const prevUserStories = groupedUsers[currentUserGroupIndex - 1];
      if (prevUserStories && prevUserStories.length > 0) {
        resetTimer();
        setIsHolding(false);
        setActiveStoryId(prevUserStories[prevUserStories.length - 1].id);
      }
    }
  }, [
    activeIndexInUserStories,
    userStories,
    currentUserGroupIndex,
    groupedUsers,
    resetTimer,
    setActiveStoryId
  ]);

  // When active story changes, reset timer
  useEffect(() => {
    resetTimer();
    setIsHolding(false);
  }, [activeStoryId, resetTimer]);

  // Timer effect for automatic playback
  useEffect(() => {
    if (
      !activeStoryId ||
      storyMediaLoading ||
      storyMediaError ||
      imageRenderError ||
      !storyMediaUrl
    ) {
      return;
    }

    if (isPaused) return;

    startTimeRef.current = Date.now();
    timeoutRef.current = setTimeout(() => {
      // A timer already in the event queue must not navigate a hidden page.
      if (!document.hidden) handleNext();
    }, remainingTimeRef.current);

    return () => {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
      if (startTimeRef.current !== null) {
        remainingTimeRef.current = Math.max(0, remainingTimeRef.current - (Date.now() - startTimeRef.current));
        startTimeRef.current = null;
      }
    };
  }, [
    activeStoryId,
    isPaused,
    storyMediaLoading,
    storyMediaError,
    imageRenderError,
    storyMediaUrl,
    handleNext
  ]);

  // Automatically mark the current story as viewed
  useEffect(() => {
    if (activeStoryId) {
      viewStory(activeStoryId);
    }
  }, [activeStoryId, viewStory]);

  const dialogRef = useRef(null);
  useOverlayFocus(Boolean(activeStoryId && displayStory), dialogRef, handleClose, '.current-user-story');

  // Keep navigation local. A focused button owns Space, and the reply field
  // owns its editing keys; Escape is handled by the overlay focus boundary.
  const handleStoryKeyDown = (e) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey ||
        e.target.closest('input, textarea, [contenteditable="true"]')) return;
    if (e.code === 'Space' && !e.target.closest('button')) {
      e.preventDefault(); setIsManualPaused(prev => !prev);
    } else if (['ArrowRight', 'l', 'L'].includes(e.key)) {
      e.preventDefault(); handleNext();
    } else if (['ArrowLeft', 'j', 'J', 'h', 'H'].includes(e.key)) {
      e.preventDefault(); handlePrev();
    }
  };

  // Pointer / Touch gestures
  const handlePointerDown = (e) => {
    if (e.target.closest('button, .story-icon-btn, .story-nav-btn, a, input, form')) {
      return;
    }

    const clientX = e.clientX ?? (e.touches && e.touches[0]?.clientX) ?? 0;
    const clientY = e.clientY ?? (e.touches && e.touches[0]?.clientY) ?? 0;
    touchStartRef.current = { x: clientX, y: clientY, time: Date.now(), isHold: false };

    if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
    holdTimerRef.current = setTimeout(() => {
      if (touchStartRef.current) {
        touchStartRef.current.isHold = true;
        setIsHolding(true);
      }
    }, 180);
  };

  const handlePointerUp = (e) => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setIsHolding(false);

    if (!touchStartRef.current) return;
    const start = touchStartRef.current;
    touchStartRef.current = null;

    const clientX = e.clientX ?? (e.changedTouches && e.changedTouches[0]?.clientX) ?? 0;
    const clientY = e.clientY ?? (e.changedTouches && e.changedTouches[0]?.clientY) ?? 0;
    const dx = clientX - start.x;
    const dy = clientY - start.y;
    const elapsed = Date.now() - start.time;

    // Horizontal swipe
    if (Math.abs(dx) > 50 && Math.abs(dy) < 80) {
      if (dx > 0) {
        handlePrev();
      } else {
        handleNext();
      }
      return;
    }

    // Quick tap (< 250ms and movement < 15px and not a hold)
    if (elapsed < 250 && Math.abs(dx) < 15 && Math.abs(dy) < 15 && !start.isHold) {
      // Pointer-up bubbles to the full-screen backdrop, but tap zones
      // belong to the visible card (narrower on desktop and in landscape).
      const rect = dialogRef.current?.getBoundingClientRect();
      if (!rect?.width || clientX < rect.left || clientX > rect.right ||
          clientY < rect.top || clientY > rect.bottom) return;

      if (clientX - rect.left < rect.width * 0.35) {
        handlePrev();
      } else {
        handleNext();
      }
    }
  };

  const handlePointerCancel = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setIsHolding(false);
    touchStartRef.current = null;
  };

  const handleDeleteStory = async (e) => {
    e.stopPropagation();
    if (!displayStory) return;
    if (window.confirm('Удалить эту историю?')) {
      triggerHaptic(18);
      const storyToDelete = displayStory.id;
      if (userStories.length > 1) {
        handleNext();
      } else {
        handleClose();
      }
      if (deleteStory) {
        await deleteStory(storyToDelete);
      }
    }
  };

  const handleSendReply = async (e) => {
    if (e) e.preventDefault();
    if (!replyText.trim() || !activeStoryId || !displayStory || replyRequestRef.current) return;
    const request = { scope: replyScope };
    replyRequestRef.current = request;
    setReplySending(true); setReplyError('');
    const isCurrent = () => replyScopeRef.current === request.scope && replyRequestRef.current === request;
    try {
      if (!sendStoryReply) throw new Error('Отправка ответа недоступна.');
      await sendStoryReply(displayStory, replyText);
      if (!isCurrent()) return;
      triggerHaptic(15);
      setReplyText(''); setReplySentFeedback(true);
      replyFeedbackTimerRef.current = setTimeout(() => {
        if (replyScopeRef.current === request.scope) setReplySentFeedback(false);
      }, 2000);
    } catch (error) {
      if (isCurrent()) setReplyError(error.message || 'Не удалось отправить ответ.');
    } finally {
      if (isCurrent()) { setReplySending(false); replyRequestRef.current = null; }
    }
  };

  if (!displayStory) return null;

  return (
    <div
      className={`story-viewer-overlay ${activeStoryId ? 'open' : ''}`}
      inert={!activeStoryId}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
    >
      {/* Background glass blur */}

      {/* Story Container */}
      <div
        className="story-container"
        ref={dialogRef} role="dialog" aria-modal="true" aria-label="Просмотр истории" tabIndex={-1}
        onKeyDown={handleStoryKeyDown}
        onPointerDown={handlePointerDown}
      >
        {/* Top Progress Bars */}
        <div className="story-progress-container">
          {userStories.map((s, idx) => {
            let statusClass = '';
            if (idx < activeIndexInUserStories) statusClass = 'filled';
            else if (idx === activeIndexInUserStories) statusClass = `active ${isPaused ? 'paused' : ''}`;

            return (
              <div key={s.id} className="story-progress-track">
                <div
                  key={`${s.id}-${displayStoryId}`}
                  className={`story-progress-fill ${statusClass}`}
                />
              </div>
            );
          })}
        </div>

        {/* Story Header */}
        <div className="story-header">
          <div className="story-user-info">
            <div className="story-user-avatar" style={{ padding: 0 }}>
              {renderAvatar(displayStory.userAvatar, personAvatarFallback(displayStory))}
            </div>
            <div className="story-user-meta">
              <span className="story-user-name">{displayStory.userName}</span>
              <span className="story-user-time">{displayStory.timestamp}</span>
            </div>
          </div>
          <div className="story-header-actions">
            <button
              type="button"
              className="story-icon-btn"
              data-overlay-initial-focus
              onClick={(e) => {
                e.stopPropagation();
                setIsManualPaused((prev) => !prev);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              aria-label={isPaused ? 'Воспроизвести' : 'Пауза'}
              title={isPaused ? 'Воспроизвести (Пробел)' : 'Пауза (Пробел)'}
            >
              {isPaused ? <Play size={18} /> : <Pause size={18} />}
            </button>
            <button
              type="button"
              className="story-icon-btn"
              onClick={(e) => {
                e.stopPropagation();
                handleClose();
              }}
              onPointerDown={(e) => e.stopPropagation()}
              data-story-close
              aria-label="Закрыть"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Next/Prev Navigation chevron buttons */}
        <div className="story-nav-triggers">
          <button
            type="button"
            className="story-nav-btn prev"
            onClick={(e) => {
              e.stopPropagation();
              handlePrev();
            }}
            onPointerDown={(e) => e.stopPropagation()}
            disabled={activeIndexInUserStories === 0 && currentUserGroupIndex === 0}
            aria-label="Предыдущая история"
          >
            <ChevronLeft size={28} />
          </button>
          <div style={{ flex: 1 }} />
          <button
            type="button"
            className="story-nav-btn next"
            onClick={(e) => {
              e.stopPropagation();
              handleNext();
            }}
            onPointerDown={(e) => e.stopPropagation()}
            aria-label="Следующая история"
          >
            <ChevronRight size={28} />
          </button>
        </div>

        {/* Story Image Content */}
        <div className="story-media-wrapper">
          {storyMediaLoading ? (
            <div className="story-media-status">
              <div className="spinner story-media-spinner" />
              <span>Загрузка истории...</span>
            </div>
          ) : storyMediaError || imageRenderError || !storyMediaUrl ? (
            <div className="story-media-status story-media-error">
              <span>История недоступна</span>
              <button type="button" onClick={retryMedia}>Повторить</button>
            </div>
          ) : (
            <img
              key={displayStoryId}
              src={storyMediaUrl}
              alt={displayStory.caption || 'История'}
              className="story-img"
              draggable="false"
              onDragStart={(e) => e.preventDefault()}
              onError={() => setImageRenderError(true)}
            />
          )}
        </div>

        {/* =========================================================
            TELEGRAM INTERACTIVE FOOTER (Captions, Replies, Owner actions)
           ========================================================= */}
        <div className={`story-footer ${isOwnStory ? 'owner-footer' : 'viewer-footer'}`}>
          {/* Caption text */}
          {displayStory.caption && (
            <p className="story-caption">{displayStory.caption}</p>
          )}

          {/* Owner controls */}
          {isOwnStory ? (
            <div className="story-owner-bar">
              <div className="story-owner-actions">
                <button
                  type="button"
                  className="story-action-btn delete-btn"
                  onClick={handleDeleteStory}
                  onPointerDown={(e) => e.stopPropagation()}
                  title="Удалить историю"
                >
                  <Trash2 size={16} />
                  <span>Удалить</span>
                </button>
                <button
                  type="button"
                  className="story-action-btn add-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleClose();
                    setIsCreateStoryOpen(true);
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  title="Добавить историю"
                >
                  <Plus size={16} />
                  <span>Добавить</span>
                </button>
              </div>
            </div>
          ) : (
            /* Viewer quick reply */
            <div className="story-viewer-interaction-bar">
              <form
                className="story-reply-form"
                onSubmit={handleSendReply}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <input
                  type="text"
                  className="story-reply-input"
                  placeholder={replySentFeedback ? 'Ответ отправлен!' : 'Ответить на историю...'}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  onKeyDown={(e) => {
                    // Confirming an IME candidate must not implicitly send this private reply.
                    if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)) {
                      e.preventDefault();
                    }
                  }}
                  disabled={replySentFeedback}
                  readOnly={replySending}
                  aria-label="Ответить на историю"
                />
                {replyText.trim() && (
                  <button
                    type="submit"
                    className="story-reply-send-btn"
                    title="Отправить ответ"
                    disabled={replySending}
                  >
                    <Send size={15} />
                  </button>
                )}
              </form>
              {replyError && <p role="alert" className="story-reply-error">{replyError}</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
