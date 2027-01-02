import {
  decryptOfflineAttachment,
  decryptOfflineQueuePayload,
  encryptOfflineAttachment,
  encryptOfflineQueuePayload,
  generateOfflineQueueKey
} from './offlineQueueCrypto.js';
import { canResolveUploadedMedia, OUTBOX_DELETE_CHANNEL, signalQueueChange } from '../services/offlineQueueCore.js';
import { compareMessages } from './messageCursor.ts';
import { mergeRealtimeReadState } from './chatReadState.js';
import { preferMessageBody } from './messageContent.ts';
import { retainCachedMessage } from './messageHistory.js';

const DB_NAME = 'CoinyOfflineDB';
const DB_VERSION = 10;
const DRAFT_STORE_NAME = 'chat-drafts';
const ATTACHMENT_STORE_NAME = 'offline-attachments';
const E2EE_KEY_STORE_NAME = 'e2ee-keys';
const OFFLINE_QUEUE_STORE_NAME = 'offline-queue';
const LOCAL_KEY_STORE_NAME = 'local-crypto-keys';
const MLS_STATE_STORE_NAME = 'mls-state';
const CRYPTO_OUTBOX_STORE_NAME = 'crypto-outbox';
const CRYPTO_INBOX_STORE_NAME = 'crypto-inbox';
const MESSAGES_CACHE_STORE_NAME = 'messages-cache';
const MESSAGES_CACHE_V2_STORE_NAME = 'messages-cache-v2';
const CHATS_CACHE_STORE_NAME = 'chats-cache';
const MEDIA_CACHE_STORE_NAME = 'media-cache';
const OFFLINE_QUEUE_KEY_ID = 'offline-queue-aes-gcm-v1';
const LEGACY_QUEUE_STORAGE_KEY = 'tg-offline-queue';

// Keep reaction provenance out of ChatMessage/wire fields. A history refresh
// may legitimately persist the same in-memory optimistic array a second time.
const reactionClaims = new WeakMap();
export function ownsOptimisticReaction(reactions, token) {
  return Boolean(token && reactionClaims.get(reactions)?.token === token);
}
function storedReactionClaim(reactions, chatId, userId) {
  const claim = reactionClaims.get(reactions);
  return claim && claim.chatId === String(chatId) && claim.userId === userContext(userId)
    ? { localReactionToken: claim.token } : {};
}
function restoreReactionClaim(record, chatId, userId) {
  const { localReactionToken, ...row } = record;
  if (localReactionToken && Array.isArray(row.reactions)) reactionClaims.set(row.reactions,
    { token: localReactionToken, chatId: String(chatId), userId: userContext(userId) });
  return row;
}

let dbPromise = null;
let activeDatabase = null;
let databaseCleanup = null;
let databaseGeneration = 0;
const localKeyPromises = new Map();

function assertDatabaseGeneration(generation) {
  if (databaseCleanup || generation !== databaseGeneration) {
    const error = new Error('Локальное хранилище очищается. Повторите действие после завершения выхода.');
    error.code = 'COINY_STORAGE_CLEARING';
    throw error;
  }
}

function ensureStores(db) {
  for (const storeName of [
    DRAFT_STORE_NAME,
    ATTACHMENT_STORE_NAME,
    E2EE_KEY_STORE_NAME,
    OFFLINE_QUEUE_STORE_NAME,
    LOCAL_KEY_STORE_NAME,
    MLS_STATE_STORE_NAME,
    CRYPTO_OUTBOX_STORE_NAME,
    CRYPTO_INBOX_STORE_NAME,
    MESSAGES_CACHE_STORE_NAME
  ]) {
    if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
  }

  if (!db.objectStoreNames.contains(MESSAGES_CACHE_V2_STORE_NAME)) {
    const msgStore = db.createObjectStore(MESSAGES_CACHE_V2_STORE_NAME, { keyPath: 'id' });
    msgStore.createIndex('by-chat', 'chatId', { unique: false });
    msgStore.createIndex('by-chat-timestamp', ['chatId', 'timestampIso'], { unique: false });
  }

  if (!db.objectStoreNames.contains(CHATS_CACHE_STORE_NAME)) {
    db.createObjectStore(CHATS_CACHE_STORE_NAME, { keyPath: 'id' });
  }

  if (!db.objectStoreNames.contains(MEDIA_CACHE_STORE_NAME)) {
    const mediaStore = db.createObjectStore(MEDIA_CACHE_STORE_NAME, { keyPath: 'key' });
    mediaStore.createIndex('by-accessed', 'lastAccessedAt', { unique: false });
  }
}

function openDatabase(version) {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not supported in this environment'));
  }
  return new Promise((resolve, reject) => {
    const generation = databaseGeneration;
    const request = typeof version === 'number'
      ? indexedDB.open(DB_NAME, version)
      : indexedDB.open(DB_NAME);

    request.onupgradeneeded = (event) => {
      ensureStores(event.target.result);
      // Old media entries have no account owner. Never migrate their plaintext
      // into an authenticated account's cache.
      if (event.oldVersion < 10) event.target.transaction.objectStore(MEDIA_CACHE_STORE_NAME).clear();
    };
    request.onsuccess = (event) => {
      const db = event.target.result;
      try { assertDatabaseGeneration(generation); }
      catch (error) { db.close(); reject(error); return; }
      activeDatabase = db;
      const forgetConnection = () => {
        if (activeDatabase !== db) return;
        activeDatabase = null;
        dbPromise = null;
        localKeyPromises.clear();
      };
      db.onversionchange = () => {
        db.close();
        forgetConnection();
      };
      db.onclose = forgetConnection;
      resolve(db);
    };
    request.onerror = (event) => reject(event.target.error || new Error('IndexedDB open failed'));
    request.onblocked = () => {
      console.warn('IndexedDB upgrade is blocked; close other Coiny tabs and retry.');
    };
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = (event) => resolve(event.target.result);
    request.onerror = (event) => reject(event.target.error || new Error('IndexedDB request failed'));
  });
}

async function getStoreValue(storeName, key) {
  const generation = databaseGeneration;
  const db = await initOfflineDB();
  assertDatabaseGeneration(generation);
  return requestResult(db.transaction(storeName, 'readonly').objectStore(storeName).get(key));
}

async function putStoreValue(storeName, key, value) {
  const generation = databaseGeneration;
  const db = await initOfflineDB();
  assertDatabaseGeneration(generation);
  const transaction = db.transaction(storeName, 'readwrite');
  const result = await requestResult(transaction.objectStore(storeName).put(value, key));
  await transactionComplete(transaction);
  return result;
}

async function deleteStoreValue(storeName, key) {
  const generation = databaseGeneration;
  const db = await initOfflineDB();
  assertDatabaseGeneration(generation);
  const transaction = db.transaction(storeName, 'readwrite');
  const result = await requestResult(transaction.objectStore(storeName).delete(key));
  await transactionComplete(transaction);
  return result;
}

async function getLocalCryptoKey() {
  if (!localKeyPromises.has(OFFLINE_QUEUE_KEY_ID)) {
    const generation = databaseGeneration;
    const pending = (async () => {
      const existing = await getStoreValue(LOCAL_KEY_STORE_NAME, OFFLINE_QUEUE_KEY_ID);
      assertDatabaseGeneration(generation);
      if (typeof CryptoKey !== 'undefined' && existing instanceof CryptoKey) return existing;
      const generated = await generateOfflineQueueKey();
      assertDatabaseGeneration(generation);
      // Other tabs can generate a candidate concurrently. Select/store the key
      // in one serialized read-write transaction so an existing key never changes.
      const db = await initOfflineDB();
      assertDatabaseGeneration(generation);
      const transaction = db.transaction(LOCAL_KEY_STORE_NAME, 'readwrite');
      const store = transaction.objectStore(LOCAL_KEY_STORE_NAME);
      const current = await requestResult(store.get(OFFLINE_QUEUE_KEY_ID));
      const selected = typeof CryptoKey !== 'undefined' && current instanceof CryptoKey ? current : generated;
      if (selected === generated) await requestResult(store.put(generated, OFFLINE_QUEUE_KEY_ID));
      await transactionComplete(transaction);
      return selected;
    })().catch((error) => {
      if (localKeyPromises.get(OFFLINE_QUEUE_KEY_ID) === pending) localKeyPromises.delete(OFFLINE_QUEUE_KEY_ID);
      throw error;
    });
    localKeyPromises.set(OFFLINE_QUEUE_KEY_ID, pending);
  }
  return localKeyPromises.get(OFFLINE_QUEUE_KEY_ID);
}

function userContext(userId) {
  return String(userId || 'anonymous');
}

export function initOfflineDB() {
  try { assertDatabaseGeneration(databaseGeneration); }
  catch (error) { return Promise.reject(error); }
  if (dbPromise) return dbPromise;
  const pending = openDatabase(DB_VERSION).catch((error) => {
    if (error?.name === 'VersionError') return openDatabase(undefined);
    if (dbPromise === pending) dbPromise = null;
    throw error;
  });
  dbPromise = pending;
  return dbPromise;
}

export function getOfflineDbSchemaVersion() {
  return DB_VERSION;
}

const queueEntryPrefix = (userId) => ['entry', userContext(userId)];
const queueEntryKey = (userId, queueId) => [...queueEntryPrefix(userId), queueId];
const queueEntryContext = (userId, queueId) => JSON.stringify(queueEntryKey(userId, queueId));

function isOwnedQueueEntry(item, userId) {
  return item?.senderId === userId && typeof item.queueId === 'string'
    && typeof item.optimisticId === 'string';
}

async function encryptQueueEntry(userId, item, key) {
  // Object URLs do not survive a reload and the associated blob has its own record.
  const body = item.hasOfflineMedia ? { ...item, media: null } : item;
  return { payload: await encryptOfflineQueuePayload(body, key, queueEntryContext(userId, item.queueId)) };
}

/** Legacy snapshots are read once and split atomically. Never overwrite an entry
 * another tab migrated, changed, or already delivered. */
async function migrateOfflineQueue(userId, db, generation) {
  const snapshotKey = `queue:${userContext(userId)}`;
  const legacyRecord = await requestResult(db.transaction(OFFLINE_QUEUE_STORE_NAME).objectStore(OFFLINE_QUEUE_STORE_NAME).get(snapshotKey));
  let plaintext = null;
  try { plaintext = globalThis.localStorage?.getItem(LEGACY_QUEUE_STORAGE_KEY); } catch { /* not available */ }
  if (!legacyRecord && !plaintext) return;
  const key = await getLocalCryptoKey();
  // Preserve the encrypted snapshot if decrypting fails. A failed migration
  // must never turn a user's still-pending messages into an empty queue.
  const fromSnapshot = legacyRecord ? await decryptOfflineQueuePayload(legacyRecord, key, snapshotKey) : [];
  let fromPlaintext = [];
  if (plaintext) {
    try { fromPlaintext = JSON.parse(plaintext); } catch { /* obsolete malformed data */ }
  }
  const legacyEntries = [...(Array.isArray(fromPlaintext) ? fromPlaintext : []), ...(Array.isArray(fromSnapshot) ? fromSnapshot : [])];
  const items = [...new Map(legacyEntries.filter((item) => isOwnedQueueEntry(item, userId)).map((item) => [item.queueId, item])).values()];
  const encrypted = await Promise.all(items.map((item) => encryptQueueEntry(userId, item, key)));
  assertDatabaseGeneration(generation);
  const transaction = db.transaction(OFFLINE_QUEUE_STORE_NAME, 'readwrite');
  const complete = transactionComplete(transaction);
  const store = transaction.objectStore(OFFLINE_QUEUE_STORE_NAME);
  const anchorKey = [...queueEntryPrefix(userId), 'legacy-migration'];
  const current = await requestResult(store.get(snapshotKey));
  const migrated = await requestResult(store.get(anchorKey));
  const ownsSnapshot = Boolean(legacyRecord && current?.ciphertext === legacyRecord.ciphertext && current?.iv === legacyRecord.iv);
  if (!migrated && (ownsSnapshot || (!legacyRecord && !current))) {
    for (let index = 0; index < items.length; index += 1) {
      const entryKey = queueEntryKey(userId, items[index].queueId);
      if (!(await requestResult(store.get(entryKey)))) store.put(encrypted[index], entryKey);
    }
    store.put({ migrated: true }, anchorKey);
  }
  if (ownsSnapshot) store.delete(snapshotKey);
  await complete;
  try {
    if (plaintext && globalThis.localStorage?.getItem(LEGACY_QUEUE_STORAGE_KEY) === plaintext) {
      const remaining = Array.isArray(fromPlaintext) ? fromPlaintext.filter((item) => item?.senderId && item.senderId !== userId) : [];
      if (remaining.length) globalThis.localStorage.setItem(LEGACY_QUEUE_STORAGE_KEY, JSON.stringify(remaining));
      else globalThis.localStorage.removeItem(LEGACY_QUEUE_STORAGE_KEY);
    }
  } catch { /* only the post-commit legacy cleanup failed */ }
}

export async function loadEncryptedOfflineQueue(userId) {
  if (!userId) return [];
  const generation = databaseGeneration;
  const db = await initOfflineDB();
  assertDatabaseGeneration(generation);
  await migrateOfflineQueue(userId, db, generation);
  assertDatabaseGeneration(generation);
  const store = db.transaction(OFFLINE_QUEUE_STORE_NAME).objectStore(OFFLINE_QUEUE_STORE_NAME);
  const range = IDBKeyRange.bound(queueEntryPrefix(userId), [...queueEntryPrefix(userId), []], false, true);
  const [keys, records] = await Promise.all([requestResult(store.getAllKeys(range)), requestResult(store.getAll(range))]);
  if (!records.some((record) => record?.payload)) return [];
  const key = await getLocalCryptoKey();
  const result = await Promise.all(records.map(async (record, index) => {
    if (!record?.payload) return null;
    const queueId = keys[index][2];
    const item = await decryptOfflineQueuePayload(record.payload, key, queueEntryContext(userId, queueId));
    if (!isOwnedQueueEntry(item, userId) || item.queueId !== queueId) throw new Error('Некорректная запись очереди сообщений.');
    return item;
  }));
  assertDatabaseGeneration(generation);
  return result.filter(Boolean).sort((a, b) => (a.queuedAt || 0) - (b.queuedAt || 0) || a.queueId.localeCompare(b.queueId));
}

export async function getOfflineQueueEntry(userId, queueId) {
  if (!userId || !queueId) return null;
  const generation = databaseGeneration;
  const record = await getStoreValue(OFFLINE_QUEUE_STORE_NAME, queueEntryKey(userId, queueId));
  if (!record?.payload) return null;
  const item = await decryptOfflineQueuePayload(record.payload, await getLocalCryptoKey(), queueEntryContext(userId, queueId));
  assertDatabaseGeneration(generation);
  if (!isOwnedQueueEntry(item, userId) || item.queueId !== queueId) throw new Error('Некорректная запись очереди сообщений.');
  return item;
}

/** Add a durable item, or update an existing item without reviving a removed one.
 * The encrypted item and its cached status are committed together. */
export async function putOfflineQueueEntry(userId, item, message, { update = false } = {}) {
  if (!userId || !isOwnedQueueEntry(item, userId)) throw new Error('Неверный владелец сообщения в очереди.');
  const generation = databaseGeneration;
  const record = await encryptQueueEntry(userId, item, await getLocalCryptoKey());
  const db = await initOfflineDB();
  assertDatabaseGeneration(generation);
  const tx = db.transaction([OFFLINE_QUEUE_STORE_NAME, MESSAGES_CACHE_V2_STORE_NAME], 'readwrite');
  const complete = transactionComplete(tx);
  const queueStore = tx.objectStore(OFFLINE_QUEUE_STORE_NAME);
  const key = queueEntryKey(userId, item.queueId);
  const existing = await requestResult(queueStore.get(key));
  if (update && !existing) {
    await complete;
    return false;
  }
  queueStore.put(record, key);
  const cache = tx.objectStore(MESSAGES_CACHE_V2_STORE_NAME);
  const cached = await requestResult(cache.get(item.optimisticId));
  const owned = cached?.userId === userContext(userId) && cached.chatId === item.chatId;
  const awaitingConfirmation = !owned || cached.isPending || cached.isOptimistic || cached.isFailed;
  if (message && awaitingConfirmation) {
    cache.put(normalizeCachedMessage({ ...message, media: item.hasOfflineMedia ? null : message.media }, item.chatId, userId));
  } else if (owned && awaitingConfirmation) {
    cache.put({ ...cached, isFailed: Boolean(item.isFailed), isPending: !item.isFailed, isOptimistic: true });
  }
  await complete;
  return true;
}

export async function readCachedOutboxConfirmation(userId, item) {
  if (!isOwnedQueueEntry(item, userId)) return null;
  const cached = await getStoreValue(MESSAGES_CACHE_V2_STORE_NAME, item.optimisticId);
  return cached?.userId === userContext(userId) && cached.chatId === item.chatId
    && !cached.isPending && !cached.isOptimistic && !cached.isFailed
    ? denormalizeCachedMessage(cached) : null;
}

/** Commit removal, including the optimistic cache and attachment, in one transaction. */
export async function settleOfflineQueueEntry(userId, item, confirmed = null) {
  if (!userId || !isOwnedQueueEntry(item, userId)) throw new Error('Неверный владелец сообщения в очереди.');
  const generation = databaseGeneration;
  const db = await initOfflineDB();
  assertDatabaseGeneration(generation);
  const tx = db.transaction([OFFLINE_QUEUE_STORE_NAME, MESSAGES_CACHE_V2_STORE_NAME, MESSAGES_CACHE_STORE_NAME, ATTACHMENT_STORE_NAME], 'readwrite');
  const complete = transactionComplete(tx);
  const cache = tx.objectStore(MESSAGES_CACHE_V2_STORE_NAME);
  const legacy = tx.objectStore(MESSAGES_CACHE_STORE_NAME);
  const legacyKey = `chat-messages:${userContext(userId)}:${item.chatId}`;
  const queue = tx.objectStore(OFFLINE_QUEUE_STORE_NAME);
  const key = queueEntryKey(userId, item.queueId);
  const [exists, cached, oldMessages] = await Promise.all([
    requestResult(queue.getKey(key)), requestResult(cache.get(item.optimisticId)), requestResult(legacy.get(legacyKey))
  ]);
  // An explicit server DELETE (possibly in another tab) or another successful
  // drain already retired this exact item. Never reconstruct history from it.
  if (!exists) { await complete; return false; }
  queue.delete(key);
  tx.objectStore(ATTACHMENT_STORE_NAME).delete(item.optimisticId);
  const scoped = cached?.userId === userContext(userId) && cached.chatId === String(item.chatId);
  const settled = scoped && !cached.isOptimistic && !cached.isPending && !cached.isFailed;
  if (scoped && !settled) cache.delete(item.optimisticId);
  // Realtime can confirm, edit and mark this ID read before the offline
  // request returns. Its older queue payload only contributes the canonical
  // clock and a permanent reference for a not-yet-resolved upload.
  const clock = confirmed?.createdAt && Number.isFinite(Date.parse(confirmed.createdAt))
    ? { createdAt: confirmed.createdAt, timestampIso: new Date(confirmed.createdAt).toISOString() } : null;
  const enrichSettled = (row) => ({
    ...row,
    ...(clock ? { ...clock, ...('timestamp' in row ? { timestamp: clock.timestampIso } : {}) } : {}),
    ...(item.hasOfflineMedia && canResolveUploadedMedia(row.media, confirmed?.media) ? { media: confirmed.media } : {})
  });
  if (confirmed) {
    if (settled && String(confirmed.id) === cached.id) cache.put(enrichSettled(cached));
    else cache.put(normalizeCachedMessage(confirmed, item.chatId, userId));
  }
  if (Array.isArray(oldMessages)) {
    const next = oldMessages.filter((message) => message.id !== item.optimisticId
      || (!message.isPending && !message.isOptimistic && !message.isFailed));
    legacy.put(confirmed && String(confirmed.id) === item.optimisticId
      ? next.map(message => message.id === item.optimisticId ? enrichSettled(message) : message)
      : next, legacyKey);
  }
  await complete;
  return true;
}

export async function saveOfflineAttachment(optimisticId, blob, userId = 'anonymous') {
  const generation = databaseGeneration;
  const context = `attachment:${userContext(userId)}:${optimisticId}`;
  const encryptedBlob = await encryptOfflineAttachment(blob, await getLocalCryptoKey(), context);
  assertDatabaseGeneration(generation);
  const metadata = {
    mimeType: blob.type || 'application/octet-stream',
    size: blob.size,
    userId: userContext(userId)
  };
  try {
    // Keep the existing format readable by older open tabs wherever it works.
    await putStoreValue(ATTACHMENT_STORE_NAME, optimisticId, { ...metadata, version: 1, blob: encryptedBlob });
  } catch (error) {
    // Some WebKit storage modes support ArrayBuffer but cannot serialize a
    // Blob into an object store. Do not retry quota, abort, or other failures.
    if (error?.name !== 'DataCloneError'
        && !(error?.name === 'UnknownError' && /\bblob\b/i.test(error.message))) throw error;
    assertDatabaseGeneration(generation);
    const bytes = await encryptedBlob.arrayBuffer();
    assertDatabaseGeneration(generation);
    await putStoreValue(ATTACHMENT_STORE_NAME, optimisticId, { ...metadata, version: 2, bytes });
  }
}

export async function getOfflineAttachment(optimisticId, userId = 'anonymous') {
  const record = await getStoreValue(ATTACHMENT_STORE_NAME, optimisticId);
  if (!record) return null;
  if (record instanceof Blob) return record; // Legacy plaintext record; rewritten on next enqueue.
  if (record.userId !== userContext(userId)) return null;
  const encryptedBlob = record.version === 1 && record.blob instanceof Blob ? record.blob
    : record.version === 2 && record.bytes instanceof ArrayBuffer ? new Blob([record.bytes])
    : null;
  if (!encryptedBlob) return null;
  const context = `attachment:${record.userId}:${optimisticId}`;
  return decryptOfflineAttachment(
    encryptedBlob,
    await getLocalCryptoKey(),
    record.mimeType,
    context
  );
}

export function deleteOfflineAttachment(optimisticId) {
  return deleteStoreValue(ATTACHMENT_STORE_NAME, optimisticId);
}

export function savePrivateKey(userId, key, publicKey = null) {
  return putStoreValue(E2EE_KEY_STORE_NAME, userId, {
    key,
    publicKey,
    storedAt: new Date().toISOString()
  });
}

export function isPrivateKeyRecordCurrent(record, publicKey) {
  return Boolean(record?.key && typeof record.publicKey === 'string' && record.publicKey === publicKey);
}

export function getPrivateKey(userId) {
  return getStoreValue(E2EE_KEY_STORE_NAME, userId);
}

export async function deletePrivateKeyForProfile(userId, expectedPublicKey) {
  const generation = databaseGeneration;
  const db = await initOfflineDB();
  assertDatabaseGeneration(generation);
  // Compare and delete in the same transaction, including across tabs.
  const transaction = db.transaction(E2EE_KEY_STORE_NAME, 'readwrite');
  const store = transaction.objectStore(E2EE_KEY_STORE_NAME);
  const record = await requestResult(store.get(userId));
  const superseded = typeof record?.publicKey === 'string' && record.publicKey !== expectedPublicKey;
  // A legacy record without public metadata cannot be restored by a live profile.
  if (record && !superseded) await requestResult(store.delete(userId));
  await transactionComplete(transaction);
}

export function saveCurrentE2EEDeviceId(userId, deviceId) {
  return putStoreValue(LOCAL_KEY_STORE_NAME, `e2ee-device:${userContext(userId)}`, String(deviceId));
}

export function getCurrentE2EEDeviceId(userId) {
  return getStoreValue(LOCAL_KEY_STORE_NAME, `e2ee-device:${userContext(userId)}`);
}

function transactionComplete(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('IndexedDB transaction failed'));
    transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted'));
  });
}

/** Atomically persist an MLS state transition and its encrypted upload record. */
export async function commitConversationCryptoTransition(userId, chatId, serializedState, outboxRecord) {
  const owner = userContext(userId);
  const stateContext = `mls-state:${owner}:${chatId}`;
  const outboxContext = `mls-outbox:${owner}:${outboxRecord.id}`;
  const key = await getLocalCryptoKey();
  const [encryptedState, encryptedOutbox] = await Promise.all([
    encryptOfflineQueuePayload(serializedState, key, stateContext),
    encryptOfflineQueuePayload(outboxRecord, key, outboxContext)
  ]);
  const db = await initOfflineDB();
  const transaction = db.transaction([MLS_STATE_STORE_NAME, CRYPTO_OUTBOX_STORE_NAME], 'readwrite');
  transaction.objectStore(MLS_STATE_STORE_NAME).put(encryptedState, stateContext);
  transaction.objectStore(CRYPTO_OUTBOX_STORE_NAME).put({
    context: outboxContext,
    payload: encryptedOutbox,
    createdAt: new Date().toISOString()
  }, outboxRecord.id);
  await transactionComplete(transaction);
}

/** Atomically persist a receive-state transition and its replay-protected inbox receipt. */
export async function commitConversationDecryptTransition(userId, chatId, serializedState, inboxRecord) {
  const owner = userContext(userId);
  const stateContext = `mls-state:${owner}:${chatId}`;
  const inboxContext = `mls-inbox:${owner}:${inboxRecord.id}`;
  const key = await getLocalCryptoKey();
  const [encryptedState, encryptedInbox] = await Promise.all([
    encryptOfflineQueuePayload(serializedState, key, stateContext),
    encryptOfflineQueuePayload(inboxRecord, key, inboxContext)
  ]);
  const db = await initOfflineDB();
  const transaction = db.transaction([MLS_STATE_STORE_NAME, CRYPTO_INBOX_STORE_NAME], 'readwrite');
  transaction.objectStore(MLS_STATE_STORE_NAME).put(encryptedState, stateContext);
  transaction.objectStore(CRYPTO_INBOX_STORE_NAME).put({
    context: inboxContext,
    payload: encryptedInbox,
    receivedAt: new Date().toISOString()
  }, inboxRecord.id);
  await transactionComplete(transaction);
}

export async function loadConversationCryptoState(userId, chatId) {
  const context = `mls-state:${userContext(userId)}:${chatId}`;
  const record = await getStoreValue(MLS_STATE_STORE_NAME, context);
  if (!record) return null;
  return decryptOfflineQueuePayload(record, await getLocalCryptoKey(), context);
}

export async function clearOfflineDatabase() {
  if (!databaseCleanup) {
    // Invalidate pending reads/encryption before yielding. Creating a database
    // just to delete it, or letting a cache fallback reopen it, races WebKit's
    // pending transactions during sign-out.
    const opening = dbPromise;
    databaseGeneration += 1;
    dbPromise = null;
    localKeyPromises.clear();
    const cleanup = (async () => {
      const db = await opening?.catch(() => null);
      db?.close();
      if (activeDatabase === db) activeDatabase = null;
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(DB_NAME);
        request.onsuccess = () => resolve();
        request.onerror = (event) => reject(event.target.error || new Error('IndexedDB delete failed'));
        // "blocked" may only mean a closing connection still has a transaction.
        // Wait for success; a real blocker is reported by the bounded wait below.
      });
    })();
    databaseCleanup = cleanup;
    const finish = () => { if (databaseCleanup === cleanup) databaseCleanup = null; };
    void cleanup.then(finish, finish);
  }
  const cleanup = databaseCleanup;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Не удалось очистить локальные данные: закройте другие вкладки Coiny и повторите выход.')), 5000);
    cleanup.then(() => { clearTimeout(timer); resolve(); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

/**
 * Normalize message object for relational indexing in messages-cache-v2
 */
export function normalizeCachedMessage(m, chatId, userId) {
  if (!m || !m.id) return null;
  const ts = m.timestamp instanceof Date ? m.timestamp : new Date(m.timestamp || Date.now());
  const validTs = isNaN(ts.getTime()) ? new Date() : ts;
  return {
    id: String(m.id),
    chatId: String(chatId || m.chatId || m.chat_id || ''),
    userId: userContext(userId),
    senderId: m.senderId || m.sender_id || '',
    senderName: m.senderName || '',
    text: typeof m.text === 'string' ? m.text : '',
    media: m.media || null,
    mediaPath: m.mediaPath || m.media_path || null,
    replyTo: m.replyTo || m.reply_to || null,
    read: Boolean(m.read),
    ...(typeof m.readForViewer === 'boolean' ? { readForViewer: m.readForViewer } : {}),
    reads: Array.isArray(m.reads) ? m.reads : [],
    reactions: Array.isArray(m.reactions) ? m.reactions : [],
    ...storedReactionClaim(m.reactions, chatId, userId),
    timestampIso: validTs.toISOString(),
    createdAt: m.createdAt || null,
    editedAt: m.editedAt || null,
    cryptoVersion: m.cryptoVersion || 1,
    requiresUpdate: Boolean(m.requiresUpdate),
    forwardedFrom: m.forwardedFrom || null,
    isOptimistic: Boolean(m.isOptimistic),
    isPending: Boolean(m.isPending),
    isLocked: Boolean(m.isLocked),
    isFailed: Boolean(m.isFailed)
  };
}

/**
 * Denormalize cached message row to runtime ChatMessage format
 */
export function denormalizeCachedMessage(row) {
  if (!row) return null;
  return {
    ...restoreReactionClaim(row, row.chatId, row.userId),
    timestamp: new Date(row.timestampIso)
  };
}

/**
 * Persist or update a single message in messages-cache-v2
 */
export async function saveCachedMessage(message, chatId, userId) {
  if (!message || !message.id || typeof indexedDB === 'undefined') return;
  const norm = normalizeCachedMessage(message, chatId, userId);
  if (!norm || !norm.chatId) return;

  try {
    const db = await initOfflineDB();
    const tx = db.transaction(MESSAGES_CACHE_V2_STORE_NAME, 'readwrite');
    tx.objectStore(MESSAGES_CACHE_V2_STORE_NAME).put(norm);
    await transactionComplete(tx);
  } catch (err) {
    console.warn('Failed to save message in messages-cache-v2:', err);
  }
}

/**
 * Batch saves messages in messages-cache-v2 (relational storage per message)
 */
export async function saveCachedMessagesBatch(chatId, messages, userId, snapshot = null) {
  if (!chatId || !Array.isArray(messages) || (!messages.length && !snapshot) || typeof indexedDB === 'undefined') return;
  try {
    const generation = databaseGeneration;
    const db = await initOfflineDB();
    assertDatabaseGeneration(generation);
    const tx = db.transaction([MESSAGES_CACHE_V2_STORE_NAME, MESSAGES_CACHE_STORE_NAME], 'readwrite');
    const store = tx.objectStore(MESSAGES_CACHE_V2_STORE_NAME);

    if (snapshot) {
      const request = store.index('by-chat').openCursor(IDBKeyRange.only(String(chatId)));
      request.onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor) return;
        if (cursor.value.userId === userContext(userId) && !retainCachedMessage(cursor.value, snapshot)) {
          cursor.delete();
        }
        cursor.continue();
      };
    }

    for (const m of messages) {
      const norm = normalizeCachedMessage(m, chatId, userId);
      if (norm) {
        store.put(norm);
      }
    }
    // Queue both writes together: an older batch must not overwrite the legacy
    // snapshot after a newer delete has committed to the relational store.
    tx.objectStore(MESSAGES_CACHE_STORE_NAME).put(legacySnapshot(messages, chatId, userId), `chat-messages:${userContext(userId)}:${chatId}`);
    await transactionComplete(tx);
  } catch (err) {
    console.warn('Failed to save messages batch in IndexedDB:', err);
  }
}

/**
 * Retrieve messages for a chat from messages-cache-v2 sorted chronologically
 */
export async function getCachedMessagesForChat(chatId, userId, limit = 200) {
  if (!chatId || typeof indexedDB === 'undefined') return [];
  const generation = databaseGeneration;
  const canRead = () => !databaseCleanup && generation === databaseGeneration;
  try {
    const db = await initOfflineDB();
    if (!canRead()) return [];
    const tx = db.transaction(MESSAGES_CACHE_V2_STORE_NAME, 'readonly');
    const store = tx.objectStore(MESSAGES_CACHE_V2_STORE_NAME);
    const index = store.index('by-chat-timestamp');

    const lowerBound = [String(chatId), ''];
    const upperBound = [String(chatId), '\uffff'];
    const range = IDBKeyRange.bound(lowerBound, upperBound);

    return new Promise((resolve) => {
      const results = [];
      let lastTimestamp = null;
      const req = index.openCursor(range, 'prev'); // Most recent first
      req.onsuccess = (e) => {
        if (!canRead()) { resolve([]); return; }
        const cursor = e.target.result;
        if (cursor && (results.length < limit || cursor.value.timestampIso === lastTimestamp)) {
          if (cursor.value.userId === userContext(userId)) {
            results.push(denormalizeCachedMessage(cursor.value));
            lastTimestamp = cursor.value.timestampIso;
          }
          cursor.continue();
        } else {
          if (results.length === 0) {
            // Fallback to legacy messages-cache if v2 has no entries for this chat yet
            getCachedMessages(chatId, userId).then((legacy) => {
              resolve(Array.isArray(legacy) ? legacy : []);
            }).catch(() => resolve([]));
          } else {
            resolve(results.sort(compareMessages).slice(-limit));
          }
        }
      };
      req.onerror = () => {
        if (!canRead()) { resolve([]); return; }
        getCachedMessages(chatId, userId).then((legacy) => {
          resolve(Array.isArray(legacy) ? legacy : []);
        }).catch(() => resolve([]));
      };
    });
  } catch (err) {
    if (!canRead()) return [];
    console.warn('Failed to read messages-cache-v2:', err);
    return getCachedMessages(chatId, userId).catch(() => []);
  }
}

/**
 * Retrieve a cache page before a (timestamp, id) cursor. Timestamp-only callers
 * retain the legacy exclusive-time behavior.
 */
export async function getCachedMessagesBeforeTimestamp(chatId, beforeTimestamp, limit = 30, userId) {
  if (!chatId || !beforeTimestamp || typeof indexedDB === 'undefined') return [];
  try {
    const beforeCursor = beforeTimestamp?.id ? beforeTimestamp : null;
    const beforeDate = new Date(beforeCursor?.timestamp || beforeTimestamp);
    if (isNaN(beforeDate.getTime())) return [];
    const beforeIso = beforeDate.toISOString();

    const db = await initOfflineDB();
    const tx = db.transaction(MESSAGES_CACHE_V2_STORE_NAME, 'readonly');
    const store = tx.objectStore(MESSAGES_CACHE_V2_STORE_NAME);
    const index = store.index('by-chat-timestamp');

    const lowerBound = [String(chatId), ''];
    const upperBound = [String(chatId), beforeIso];
    const range = IDBKeyRange.bound(lowerBound, upperBound, false, !beforeCursor);

    return new Promise((resolve) => {
      const results = [];
      let lastTimestamp = null;
      const req = index.openCursor(range, 'prev'); // Most recent before timestamp
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        // Read the whole boundary millisecond before sorting: server timestamps
        // can differ in microseconds even when IndexedDB's Date index is equal.
        if (cursor && (results.length < limit || cursor.value.timestampIso === lastTimestamp)) {
          if (cursor.value.userId === userContext(userId)
            && !cursor.value.isPending && !cursor.value.isOptimistic && !cursor.value.isFailed
            && (!beforeCursor || compareMessages(cursor.value, beforeCursor) < 0)) {
            results.push(denormalizeCachedMessage(cursor.value));
            lastTimestamp = cursor.value.timestampIso;
          }
          cursor.continue();
        } else {
          resolve(results.sort(compareMessages).slice(-limit));
        }
      };
      req.onerror = () => resolve([]);
    });
  } catch (err) {
    console.warn('Failed to read messages before timestamp:', err);
    return [];
  }
}

/**
 * Delete a single cached message by message ID
 */
export async function deleteCachedMessage(messageId, chatId, userId, { confirmedDelete = false, retryChange = 2 } = {}) {
  if (!messageId || !userId || typeof indexedDB === 'undefined') return;
  try {
    const generation = databaseGeneration;
    const db = await initOfflineDB();
    // Queue bodies are encrypted. Validate the destination before opening the
    // write transaction, then compare the verified envelope inside it.
    const id = String(messageId), queueKey = queueEntryKey(userId, id);
    let matchingPayload, queuedChatId;
    if (confirmedDelete) {
      const queued = await requestResult(db.transaction(OFFLINE_QUEUE_STORE_NAME).objectStore(OFFLINE_QUEUE_STORE_NAME).get(queueKey));
      if (queued?.payload) {
        try {
          const item = await decryptOfflineQueuePayload(queued.payload, await getLocalCryptoKey(), queueEntryContext(userId, id));
          if (isOwnedQueueEntry(item, userId) && item.queueId === id && item.optimisticId === id
              && (!chatId || item.chatId === chatId)) {
            matchingPayload = queued.payload;
            queuedChatId = item.chatId;
          }
        } catch { /* Leave an unreadable queue record alone; still remove confirmed history. */ }
      }
    }
    assertDatabaseGeneration(generation);
    const stores = [MESSAGES_CACHE_V2_STORE_NAME, MESSAGES_CACHE_STORE_NAME, CHATS_CACHE_STORE_NAME];
    if (matchingPayload) stores.push(OFFLINE_QUEUE_STORE_NAME, ATTACHMENT_STORE_NAME);
    const tx = db.transaction(stores, 'readwrite');
    const cache = tx.objectStore(MESSAGES_CACHE_V2_STORE_NAME);
    const legacy = tx.objectStore(MESSAGES_CACHE_STORE_NAME);
    const owner = userContext(userId);
    let retired = false, changed = false;
    if (matchingPayload) {
      // The server message UUID is the outgoing queue key. Limit removal to
      // this owner and an actual queued item, not an ordinary cache eviction.
      const queue = tx.objectStore(OFFLINE_QUEUE_STORE_NAME);
      const pending = queue.get(queueKey);
      pending.onsuccess = () => {
        if (!pending.result?.payload) return;
        if (pending.result.payload.iv !== matchingPayload.iv || pending.result.payload.ciphertext !== matchingPayload.ciphertext) {
          changed = true;
          return;
        }
        retired = true;
        queue.delete(queueKey);
        const files = tx.objectStore(ATTACHMENT_STORE_NAME);
        const attachment = files.get(id);
        attachment.onsuccess = () => {
          if (attachment.result?.userId === owner) files.delete(id);
        };
      };
    }
    // The sidebar hydrates from a separate owner-scoped snapshot even when
    // no history request is pending. Remove its preview in the same commit.
    const lists = tx.objectStore(CHATS_CACHE_STORE_NAME);
    const list = lists.get(`chats:${owner}`);
    list.onsuccess = () => {
      const row = list.result;
      if (!Array.isArray(row?.chats)) return;
      let changed = false;
      const chats = row.chats.map(chat => {
        if ((chatId && chat.id !== chatId) || !Array.isArray(chat.messages) || !chat.messages.some(m => m.id === id)) return chat;
        changed = true;
        return { ...chat, messages: chat.messages.filter(m => m.id !== id) };
      });
      if (changed) lists.put({ ...row, chats });
    };
    const request = cache.get(id);
    request.onsuccess = () => {
      const row = request.result;
      const owned = row?.userId === owner;
      // Some realtime DELETE payloads contain the primary key only.
      const chat = chatId || (owned && row.chatId);
      if (!chat) {
        // An ID-only event can refer to an unopened chat that predates v2.
        // Search only this owner's legacy snapshots. Legacy keys concatenate
        // owner and chat with ':'; skip ambiguous keys rather than touch
        // another account, and leave all other messages intact.
        if (owner.includes(':')) return;
        const prefix = `chat-messages:${owner}:`;
        const scan = legacy.openCursor(IDBKeyRange.bound(prefix, prefix + '\uffff'));
        scan.onsuccess = () => {
          const cursor = scan.result;
          if (!cursor) return;
          if (!cursor.key.slice(prefix.length).includes(':') && Array.isArray(cursor.value)
            && cursor.value.some(item => item?.id === id)) {
            cursor.update(cursor.value.filter(item => item?.id !== id));
          }
          cursor.continue();
        };
        return;
      }
      if (owned && row.chatId === String(chat)) cache.delete(id);
      const key = `chat-messages:${owner}:${chat}`;
      const snapshot = legacy.get(key);
      snapshot.onsuccess = () => {
        if (Array.isArray(snapshot.result) && snapshot.result.some(item => item.id === id)) {
          legacy.put(snapshot.result.filter(item => item.id !== id), key);
        }
      };
    };
    await transactionComplete(tx);
    if (changed && retryChange > 0) {
      // A retry or late failure may have updated the same queue item. Re-read
      // its encrypted identity, never delete an unverified replacement.
      assertDatabaseGeneration(generation);
      return deleteCachedMessage(messageId, chatId, userId, { confirmedDelete, retryChange: retryChange - 1 });
    }
    if (matchingPayload && !changed) {
      // An active sibling may have received the INSERT but missed the DELETE.
      // Carry only the verified identifiers ephemerally, never in localStorage.
      try {
        const channel = new BroadcastChannel(OUTBOX_DELETE_CHANNEL);
        try { channel.postMessage({ userId, chatId: queuedChatId, id }); } finally { channel.close(); }
      } catch { /* Realtime and durable queue reconciliation still work without BroadcastChannel. */ }
    }
    if (retired) signalQueueChange(true);
  } catch (err) {
    console.warn('Failed to delete cached message:', err);
  }
}

/**
 * Update specific fields (reactions, read status, text) of a cached message
 */
export async function updateCachedMessageFields(messageId, updates, scope) {
  if (!scope?.chatId || !scope.userId || !messageId || !updates) return;
  if (scope.reactionToken && Array.isArray(updates.reactions)) reactionClaims.set(updates.reactions,
    { token: scope.reactionToken, chatId: String(scope.chatId), userId: userContext(scope.userId) });
  return patchScopedMessage(scope.chatId, scope.userId, messageId, old => {
    // Only the operation which last wrote these optimistic reactions may
    // settle them. A peer/another tab can replace even an identical snapshot.
    if (scope.expectedReactionToken && (old.localReactionToken !== scope.expectedReactionToken
      || JSON.stringify(old.reactions) !== JSON.stringify(scope.expectedReactions))) return old;
    const next = { ...old, ...updates };
    if ('reactions' in updates) {
      if (scope.reactionToken) next.localReactionToken = scope.reactionToken;
      else delete next.localReactionToken;
    }
    // Only receipt-bearing updates set per-viewer flags. A reaction must
    // not reinterpret a legacy row whose read state is just a boolean.
    if (Array.isArray(updates.reads) || typeof updates.readForViewer === 'boolean') {
      return { ...next, ...mergeRealtimeReadState(old, updates.read, scope.userId, updates.readForViewer, updates.reads || []) };
    }
    if ('read' in updates) next.read = Boolean(old.read || updates.read);
    return next;
  });
}

/** Update a confirmed edit in both account-scoped caches, including legacy-only chats. */
export async function cacheConfirmedEdit(chatId, userId, messageId, fields) {
  if (!fields?.editedAt) return;
  return patchScopedMessage(chatId, userId, messageId, old => preferMessageBody(old, { ...old, ...fields }));
}

async function patchScopedMessage(chatId, userId, messageId, apply) {
  if (!chatId || !userId || !messageId || typeof indexedDB === 'undefined') return;
  try {
    const generation = databaseGeneration;
    const db = await initOfflineDB();
    assertDatabaseGeneration(generation);
    const tx = db.transaction([MESSAGES_CACHE_V2_STORE_NAME, MESSAGES_CACHE_STORE_NAME], 'readwrite');
    const modern = tx.objectStore(MESSAGES_CACHE_V2_STORE_NAME);
    const legacy = tx.objectStore(MESSAGES_CACHE_STORE_NAME);
    const owner = userContext(userId);
    const key = `chat-messages:${owner}:${chatId}`;
    const [row, history] = await Promise.all([requestResult(modern.get(String(messageId))), requestResult(legacy.get(key))]);
    if (row?.userId === owner && row.chatId === String(chatId)) modern.put(apply(row));
    if (Array.isArray(history) && history.some(m => m.id === messageId)) {
      legacy.put(history.map(m => m.id === messageId ? apply(m) : m), key);
    }
    await transactionComplete(tx);
  } catch (error) {
    console.warn('Failed to update scoped cached message:', error);
  }
}

/**
 * Persist the entire chat list for instantaneous 0ms startup
 */
export async function saveCachedChatList(chats, userId) {
  if (!Array.isArray(chats) || typeof indexedDB === 'undefined') return;
  const owner = userContext(userId);
  try {
    const db = await initOfflineDB();
    const tx = db.transaction(CHATS_CACHE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(CHATS_CACHE_STORE_NAME);

    const entry = {
      id: `chats:${owner}`,
      owner,
      chats: chats.map((c) => ({
        id: c.id,
        name: c.name,
        avatar: c.avatar,
        avatarColor: c.avatarColor,
        username: c.username,
        type: c.type,
        createdBy: c.createdBy,
        savedMessagesOwnerId: c.savedMessagesOwnerId,
        pinned: c.pinned,
        notifications: c.notifications,
        settings: c.settings,
        members: c.members,
        // Unknown/legacy counts must keep the UI's preview-based fallback.
        ...(Number.isSafeInteger(c.unread_count) && c.unread_count >= 0 ? { unread_count: c.unread_count } : {}),
        messages: Array.isArray(c.messages)
          ? c.messages.slice(-5).map((m) => ({
              ...m,
              timestamp: m.timestamp instanceof Date ? m.timestamp.toISOString() : m.timestamp
            }))
          : []
      })),
      updatedAt: Date.now()
    };
    store.put(entry);
    await transactionComplete(tx);
  } catch (err) {
    console.warn('Failed to save cached chat list:', err);
  }
}

/**
 * Retrieve the cached chat list for instantaneous 0ms startup
 */
export async function getCachedChatList(userId) {
  if (typeof indexedDB === 'undefined') return null;
  const owner = userContext(userId);
  try {
    const db = await initOfflineDB();
    const tx = db.transaction(CHATS_CACHE_STORE_NAME, 'readonly');
    const row = await requestResult(tx.objectStore(CHATS_CACHE_STORE_NAME).get(`chats:${owner}`));
    if (row && Array.isArray(row.chats)) {
      return row.chats.map((c) => ({
        ...c,
        messages: Array.isArray(c.messages)
          ? c.messages.map((m) => ({ ...m, timestamp: new Date(m.timestamp) }))
          : []
      }));
    }
    return null;
  } catch (err) {
    console.warn('Failed to read cached chat list:', err);
    return null;
  }
}

const MAX_MEDIA_CACHE_BYTES = 150 * 1024 * 1024; // 150 MB
const MAX_MEDIA_CACHE_COUNT = 500;

/** Capture before any network/crypto work, not when its result is persisted. */
export function createMediaCacheContext(userId) {
  return Object.freeze({ userId: typeof userId === 'string' ? userId : '', generation: databaseGeneration });
}

export function isMediaCacheContextCurrent(context) {
  return Boolean(context?.userId && !databaseCleanup && context.generation === databaseGeneration);
}

function ownedMediaCacheKey(key, context) {
  return JSON.stringify([context.userId, String(key).trim()]);
}

/**
 * Save a media Blob (avatar, photo, voice) in media-cache with LRU eviction
 */
export async function saveCachedMedia(key, blob, mimeType, context) {
  if (!key || !(blob instanceof Blob) || typeof indexedDB === 'undefined' || !isMediaCacheContextCurrent(context)) return;
  const cleanKey = ownedMediaCacheKey(key, context);
  try {
    // IndexedDB Blob serialization is unavailable in some WebKit runtimes.
    // Store portable bytes while keeping the account and lifecycle checks.
    const bytes = await blob.arrayBuffer();
    if (!isMediaCacheContextCurrent(context)) return;
    const db = await initOfflineDB();
    if (!isMediaCacheContextCurrent(context)) return;
    const tx = db.transaction(MEDIA_CACHE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(MEDIA_CACHE_STORE_NAME);

    const record = {
      key: cleanKey,
      ownerId: context.userId,
      bytes,
      mimeType: mimeType || blob.type || 'application/octet-stream',
      size: blob.size || 0,
      cachedAt: Date.now(),
      lastAccessedAt: Date.now()
    };

    store.put(record);
    await transactionComplete(tx);

    if (isMediaCacheContextCurrent(context)) enforceMediaCacheLru().catch(() => {});
  } catch (err) {
    console.warn('Failed to save cached media:', err);
  }
}

let pendingTouchMediaKeys = new Set();
let touchMediaTimeout = null;

function queueTouchMediaAccess(key) {
  if (typeof indexedDB === 'undefined' || !key) return;
  pendingTouchMediaKeys.add(String(key).trim());
  if (touchMediaTimeout) return;
  touchMediaTimeout = setTimeout(async () => {
    touchMediaTimeout = null;
    const keys = Array.from(pendingTouchMediaKeys);
    pendingTouchMediaKeys.clear();
    if (keys.length === 0) return;
    try {
      const db = await initOfflineDB();
      const tx = db.transaction(MEDIA_CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(MEDIA_CACHE_STORE_NAME);
      const now = Date.now();
      for (const k of keys) {
        const record = await requestResult(store.get(k));
        if (record) {
          record.lastAccessedAt = now;
          store.put(record);
        }
      }
      await transactionComplete(tx);
    } catch {
      // background touch error can safely be ignored
    }
  }, 1000);
}

/**
 * Retrieve a cached media Blob by key with non-blocking readonly transaction
 */
export async function getCachedMedia(key, context) {
  if (!key || typeof indexedDB === 'undefined' || !isMediaCacheContextCurrent(context)) return null;
  const cleanKey = ownedMediaCacheKey(key, context);
  try {
    const db = await initOfflineDB();
    if (!isMediaCacheContextCurrent(context)) return null;
    const tx = db.transaction(MEDIA_CACHE_STORE_NAME, 'readonly');
    const store = tx.objectStore(MEDIA_CACHE_STORE_NAME);
    const record = await requestResult(store.get(cleanKey));

    if (isMediaCacheContextCurrent(context) && record?.ownerId === context.userId
      && (record.bytes instanceof ArrayBuffer || record.blob instanceof Blob)) {
      queueTouchMediaAccess(cleanKey);
      return record.bytes instanceof ArrayBuffer ? new Blob([record.bytes], { type: record.mimeType }) : record.blob;
    }
    return null;
  } catch (err) {
    console.warn('Failed to get cached media:', err);
    return null;
  }
}

/**
 * Enforces LRU eviction on media-cache if item count > 500 or size > 150 MB
 */
async function enforceMediaCacheLru() {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await initOfflineDB();
    const tx = db.transaction(MEDIA_CACHE_STORE_NAME, 'readonly');
    const store = tx.objectStore(MEDIA_CACHE_STORE_NAME);
    const index = store.index('by-accessed');

    const entries = [];
    let totalBytes = 0;

    await new Promise((resolve, reject) => {
      const req = index.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const val = cursor.value;
          totalBytes += val.size || 0;
          entries.push({ key: val.key, size: val.size || 0, accessed: val.lastAccessedAt || 0 });
          cursor.continue();
        } else {
          resolve();
        }
      };
      req.onerror = () => reject(req.error);
    });

    if (entries.length > MAX_MEDIA_CACHE_COUNT || totalBytes > MAX_MEDIA_CACHE_BYTES) {
      entries.sort((a, b) => a.accessed - b.accessed);

      const keysToDelete = [];
      let bytesToFree = Math.max(0, totalBytes - MAX_MEDIA_CACHE_BYTES * 0.8);
      const countToFree = Math.max(0, entries.length - MAX_MEDIA_CACHE_COUNT * 0.8);

      for (const item of entries) {
        if (keysToDelete.length < countToFree || bytesToFree > 0) {
          keysToDelete.push(item.key);
          bytesToFree -= item.size;
        } else {
          break;
        }
      }

      if (keysToDelete.length > 0) {
        const delTx = db.transaction(MEDIA_CACHE_STORE_NAME, 'readwrite');
        const delStore = delTx.objectStore(MEDIA_CACHE_STORE_NAME);
        for (const k of keysToDelete) {
          delStore.delete(k);
        }
        await transactionComplete(delTx);
      }
    }
  } catch {
    // Non-fatal
  }
}

/**
 * Get stats about cached messages and media for Settings UI
 */
export async function getCacheStorageStats() {
  if (typeof indexedDB === 'undefined') throw new Error('Хранилище недоступно.');
  try {
    const db = await initOfflineDB();
    const storeNames = [
      MESSAGES_CACHE_V2_STORE_NAME,
      CHATS_CACHE_STORE_NAME,
      MEDIA_CACHE_STORE_NAME
    ].filter((name) => db.objectStoreNames.contains(name));

    if (storeNames.length === 0) {
      return { messageCount: 0, chatCount: 0, mediaCount: 0, mediaBytes: 0 };
    }

    const tx = db.transaction(storeNames, 'readonly');
    const committed = transactionComplete(tx);

    // 1. Attach listeners immediately so onsuccess handlers fire synchronously
    const msgCountPromise = storeNames.includes(MESSAGES_CACHE_V2_STORE_NAME)
      ? requestResult(tx.objectStore(MESSAGES_CACHE_V2_STORE_NAME).count())
      : Promise.resolve(0);

    const chatCountPromise = storeNames.includes(CHATS_CACHE_STORE_NAME)
      ? requestResult(tx.objectStore(CHATS_CACHE_STORE_NAME).count())
      : Promise.resolve(0);

    // Also inspect chats cache to count preview messages if messages-cache-v2 is empty
    let previewMsgCount = 0;
    let chatsCursorPromise = Promise.resolve();
    if (storeNames.includes(CHATS_CACHE_STORE_NAME)) {
      chatsCursorPromise = new Promise((resolve, reject) => {
        const req = tx.objectStore(CHATS_CACHE_STORE_NAME).openCursor();
        req.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            const val = cursor.value;
            if (Array.isArray(val?.chats)) {
              for (const c of val.chats) {
                if (Array.isArray(c?.messages)) {
                  previewMsgCount += c.messages.length;
                }
              }
            }
            cursor.continue();
          } else {
            resolve();
          }
        };
        req.onerror = () => reject(req.error);
      });
    }

    // 2. Iterate mediaStore
    let mediaBytes = 0;
    let mediaCount = 0;
    let mediaPromise = Promise.resolve();
    if (storeNames.includes(MEDIA_CACHE_STORE_NAME)) {
      mediaPromise = new Promise((resolve, reject) => {
        const cursorReq = tx.objectStore(MEDIA_CACHE_STORE_NAME).openCursor();
        cursorReq.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            mediaCount++;
            mediaBytes += cursor.value.size || 0;
            cursor.continue();
          } else {
            resolve();
          }
        };
        cursorReq.onerror = () => reject(cursorReq.error);
      });
    }

    const [v2Count, chatCount] = await Promise.all([
      msgCountPromise,
      chatCountPromise,
      chatsCursorPromise,
      mediaPromise, committed
    ]);

    const totalMessages = (v2Count && v2Count > 0) ? v2Count : previewMsgCount;

    return {
      messageCount: totalMessages || 0,
      chatCount: chatCount || 0,
      mediaCount,
      mediaBytes
    };
  } catch (err) {
    throw new Error('Не удалось прочитать данные кэша.', { cause: err });
  }
}

/**
 * Clear all message, chat, and media caches without touching auth tokens or E2EE keys
 */
export async function clearMediaAndMessageCache() {
  if (typeof indexedDB === 'undefined') throw new Error('Хранилище недоступно.');
  try {
    const db = await initOfflineDB();
    const tx = db.transaction(
      [MESSAGES_CACHE_V2_STORE_NAME, MESSAGES_CACHE_STORE_NAME, CHATS_CACHE_STORE_NAME, MEDIA_CACHE_STORE_NAME],
      'readwrite'
    );
    tx.objectStore(MESSAGES_CACHE_V2_STORE_NAME).clear();
    tx.objectStore(MESSAGES_CACHE_STORE_NAME).clear();
    tx.objectStore(CHATS_CACHE_STORE_NAME).clear();
    tx.objectStore(MEDIA_CACHE_STORE_NAME).clear();
    await transactionComplete(tx);
  } catch (err) {
    throw new Error('Не удалось очистить кэш.', { cause: err });
  }
}

function legacySnapshot(messages, chatId, userId) {
  return messages.slice(-100).map(message => {
    const row = { ...message, timestamp: message.timestamp instanceof Date ? message.timestamp.toISOString() : message.timestamp };
    delete row.localReactionToken;
    return { ...row, ...storedReactionClaim(message.reactions, chatId, userId) };
  });
}

/**
 * Persists up to 100 recent messages for a chat to IndexedDB (legacy fallback)
 */
export async function saveCachedMessages(chatId, messages, userId) {
  if (!chatId || !Array.isArray(messages)) return;
  if (typeof indexedDB === 'undefined') return;
  const context = `chat-messages:${userContext(userId)}:${chatId}`;
  try {
    await putStoreValue(MESSAGES_CACHE_STORE_NAME, context, legacySnapshot(messages, chatId, userId));
  } catch (err) {
    console.warn('Failed to cache messages in IndexedDB:', err);
  }
}

/**
 * Retrieves cached messages for a chat from IndexedDB (legacy fallback)
 */
export async function getCachedMessages(chatId, userId) {
  if (!chatId || typeof indexedDB === 'undefined') return null;
  const context = `chat-messages:${userContext(userId)}:${chatId}`;
  try {
    const raw = await getStoreValue(MESSAGES_CACHE_STORE_NAME, context);
    if (!Array.isArray(raw)) return null;
    return raw.map((m) => ({
      ...restoreReactionClaim(m, chatId, userId),
      timestamp: new Date(m.timestamp)
    })).sort(compareMessages);
  } catch (err) {
    console.warn('Failed to read cached messages from IndexedDB:', err);
    return null;
  }
}

/**
 * Removes cached messages for a chat from IndexedDB
 */
export async function clearCachedMessages(chatId, userId) {
  if (!chatId || typeof indexedDB === 'undefined') return;
  const context = `chat-messages:${userContext(userId)}:${chatId}`;
  try {
    await deleteStoreValue(MESSAGES_CACHE_STORE_NAME, context);
  } catch (err) {
    console.warn('Failed to clear cached messages from IndexedDB:', err);
  }
}

// Draft bodies use the same device-local, non-exportable key as the offline queue.
export async function saveChatDraft(userId, chatId, draft) {
  if (!userId || !chatId) return;
  const generation = databaseGeneration;
  const id = JSON.stringify([userId, chatId]);
  if (!draft?.text && !draft?.replyTo) return deleteStoreValue(DRAFT_STORE_NAME, id);
  const encrypted = await encryptOfflineQueuePayload(draft, await getLocalCryptoKey(), `draft:${id}`);
  assertDatabaseGeneration(generation);
  return putStoreValue(DRAFT_STORE_NAME, id, { ...encrypted, revision: draft.revision });
}

// Old clients wrote no revision. The existing per-write IV identifies those
// records too, without rewriting drafts during load.
const draftRevision = record => record.revision ?? record.iv;

async function decodeDraft(record, key, id) {
  const draft = await decryptOfflineQueuePayload(record, key, `draft:${id}`);
  return { ...draft, revision: draftRevision(record) };
}

// Compare and delete within ONE readwrite transaction. Another tab's newer
// draft (even the same text typed again) must survive a late acknowledgement.
export async function consumeChatDraft(userId, chatId, revision) {
  if (!userId || !chatId || !revision) throw new Error('Missing draft revision');
  const id = JSON.stringify([userId, chatId]);
  const generation = databaseGeneration;
  const db = await initOfflineDB();
  assertDatabaseGeneration(generation);
  const tx = db.transaction(DRAFT_STORE_NAME, 'readwrite');
  const store = tx.objectStore(DRAFT_STORE_NAME);
  const read = store.get(id);
  let replacement;
  read.onsuccess = () => {
    const record = read.result;
    if (!record) return;
    if (draftRevision(record) === revision) store.delete(id);
    else replacement = record;
  };
  await transactionComplete(tx);
  return replacement ? decodeDraft(replacement, await getLocalCryptoKey(), id) : null;
}
export async function loadChatDrafts(userId) {
  if (!userId) return {};
  const db = await initOfflineDB();
  const store = db.transaction(DRAFT_STORE_NAME, 'readonly').objectStore(DRAFT_STORE_NAME);
  const [keys, records] = await Promise.all([requestResult(store.getAllKeys()), requestResult(store.getAll())]);
  const key = await getLocalCryptoKey();
  const entries = await Promise.all(keys.map(async (id, index) => {
    const [owner, chatId] = JSON.parse(id);
    if (owner !== userId) return null;
    const draft = await decodeDraft(records[index], key, id);
    return [chatId, draft];
  }));
  return Object.fromEntries(entries.filter(Boolean));
}
