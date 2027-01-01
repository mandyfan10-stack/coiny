import Button from './ui/Button';
import IconButton from './ui/IconButton';
import NewChatProfileSearch from './NewChatProfileSearch';
import './NewChatModal.css';
import React, { useState, useEffect, useLayoutEffect, useRef, useId } from 'react';
import { useChat } from '../context/ChatContext';
import { X, Users } from 'lucide-react';


export default function NewChatModal() {
  const {
    isNewChatOpen,
    setIsNewChatOpen,
    createChat,
    setActiveChatId,
    setIsInfoOpen,
    currentUser,
    newChatModalTab,
    renderAvatar
  } = useChat();

  const [groupName, setGroupName] = useState('');
  const [channelName, setChannelName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  // States for inviting members
  const [selectedMembers, setSelectedMembers] = useState([]);

  // Dismissing a dialog doesn't cancel an accepted creation. Its result may update
  // the chat list, but only the visit that submitted it may navigate or change the form.
  const pendingCreation = useRef(null);
  useLayoutEffect(() => {
    setGroupName('');
    setChannelName('');
    setSelectedMembers([]);
    setCreating(false);
    setCreateError('');
    return () => { pendingCreation.current = null; };
  }, [isNewChatOpen, newChatModalTab, currentUser?.id]);

  const dialogRef = useRef(null);
  const titleId = useId();
  const canShowDialog = Boolean(currentUser && isNewChatOpen);
  useEffect(() => {
    if (!canShowDialog) return undefined;
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    if (!dialog) return undefined;

    const getFocusable = () => [...dialog.querySelectorAll(
      'button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
    )].filter(element => element.getClientRects().length > 0);
    (dialog.querySelector('input:not([type="hidden"])') || dialog).focus({ preventScroll: true });

    const onKeyDown = event => {
      if (dialog.contains(event.target) && event.target instanceof HTMLInputElement &&
          (event.isComposing || event.keyCode === 229)) {
        // Candidate confirmation must not implicitly submit the managed-chat
        // form. Leave Escape to the input method rather than discarding drafts.
        if (event.key === 'Enter' && event.target.form) event.preventDefault();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setIsNewChatOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = getFocusable();
      const first = focusable[0];
      const last = focusable.at(-1);
      const current = document.activeElement;
      if (!first || !dialog.contains(current) || (event.shiftKey && (current === first || current === dialog)) ||
          (!event.shiftKey && current === last)) {
        event.preventDefault();
        ((event.shiftKey ? last : first) || dialog).focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (opener?.isConnected && !dialog.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, [canShowDialog, setIsNewChatOpen]);

  if (!currentUser) return null;

  const openChat = async (target, type, members, errorText) => {
    if (pendingCreation.current) return;
    const request = Symbol();
    pendingCreation.current = request;
    setCreating(true);
    setCreateError('');
    try {
      const chat = await createChat(target, type, members, { activate: false, throwOnError: true });
      if (pendingCreation.current !== request) return;
      if (chat) {
        setActiveChatId(chat.id);
        setIsNewChatOpen(false);
        if (type === 'personal') setIsInfoOpen(true);
      } else setCreateError(errorText);
    } catch {
      if (pendingCreation.current === request) setCreateError(errorText);
    } finally {
      if (pendingCreation.current === request) {
        pendingCreation.current = null;
        setCreating(false);
      }
    }
  };

  const handleSelectUser = user => openChat(user, 'personal', [], 'Не удалось открыть личный чат. Повторите попытку.');
  const handleManagedSubmit = e => {
    e.preventDefault();
    const isGroup = newChatModalTab === 'group';
    const name = (isGroup ? groupName : channelName).trim();
    if (name) void openChat(name, newChatModalTab, selectedMembers,
      isGroup ? 'Не удалось создать группу. Повторите попытку.' : 'Не удалось создать канал. Повторите попытку.');
  };

  const getTitle = () => {
    if (newChatModalTab === 'group') return 'Создать группу';
    if (newChatModalTab === 'channel') return 'Создать канал';
    return 'Новый чат';
  };

  return (
    <div className={`settings-modal-overlay ${isNewChatOpen ? 'open' : ''}`}>
      <div className="new-chat-container" ref={dialogRef} role="dialog" aria-modal="true"
        aria-labelledby={titleId} tabIndex={-1} inert={!isNewChatOpen}>
        {/* Header */}
        <div className="settings-header">
          <h3 id={titleId}>{getTitle()}</h3>
          <IconButton label="Закрыть создание чата" className="settings-close-btn" onClick={() => setIsNewChatOpen(false)}>
            <X size={20} />
          </IconButton>
        </div>

        {/* Body */}
        <div className="new-chat-body">
          {createError && <div className="auth-error-alert" role="alert">{createError}</div>}
          {newChatModalTab === 'personal' && (
            <div className="personal-chat-search">
              {isNewChatOpen && <NewChatProfileSearch key={currentUser.id}
                accountId={currentUser.id} renderAvatar={renderAvatar} onOpen={handleSelectUser} busy={creating} />}
              {creating && <div className="search-status" role="status">Открываем чат…</div>}
            </div>
          )}

          {newChatModalTab === 'group' && (
            <form onSubmit={handleManagedSubmit} className="group-chat-create-form">
              <div className="input-group">
                <label htmlFor="groupName">Название группового чата *</label>
                <input
                  id="groupName"
                  type="text"
                  placeholder="Например: Обсуждение проекта 🚀"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  required
                />
              </div>

              <div className="input-group">
                <label>Пригласить участников</label>
                {isNewChatOpen && <NewChatProfileSearch key={currentUser.id} accountId={currentUser.id} renderAvatar={renderAvatar}
                  members={selectedMembers} setMembers={setSelectedMembers} />}
              </div>

              <Button type="submit" className="group-submit-btn" disabled={!groupName.trim() || creating}>
                <Users size={18} />
                <span>{creating ? 'Создание...' : 'Создать группу'}</span>
              </Button>
            </form>
          )}

          {newChatModalTab === 'channel' && (
            <form onSubmit={handleManagedSubmit} className="group-chat-create-form">
              <div className="input-group">
                <label htmlFor="channelName">Название канала *</label>
                <input
                  id="channelName"
                  type="text"
                  placeholder="Например: Новости Coiny 🌊"
                  value={channelName}
                  onChange={(e) => setChannelName(e.target.value)}
                  required
                />
              </div>

              <div className="input-group">
                <label>Пригласить подписчиков</label>
                {isNewChatOpen && <NewChatProfileSearch key={currentUser.id} accountId={currentUser.id} renderAvatar={renderAvatar}
                  members={selectedMembers} setMembers={setSelectedMembers} />}
              </div>

              <Button type="submit" className="group-submit-btn" disabled={!channelName.trim() || creating} style={{ background: 'var(--accent-gradient)' }}>
                <Users size={18} />
                <span>{creating ? 'Создание...' : 'Создать канал'}</span>
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
