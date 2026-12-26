import { compareMessages, getMessageCursor } from './messageCursor.ts';

/** A full page only verifies the range from its oldest row onwards. */
export function createHistorySnapshot(messages, pageSize) {
  const hasMore = messages.length >= pageSize;
  const oldest = [...messages].sort(compareMessages)[0];
  return {
    ids: new Set(messages.map((message) => message.id)),
    oldestCursor: hasMore ? getMessageCursor(oldest) : null,
    hasMore
  };
}

export function retainCachedMessage(message, snapshot) {
  if (snapshot.prunedIds) return !snapshot.prunedIds.has(message.id) || Boolean(message.isPending || message.isOptimistic || message.isFailed);
  return Boolean(message.isPending || message.isOptimistic || message.isFailed
    || snapshot.ids.has(message.id)
    || (snapshot.oldestCursor && compareMessages(message, snapshot.oldestCursor) < 0));
}


// Only remove baseline rows actually covered by this server page. For
// keyset pagination the upper endpoint is exclusive; a short page reaches
// the beginning. Keep new confirmations, live edits and pending sends.
export function staleArchiveIds(current, baseline, page, before, pageSize) {
  // A malformed or out-of-range response must never authorize removal.
  if (!getMessageCursor(before) || page.some((m, i) => !getMessageCursor(m)
    || compareMessages(m, before) >= 0 || (i > 0 && compareMessages(page[i - 1], m) >= 0))) return new Set();
  const lower = page.length >= pageSize ? getMessageCursor(page[0]) : null;
  const returned = new Set(page.map(m => m.id));
  const pruned = new Set();
  for (const message of current) {
    if (baseline.get(message.id) !== message || returned.has(message.id)
      || message.isPending || message.isOptimistic || message.isFailed
      || !getMessageCursor(message) || compareMessages(message, before) >= 0
      || (lower && compareMessages(message, lower) < 0)) continue;
    pruned.add(message.id);
  }
  return pruned;
}
