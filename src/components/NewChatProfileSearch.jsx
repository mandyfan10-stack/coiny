import React, { useEffect, useRef, useState } from 'react';
import { CheckSquare, MessageSquare, Square, X } from 'lucide-react';
import { dataService } from '../services/dataLayer';
import { personAvatarFallback } from '../context/chat/avatarFallback';
import Button from './ui/Button';
import SearchField from './ui/SearchField';

// Both the new-DM picker and member invites use the same search lifecycle.
export default function NewChatProfileSearch({ accountId, renderAvatar, onOpen, members, setMembers, busy = false }) {
  const invite = Boolean(members);
  const inputRef = useRef(null);
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [completed, setCompleted] = useState(null);
  const term = query.trim().replace(/^@+/, '');

  useEffect(() => {
    if (!term) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const profiles = await dataService.searchProfiles(term, accountId, 10, controller.signal);
        if (!controller.signal.aborted) setCompleted({ term, attempt, profiles });
      } catch {
        if (!controller.signal.aborted) setCompleted({ term, attempt, failed: true });
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [term, attempt, accountId]);

  function updateQuery(value) {
    // Drop old results synchronously, including when returning to an earlier query.
    if (value.trim().replace(/^@+/, '') !== term) setCompleted(null);
    setQuery(value);
  }
  const done = completed?.term === term && completed.attempt === attempt ? completed : null;
  const focusSearch = () => inputRef.current?.focus({ preventScroll: true });
  function toggleMember(profile) {
    setMembers(previous => previous.some(user => user.id === profile.id)
      ? previous.filter(user => user.id !== profile.id) : [...previous, profile]);
    updateQuery('');
    focusSearch();
  }

  return <>
    {invite && members.length > 0 && <div className="selected-chips-container">
      {members.map(user => <div key={user.id} className="selected-chip">
        <span className="chip-name">{user.display_name || user.username}</span>
        <button type="button" className="chip-remove-btn" aria-label={`Убрать из списка: ${user.display_name || user.username}`}
          onClick={() => { setMembers(previous => previous.filter(u => u.id !== user.id)); focusSearch(); }}>
          <X size={12} aria-hidden="true" />
        </button>
      </div>)}
    </div>}
    <SearchField label="Поиск пользователей" className="search-container modal-search" inputRef={inputRef}
      placeholder={invite ? 'Поиск пользователей по имени...' : 'Введите имя или никнейм пользователя...'}
      value={query} disabled={busy} onChange={event => updateQuery(event.target.value)}
      onKeyDown={event => {
        // This is a lookup inside a creation form. Enter must not create the chat.
        if (invite && event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault();
      }} />
    {!term ? (!invite && <div className="search-status-info">
      <MessageSquare size={32} className="info-icon" aria-hidden="true" />
      <p>Начните вводить никнейм, чтобы найти собеседника</p>
    </div>) : !done ? <div className="search-status" role="status">Поиск пользователей...</div>
      : done.failed ? <div className="search-status search-failure">
        <span role="alert">Не удалось выполнить поиск.</span>
        <Button variant="quiet" onClick={() => { setAttempt(n => n + 1); focusSearch(); }}>Повторить поиск</Button>
      </div> : !done.profiles.length ? <div className="search-status" role="status">
        {invite ? 'Никто не найден' : 'Пользователь не найден'}
      </div> : <div className={`search-results-list${invite ? ' mini member-results' : ''}`}>
        {done.profiles.map(user => {
          const selected = invite && members.some(member => member.id === user.id);
          const Marker = selected ? CheckSquare : Square;
          return <button type="button" key={user.id} disabled={busy} aria-pressed={invite ? selected : undefined}
            className={`search-user-item${selected ? ' selected' : ''}`}
            onClick={() => invite ? toggleMember(user) : onOpen(user)}>
            <div className="chat-avatar">{renderAvatar(user.avatar, personAvatarFallback(user))}</div>
            <span className="search-user-info">
              <span className="search-user-name">{user.display_name || user.username}</span>
              <span className="search-user-username">@{user.username}</span>
            </span>
            {invite && <Marker size={18} aria-hidden="true" />}
          </button>;
        })}
      </div>}
  </>;
}
