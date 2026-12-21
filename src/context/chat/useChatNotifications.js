import { useCallback } from 'react';
import { supabase } from '../../supabaseClient';

/** Persist the signed-in member's personal notification preference. */
export function useChatNotifications({ currentUserId, isCurrentSession, setChats }) {
  return useCallback(async (chatId, enabled) => {
    if (!chatId || !currentUserId || !isCurrentSession()) return false;
    const notifications = enabled === true;
    if (supabase) {
      const { error } = await supabase
        .from('chat_members')
        .update({ notifications })
        .eq('chat_id', chatId)
        .eq('profile_id', currentUserId)
        .select('notifications')
        .single();
      if (error) throw new Error('Не удалось сохранить уведомления для этого чата.', { cause: error });
    }
    if (!isCurrentSession()) return false;
    setChats(chats => chats.map(chat => chat.id === chatId ? { ...chat, notifications } : chat));
    return true;
  }, [currentUserId, isCurrentSession, setChats]);
}
