import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import MessageBubble from './MessageBubble';
import { useChat } from '../../context/ChatContext';
import { formatDateDivider, getFirstUnreadIndex, needsDateDivider } from './chatAreaModel.ts';

const HOVER_QUERY = '(min-width: 769px) and (hover: hover) and (pointer: fine)';
const UNREAD_DIVIDER_STYLE = { display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '14px 0', position: 'relative' };
const UNREAD_LABEL_STYLE = { background: 'var(--accent-color, #2481cc)', color: '#fff', fontSize: '11px', padding: '3px 12px', borderRadius: '12px', fontWeight: '500', boxShadow: '0 2px 6px rgba(0,0,0,0.15)' };

/**
 * Message rows for the active chat with date and unread dividers plus the
 * history load notices. Scroll ownership stays with `useChatScroll`.
 * `bubbleProps` are forwarded unchanged to every MessageBubble.
 */
const EVENT_KEYS = ['onRetryHistory', 'openUserProfile', 'setReplyingTo', 'onEdit', 'onForward', 'onSelect',
  'setOpenedImageUrl', 'deleteMessage', 'toggleReaction', 'retrySendMessage', 'deleteFailedMessage'];

// Typing edits the composer, not the history. Give the memoized list stable
// event identities without retaining stale chat/draft state in click handlers.
export default function MessageList({ bubbleProps, onRetryHistory, ...listProps }) {
  const { openUserProfile } = useChat();
  const handlers = { ...bubbleProps, onRetryHistory, openUserProfile };
  const latest = useRef(handlers);
  useLayoutEffect(() => { latest.current = handlers; });
  const stable = useMemo(() => Object.fromEntries(EVENT_KEYS.map(key =>
    [key, (...args) => latest.current[key]?.(...args)])), []);
  const rowProps = { ...handlers };
  for (const key of EVENT_KEYS) rowProps[key] = handlers[key] ? stable[key] : undefined;
  const { locale, timeZone, hourCycle } = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' }).resolvedOptions();
  return <MessageListView {...listProps} {...rowProps} clockKey={`${locale}:${timeZone}:${hourCycle}`}/>;
}

const MessageListView = memo(function MessageListView({
  activeChat, currentUser, historyStatus, onRetryHistory, messagesEndRef, selection,
  currentMatchId, clockKey: _clockKey, ...bubbleProps
}) {
  const messages = activeChat.messages;
  const messagesById = useMemo(() => new Map(messages.map(m => [m.id, m])), [messages]);
  const membersById = useMemo(() => new Map((activeChat.members || []).map(m => [m.id, m])), [activeChat.members]);
  const [canHover, setCanHover] = useState(() => window.matchMedia(HOVER_QUERY).matches);
  const setHoveredMessageId = bubbleProps.setHoveredMessageId;
  useEffect(() => {
    const query = window.matchMedia(HOVER_QUERY);
    const update = () => {
      setCanHover(query.matches);
      if (!query.matches) setHoveredMessageId(null);
    };
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [setHoveredMessageId]);
  // Share one locale/zone snapshot for this render, not an Intl formatter per
  // message. Re-rendering the list still picks up the browser's current zone.
  const timeFormatter = messages.length
    ? new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' })
    : null;
  const firstUnreadIndex = getFirstUnreadIndex(messages, activeChat.unread_count, currentUser?.id);

  return (
    <div className="messages-list">
      {historyStatus === 'error' && (
        <div className="chat-history-notice" role="alert">
          <span>Не удалось загрузить сообщения</span>
          <button type="button" onClick={onRetryHistory}>Повторить</button>
        </div>
      )}
      {messages.length === 0 && historyStatus === 'loaded' && (
        <div className="chat-history-empty" role="status">Здесь пока нет сообщений</div>
      )}
      {messages.map((msg, index) => {
        const dateDividerText = needsDateDivider(messages[index - 1], msg) ? formatDateDivider(msg.timestamp) : null;
        return (
          <React.Fragment key={msg.id}>
            {dateDividerText && (
              <div className="chat-date-divider">
                <span>{dateDividerText}</span>
              </div>
            )}
            {index === firstUnreadIndex && firstUnreadIndex >= 0 && (
              <div className="unread-messages-divider" style={UNREAD_DIVIDER_STYLE}>
                <span style={UNREAD_LABEL_STYLE}>Непрочитанные сообщения</span>
              </div>
            )}
            <MessageBubble
              {...bubbleProps}
              canHover={canHover}
              replyMsg={msg.replyTo ? messagesById.get(msg.replyTo) : null}
              senderMember={membersById.get(msg.senderId) || membersById.get(msg.sender_id)}
              timeFormatter={timeFormatter}
              msg={msg}
              index={index}
              activeChat={activeChat}
              currentUser={currentUser}
              selected={Boolean(selection?.has(msg.id))}
              isSearchMatchTarget={currentMatchId === msg.id}
            />
          </React.Fragment>
        );
      })}
      <div ref={messagesEndRef} />
    </div>
  );
});
