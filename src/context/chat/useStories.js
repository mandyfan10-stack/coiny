import { useState, useCallback, useRef } from 'react';
import { dataService } from '../../services/dataLayer';
import { initialStories } from '../../mocks/stickerPacks';

export function useStories(currentUser) {
  const ownerId = currentUser?.id ?? null;
  const sessionRef = useRef({ ownerId });
  if (sessionRef.current.ownerId !== ownerId) sessionRef.current = { ownerId };
  const session = sessionRef.current;
  const requestRef = useRef(null);
  const [storyState, setStoryState] = useState({ session, values: initialStories });
  const [selection, setSelection] = useState({ session, id: null });
  const stories = storyState.session === session ? storyState.values : initialStories;
  const activeStoryId = selection.session === session ? selection.id : null;

  const setStories = useCallback(updater => {
    if (sessionRef.current !== session) return;
    setStoryState(previous => {
      if (sessionRef.current !== session) return previous;
      const values = previous.session === session ? previous.values : initialStories;
      return { session, values: typeof updater === 'function' ? updater(values) : updater };
    });
  }, [session]);

  const setActiveStoryId = useCallback(id => {
    if (sessionRef.current !== session) return;
    setSelection(previous => sessionRef.current !== session || (
      previous.session === session && previous.id === id
    ) ? previous : { session, id });
  }, [session]);

  const fetchStories = useCallback(async () => {
    if (!session.ownerId || sessionRef.current !== session) return;
    const request = {};
    requestRef.current = request;
    try {
      const data = await dataService.fetchStories();
      if (sessionRef.current !== session || requestRef.current !== request) return;
      const viewedKey = `tg-viewed-stories-${session.ownerId}`;
      let viewedSaved = [];
      try {
        const stored = localStorage.getItem(viewedKey);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed)) viewedSaved = parsed;
        }
      } catch {
        /* ignore */
      }

      const formatted = (data || []).map((s) => ({
        id: s.id,
        userId: s.user_id,
        userName: s.profiles?.display_name || s.profiles?.username || 'Пользователь',
        userAvatar: s.profiles?.avatar || '🪙',
        media: s.media,
        caption: s.caption,
        viewed: viewedSaved.includes(s.id),
        timestamp: new Date(s.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      }));
      setStories(formatted);
    } catch (e) {
      if (sessionRef.current === session && requestRef.current === request) console.error(e);
    }
  }, [session, setStories]);

  const publishStory = useCallback(async (media, caption, storyId) => {
    if (!session.ownerId || sessionRef.current !== session) return null;
    try {
      const data = await dataService.publishStory(session.ownerId, media, caption, storyId);
      if (sessionRef.current !== session) return null;
      await fetchStories();
      return sessionRef.current === session ? data : null;
    } catch (e) {
      if (sessionRef.current === session) throw e;
      return null;
    }
  }, [session, fetchStories]);

  const viewStory = useCallback((storyId) => {
    if (sessionRef.current !== session) return;
    if (session.ownerId) {
      const viewedKey = `tg-viewed-stories-${session.ownerId}`;
      try {
        const stored = localStorage.getItem(viewedKey);
        const parsed = stored ? JSON.parse(stored) : [];
        const viewedSaved = Array.isArray(parsed) ? parsed : [];
        if (!viewedSaved.includes(storyId)) {
          viewedSaved.push(storyId);
          localStorage.setItem(viewedKey, JSON.stringify(viewedSaved));
        }
      } catch {
        /* ignore */
      }
    }

    setStories((previous) => previous.map((story) => (
      story.id === storyId && !story.viewed ? { ...story, viewed: true } : story
    )));
    setActiveStoryId(storyId);
  }, [session, setStories, setActiveStoryId]);

  const deleteStory = useCallback(async (storyId) => {
    if (!session.ownerId || sessionRef.current !== session) return false;
    try {
      await dataService.deleteStory(storyId);
      if (sessionRef.current !== session) return false;
      await fetchStories();
      setSelection(previous => sessionRef.current === session && previous.session === session && previous.id === storyId
        ? { session, id: null }
        : previous);
      return sessionRef.current === session;
    } catch (e) {
      if (sessionRef.current === session) console.error(e);
      return false;
    }
  }, [fetchStories, session]);

  return {
    stories,
    setStories,
    activeStoryId,
    setActiveStoryId,
    fetchStories,
    publishStory,
    deleteStory,
    viewStory
  };
}
