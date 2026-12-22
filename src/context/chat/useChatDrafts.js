import { useCallback, useEffect, useRef, useState } from 'react';
import { consumeChatDraft, loadChatDrafts, saveChatDraft } from '../../utils/indexedDbHelper';

export function useChatDrafts(userId) {
  const [state, setState] = useState({ owner: userId, values: {}, loaded: false });
  const sessionRef = useRef({ userId });
  if (sessionRef.current.userId !== userId) sessionRef.current = { userId };
  const session = sessionRef.current;
  const writes = useRef(new Map());
  const dirty = useRef(new Set());
  const [draftError, setDraftError] = useState(null);
  useEffect(() => {
    let active = true;
    dirty.current = new Set();
    setDraftError(null);
    setState({ owner: userId, values: {}, loaded: false });
    loadChatDrafts(userId).then(values => {
      if (!active) return;
      setState(current => ({ owner: userId, loaded: true, values: {
        ...values, ...Object.fromEntries(Object.entries(current.values).filter(([id]) => dirty.current.has(id)))
      } }));
    }).catch(() => {
      if (active) { setDraftError('Не удалось прочитать черновики на этом устройстве.'); setState(current => ({ ...current, loaded: true })); }
    });
    return () => { active = false; };
  }, [userId]);
  const enqueue = useCallback((chatId, task) => {
    const id = JSON.stringify([userId, chatId]);
    const queue = writes.current;
    const next = (queue.get(id) || Promise.resolve()).catch(() => {}).then(() => {
      if (sessionRef.current === session) return task();
    });
    queue.set(id, next);
    const cleanup = () => { if (queue.get(id) === next) queue.delete(id); };
    next.then(cleanup, cleanup);
    return next;
  }, [session, userId]);

  const updateDraft = useCallback((chatId, draft) => {
    if (!userId || !chatId || sessionRef.current !== session) return;
    dirty.current.add(chatId);
    const value = { text: draft.text || '', replyTo: draft.replyTo || null, revision: crypto.randomUUID() };
    setState(current => ({ ...current, owner: userId, values: { ...(current.owner === userId ? current.values : {}), [chatId]: value } }));
    const next = enqueue(chatId, () => saveChatDraft(userId, chatId, value));
    next.then(() => { if (sessionRef.current === session) setDraftError(null); }).catch(() => { if (sessionRef.current === session) setDraftError('Черновик остался в памяти: не удалось сохранить его на устройстве.'); });
  }, [userId, session, enqueue]);

  const acknowledgeDraft = useCallback(async (chatId, revision) => {
    if (!revision || sessionRef.current !== session) return;
    dirty.current.add(chatId);
    const replaceIfCurrent = replacement => setState(current => {
      if (sessionRef.current !== session || current.owner !== userId || current.values[chatId]?.revision !== revision) return current;
      return { ...current, values: { ...current.values, [chatId]: replacement || { text: '', replyTo: null } } };
    });
    try {
      // Serialize against any pending save in this tab, and condition the
      // persistent deletion independently against other tabs' writes.
      const replacement = await enqueue(chatId, () => consumeChatDraft(userId, chatId, revision));
      replaceIfCurrent(replacement);
    } catch {
      if (sessionRef.current === session) {
        replaceIfCurrent(null);
        setDraftError('Сообщение отправлено, но не удалось обновить сохранённый черновик.');
      }
    }
  }, [userId, session, enqueue]);
  return { drafts: state.owner === userId ? state.values : {}, draftsLoaded: state.owner === userId && state.loaded, updateDraft, acknowledgeDraft, draftError };
}
