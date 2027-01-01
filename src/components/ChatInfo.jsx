import Switch from './ui/Switch';
import SearchField from './ui/SearchField';
import IconButton from './ui/IconButton';
import React, { useState, useRef, useMemo, useEffect } from 'react';
import { useChat } from '../context/ChatContext';
import { formatLastSeen } from '../utils/formatLastSeen';
import { useCalls } from '../context/CallContext';
import { useAuth } from '../context/AuthContext';
import {
  X,
  Phone,
  Bell,
  BellOff,
  Link,
  FileText,
  ExternalLink,
  Check,
  Copy,
  Trash2,
  LogOut,
  Camera,
  UserPlus,
  Shield,
  Crown,
  MoreVertical,
  Image as ImageIcon,
  Play
} from 'lucide-react';
import useResolvedMedia from '../hooks/useResolvedMedia';
import { isSavedMessagesChat } from '../utils/savedMessages';
import { chatAvatarFallback, personAvatarFallback } from '../context/chat/avatarFallback';
import { normalizeExternalHttpsUrl } from '../utils/urlSecurity';
import ImageViewer from './chat/ImageViewer';
import { DecryptedVoicePlayer } from './chat/mediaPlayers';
import { buildInviteLink } from '../utils/inviteLink';
import { copyTextToClipboard } from '../utils/mobileActionSheetUtils';
import { getMediaKindFromUrl } from '../utils/mediaKindFromUrl';
import { getPrivateMediaReference } from '../utils/storageMedia';
import { dataService } from '../services/dataLayer';

import './ChatInfo.css';

// The invite and the username are independent clipboard actions. A result only
// describes the payload and panel visit that requested it, not a later attempt.
function usePanelCopy(scope, value, clipboardOwner) {
  const [feedback, setFeedback] = useState(null);
  const target = useMemo(() => ({ scope, value }), [scope, value]);
  const latest = useRef(null);
  const timer = useRef(null);
  useEffect(() => () => {
    latest.current = null;
    clearTimeout(timer.current);
  }, [target]);

  const copy = async () => {
    if (!value) return;
    const attempt = { target };
    latest.current = clipboardOwner.current = attempt;
    clearTimeout(timer.current);
    setFeedback(null);
    const isCurrent = () => latest.current === attempt && clipboardOwner.current === attempt;
    const ok = await copyTextToClipboard(value, isCurrent);
    if (!isCurrent()) return;
    setFeedback({ ...attempt, status: ok ? 'copied' : 'error' });
    if (ok) timer.current = setTimeout(() => {
      if (latest.current === attempt) setFeedback(null);
    }, 2000);
  };
  return [copy, feedback?.target === target ? feedback.status : null];
}

function MediaGridItem({ item, index, chatId, onOpenPreview }) {
  const sourceUrl = typeof item === 'object' && item?.url ? item.url : item;
  const isVideo = typeof item === 'object' ? Boolean(item.isVideo) : getMediaKindFromUrl(sourceUrl) === 'video';
  const fallbackMime = isVideo ? 'video/mp4' : 'image/png';
  const { url, loading, error } = useResolvedMedia(sourceUrl, chatId, fallbackMime);

  if (loading) {
    return (
      <div className="info-media-thumb-btn media-grid-status" aria-label="Загрузка вложения">
        <div className="spinner media-grid-spinner" />
      </div>
    );
  }

  if (error || !url) {
    return (
      <div className="info-media-thumb-btn media-grid-status media-grid-error">
        {isVideo ? 'Видео' : 'Медиа'}
      </div>
    );
  }

  return (
    <button
      type="button"
      className="info-media-thumb-btn"
      onClick={() => onOpenPreview(url, isVideo)}
      title={`Вложение ${index + 1}`}
      style={{ position: 'relative', overflow: 'hidden' }}
    >
      {isVideo ? (
        <>
          <video
            src={url}
            className="info-media-thumb-img"
            muted
            playsInline
            preload="metadata"
            style={{ objectFit: 'cover' }}
          />
          <div
            className="info-media-video-badge"
            style={{
              position: 'absolute',
              bottom: 4,
              right: 4,
              background: 'rgba(0, 0, 0, 0.7)',
              borderRadius: '4px',
              padding: '2px 4px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              pointerEvents: 'none'
            }}
          >
            <Play size={10} fill="currentColor" />
          </div>
        </>
      ) : (
        <img src={url} alt={`Вложение ${index + 1}`} className="info-media-thumb-img" />
      )}
    </button>
  );
}

function LegacyAttachmentDownload({ doc, chatId }) {
  const [requested, setRequested] = useState(false);
  const supported = Boolean(getPrivateMediaReference(doc.media));
  const { url, loading, error } = useResolvedMedia(requested && supported ? doc.media : null, chatId, 'application/octet-stream');
  // Download only a blob fetched through the signed-in attachment path. Legacy
  // free-form URLs must not become executable links at this call site.
  if (!supported) return null;
  if (loading) return <small role="status">Загрузка…</small>;
  if (error) return <small role="status">Вложение недоступно</small>;
  if (url?.startsWith('blob:')) return <a href={url} download={doc.name}>Скачать</a>;
  return <button type="button" onClick={() => setRequested(true)}>Подготовить скачивание</button>;
}

export default function ChatInfo() {
  const {
    activeChat,
    getChatStatus,
    onlineUsers,
    isInfoOpen,
    setIsInfoOpen,
    renderAvatar,
    deleteChat,
    clearChatMessages,
    updateChatAvatar,
    updateChatSettings,
    addMemberToChat,
    toggleMemberRole,
    loadOlderMessages,
    messagePagination,
    setChatNotifications,
    setChats,
    openUserProfile
  } = useChat();

  const { startCall } = useCalls();
  const { currentUser } = useAuth();

  const [activeTab, setActiveTab] = useState('media');
  const [shareInviteLink, setShareInviteLink] = useState('');
  const [shareInviteError, setShareInviteError] = useState('');
  const [preferenceRequest, setPreferenceRequest] = useState(null);
  const preferenceRequestRef = useRef(null);
  const [settingStates, setSettingStates] = useState(null);
  const [historyRequest, setHistoryRequest] = useState(null);
  const historyRequestRef = useRef(null);
  const [moderationRequest, setModerationRequest] = useState(null);
  const moderationRequestRef = useRef(null);
  const scopeKey = `${currentUser?.id ?? ''}:${activeChat?.id ?? ''}:${isInfoOpen}`;
  const panelScope = useRef({ key: scopeKey });
  if (panelScope.current.key !== scopeKey) panelScope.current = { key: scopeKey };
  const isMuted = activeChat?.notifications === false;
  const preferenceState = preferenceRequest?.scope === panelScope.current ? preferenceRequest : null;
  const historyState = historyRequest?.scope === panelScope.current ? historyRequest : null;
  const moderationState = moderationRequest?.scope === panelScope.current ? moderationRequest : null;
  const isLive = dataService.isLive();
  const [memberSearchQuery, setMemberSearchQuery] = useState('');
  const [memberForm, setMemberForm] = useState(null);
  const memberFormRequestRef = useRef(null);
  const currentMemberForm = memberForm?.scope === panelScope.current ? memberForm : null;

  const isOwner =
    activeChat &&
    currentUser &&
    (activeChat.createdBy === currentUser.id ||
      activeChat.createdBy === 'current');
  const canCreateInvite = Boolean(isOwner || (currentUser?.id && activeChat?.members?.some(
    member => member.id === currentUser.id && member.role === 'admin'
  )));
  const isGroupOrChannel = activeChat?.type === 'group' || activeChat?.type === 'channel';
  const canAddMembers = Boolean(isInfoOpen && currentUser?.id && activeChat?.id && isGroupOrChannel
    && (canCreateInvite || activeChat.settings?.allow_add_members !== false));
  const inviteChatId = activeChat?.id;
  const inviteChatType = activeChat?.type;
  const inviteChatUsername = activeChat?.username;

  useEffect(() => {
    setShareInviteLink('');
    setShareInviteError('');
    if (!isInfoOpen || !inviteChatId || !['group', 'channel'].includes(inviteChatType)) return;
    if (inviteChatUsername) setShareInviteLink(buildInviteLink(inviteChatUsername));
    else if (!isLive) setShareInviteLink(buildInviteLink(inviteChatId));
  }, [isInfoOpen, inviteChatId, inviteChatType, inviteChatUsername, isLive]);
  const [activeActionMemberId, setActiveActionMemberId] = useState(null);
  const [openedPreview, setOpenedPreview] = useState(null);

  const fileInputRef = useRef(null);
  const scrollableRef = useRef(null);

  // Scroll to top when info sidebar opens or chat changes
  useEffect(() => {
    if (isInfoOpen && scrollableRef.current) {
      scrollableRef.current.scrollTop = 0;
    }
  }, [isInfoOpen, activeChat?.id]);

  const handleLoadMoreHistory = async () => {
    const scope = panelScope.current;
    if (!loadOlderMessages || historyRequestRef.current?.scope === scope) return;
    const request = { scope };
    historyRequestRef.current = request;
    setHistoryRequest({ scope, pending: true });
    try {
      const loaded = await loadOlderMessages(activeChat.id);
      if (panelScope.current === scope) setHistoryRequest({ scope, empty: !loaded });
    } catch {
      if (panelScope.current === scope) setHistoryRequest({ scope, empty: true });
    } finally {
      if (historyRequestRef.current === request) historyRequestRef.current = null;
    }
  };

  const handleToggleNotifications = async () => {
    const scope = panelScope.current;
    if (!setChatNotifications || preferenceRequestRef.current?.scope === scope) return;
    const request = { scope };
    preferenceRequestRef.current = request;
    setPreferenceRequest({ scope, pending: true });
    try {
      const saved = await setChatNotifications(activeChat.id, isMuted);
      if (!saved) throw new Error('Не удалось сохранить настройку уведомлений.');
      if (panelScope.current === scope) setPreferenceRequest(null);
    } catch (error) {
      if (panelScope.current === scope) setPreferenceRequest({ scope, error: error.message });
    } finally {
      if (preferenceRequestRef.current === request) preferenceRequestRef.current = null;
    }
  };

  const saveSetting = async (field, checked) => {
    const scope = panelScope.current;
    const status = (state) => {
      if (panelScope.current === scope) setSettingStates(prev => ({
        ...(prev?.scope === scope ? prev : {}), scope, [field]: state
      }));
    };
    status('pending');
    try { status(await updateChatSettings(activeChat.id, field, checked) ? 'saved' : 'error'); }
    catch { status('error'); }
  };

  const runModeration = async (action, onSuccess) => {
    const scope = panelScope.current;
    if (moderationRequestRef.current?.scope === scope) return;
    const request = { scope };
    moderationRequestRef.current = request;
    setModerationRequest({ scope, pending: true });
    try {
      const result = await action();
      if (panelScope.current === scope) {
        onSuccess?.(result);
        setModerationRequest(null);
      }
    } catch (error) {
      if (panelScope.current === scope) setModerationRequest({ scope, error: 'Не удалось сохранить изменение.' });
      console.error('Chat moderation failed:', error);
    } finally {
      if (moderationRequestRef.current === request) moderationRequestRef.current = null;
    }
  };

  const handleCreateInvite = () => {
    setShareInviteError('');
    return runModeration(() => dataService.createChatInvite(activeChat.id), token => {
      if (token) setShareInviteLink(buildInviteLink(token));
    });
  };

  const handleRotateInvite = () => {
    if (!window.confirm('Создать новую ссылку и отозвать старые ссылки с кодом?')) return;
    setShareInviteError('');
    return runModeration(() => dataService.rotateChatInvite(activeChat.id), token => {
      setShareInviteLink(token ? buildInviteLink(token) : '');
    });
  };

  const handleRevokeInvites = () => {
    if (!window.confirm('Отозвать все ранее созданные ссылки с кодом?')) return;
    return runModeration(() => dataService.revokeChatInvites(activeChat.id), () => {
      setShareInviteLink(activeChat.username ? buildInviteLink(activeChat.username) : '');
      setShareInviteError('Ссылки с кодом отозваны.');
    });
  };

  const handleRemoveMember = member => {
    if (!window.confirm(`Удалить участника ${member.name} из чата? Действующее приглашение позволит ему вернуться.`)) return;
    const chatId = activeChat.id;
    setActiveActionMemberId(null);
    return runModeration(() => dataService.removeChatMember(chatId, member.id), () => {
      setChats?.(chats => chats.map(chat => chat.id === chatId
        ? { ...chat, members: chat.members?.filter(item => item.id !== member.id) }
        : chat));
    });
  };

  const handleAvatarChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const reader = new FileReader();
      reader.onloadend = async () => {
        const base64data = reader.result;
        await updateChatAvatar(activeChat.id, base64data);
      };
      reader.readAsDataURL(file);
    } catch (err) {
      console.error(err);
    }
  };

  const copyLinkValue = shareInviteLink || (activeChat?.username ? buildInviteLink(activeChat.username) : '');
  const clipboardOwner = useRef(null);
  const [handleCopyShareLink, linkStatus] = usePanelCopy(panelScope.current, copyLinkValue, clipboardOwner);
  const [handleCopyUsername, usernameStatus] = usePanelCopy(panelScope.current, activeChat?.username ? `@${activeChat.username}` : '', clipboardOwner);
  const copiedLink = linkStatus === 'copied';
  const copiedUsername = usernameStatus === 'copied';

  const handleAddMemberSubmit = async (e) => {
    e.preventDefault();
    const scope = currentMemberForm?.scope;
    if (!canAddMembers || !scope || panelScope.current !== scope || memberFormRequestRef.current?.scope === scope) return;

    const targetUsername = currentMemberForm.username.trim().replace(/^@/, '').trim();
    if (!targetUsername) return;

    const request = { scope };
    memberFormRequestRef.current = request;
    setMemberForm(form => form?.scope === scope ? { ...form, pending: true, error: '' } : form);
    const isCurrent = () => panelScope.current === scope && memberFormRequestRef.current === request;
    try {
      const result = await addMemberToChat(activeChat.id, targetUsername);
      if (!result?.success) throw new Error(result?.error || 'Не удалось добавить участника.');
      if (isCurrent()) setMemberForm(form => form?.scope === scope ? null : form);
    } catch (error) {
      if (isCurrent()) setMemberForm(form => form?.scope === scope
        ? { ...form, pending: false, error: error.message || 'Не удалось добавить участника.' }
        : form);
    } finally {
      if (memberFormRequestRef.current === request) memberFormRequestRef.current = null;
    }
  };

  // Extract files, media, and links dynamically from messages
  const { mediaFiles, docFiles, linksList } = useMemo(() => {
    const mFiles = [];
    const dFiles = [];
    const lList = [];
    if (activeChat && activeChat.messages) {
      activeChat.messages.forEach((m) => {
        if (m.media) {
          const mediaKind = getMediaKindFromUrl(m.media);
          const isVoice = Boolean(
            m.text?.startsWith('🎤') ||
            m.text?.includes('Голосовое сообщение') ||
            mediaKind === 'audio'
          );
          const isVideoNote = Boolean(
            m.text?.startsWith('🎬 Видеосообщение') ||
            m.text?.includes('Видеосообщение')
          );
          const isVideo =
            !isVoice &&
            (mediaKind === 'video' ||
              m.text?.startsWith('🎬') ||
              m.text?.includes('Видео'));
          const isImage =
            !isVoice &&
            !isVideo &&
            (mediaKind === 'image' ||
              m.text?.includes('Изображение'));

          if (isImage || isVideo || isVideoNote) {
            mFiles.push({
              url: m.media,
              isVideo: Boolean(isVideo || isVideoNote),
              timestamp: m.timestamp
            });
          } else if (isVoice) {
            const match = m.text?.match(/\((\d+):(\d+)\)/);
            const voiceDuration = match ? parseInt(match[1], 10) * 60 + parseInt(match[2], 10) : 0;
            dFiles.push({
              id: m.id,
              name: m.text || 'Голосовое сообщение',
              media: m.media,
              isVoice: true,
              duration: voiceDuration,
              size: 'Голосовое',
              date: new Date(m.timestamp).toLocaleDateString([], { day: '2-digit', month: 'short' })
            });
          } else {
            const filename = m.media.split('/').pop().split('_').slice(1).join('_') || m.text || 'Вложенный файл';
            dFiles.push({
              id: m.id,
              name: filename,
              media: m.media,
              size: 'Вложение',
              date: new Date(m.timestamp).toLocaleDateString([], { day: '2-digit', month: 'short' })
            });
          }
        }

        if (m.text) {
          const urlRegex = /(https?:\/\/[^\s]+)/g;
          const matches = m.text.match(urlRegex);
          if (matches) {
            matches.forEach((url) => {
              try {
                const safeUrl = normalizeExternalHttpsUrl(url);
                if (!safeUrl) return;
                const parsed = new URL(safeUrl);
                lList.push({
                  title: safeUrl,
                  url: safeUrl,
                  host: parsed.hostname
                });
              } catch {
                /* ignore */
              }
            });
          }
        }
      });
    }
    return { mediaFiles: mFiles, docFiles: dFiles, linksList: lList };
  }, [activeChat]);

  // Preseeded mock data fallback only for demo chats to keep initial UI engaging
  const isPreseededMock = activeChat && ['chat-1', 'chat-2', 'chat-6'].includes(activeChat.id);
  if (isPreseededMock && mediaFiles.length === 0 && docFiles.length === 0 && linksList.length === 0) {
    mediaFiles.push(
      'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=300&q=80',
      'https://images.unsplash.com/photo-1555066931-4365d14bab8c?auto=format&fit=crop&w=300&q=80',
      'https://images.unsplash.com/photo-1451187580459-43490279c0fa?auto=format&fit=crop&w=300&q=80',
      'https://images.unsplash.com/photo-1497366216548-37526070297c?auto=format&fit=crop&w=300&q=80',
      'https://images.unsplash.com/photo-1509042239860-f550ce710b93?auto=format&fit=crop&w=300&q=80',
      'https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=300&q=80'
    );
    docFiles.push(
      { name: 'Архитектурный_план.pdf', size: '2.4 MB', date: 'Вчера, 12:44' },
      { name: 'Техническая_спецификация.docx', size: '840 KB', date: '28 июня, 17:02' },
      { name: 'Бюджет_проекта_2026.xlsx', size: '1.2 MB', date: '15 июня, 11:15' }
    );
    linksList.push(
      { title: 'Официальный сайт React', url: 'https://react.dev', host: 'react.dev' },
      { title: 'Документация Vite 6', url: 'https://vite.dev', host: 'vite.dev' },
      { title: 'DeepMind Advanced Coding', url: 'https://deepmind.google', host: 'deepmind.google' }
    );
  }

  // Filter members by search
  const filteredMembers = useMemo(() => {
    if (!activeChat?.members) return [];
    if (!memberSearchQuery.trim()) return activeChat.members;
    const clean = memberSearchQuery.trim().toLowerCase();
    return activeChat.members.filter(
      (m) =>
        m.name?.toLowerCase().includes(clean) ||
        m.username?.toLowerCase().includes(clean)
    );
  }, [activeChat?.members, memberSearchQuery]);

  const isPersonal = activeChat?.type === 'personal';
  const isSavedMessages = isSavedMessagesChat(activeChat, currentUser?.id);
  const otherMember = isPersonal ? (activeChat?.members || []).find((m) => m.id !== currentUser?.id) : null;
  const contactBanner = isSavedMessages ? currentUser?.banner : (otherMember?.banner || activeChat?.banner);
  const { url: bannerUrl } = useResolvedMedia(contactBanner);

  if (!activeChat) return null;

  const statusText = getChatStatus(activeChat);
  const isOnlineStatus = statusText.toLowerCase().includes('в сети');

  return (
    <aside className={`chat-info ${isInfoOpen ? 'open' : ''}`} inert={!isInfoOpen} aria-hidden={!isInfoOpen}>
      <div className="chat-info-inner">
        {/* Top Header */}
        <div className="info-header">
          <h3 className="info-header-title">Информация</h3>
          <div className="info-header-actions">
            <IconButton label="Закрыть информацию"
              type="button"
              className="info-icon-btn"
              onClick={() => setIsInfoOpen(false)}
              title="Закрыть"
            >
              <X size={18} />
            </IconButton>
          </div>
        </div>

        <div className="chat-info-scrollable" ref={scrollableRef}>
          {/* Main Profile Hero */}
          <div className={`info-hero-section ${bannerUrl ? 'has-banner' : ''}`}>
            {bannerUrl && (
              <div className="info-hero-banner">
                <img src={bannerUrl} alt="Баннер" className="info-hero-banner-img" />
                <div className="info-hero-banner-overlay" />
              </div>
            )}
            <div
              className={`info-avatar-wrapper ${isOwner && isGroupOrChannel ? 'editable' : ''}`}
              onClick={() => isOwner && isGroupOrChannel && fileInputRef.current?.click()}
              title={isOwner && isGroupOrChannel ? 'Сменить фото чата' : activeChat.name}
            >
              <div className="info-avatar-hero">{renderAvatar(activeChat.avatar, chatAvatarFallback(activeChat))}</div>
              {isOwner && isGroupOrChannel && (
                <div className="avatar-edit-badge" title="Сменить фото">
                  <Camera size={14} />
                </div>
              )}
              {isOwner && isGroupOrChannel && (
                <input
                  type="file"
                  ref={fileInputRef}
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={handleAvatarChange}
                />
              )}
            </div>

            <h2 className="info-name-hero">{activeChat.name}</h2>
            <span className={`info-status-hero ${isOnlineStatus ? 'online' : ''}`}>
              {statusText}
            </span>

            {/* Quick Actions Strip */}
            {!isSavedMessages && (
              <div className="info-quick-actions-bar">
                {/* 1. Call */}
                <button
                  type="button"
                  className="quick-action-item"
                  title="Звонок"
                  data-testid="start-call"
                  onClick={() => startCall(activeChat.id)}
                >
                  <div className="quick-action-icon-circle">
                    <Phone size={18} />
                  </div>
                  <span className="quick-action-label">Звонок</span>
                </button>

                {/* 2. Notifications Toggle */}
                <button
                  type="button"
                  className="quick-action-item"
                  title={isMuted ? 'Включить уведомления' : 'Выключить уведомления'}
                  aria-pressed={!isMuted}
                  disabled={Boolean(preferenceState?.pending) || !setChatNotifications}
                  onClick={handleToggleNotifications}
                >
                  <div className="quick-action-icon-circle">
                    {isMuted ? <BellOff size={18} /> : <Bell size={18} />}
                  </div>
                  <span className="quick-action-label">
                    {preferenceState?.pending ? 'Сохраняю…' : isMuted ? 'Без звука' : 'Звук'}
                  </span>
                </button>

                {/* 3. Copy Invite / Profile Link */}
                <button
                  type="button"
                  className="quick-action-item"
                  title="Скопировать ссылку"
                  disabled={!copyLinkValue}
                  onClick={handleCopyShareLink}
                >
                  <div className="quick-action-icon-circle">
                    {copiedLink ? <Check size={18} style={{ color: '#4fae4e' }} /> : <Link size={18} />}
                  </div>
                  <span className="quick-action-label">
                    {copiedLink ? 'Скопировано' : 'Ссылка'}
                  </span>
                </button>
              </div>
            )}
            {linkStatus === 'error' && <p className="info-status-hero" role="alert">Не удалось скопировать ссылку. Попробуйте ещё раз.</p>}
            {preferenceState?.error && <p className="info-status-hero" role="alert">{preferenceState.error}</p>}
          </div>

          {/* Metadata Cards */}
          <div className="info-card-section">
            {/* Bio / Description */}
            {activeChat.bio && (
              <div className="info-item-row">
                <div className="info-item-content">
                  <span className="info-item-value">{activeChat.bio}</span>
                  <span className="info-item-label">Описание</span>
                </div>
              </div>
            )}

            {/* Username */}
            {activeChat.username && (
              <div className="info-item-row">
                <div className="info-item-content">
                  <span className="info-item-value">@{activeChat.username}</span>
                  <span className="info-item-label">Имя пользователя</span>
                </div>
                <button
                  type="button"
                  className={`info-copy-pill-btn ${copiedUsername ? 'copied' : ''}`}
                  onClick={handleCopyUsername}
                  aria-label={copiedUsername ? 'Имя пользователя скопировано' : 'Скопировать @username'}
                  title="Скопировать @username"
                >
                  {copiedUsername ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>
            )}

            {usernameStatus === 'error' && <p role="alert">Не удалось скопировать имя пользователя. Попробуйте ещё раз.</p>}
            {moderationState?.error && <p role="alert">{moderationState.error}</p>}
            {/* Invite Link for Group / Channel */}
            {isGroupOrChannel && (
              <div className="info-item-row">
                <div className="info-item-content">
                  <span className="info-item-value" style={{ wordBreak: 'break-all', fontSize: '13px' }}>
                    {shareInviteError || shareInviteLink || (canCreateInvite || activeChat.username || !isLive
                      ? 'Создайте ссылку с кодом'
                      : 'Запросите ссылку у администратора чата')}
                  </span>
                  <span className="info-item-label">Ссылка-приглашение</span>
                </div>
                <button
                  type="button"
                  className={`info-copy-pill-btn ${copiedLink ? 'copied' : ''}`}
                  onClick={handleCopyShareLink}
                  disabled={!shareInviteLink}
                  title="Скопировать ссылку"
                >
                  {copiedLink ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>
            )}
            {isGroupOrChannel && canCreateInvite && isLive && (
              <div className="info-invite-actions">
                {!shareInviteLink && (
                  <button type="button" disabled={moderationState?.pending} onClick={handleCreateInvite}>Создать ссылку</button>
                )}
                {dataService.rotateChatInvite && <button type="button" disabled={moderationState?.pending} onClick={handleRotateInvite}>Обновить ссылку с кодом</button>}
                {dataService.revokeChatInvites && <button type="button" disabled={moderationState?.pending} onClick={handleRevokeInvites}>Отозвать ссылки с кодом</button>}
                {activeChat.username && <small>Публичная ссылка по имени не отзывается.</small>}
              </div>
            )}
          </div>

          {/* Members Section for Group / Channel */}
          {isGroupOrChannel && (
            <div className="info-members-section">
              <div className="info-section-header-bar">
                <h4 className="info-section-heading">
                  {activeChat.members?.length || 0}{' '}
                  {activeChat.type === 'channel' ? 'подписчиков' : 'участников'}
                </h4>
                {canAddMembers && (
                  <button
                    type="button"
                    className="info-add-member-trigger"
                    disabled={Boolean(currentMemberForm?.pending)}
                    aria-expanded={Boolean(currentMemberForm)}
                    onClick={() => {
                      const scope = panelScope.current;
                      setMemberForm(form => form?.scope === scope ? null : { scope, username: '' });
                    }}
                  >
                    <UserPlus size={14} />
                    <span>Добавить</span>
                  </button>
                )}
              </div>

              {/* Add member inline form */}
              {canAddMembers && currentMemberForm && (
                <div className="info-add-member-collapse">
                  <form onSubmit={handleAddMemberSubmit} className="info-add-member-box">
                    <input
                      type="text"
                      placeholder="Введите @username..."
                      value={currentMemberForm.username}
                      disabled={Boolean(currentMemberForm.pending)}
                      onChange={(e) => {
                        const { scope } = currentMemberForm;
                        const username = e.target.value;
                        setMemberForm(form => form?.scope === scope ? { ...form, username, error: '' } : form);
                      }}
                      className="info-add-member-input"
                      autoFocus
                    />
                    <button type="submit" className="info-add-submit-btn" disabled={Boolean(currentMemberForm.pending)}>
                      {currentMemberForm.pending ? '...' : 'ОК'}
                    </button>
                  </form>
                  {currentMemberForm.error && (
                    <span role="alert" style={{ fontSize: '11px', color: '#ff5959', marginTop: '4px', display: 'block' }}>
                      {currentMemberForm.error}
                    </span>
                  )}
                </div>
              )}

              {/* Filter search if members > 4 */}
              {activeChat.members && activeChat.members.length > 4 && (
                <SearchField label="Поиск участников" className="info-member-search-box"
                    placeholder="Поиск участников..."
                    value={memberSearchQuery}
                    onChange={(e) => setMemberSearchQuery(e.target.value)}
                    inputClassName="info-member-search-input"
                />
              )}

              {/* Members List */}
              <div className="info-members-list">
                {filteredMembers.map((member) => {
                  const isMemberOwner =
                    member.id === activeChat.createdBy ||
                    (member.id === 'current' && activeChat.createdBy === currentUser?.id) ||
                    (member.id === currentUser?.id && activeChat.createdBy === 'current');

                  const isMe = member.id === 'current' || member.id === currentUser?.id;
                  const isOnline = isMe || onlineUsers.has(member.id);

                  let roleBadge = null;
                  if (isMemberOwner) {
                    roleBadge = (
                      <span className="info-role-badge owner">
                        <Crown size={10} style={{ marginRight: '2px', display: 'inline' }} />
                        {isMe ? 'Владелец (Вы)' : 'Владелец'}
                      </span>
                    );
                  } else if (member.role === 'admin') {
                    roleBadge = (
                      <span className="info-role-badge admin">
                        <Shield size={10} style={{ marginRight: '2px', display: 'inline' }} />
                        {isMe ? 'Админ (Вы)' : 'Админ'}
                      </span>
                    );
                  }

                  const mayChangeRole = isOwner && !isMe;
                  const mayRemove = isLive && Boolean(dataService.removeChatMember) && !isMemberOwner && !isMe
                    && (isOwner || (canCreateInvite && member.role !== 'admin'));
                  const showMenu = (mayChangeRole || mayRemove) && activeActionMemberId === member.id;

                  return (
                    <div
                      key={member.id}
                      className="info-member-row"
                      onClick={() => {
                        if (!isMe && member.id !== 'current') {
                          if (openUserProfile) {
                            openUserProfile(member);
                          }
                        }
                      }}
                      style={{ cursor: !isMe ? 'pointer' : 'default' }}
                      title={!isMe ? `Открыть профиль ${member.name}` : ''}
                    >
                      <div className="info-member-avatar-wrap">
                        <div className="info-member-avatar">{renderAvatar(member.avatar, personAvatarFallback(member))}</div>
                        {isOnline && <div className="member-online-dot" />}
                      </div>

                      <div className="info-member-info">
                        <span className="info-member-name">{member.name}</span>
                        <div className="info-member-status-sub">
                          {roleBadge}
                          <span className={isOnline ? 'online' : ''}>
                            {isOnline ? 'в сети' : formatLastSeen(member.lastSeen, false)}
                          </span>
                        </div>
                      </div>

                      {/* Admin management menu button */}
                      {(mayChangeRole || mayRemove) && (
                        <button
                          type="button"
                          className="info-member-menu-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveActionMemberId((prev) => (prev === member.id ? null : member.id));
                          }}
                          title="Действия"
                        >
                          <MoreVertical size={16} />
                        </button>
                      )}

                      {showMenu && (
                        <div
                          className="info-member-dropdown"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {mayChangeRole && <button
                            type="button"
                            className="info-member-dropdown-item"
                            onClick={async () => {
                              setActiveActionMemberId(null);
                              await toggleMemberRole(activeChat.id, member.id, member.role);
                            }}
                          >
                            <Shield size={14} />
                            <span>{member.role === 'admin' ? 'Снять права' : 'Сделать админом'}</span>
                          </button>}
                          {mayRemove && <button
                            type="button" className="info-member-dropdown-item" disabled={moderationState?.pending}
                            onClick={() => handleRemoveMember(member)}
                          >
                            <Trash2 size={14} />
                            <span>Удалить участника</span>
                          </button>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Shared Media Segmented Tabs */}
          <div className="info-segmented-tabs">
            <button
              type="button"
              className={`info-segment-tab ${activeTab === 'media' ? 'active' : ''}`}
              onClick={() => setActiveTab('media')}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                <ImageIcon size={13} />
                <span>Медиа</span>
              </span>
              {mediaFiles.length > 0 && (
                <span className="info-segment-count">{mediaFiles.length}</span>
              )}
            </button>
            <button
              type="button"
              className={`info-segment-tab ${activeTab === 'docs' ? 'active' : ''}`}
              onClick={() => setActiveTab('docs')}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                <FileText size={13} />
                <span>Аудио и файлы</span>
              </span>
              {docFiles.length > 0 && (
                <span className="info-segment-count">{docFiles.length}</span>
              )}
            </button>
            <button
              type="button"
              className={`info-segment-tab ${activeTab === 'links' ? 'active' : ''}`}
              onClick={() => setActiveTab('links')}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                <Link size={13} />
                <span>Ссылки</span>
              </span>
              {linksList.length > 0 && (
                <span className="info-segment-count">{linksList.length}</span>
              )}
            </button>
            {isOwner && isGroupOrChannel && (
              <button
                type="button"
                className={`info-segment-tab ${activeTab === 'settings' ? 'active' : ''}`}
                onClick={() => setActiveTab('settings')}
              >
                <span>Настройки</span>
              </button>
            )}
          </div>

          {/* Tab Pane Contents */}
          <div className="info-tab-pane">
            {/* 1. Media Grid */}
            {activeTab === 'media' && (
              <div className="info-media-grid">
                {mediaFiles.length > 0 ? (
                  mediaFiles.map((item, idx) => {
                    const itemKey = (typeof item === 'object' ? item.url : item) + idx;
                    return (
                      <MediaGridItem
                        key={itemKey}
                        item={item}
                        index={idx}
                        chatId={activeChat.id}
                        onOpenPreview={(fullUrl, isVid) => setOpenedPreview({ url: fullUrl, isVideo: isVid })}
                      />
                    );
                  })
                ) : (
                  <div className="picker-empty-placeholder" style={{ gridColumn: 'span 3', padding: '20px 0' }}>
                    <p style={{ fontSize: '13px' }}>Нет медиа</p>
                    <span style={{ fontSize: '11px' }}>Фото и видео появятся здесь</span>
                  </div>
                )}
              </div>
            )}

            {/* 2. Documents List */}
            {activeTab === 'docs' && (
              <div className="info-docs-list">
                {docFiles.length > 0 ? (
                  docFiles.map((doc, idx) => (
                    <div key={doc.id || idx} className={`info-doc-item ${doc.isVoice ? 'is-voice-item' : ''}`}>
                      {doc.isVoice ? (
                        <div className="info-doc-voice-box" style={{ width: '100%' }}>
                          <DecryptedVoicePlayer
                            mediaUrl={doc.media}
                            chatId={activeChat.id}
                            duration={doc.duration}
                          />
                          <span className="info-doc-subtext" style={{ display: 'block', marginTop: '4px', fontSize: '11px', color: 'var(--text-secondary)' }}>
                            {doc.date}
                          </span>
                        </div>
                      ) : (
                        <>
                          <div className="info-doc-icon-box">
                            <FileText size={18} />
                          </div>
                          <div className="info-doc-info-text">
                            <span className="info-doc-title">{doc.name}</span>
                            <LegacyAttachmentDownload doc={doc} chatId={activeChat.id} />
                            <span className="info-doc-subtext">
                              {doc.size} • {doc.date}
                            </span>
                          </div>
                        </>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="picker-empty-placeholder" style={{ padding: '20px 0' }}>
                    <p style={{ fontSize: '13px' }}>Нет файлов</p>
                    <span style={{ fontSize: '11px' }}>Здесь появятся голосовые и ранее отправленные вложения</span>
                  </div>
                )}
              </div>
            )}

            {/* 3. Links List */}
            {activeTab === 'links' && (
              <div className="info-links-list">
                {linksList.length > 0 ? (
                  linksList.map((link, idx) => (
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noreferrer"
                      key={idx}
                      className="info-link-item"
                    >
                      <div className="info-doc-icon-box">
                        <ExternalLink size={16} />
                      </div>
                      <div className="info-doc-info-text">
                        <span className="info-doc-title">{link.title}</span>
                        <span className="info-doc-subtext">{link.host}</span>
                      </div>
                    </a>
                  ))
                ) : (
                  <div className="picker-empty-placeholder" style={{ padding: '20px 0' }}>
                    <p style={{ fontSize: '13px' }}>Нет ссылок</p>
                    <span style={{ fontSize: '11px' }}>Ссылки из сообщений появятся здесь</span>
                  </div>
                )}
              </div>
            )}

            {/* 4. Chat Settings */}
            {activeTab === 'settings' && isOwner && isGroupOrChannel && (
              <div className="chat-settings-card">
                {settingStates?.scope === panelScope.current && Object.values(settingStates).includes('error') && <p role="alert">Не удалось сохранить настройку. Попробуйте ещё раз.</p>}
                {activeChat.type === 'group' && (
                  <label className="settings-row-item">
                    <span>Только администраторы могут писать</span>
                    <Switch
                        checked={Boolean(activeChat.settings?.only_admins_can_post)}
                        disabled={settingStates?.scope === panelScope.current && settingStates.only_admins_can_post === 'pending'}
                        onChange={checked => saveSetting('only_admins_can_post', checked)}
                    />
                  </label>
                )}

                <label className="settings-row-item">
                  <span>Разрешить отправку медиа</span>
                  <Switch
                      checked={activeChat.settings?.allow_media !== false}
                      disabled={settingStates?.scope === panelScope.current && settingStates.allow_media === 'pending'}
                      onChange={checked => saveSetting('allow_media', checked)}
                    />
                </label>

                <label className="settings-row-item">
                  <span>Разрешить добавление участников</span>
                  <Switch
                      checked={activeChat.settings?.allow_add_members !== false}
                      disabled={settingStates?.scope === panelScope.current && settingStates.allow_add_members === 'pending'}
                      onChange={checked => saveSetting('allow_add_members', checked)}
                    />
                </label>
              </div>
            )}
          </div>

          {activeTab !== 'settings' && loadOlderMessages && messagePagination?.[activeChat.id]?.hasMore === true && (
            <div className="info-history-controls">
              <button type="button" onClick={handleLoadMoreHistory}
                disabled={Boolean(historyState?.pending || messagePagination[activeChat.id]?.loading)}>
                {historyState?.pending ? 'Загрузка…' : 'Загрузить из старых сообщений'}
              </button>
              {historyState?.empty && <small role="status">Более ранние сообщения не загрузились. Можно повторить.</small>}
            </div>
          )}

          {/* Bottom Danger Action */}
          {(() => {
            const isCreator = activeChat.createdBy === currentUser?.id;

            let buttonIcon = null;
            let buttonLabel = '';
            let confirmPrompt = '';

            if (isSavedMessages) {
              buttonLabel = 'Очистить историю';
              buttonIcon = <Trash2 size={16} />;
              confirmPrompt =
                'Вы уверены, что хотите полностью очистить историю в Избранном?';
            } else if (isPersonal) {
              buttonLabel = 'Скрыть чат';
              buttonIcon = <Trash2 size={16} />;
              confirmPrompt =
                'Чат исчезнет из списка только у вас. Переписка останется, и чат появится снова при новом сообщении или если открыть его вручную.';
            } else if (isCreator) {
              buttonLabel =
                activeChat.type === 'channel' ? 'Удалить канал' : 'Удалить группу';
              buttonIcon = <Trash2 size={16} />;
              confirmPrompt =
                activeChat.type === 'channel'
                  ? 'Удалить канал для всех участников?'
                  : 'Удалить группу для всех участников?';
            } else {
              buttonLabel =
                activeChat.type === 'channel' ? 'Покинуть канал' : 'Выйти из группы';
              buttonIcon = <LogOut size={16} />;
              confirmPrompt =
                activeChat.type === 'channel'
                  ? 'Вы уверены, что хотите покинуть канал?'
                  : 'Вы уверены, что хотите выйти из группы?';
            }

            return (
              <div className="info-danger-zone">
                <button
                  type="button"
                  className="info-danger-btn"
                  onClick={async () => {
                    const scope = panelScope.current;
                    if (window.confirm(confirmPrompt)) {
                      let success = false;
                      if (isSavedMessages) {
                        success = await clearChatMessages(activeChat.id);
                      } else {
                        success = await deleteChat(activeChat.id);
                      }
                      if (success && panelScope.current === scope) {
                        setIsInfoOpen(false);
                      }
                    }
                  }}
                >
                  {buttonIcon}
                  <span>{buttonLabel}</span>
                </button>
              </div>
            );
          })()}
        </div>
      </div>

      {/* Fullscreen Media Preview */}
      {openedPreview && (
        <ImageViewer
          imageUrl={openedPreview.url}
          isVideo={openedPreview.isVideo}
          onClose={() => setOpenedPreview(null)}
        />
      )}
    </aside>
  );
}
