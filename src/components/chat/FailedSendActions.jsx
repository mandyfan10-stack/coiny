import React, { useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle } from 'lucide-react';

export default function FailedSendActions({ bubbleRef, open, onOpenChange, retry, discard }) {
  const trigger = useRef(null);
  const retryButton = useRef(null);
  const panel = useRef(null);
  const panelId = useId();
  useLayoutEffect(() => {
    if (open) retryButton.current?.focus({ preventScroll: true });
  }, [open]);

  const escape = event => {
    if (!open || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    trigger.current?.focus({ preventScroll: true });
    onOpenChange(false);
  };
  const closeOnFocusExit = event => {
    const next = event.relatedTarget;
    if (open && next && next !== trigger.current && !panel.current?.contains(next)) onOpenChange(false);
  };
  const act = (event, action) => {
    event.stopPropagation();
    // Both actions can remove the failed status (or the entire row).
    // Focus a stable element without raising the mobile keyboard.
    bubbleRef.current?.closest('.chat-body')?.focus({ preventScroll: true });
    onOpenChange(false);
    action();
  };

  return <>
    <button ref={trigger} type="button" className="seen-check failed failed-send-trigger"
      aria-label="Ошибка отправки: действия с сообщением" aria-expanded={open}
      aria-controls={open ? panelId : undefined} onKeyDown={escape} onBlur={closeOnFocusExit}
      onClick={event => { event.stopPropagation(); onOpenChange(!open); }}>
      <AlertCircle size={12} aria-hidden="true"/>
    </button>
    {open && bubbleRef.current && createPortal(
      <div ref={panel} id={panelId} className="failed-message-menu" role="group" aria-label="Ошибка отправки"
        onKeyDown={escape} onBlur={closeOnFocusExit}>
        <button ref={retryButton} type="button" className="failed-menu-btn retry" onClick={event => act(event, retry)}>Повторить</button>
        <button type="button" className="failed-menu-btn delete" onClick={event => act(event, discard)}>Удалить</button>
      </div>, bubbleRef.current)}
  </>;
}
