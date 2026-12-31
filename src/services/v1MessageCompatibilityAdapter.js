// @ts-check
import { isSupabaseConfigured, supabase } from '../supabaseClient.js';
import { requireClient } from './serviceUtils.ts';

/** Legacy positional API. New E2EE v2 code must never import this adapter. */
export const createV1MessageCompatibilityAdapter = ({
  client = supabase,
  configured = isSupabaseConfigured,
  randomUUID = () => crypto.randomUUID(),
  now = () => new Date()
} = {}) => ({
  /**
   * @param {string} chatId
   * @param {string} senderId
   * @param {string} text
   * @param {string | null | undefined} replyToId
   * @param {string | null | undefined} media
   * @param {string | null} [customId] client-generated id (optimistic/offline sends)
   * @param {{ forwardedFrom?: { name: string } | string | null, recoverRecordingReceipt?: boolean }} [metadata] the offline queue passes a JSON or E2EE-encrypted string
   */
  async sendMessage(chatId, senderId, text, replyToId, media, customId = null, metadata = {}) {
    const finalId = customId || randomUUID();
    if (configured) {
      const { data, error } = await requireClient(client).from('messages').insert({
        id: finalId,
        chat_id: chatId,
        sender_id: senderId,
        text,
        media,
        reply_to: replyToId,
        ...(metadata.forwardedFrom ? { forwarded_from: metadata.forwardedFrom } : {})
      }).select().single();
      // A manual retry of a known recording can race its previously accepted
      // INSERT. A uniqueness error alone is not proof that this account sent it.
      if (customId && metadata.recoverRecordingReceipt === true && error?.code === '23505') {
        const { data: row, error: lookupError } = await requireClient(client).from('messages')
          .select('id,chat_id,sender_id,created_at').eq('id', finalId).eq('chat_id', chatId).eq('sender_id', senderId).maybeSingle();
        if (lookupError) throw lookupError;
        if (row?.id === finalId && row.chat_id === chatId && row.sender_id === senderId) return row;
      }
      if (error) throw error;
      return data;
    }
    return {
      id: finalId,
      senderId,
      senderName: 'Вы',
      ...(metadata.forwardedFrom ? { forwardedFromRaw: metadata.forwardedFrom } : {}),
      text,
      timestamp: now(),
      replyTo: replyToId,
      media,
      read: false,
      reactions: []
    };
  }
});

export const v1MessageCompatibilityAdapter = createV1MessageCompatibilityAdapter();
