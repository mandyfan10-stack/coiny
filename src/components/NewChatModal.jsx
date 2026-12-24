import Button from './ui/Button';
import IconButton from './ui/IconButton';
import NewChatProfileSearch from './NewChatProfileSearch';
import './NewChatModal.css';
import React, { useState, useEffect, useRef, useId } from 'react';
import { useChat } from '../context/ChatContext';
import { X, Users } from 'lucide-react';


export default function NewChatModal() {
  const {
    isNewChatOpen,
    setIsNewChatOpen,
    createChat,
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

  // Clean form when modal closes/opens or tab changes
  useEffect(() => {
    if (!isNewChatOpen) {
      setGroupName('');
      setChannelName('');
      setSelectedMembers([]);
      setCreating(false);
      setCreateError('');
    }
  }, [isNewChatOpen, newChatModalTab]);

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

  const handleSelectUser = async (user) => {
    setIsNewChatOpen(false);
    const chat = await createChat(user, 'personal');
    if (chat) {
      setIsInfoOpen(true);
    }
  };

  const handleCreateGroupSubmit = async (e) => {
    e.preventDefault();
    if (!groupName.trim() || creating) return;
    setCreating(true);
    setCreateError('');
    try {
      const chat = await createChat(groupName.trim(), 'group', selectedMembers);
      if (chat) setIsNewChatOpen(false);
      else setCreateError('Не удалось создать группу. Повторите попытку.');
    } finally {
      setCreating(false);
    }
  };

  const handleCreateChannelSubmit = async (e) => {
    e.preventDefault();
    if (!channelName.trim() || creating) return;
    setCreating(true);
    setCreateError('');
    try {
      const chat = await createChat(channelName.trim(), 'channel', selectedMembers);
      if (chat) setIsNewChatOpen(false);
      else setCreateError('Не удалось создать канал. Повторите попытку.');
    } finally {
      setCreating(false);
    }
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
          {createError && <div className="auth-error-alert">{createError}</div>}
          {newChatModalTab === 'personal' && (
            <div className="personal-chat-search">
              {isNewChatOpen && <NewChatProfileSearch key={currentUser.id}
                accountId={currentUser.id} renderAvatar={renderAvatar} onOpen={handleSelectUser} />}
            </div>
          )}

          {newChatModalTab === 'group' && (
            <form onSubmit={handleCreateGroupSubmit} className="group-chat-create-form">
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
            <form onSubmit={handleCreateChannelSubmit} className="group-chat-create-form">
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
