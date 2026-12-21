/** Delivery receipts are not the current viewer's read state, except for
 * older mock fixtures that have no per-viewer field at all. */
export function isUnreadIncoming(message, viewerId) {
  const senderId = message?.senderId;
  return Boolean(message && senderId !== viewerId && senderId !== 'current'
    && !(message.readForViewer ?? (Array.isArray(message.reads) ? message.reads.includes(viewerId) : message.read)));
}

export function canMarkVisibleChat(documentRef = globalThis.document) {
  return Boolean(documentRef?.visibilityState === 'visible'
    && (typeof documentRef.hasFocus !== 'function' || documentRef.hasFocus()));
}
