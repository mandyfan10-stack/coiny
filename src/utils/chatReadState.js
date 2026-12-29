/** Delivery receipts are not the current viewer's read state, except for
 * older mock fixtures that have no per-viewer field at all. */
export function isUnreadIncoming(message, viewerId) {
  const senderId = message?.senderId;
  return Boolean(message && senderId !== viewerId && senderId !== 'current'
    && !(message.readForViewer ?? (Array.isArray(message.reads) ? message.reads.includes(viewerId) : message.read)));
}

// A count read can overlap incoming messages/receipts, while reactions,
// text edits and sidebar metadata need not invalidate its result.
export function sameViewerUnreadState(before, after, viewerId) {
  if (!before || before.id !== after.id || before.unread_count !== after.unread_count) return false;
  if (before.messages === after.messages) return true;
  const unread = new Set(before.messages.filter(row => isUnreadIncoming(row, viewerId)).map(row => row.id));
  for (const row of after.messages) {
    if (isUnreadIncoming(row, viewerId) && !unread.delete(row.id)) return false;
  }
  return unread.size === 0;
}

export function canMarkVisibleChat(documentRef = globalThis.document) {
  return Boolean(documentRef?.visibilityState === 'visible'
    && (typeof documentRef.hasFocus !== 'function' || documentRef.hasFocus()));
}

// A cached/sidebar row may have reader IDs without an explicit viewer flag.
export function mergeRealtimeReadState(existing, rowRead, viewerId, viewerReceipt, earlyReaders) {
  const readers = new Set([...(existing?.reads || []), ...earlyReaders]);
  const readForViewer = Boolean(viewerReceipt || existing?.readForViewer || readers.has(viewerId));
  if (readForViewer) readers.add(viewerId);
  return { read: Boolean(readers.size || existing?.read || rowRead), reads: [...readers], readForViewer };
}

// Realtime callbacks may finish rendering a message after its read receipts.
// Bound the cache by individual receipts, not by chats or group membership.
export function createRecentReaders(limit = 500) {
  const byMessage = new Map();
  const order = [];
  return {
    add(messageId, readerId) {
      if (!messageId || !readerId || byMessage.get(messageId)?.has(readerId)) return;
      const readers = byMessage.get(messageId) || new Set();
      readers.add(readerId);
      byMessage.set(messageId, readers);
      order.push([messageId, readerId]);
      if (order.length > limit) {
        const [oldMessage, oldReader] = order.shift();
        const oldReaders = byMessage.get(oldMessage);
        oldReaders.delete(oldReader);
        if (!oldReaders.size) byMessage.delete(oldMessage);
      }
    },
    get(messageId) { return byMessage.get(messageId) || []; }
  };
}
