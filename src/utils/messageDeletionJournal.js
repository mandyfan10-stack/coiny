// A read keeps its starting cursor. Only confirmations *after* that point
// can invalidate its response. The journal holds just the empty tail, so old
// entries are collectible as soon as the corresponding reads complete.
export function createDeletionJournal() {
  let tail = {};
  return {
    checkpoint: () => tail,
    watch(chatId, id) {
      // The callback may be checked again when React applies the state updater.
      // Keep just the remaining cursor and one boolean, not a session-wide ID set.
      let cursor = tail;
      let deleted = false;
      return () => {
        while (cursor.next) {
          if (cursor.id === id && (!cursor.chatId || cursor.chatId === chatId)) deleted = true;
          cursor = cursor.next;
        }
        return deleted;
      };
    },
    confirm(chatId, id) {
      if (!id) return;
      const next = {};
      Object.assign(tail, { chatId, id, next });
      tail = next;
    }
  };
}

export function excludeDeleted(messages, chatId, cursor) {
  if (!cursor.next) return messages;
  const removed = new Set();
  for (let node = cursor; node.next; node = node.next) {
    // ID-only realtime events carry the message table's global primary key.
    if (!node.chatId || node.chatId === chatId) removed.add(node.id);
  }
  return removed.size ? messages.filter(m => !removed.has(m.id)) : messages;
}
