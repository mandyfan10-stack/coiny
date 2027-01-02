import React, { useEffect, useState, useRef, useMemo, useId } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useChat } from '../../context/ChatContext';
import { useCalls } from '../../context/CallContext';
import './CallOverlay.css';
import {
  Mic,
  MicOff,
  PhoneOff,
  Phone,
  Video,
  VideoOff,
  Monitor,
  Minimize2,
  Maximize2,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  X
} from 'lucide-react';
import {
  playCallConnect,
  playCallDisconnect,
  startCallRingback,
  startIncomingRingtone
} from '../../utils/callSounds';
import { useCallCardChrome } from './useCallCardChrome';
import { useCallLocalPreviewDrag } from './useCallLocalPreviewDrag';
import { chatAvatarFallback, personAvatarFallback } from '../../context/chat/avatarFallback';
import CallQuality from './CallQuality';


function getIsCompactViewport() {
  if (typeof window === 'undefined') return false;
  return window.innerWidth <= 480 || window.innerHeight <= 560;
}

function formatTime(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export default function CallOverlay() {
  const { currentUser } = useAuth();
  const {
    callState,
    endCall,
    toggleCallMute,
    acceptCall,
    rejectCall,
    retryCallConnection,
    retryMicrophone,
    localVideoStream,
    remoteVideoStream,
    toggleCallVideo,
    isScreenSharing,
    toggleCallScreenShare,
    groupCallParticipants,
    mediaError,
    clearMediaError,
    voiceEnhancementEnabled,
    callQuality,
    toggleVoiceEnhancement
  } = useCalls();

  const { chats, renderAvatar } = useChat();

  const [isCompact, setIsCompact] = useState(getIsCompactViewport);
  const [elapsed, setElapsed] = useState(0);
  const [isVideoContain, setIsVideoContain] = useState(false);
  const callClockRef = useRef(null);
  const interruptedFocus = useRef(null);
  const acceptBtnRef = useRef(null);
  const rejectBtnRef = useRef(null);
  const sizeToggleRef = useRef(null);
  const bubbleStatusId = useId();
  const focusSizeToggle = useRef(false);
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const containerRef = useRef(null);

  const {
    cardPos,
    cardSize,
    isMinimized,
    setIsMinimized,
    bubblePos,
    isDraggingCard,
    isResizing,
    handleResizeMouseDown,
    handleResizeTouchStart,
    handleCardMouseDown,
    handleCardTouchStart,
    handleBubbleMouseDown,
    handleBubbleTouchStart,
    handleBubbleClick
  } = useCallCardChrome(callState.status);

  const { dragRef } = useCallLocalPreviewDrag({
    containerRef,
    localVideoStream,
    cardSize
  });

  useEffect(() => {
    const onResize = () => setIsCompact(getIsCompactViewport());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Expanded calls are non-modal. A key from the chat or another dialog
  // belongs to that surface; it must never hang up a background call.
  const onCallKeyDown = (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing) return;
    if (callState.status === 'ended' || event.target.isContentEditable || event.target.closest?.('input, textarea')) return;
    event.preventDefault();
    event.stopPropagation();
    // Dismiss a focused disclosure before treating Escape as a call action.
    const quality = event.target.closest?.('details.call-quality[open]');
    if (quality) {
      quality.open = false;
      quality.querySelector('summary')?.focus({ preventScroll: true });
      return;
    }
    if (callState.status === 'incoming') rejectCall();
    else endCall();
  };

  useEffect(() => {
    if (!focusSizeToggle.current) return;
    focusSizeToggle.current = false;
    sizeToggleRef.current?.focus({ preventScroll: true });
  }, [isMinimized]);

  // V6: focus Accept on incoming; light Tab trap between accept/reject.
  useEffect(() => {
    const previous = interruptedFocus.current;
    const sameCall = previous && previous.callId === callState.callId && previous.owner === currentUser?.id;
    if (callState.status !== 'incoming') {
      interruptedFocus.current = null;
      // A missed/declined invitation ends the modal interruption. Do not steal
      // focus from another field, a new account, or an answered call.
      if (callState.status === 'ended' && sameCall && previous.field?.isConnected
        && (document.activeElement === document.body || previous.buttons.includes(document.activeElement))) {
        previous.field.focus({ preventScroll: true });
      }
      return undefined;
    }
    if (!sameCall) {
      const field = document.activeElement;
      interruptedFocus.current = {
        field: field instanceof HTMLElement && field !== document.body && !containerRef.current?.contains(field) ? field : null,
        callId: callState.callId,
        owner: currentUser?.id,
        buttons: [acceptBtnRef.current, rejectBtnRef.current]
      };
    }
    acceptBtnRef.current?.focus?.({ preventScroll: true });
    const onTab = (e) => {
      if (e.key !== 'Tab') return;
      const accept = acceptBtnRef.current;
      const reject = rejectBtnRef.current;
      if (!accept || !reject) return;
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === accept) {
          e.preventDefault();
          reject.focus();
        }
      } else if (active === reject) {
        e.preventDefault();
        accept.focus();
      }
    };
    window.addEventListener('keydown', onTab);
    return () => window.removeEventListener('keydown', onTab);
  }, [callState.status, callState.callId, currentUser?.id]);

  // The signed-in layout can disappear while ringing, without an ended state.
  useEffect(() => {
    if (callState.status === 'calling') return startCallRingback().stop;
    if (callState.status === 'incoming') return startIncomingRingtone().stop;
    return undefined;
  }, [callState.status]);

  // The timer only repaints. Throttled or suspended tabs may skip interval
  // callbacks, so derive duration from connected segments of the monotonic clock.
  useEffect(() => {
    if (callState.status !== 'connected') {
      callClockRef.current = null;
      if (callState.status === 'ended') playCallDisconnect();
      return undefined;
    }
    if (!callClockRef.current || callClockRef.current.callId !== callState.callId) {
      callClockRef.current = { callId: callState.callId, connectedMs: 0, playedCue: false };
    }
    if (callState.webrtcState !== 'connected') return undefined;
    const clock = callClockRef.current;
    if (!clock.playedCue) {
      playCallConnect();
      clock.playedCue = true;
    }
    const previousMs = clock.connectedMs;
    const started = performance.now();
    const connectedMs = () => previousMs + (performance.now() - started);
    const refresh = () => setElapsed(Math.floor(connectedMs() / 1000));
    refresh();
    const timer = setInterval(refresh, 1000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      clock.connectedMs = connectedMs();
    };
  }, [callState.status, callState.webrtcState, callState.callId]);

  useEffect(() => {
    if (localVideoRef.current && localVideoStream) {
      localVideoRef.current.srcObject = localVideoStream;
      localVideoRef.current.play().catch(() => {});
    }
  }, [localVideoStream, isMinimized]);

  useEffect(() => {
    if (remoteVideoRef.current && remoteVideoStream) {
      remoteVideoRef.current.srcObject = remoteVideoStream;
      remoteVideoRef.current.play().catch(() => {});
    }
  }, [remoteVideoStream, isMinimized]);

  const [viewMode, setViewMode] = useState('spotlight'); // 'spotlight' | 'grid'
  const [selectedStreamId, setSelectedStreamId] = useState(null);
  const prevStreamsRef = useRef(new Set());
  const selectedFilmstripRef = useRef(null);
  const focusChosenCamera = useRef(false);

  // Keyboard activation unmounts the grid button. Continue navigation on
  // its counterpart rather than sending the next Tab back to the chat.
  useEffect(() => {
    if (!focusChosenCamera.current) return;
    focusChosenCamera.current = false;
    selectedFilmstripRef.current?.focus({ preventScroll: true });
  }, [viewMode]);

  // Auto-fit screen shares when selected
  useEffect(() => {
    if (callState.isRemoteScreenSharing) setIsVideoContain(true);
  }, [callState.isRemoteScreenSharing]);

  const activeChat = chats.find((c) => c.id === callState.chatId);
  const isGroupCall = activeChat?.type === 'group';

  let displayName = '';
  let avatarContent = '👤';
  if (callState.status === 'incoming' && callState.callerInfo) {
    displayName = callState.callerInfo.name;
    avatarContent = callState.callerInfo.avatar;
  } else if (activeChat) {
    displayName = activeChat.name;
    avatarContent = activeChat.avatar;
  } else {
    displayName = 'Звонок...';
  }

  let statusText = 'Подключение...';
  if (callState.status === 'calling') statusText = 'Звонок...';
  else if (callState.status === 'incoming') statusText = 'Входящий звонок...';
  else if (callState.status === 'connected') {
    if (callState.webrtcState === 'connected') statusText = formatTime(elapsed);
    else if (callState.webrtcState === 'failed') statusText = callState.transportSetupFailed
      ? 'Не удалось подключиться к звонку' : 'Нет WebRTC-связи (сеть/NAT)';
    else statusText = 'Соединение...';
  } else if (callState.status === 'ended') {
    statusText = 'Звонок завершен';
  }

  const sortedGroupParticipants = useMemo(() => {
    const participants = groupCallParticipants ? [...groupCallParticipants] : [];
    const currentUserId = currentUser?.id || 'current';
    if (isGroupCall && !participants.some((p) => p.id === currentUserId || p.id === 'current' || p.name === 'Вы')) {
      participants.unshift({
        id: currentUserId,
        name: 'Вы',
        avatar: currentUser?.avatar || '👤',
        avatarColor: currentUser?.avatar_color || currentUser?.avatarColor || '#689fc2',
        muted: Boolean(callState.muted),
        videoStream: localVideoStream,
        speaking: Boolean(callState.isLocalSpeaking),
        isReal: true
      });
    }
    return participants.sort((a, b) => {
      if (a.speaking && !b.speaking) return -1;
      if (!a.speaking && b.speaking) return 1;
      return 0;
    });
  }, [groupCallParticipants, isGroupCall, currentUser, callState.muted, callState.isLocalSpeaking, localVideoStream]);

  const groupParticipantCount = sortedGroupParticipants.length;
  const participantCountLabel =
    groupParticipantCount === 1
      ? '1 участник'
      : groupParticipantCount >= 2 && groupParticipantCount <= 4
      ? `${groupParticipantCount} участника`
      : `${groupParticipantCount} участников`;

  const groupStatusSubtitle =
    callState.status === 'connected' && callState.webrtcState === 'connected'
      ? `${participantCountLabel} • ${formatTime(elapsed)}`
      : `${participantCountLabel} • ${statusText}`;

  // Unified list of all active video & screen streams for Discord-style switcher
  const streamTiles = useMemo(() => {
    const tiles = [];

    // Local user streams
    if (localVideoStream) {
      tiles.push({
        id: isScreenSharing ? 'local:screen' : 'local:camera',
        participantId: 'me',
        name: isScreenSharing ? 'Ваш экран' : 'Вы (Камера)',
        avatar: currentUser?.avatar || '👤',
        avatarColor: currentUser?.avatar_color,
        stream: localVideoStream,
        isScreen: isScreenSharing,
        isLocal: true,
        speaking: callState.isLocalSpeaking,
        muted: callState.muted
      });
    }

    if (isGroupCall) {
      sortedGroupParticipants.forEach((p) => {
        if (p.id === currentUser?.id) return;
        if (p.screenStream) {
          tiles.push({
            id: `${p.id}:screen`,
            participantId: p.id,
            name: `${p.name} (Экран)`,
            avatar: p.avatar,
            avatarColor: p.avatarColor,
            stream: p.screenStream,
            isScreen: true,
            isLocal: false,
            speaking: p.speaking,
            muted: p.muted
          });
        }
        if (p.cameraStream || (p.videoStream && !p.screenStream)) {
          tiles.push({
            id: `${p.id}:camera`,
            participantId: p.id,
            name: p.name,
            avatar: p.avatar,
            avatarColor: p.avatarColor,
            stream: p.cameraStream || p.videoStream,
            isScreen: false,
            isLocal: false,
            speaking: p.speaking,
            muted: p.muted
          });
        }
      });
    } else {
      if (remoteVideoStream) {
        const isRemoteScreen = Boolean(callState.isRemoteScreenSharing);
        tiles.push({
          id: isRemoteScreen ? 'remote:screen' : 'remote:camera',
          participantId: 'remote',
          name: isRemoteScreen ? `${displayName} (Экран)` : displayName,
          avatar: avatarContent,
          stream: remoteVideoStream,
          isScreen: isRemoteScreen,
          isLocal: false,
          speaking: callState.isRemoteSpeaking,
          muted: false
        });
      }
    }

    return tiles;
  }, [
    isGroupCall,
    localVideoStream,
    isScreenSharing,
    currentUser,
    sortedGroupParticipants,
    remoteVideoStream,
    callState.isLocalSpeaking,
    callState.isRemoteSpeaking,
    callState.isRemoteScreenSharing,
    callState.muted,
    displayName,
    avatarContent
  ]);

  // Auto-focus on newly started screen shares (Discord behavior)
  useEffect(() => {
    const currentStreamIds = new Set(streamTiles.map((t) => t.id));
    const newScreenShare = streamTiles.find((t) => t.isScreen && !prevStreamsRef.current.has(t.id));
    if (newScreenShare) {
      setSelectedStreamId(newScreenShare.id);
      setIsVideoContain(true);
    } else if (selectedStreamId && !currentStreamIds.has(selectedStreamId)) {
      // The selected feed ended. Return to automatic focus, not a sticky self-pin.
      setSelectedStreamId(null);
    }
    prevStreamsRef.current = currentStreamIds;
  }, [streamTiles, selectedStreamId]);

  // Active focused stream on spotlight stage
  const focusedTile = useMemo(() => {
    if (!streamTiles.length) return null;
    // Tile order keeps the self preview first in the switcher, not on stage.
    return streamTiles.find((t) => t.id === selectedStreamId)
      || streamTiles.find((t) => t.isScreen)
      || streamTiles.find((t) => !t.isLocal)
      || streamTiles[0];
  }, [streamTiles, selectedStreamId]);

  // Find the active speaker for voice-only stage
  const activeSpeaker = useMemo(() => {
    if (isGroupCall) {
      const speakingParticipant = sortedGroupParticipants.find((p) => p.speaking);
      if (speakingParticipant) return speakingParticipant;
      if (callState.isLocalSpeaking) return { name: 'Вы', avatar: currentUser?.avatar || '👤', speaking: true };
      return sortedGroupParticipants[0] || null;
    }
    if (callState.isRemoteSpeaking) return { name: displayName, avatar: avatarContent, speaking: true };
    if (callState.isLocalSpeaking) return { name: 'Вы', avatar: currentUser?.avatar || '👤', speaking: true };
    return null;
  }, [isGroupCall, sortedGroupParticipants, callState.isRemoteSpeaking, callState.isLocalSpeaking, displayName, avatarContent, currentUser]);

  const showRemoteVideo = !isGroupCall && !!remoteVideoStream;
  const hasVideo = streamTiles.length > 0;
  const isScreenShareSupported =
    typeof navigator !== 'undefined' &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getDisplayMedia === 'function';
  const showVideoControls = callState.status !== 'incoming';
  const isIncoming = callState.status === 'incoming';

  if (callState.status === 'idle') return null;

  if (isMinimized && !isIncoming) {
    return (
      <button
        type="button"
        ref={sizeToggleRef}
        className="call-minimized-bubble"
        style={{ left: `${bubblePos.x}px`, top: `${bubblePos.y}px` }}
        onMouseDown={handleBubbleMouseDown}
        onTouchStart={handleBubbleTouchStart}
        onClick={(event) => { focusSizeToggle.current = handleBubbleClick(event); }}
        title="Развернуть звонок"
        aria-label={`Развернуть звонок: ${displayName}`}
        aria-describedby={bubbleStatusId}
      >
        <span className="call-bubble-avatar">
          {renderAvatar(avatarContent, isGroupCall ? chatAvatarFallback(activeChat) : personAvatarFallback({ name: displayName }))}
        </span>
        {callState.status === 'connected' && callState.webrtcState === 'connected' && (
          <span className="call-bubble-pulse" />
        )}
        <span id={bubbleStatusId} className="call-bubble-timer">{statusText}</span>
      </button>
    );
  }

  const cardStyle = isCompact
    ? {
        position: 'relative',
        left: 'auto',
        top: 'auto',
        margin: 0,
        width: '100%',
        height: 'auto',
        maxHeight: '100%',
        transition: 'none'
      }
    : {
        ...(cardPos
          ? {
              position: 'absolute',
              left: `clamp(12px, ${cardPos.x}px, calc(100% - var(--call-width) - 12px))`,
              top: `clamp(12px, ${cardPos.y}px, calc(100% - var(--call-height) - 12px))`,
              margin: 0
            }
          : {}),
        // Spotlight can grow beyond the saved voice size. Bound size and
        // position using the same dimensions, including during viewport changes.
        '--call-width': `min(${hasVideo && viewMode === 'spotlight' ? Math.max(cardSize.width, 540) : cardSize.width}px, calc(100% - 24px))`,
        '--call-height': `min(${Math.max(cardSize.height, hasVideo ? 460 : 420)}px, calc(100% - 24px))`,
        width: 'var(--call-width)',
        height: 'var(--call-height)',
        boxSizing: 'border-box',
        transition:
          isDraggingCard.current || isResizing.current
            ? 'none'
            : 'transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1), width 0.3s ease, height 0.3s ease'
      };

  const wrapperProps = isIncoming
    ? {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': `Входящий звонок: ${displayName || 'Звонок'}`
      }
    : {
        role: 'region',
        'aria-label': `Активный звонок: ${displayName || 'Звонок'}`
      };

  return (
    <div
      className={`call-overlay-wrapper ${callState.status !== 'idle' ? 'active' : ''} ${!isIncoming ? 'non-blocking' : ''} ${isCompact ? 'is-compact' : ''}`}
      onKeyDown={onCallKeyDown}
      {...wrapperProps}
    >
      <div
        className={`call-card ${showRemoteVideo || focusedTile ? 'has-remote-video' : ''} ${hasVideo ? 'has-video' : ''} ${isVideoContain ? 'is-contain' : ''} ${isCompact ? 'is-compact' : ''} ${viewMode === 'grid' ? 'is-grid-layout' : ''}`}
        ref={containerRef}
        style={cardStyle}
        onMouseDown={isCompact ? undefined : handleCardMouseDown}
        onTouchStart={isCompact ? undefined : handleCardTouchStart}
      >
        {/* Top Header Actions */}
        {!isIncoming && (
          <div className="call-top-bar">
            <div className="call-header-meta-info">
              <span className="call-header-chat-name">{displayName}</span>
              <span className="call-header-timer-pill">{statusText}</span>
            </div>
            <div className="call-header-actions">
              {hasVideo && (
                <>
                  <button
                    type="button"
                    className={`call-action-icon-btn ${viewMode === 'grid' ? 'active' : ''}`}
                    onClick={() => setViewMode((m) => (m === 'grid' ? 'spotlight' : 'grid'))}
                    title={viewMode === 'grid' ? 'Режим фокуса (Spotlight)' : 'Сетка (Grid View)'}
                  >
                    <Maximize2 size={15} />
                  </button>
                  <button
                    type="button"
                    className="call-action-icon-btn"
                    onClick={() => setIsVideoContain((prev) => !prev)}
                    title={isVideoContain ? 'Заполнить экран' : 'Вписать в экран'}
                  >
                    <SlidersHorizontal size={15} />
                  </button>
                </>
              )}
              <button
                type="button"
                className="call-action-icon-btn"
                ref={sizeToggleRef}
                onClick={() => {
                  focusSizeToggle.current = true;
                  setIsMinimized(true);
                }}
                title="Свернуть"
              >
                <Minimize2 size={15} />
              </button>
            </div>
          </div>
        )}

        {/* Media Error Notification */}
        {mediaError && (
          <div className="call-media-error" role="alert">
            <span>{mediaError}</span>
            {typeof clearMediaError === 'function' && (
              <button
                type="button"
                className="call-media-error-dismiss"
                onClick={clearMediaError}
                title="Закрыть"
                aria-label="Закрыть сообщение об ошибке"
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}

        {/* Contract-bound hidden video hooks for rebind assertions */}
        <video ref={remoteVideoRef} style={{ display: 'none' }} playsInline muted />
        <div ref={dragRef} style={{ display: 'none' }}>
          <video
            ref={localVideoRef}
            playsInline
            muted
            className={`local-video-feed ${isScreenSharing ? 'is-screen' : 'is-camera'}`}
          />
        </div>

        {/* ========================================================
            DISCORD-STYLE STAGE: SPOTLIGHT OR GRID VIEW
            ======================================================== */}
        {hasVideo ? (
          viewMode === 'grid' ? (
            /* 1. GRID VIEW (All streams equal tiles) */
            <div className={`call-discord-grid-view count-${Math.min(streamTiles.length, 6)}`}>
              {streamTiles.map((tile) => (
                <button
                  type="button"
                  key={tile.id}
                  className={`discord-grid-tile ${tile.speaking ? 'speaking' : ''} ${tile.isScreen ? 'is-screen-tile' : ''}`}
                  aria-label={`Развернуть: ${tile.name}`}
                  onClick={(event) => {
                    focusChosenCamera.current = event.detail === 0;
                    setSelectedStreamId(tile.id);
                    setViewMode('spotlight');
                  }}
                  title="Кликните, чтобы развернуть во весь экран"
                >
                  <video
                    ref={(el) => {
                      if (el && tile.stream && el.srcObject !== tile.stream) {
                        el.srcObject = tile.stream;
                        el.play().catch(() => {});
                      }
                    }}
                    autoPlay
                    playsInline
                    muted={tile.isLocal}
                    className={`discord-tile-video ${isVideoContain ? 'is-contain' : 'is-cover'}`}
                  />
                  <span className="discord-tile-overlay">
                    <span className="discord-tile-name-tag">
                      {tile.isScreen && <span className="discord-live-badge">LIVE</span>}
                      <span>{tile.name}</span>
                    </span>
                    {tile.muted && (
                      <span className="discord-tile-muted-badge">
                        <MicOff size={13} />
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            /* 2. SPOTLIGHT VIEW (Focus Stage + Filmstrip) */
            <div className="call-discord-spotlight-container">
              {/* Main Focus Stage */}
              <div className="discord-spotlight-stage">
                {focusedTile ? (
                  <div className={`discord-stage-video-wrapper ${focusedTile.isScreen ? 'is-screen' : ''}`}>
                    <video
                      ref={(el) => {
                        if (el && focusedTile.stream && el.srcObject !== focusedTile.stream) {
                          el.srcObject = focusedTile.stream;
                          el.play().catch(() => {});
                        }
                      }}
                      autoPlay
                      playsInline
                      muted={focusedTile.isLocal}
                      className={`discord-stage-video ${isVideoContain ? 'is-contain' : 'is-cover'}`}
                    />
                    <div className="discord-stage-header-overlay">
                      <div className="discord-stage-tag">
                        {focusedTile.isScreen && <span className="discord-live-badge">LIVE</span>}
                        <span className="discord-stage-name">{focusedTile.name}</span>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Discord Filmstrip Switcher (Interactive bottom strip of streams) */}
              <div className="call-discord-filmstrip">
                {streamTiles.map((tile) => (
                  <button
                    key={tile.id}
                    type="button"
                    ref={focusedTile?.id === tile.id ? selectedFilmstripRef : null}
                    aria-pressed={focusedTile?.id === tile.id}
                    className={`discord-filmstrip-item ${focusedTile?.id === tile.id ? 'is-selected' : ''} ${tile.speaking ? 'speaking' : ''}`}
                    onClick={() => setSelectedStreamId(tile.id)}
                    title={`Переключить на: ${tile.name}`}
                  >
                    <video
                      ref={(el) => {
                        if (el && tile.stream && el.srcObject !== tile.stream) {
                          el.srcObject = tile.stream;
                          el.play().catch(() => {});
                        }
                      }}
                      autoPlay
                      playsInline
                      muted={tile.isLocal}
                      className="discord-filmstrip-thumb"
                    />
                    <div className="discord-filmstrip-badge">
                      {tile.isScreen ? <Monitor size={11} /> : <Video size={11} />}
                      <span>{tile.isLocal ? 'Вы' : tile.name.split(' ')[0]}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )
        ) : (
          /* ========================================================
             Voice participants
             ======================================================== */
          <div className="call-voice-stage-container">
            {/* Speaker avatar */}
            <div className="call-avatar-section">
              <div className={`call-avatar-circle ${activeSpeaker?.speaking ? 'active-speaker-ring' : ''}`}>
                {renderAvatar(
                  activeSpeaker?.avatar || avatarContent,
                  isGroupCall ? chatAvatarFallback(activeChat) : personAvatarFallback({ name: activeSpeaker?.name || displayName })
                )}
              </div>
            </div>

            <h2 className="call-user-name" id="call-overlay-title">
              {activeSpeaker?.name || displayName}
            </h2>

            <div className="call-status-container">
              <p className="call-status-subtitle">
                {isGroupCall ? groupStatusSubtitle : statusText}
              </p>
              {callState.status === 'connected' &&
                callState.webrtcState === 'connected' &&
                (callState.isLocalSpeaking || callState.isRemoteSpeaking || activeSpeaker?.speaking) && (
                  <div className="speaking-wave-indicator one-to-one-wave">
                    <span className="wave-bar" />
                    <span className="wave-bar" />
                    <span className="wave-bar" />
                  </div>
                )}
            </div>

            {/* Group Voice Participant List */}
            {callState.status === 'connected' && <CallQuality peers={callQuality?.peers} />}
            {isGroupCall && (
              <div className="group-call-stage-list">
                {sortedGroupParticipants.map((p) => (
                  <div key={p.id} className={`group-call-member-row ${p.speaking ? 'speaking' : ''}`}>
                    <div className={`group-call-avatar-wrapper ${p.speaking ? 'speaking' : ''}`}>
                      {renderAvatar(p.avatar, personAvatarFallback(p))}
                    </div>
                    <div className="group-call-member-info">
                      <span className="group-call-member-name">{p.name}</span>
                      <span
                        className={`group-call-member-status ${p.muted ? 'muted' : p.speaking ? 'speaking' : 'online'}`}
                      >
                        {p.muted ? 'Микрофон выкл.' : p.speaking ? 'Говорит' : 'Слушает'}
                      </span>
                    </div>
                    <div className="group-call-member-action">
                      {p.muted ? (
                        <div className="group-call-status-icon muted">
                          <MicOff size={14} />
                        </div>
                      ) : p.speaking ? (
                        <div className="speaking-wave-indicator">
                          <span className="wave-bar" />
                          <span className="wave-bar" />
                          <span className="wave-bar" />
                        </div>
                      ) : (
                        <div className="group-call-status-icon active">
                          <Mic size={14} />
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {callState.status === 'connected' && callState.webrtcState === 'failed' && (
              <p
                className="call-connection-hint"
                style={{ fontSize: '11.5px', color: '#ff7675', marginBottom: '14px' }}
              >
                {callState.transportSetupFailed
                  ? 'Не удалось подключиться к серверу звонков. Нажмите «Повторить» или завершите звонок.'
                  : 'Нет WebRTC-связи (сеть/NAT). Нажмите «Повторить» или завершите звонок.'}
              </p>
            )}
          </div>
        )}

        {/* ========================================================
            FLOATING ILLUMINATED ACTION DOCK
            ======================================================== */}
        <div className="call-controls">
          {callState.status === 'incoming' ? (
            <div className="incoming-buttons" style={{ display: 'flex', gap: '24px' }}>
              <button
                ref={acceptBtnRef}
                type="button"
                className="call-ctrl-btn call-accept"
                onClick={acceptCall}
                title="Ответить на звонок"
              >
                <Phone size={22} />
              </button>
              <button
                ref={rejectBtnRef}
                type="button"
                className="call-ctrl-btn call-hangup"
                onClick={rejectCall}
                title="Отклонить звонок"
              >
                <PhoneOff size={22} />
              </button>
            </div>
          ) : (
            <div className="active-controls-panel">
              {showVideoControls && (
                <button
                  type="button"
                  className={`call-ctrl-btn ctrl-secondary ${localVideoStream && !isScreenSharing ? 'active-video' : ''}`}
                  onClick={toggleCallVideo}
                  disabled={callState.status === 'ended'}
                  title={
                    localVideoStream && !isScreenSharing ? 'Выключить камеру' : 'Включить камеру'
                  }
                >
                  {localVideoStream && !isScreenSharing ? <VideoOff size={20} /> : <Video size={20} />}
                </button>
              )}

              <button
                type="button"
                className={`call-ctrl-btn ctrl-secondary ${(callState.muted || callState.microphoneUnavailable) ? 'active-mute' : ''}`}
                onClick={callState.microphoneUnavailable ? retryMicrophone : toggleCallMute}
                disabled={callState.status === 'ended' || callState.microphoneRecovering}
                title={callState.microphoneUnavailable ? 'Восстановить микрофон' : callState.muted ? 'Включить микрофон' : 'Отключить микрофон'}
              >
                {(callState.muted || callState.microphoneUnavailable) ? <MicOff size={20} /> : <Mic size={20} />}
              </button>

              <button
                type="button"
                className={`call-ctrl-btn ctrl-secondary ${voiceEnhancementEnabled ? 'active-enhancement active-video' : ''}`}
                onClick={toggleVoiceEnhancement}
                disabled={callState.status !== 'connected' || callState.microphoneUnavailable}
                title={voiceEnhancementEnabled ? 'Шумоподавление: Включено' : 'Шумоподавление: Выключено'}
                aria-label={voiceEnhancementEnabled ? 'Шумоподавление: Включено' : 'Шумоподавление: Выключено'}
              >
                <Sparkles size={20} />
              </button>

              {showVideoControls && isScreenShareSupported && (
                <button
                  type="button"
                  className={`call-ctrl-btn ctrl-secondary ${isScreenSharing ? 'active-screenshare' : ''}`}
                  onClick={toggleCallScreenShare}
                  disabled={callState.status === 'ended'}
                  title={
                    isScreenSharing ? 'Остановить демонстрацию экрана' : 'Демонстрация экрана'
                  }
                >
                  <Monitor size={20} />
                </button>
              )}

              {callState.status === 'connected' &&
                callState.webrtcState === 'failed' &&
                typeof retryCallConnection === 'function' && (
                  <button
                    type="button"
                    className="call-ctrl-btn ctrl-secondary call-retry"
                    onClick={retryCallConnection}
                    title="Повторить соединение"
                  >
                    <RefreshCw size={20} />
                  </button>
                )}

              <button
                type="button"
                className="call-ctrl-btn call-hangup ctrl-secondary"
                onClick={endCall}
                disabled={callState.status === 'ended'}
                title="Завершить звонок"
              >
                <PhoneOff size={20} />
              </button>
            </div>
          )}
        </div>

        {!isIncoming && !isCompact && (
          <div
            className="call-resize-handle"
            onMouseDown={handleResizeMouseDown}
            onTouchStart={handleResizeTouchStart}
            title="Растянуть окно"
          />
        )}
      </div>
    </div>
  );
}
