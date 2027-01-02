// @ts-check
export const QUEUE_CHANGE_KEY = 'coiny-offline-queue-change';
export const OUTBOX_DELETE_CHANNEL = 'coiny-outbox-deletion';

/** Notify other tabs; a database-side deletion also needs to refresh its own tab. */
export function signalQueueChange(includeCurrentTab = false) {
  try { localStorage.setItem(QUEUE_CHANGE_KEY, crypto.randomUUID()); } catch { /* storage disabled */ }
  if (includeCurrentTab && typeof window !== 'undefined') window.dispatchEvent(new Event(QUEUE_CHANGE_KEY));
}

/** @param {unknown} err @param {{allowOfflineHint?: boolean}} [options] */
export function isNetworkError(err, { allowOfflineHint = true } = {}) {
  const error = /** @type {{ message?: unknown, code?: unknown, status?: unknown, statusCode?: unknown, name?: unknown } | null | undefined} */ (err);
  const message = String(error?.message || '').trim();
  const status = Number(error?.status ?? error?.statusCode);
  // A real server rejection isn't an offline retry even when connectivity
  // changed by the time the catch handler ran.
  if (status >= 400 || (/^(?:[0-9A-Z]{5}|PGRST[0-9]+)$/i).test(String(error?.code || ''))) return false;
  const offline = allowOfflineHint && typeof navigator !== 'undefined' && navigator.onLine === false;
  return offline
    || /FetchError|failed to fetch|networkerror/i.test(message)
    // WebKit fetch rejects with TypeError("Load failed"). PostgREST
    // serializes it as "TypeError: Load failed" on a status-zero response.
    || (error?.name === 'TypeError' && /^load failed$/i.test(message))
    || /^TypeError:\s*load failed$/i.test(message);
}

/**
 * Build a queue entry for an optimistic offline send.
 * @param {object} input
 * @param {string} input.chatId
 * @param {string} input.senderId
 * @param {string} input.text
 * @param {string | null} [input.replyToId]
 * @param {string | null} [input.media]
 * @param {string} input.optimisticId
 * @param {boolean} [input.hasOfflineMedia]
 * @param {string | null} [input.mediaType]
 * @param {{ name: string } | null} [input.forwardedFrom]
 * @returns {import('../types').OfflineQueueItem}
 */
export function createOfflineQueueItem({
  chatId,
  senderId,
  text,
  replyToId = null,
  media = null,
  optimisticId,
  hasOfflineMedia = false,
  mediaType = null,
  forwardedFrom = null
}) {
  return {
    queueId: optimisticId,
    queuedAt: Date.now(),
    chatId,
    senderId,
    text,
    replyToId,
    media,
    optimisticId,
    hasOfflineMedia,
    mediaType,
    ...(forwardedFrom ? { forwardedFrom } : {}),
    isPending: true,
    isFailed: false
  };
}

/**
 * A late upload only fills an unresolved attachment. A newer permanent media
 * reference (e.g. from Realtime) wins in both the open chat and durable history.
 * @param {unknown} current
 * @param {unknown} uploaded
 */
export function canResolveUploadedMedia(current, uploaded) {
  return typeof uploaded === 'string' && uploaded.length > 0 && !uploaded.startsWith('blob:')
    && (!current || (typeof current === 'string' && current.startsWith('blob:')));
}
