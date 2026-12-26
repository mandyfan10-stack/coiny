// @ts-check
import { useEffect, useRef, useState } from 'react';
import { canOpenNotificationTarget, notificationTargetFromUrl, parseNotificationTarget, withoutNotificationTarget } from '../utils/notificationTarget.ts';

/**
 * Wait for authentication and the chat list on a cold notification launch.
 * @param {{ currentUser: { id: string } | null, chats: Array<{ id: string }>, setActiveChatId: (id: string) => void, fetchChats?: (opts: { prewarm: boolean }) => Promise<Array<{ id: string }> | undefined> }} options
 */
export function useNotificationNavigation({ currentUser, chats, setActiveChatId, fetchChats }) {
  const [pending, setPending] = useState(() => notificationTargetFromUrl(window.location.href));
  const userIdRef = useRef(currentUser?.id);
  userIdRef.current = currentUser?.id;

  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker) return undefined;
    /** @param {MessageEvent} event */
    const onMessage = event => {
      if (!['coiny:open-chat', 'coiny:notification-probe'].includes(event.data?.type)) return;
      const target = parseNotificationTarget(event.data.target);
      if (event.data.type === 'coiny:notification-probe') {
        event.ports?.[0]?.postMessage({ accepted: Boolean(target && target.ownerId === userIdRef.current) });
        return;
      }
      if (target) setPending(target);
    };
    worker.addEventListener('message', onMessage);
    return () => worker.removeEventListener('message', onMessage);
  }, []);

  const available = Boolean(pending && canOpenNotificationTarget(pending, currentUser?.id, chats));
  useEffect(() => {
    const owner = currentUser?.id;
    if (!pending || !owner) return undefined;
    let active = true;
    /** @param {boolean} open */
    const consume = (open) => {
      if (!active || userIdRef.current !== owner) return;
      if (open) setActiveChatId(pending.chatId);
      setPending(null);
      const url = withoutNotificationTarget(window.location.href);
      window.history.replaceState(window.history.state, '', url);
    };
    if (pending.ownerId !== owner || available) {
      consume(available);
      return undefined;
    }
    // An empty/partial cached list cannot disprove membership. On a missing
    // target only a completed list fetch for the same owner may discard it.
    if (!fetchChats) return undefined;
    let inflight = false;
    const check = async () => {
      if (inflight) return;
      inflight = true;
      try {
        const confirmed = await fetchChats({ prewarm: false });
        if (Array.isArray(confirmed)) consume(canOpenNotificationTarget(pending, owner, confirmed));
      } catch { /* Offline/transient error: leave the link pending. */ }
      finally { inflight = false; }
    };
    void check();
    window.addEventListener('online', check);
    return () => { active = false; window.removeEventListener('online', check); };
  }, [pending, currentUser?.id, available, fetchChats, setActiveChatId]);
}
