import { useRef, useState } from 'react';
import { supabase, isSupabaseConfigured } from '../../supabaseClient';
import {
  importPublicKey,
  deriveSymmetricKey,
  encryptFileForE2EE,
  requireE2EEKey,
} from '../../utils/e2eeHelper';
import { extensionForMedia, validateChatMedia } from '../../utils/mediaValidation';
import { createStorageReference } from '../../utils/urlSecurity';
import { isNetworkError } from '../../services/offlineQueueCore';
import {
  MAX_RECORDING_BYTES,
  getAttachmentCaption,
  getRecordingCaption,
  getRecordingMediaType,
  isPastableMediaType,
} from './chatAreaModel.ts';

const ATTACHMENTS_BUCKET = 'chat-attachments';

function readAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Не удалось прочитать файл.'));
    reader.onabort = () => reject(new Error('Чтение файла отменено.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Attachment and recording uploads for the active chat. Personal E2EE chats
 * encrypt before upload and never fall back to plaintext; offline or network
 * failures hand the raw blob to the offline queue via `sendMessage`.
 */
export default function useChatMediaUpload({
  activeChat,
  currentUser,
  requiresE2EE,
  otherMember,
  sharedKeysCache,
  setSharedKeysCache,
  e2eePrivateKey,
  sendMessage,
  replyingTo,
  acknowledgeReply,
  isBlocked,
}) {
  const [progress, setProgress] = useState(null);
  // A retry is the same recording and message, not another storage object.
  // Weak keys release the receipt once the in-memory take is discarded.
  const recordingReceipts = useRef(new WeakMap());
  const scopeRef = useRef({ chatId: activeChat?.id, userId: currentUser?.id });
  if (scopeRef.current.chatId !== activeChat?.id || scopeRef.current.userId !== currentUser?.id) {
    scopeRef.current = { chatId: activeChat?.id, userId: currentUser?.id };
  }

  // An old read/upload can finish after a conversation (or account) change.
  // Busy state follows a visit, not the component, and parallel pastes each own a slot.
  const uploading = progress?.scope === scopeRef.current && progress.count > 0;
  const beginUpload = () => {
    const scope = scopeRef.current;
    setProgress(previous => ({ scope, count: previous?.scope === scope ? previous.count + 1 : 1 }));
    return () => setProgress(previous => {
      if (previous?.scope !== scope) return previous;
      return previous.count > 1 ? { scope, count: previous.count - 1 } : null;
    });
  };

  const resolveSharedKeyForUpload = async () => {
    if (!requiresE2EE) return null;

    let sharedKey = sharedKeysCache[activeChat.id];
    if (!sharedKey && e2eePrivateKey && otherMember?.publicKey) {
      try {
        const publicKey = await importPublicKey(otherMember.publicKey);
        sharedKey = await deriveSymmetricKey(e2eePrivateKey, publicKey);
        setSharedKeysCache(previous => ({ ...previous, [activeChat.id]: sharedKey }));
      } catch (cause) {
        throw new Error('Не удалось подготовить ключ шифрования. Файл не был загружен.', { cause });
      }
    }

    return requireE2EEKey(sharedKey);
  };

  const prepareBlobForUpload = async blob => (
    requiresE2EE ? encryptFileForE2EE(blob, await resolveSharedKeyForUpload()) : blob
  );

  const uploadToAttachments = async (fileName, blob, contentType, recordingReceipt = null) => {
    const filePath = `${activeChat.id}/${currentUser.id}/${fileName}`;
    const { error } = await supabase.storage
      .from(ATTACHMENTS_BUCKET)
      .upload(filePath, blob, { contentType });
    if (error) {
      // Only a prior transport failure for these exact immutable bytes/path
      // makes a subsequent, typed AlreadyExists a receipt. Never overwrite.
      const typedConflict = error.code === 'ResourceAlreadyExists' && Number(error.status) === 409;
      const sameRecordingExists = typedConflict && recordingReceipt?.unknownUpload && !recordingReceipt.unexpectedConflict;
      if (!sameRecordingExists) {
        if (recordingReceipt && typedConflict) recordingReceipt.unexpectedConflict = true;
        // Storage wraps WebKit's fetch TypeError("Load failed"). Unwrap only
        // a recognized transport cause, never a concrete server rejection.
        const transportError = recordingReceipt && error.name === 'StorageUnknownError' && isNetworkError(error.originalError)
          ? error.originalError : error;
        if (recordingReceipt && isNetworkError(transportError)) recordingReceipt.unknownUpload = true;
        throw transportError;
      }
    }
    return createStorageReference(ATTACHMENTS_BUCKET, filePath);
  };

  const uploadFileDirectly = async (file, mediaInfo = validateChatMedia(file)) => {
    const scope = scopeRef.current;
    const isCurrent = () => scopeRef.current === scope;
    const finishUpload = beginUpload();
    const messageId = crypto.randomUUID();
    const mediaType = mediaInfo.kind;
    const caption = getAttachmentCaption(mediaType);
    const deliver = async (media, offlineBlob = null) => {
      if (!isCurrent()) return;
      const result = await sendMessage(
        caption, replyingTo?.id, media, offlineBlob, offlineBlob ? mediaType : null, messageId, { chatId: scope.chatId }
      );
      if (result === false) throw new Error('Не удалось отправить вложение.');
      if (isCurrent()) acknowledgeReply();
    };

    try {
      if (isSupabaseConfigured) {
        if (!navigator.onLine) {
          await deliver(null, file);
          return;
        }
        const blobToUpload = await prepareBlobForUpload(file);
        if (!isCurrent()) return;
        const reference = await uploadToAttachments(
          `msg_${messageId}.${mediaInfo.extension}`,
          blobToUpload,
          requiresE2EE ? 'application/octet-stream' : mediaInfo.mimeType,
        );
        await deliver(reference);
      } else {
        const dataUrl = await readAsDataUrl(file);
        await deliver(dataUrl);
      }
    } catch (err) {
      if (!isCurrent()) return;
      if (isNetworkError(err)) {
        try {
          await deliver(null, file);
          return;
        } catch (queueError) {
          if (isCurrent()) alert('Не удалось сохранить вложение: ' + queueError.message);
          return;
        }
      }
      alert('Ошибка при загрузке: ' + err.message);
    } finally {
      finishUpload();
    }
  };

  const uploadAndSendRecord = async (blob, mode, isCurrent = () => true) => {
    if (!isCurrent()) return;
    const finishUpload = beginUpload();
    let receipt = recordingReceipts.current.get(blob);
    const retry = !!receipt;
    if (!receipt) {
      receipt = { messageId: crypto.randomUUID(), reference: null, attemptedMessage: false, unknownUpload: false, unexpectedConflict: false };
      recordingReceipts.current.set(blob, receipt);
    }
    const { messageId } = receipt;
    const mediaType = getRecordingMediaType(mode);
    const caption = getRecordingCaption(mode);
    // This handler is captured when the gesture starts, including original reply.
    const deliver = async (media, offlineBlob = null) => {
      if (!isCurrent()) return;
      const recoverRecordingReceipt = retry && receipt.attemptedMessage;
      receipt.attemptedMessage = true;
      const result = await sendMessage(
        caption, replyingTo?.id, media, offlineBlob, offlineBlob ? mediaType : null, messageId,
        { chatId: activeChat.id, recoverRecordingReceipt }
      );
      if (result === false) throw new Error('Не удалось отправить запись.');
      if (isCurrent()) acknowledgeReply();
    };

    try {
      if (blob.size > MAX_RECORDING_BYTES) {
        alert('Запись слишком длинная и превышает лимит 15 МБ.');
        return;
      }

      if (isSupabaseConfigured) {
        if (receipt.reference) {
          await deliver(receipt.reference);
          return true;
        }
        if (!navigator.onLine) {
          await deliver(null, blob);
          return true;
        }
        // E2EE chats must never fall back to uploading plaintext.
        // Encryption can produce a fresh wire representation each time; a
        // possibly accepted upload must always be retried with identical bytes.
        const blobToUpload = receipt.prepared || await prepareBlobForUpload(blob);
        if (!isCurrent()) return;
        receipt.prepared = blobToUpload;
        const reference = await uploadToAttachments(
          `msg_${messageId}.${extensionForMedia(blob.type, mediaType)}`,
          blobToUpload,
          blobToUpload.type || blob.type, receipt,
        );
        receipt.reference = reference;
        receipt.prepared = null;
        await deliver(reference);
      } else {
        const dataUrl = await readAsDataUrl(blob);
        await deliver(dataUrl);
      }
      return true;
    } catch (err) {
      if (!isCurrent()) return;
      if (isNetworkError(err) && !receipt.reference) {
        try {
          await deliver(null, blob);
          return true;
        } catch (queueError) {
          if (isCurrent()) alert('Не удалось сохранить запись: ' + queueError.message);
          return;
        }
      }
      alert('Ошибка при сохранении сообщения: ' + err.message);
    } finally {
      finishUpload();
    }
  };

  const handleFileChange = async (event) => {
    if (isBlocked) return;
    const input = event.target;
    const file = input.files[0];
    if (!file) return;
    // Keep the File, not the selected path. Re-selecting it in a different chat
    // must work even before the original asynchronous read finishes.
    input.value = '';

    try {
      await uploadFileDirectly(file, validateChatMedia(file));
    } catch (error) {
      alert(error.message);
    }
  };

  const handlePaste = async (event) => {
    if (isBlocked) return;
    const items = event.clipboardData?.items;
    if (!items) return;

    for (const item of items) {
      if (!isPastableMediaType(item.type)) continue;
      const file = item.getAsFile();
      if (!file) continue;
      event.preventDefault();
      try {
        await uploadFileDirectly(file, validateChatMedia(file));
      } catch (error) {
        alert(error.message);
      }
      break;
    }
  };

  return { uploading, uploadAndSendRecord, handleFileChange, handlePaste };
}
