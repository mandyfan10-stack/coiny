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
  setReplyingTo,
  isBlocked,
  fileInputRef,
}) {
  const [uploading, setUploading] = useState(false);
  const scopeRef = useRef({ chatId: activeChat?.id, userId: currentUser?.id });
  if (scopeRef.current.chatId !== activeChat?.id || scopeRef.current.userId !== currentUser?.id) {
    scopeRef.current = { chatId: activeChat?.id, userId: currentUser?.id };
  }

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

  const uploadToAttachments = async (fileName, blob, contentType) => {
    const filePath = `${activeChat.id}/${currentUser.id}/${fileName}`;
    const { error } = await supabase.storage
      .from(ATTACHMENTS_BUCKET)
      .upload(filePath, blob, { contentType });
    if (error) throw error;
    return createStorageReference(ATTACHMENTS_BUCKET, filePath);
  };

  const uploadFileDirectly = async (file, mediaInfo = validateChatMedia(file)) => {
    const scope = scopeRef.current;
    const isCurrent = () => scopeRef.current === scope;
    setUploading(true);
    const messageId = crypto.randomUUID();
    const mediaType = mediaInfo.kind;
    const caption = getAttachmentCaption(mediaType);
    const deliver = async (media, offlineBlob = null) => {
      if (!isCurrent()) return;
      const result = await sendMessage(
        caption, replyingTo?.id, media, offlineBlob, offlineBlob ? mediaType : null, messageId, { chatId: scope.chatId }
      );
      if (result === false) throw new Error('Не удалось отправить вложение.');
      if (isCurrent()) setReplyingTo(null);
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
      setUploading(false);
    }
  };

  const uploadAndSendRecord = async (blob, mode, isCurrent = () => true) => {
    if (!isCurrent()) return;
    setUploading(true);
    const mediaType = getRecordingMediaType(mode);
    const caption = getRecordingCaption(mode);
    // This handler is captured when the gesture starts, including original reply.
    const deliver = async (media, offlineBlob = null) => {
      if (!isCurrent()) return;
      const result = await sendMessage(
        caption, replyingTo?.id, media, offlineBlob, offlineBlob ? mediaType : null, null, { chatId: activeChat.id }
      );
      if (result === false) throw new Error('Не удалось отправить запись.');
      if (isCurrent()) setReplyingTo(null);
    };

    try {
      if (blob.size > MAX_RECORDING_BYTES) {
        alert('Запись слишком длинная и превышает лимит 15 МБ.');
        return;
      }

      if (isSupabaseConfigured) {
        if (!navigator.onLine) {
          await deliver(null, blob);
          return;
        }
        // E2EE chats must never fall back to uploading plaintext.
        const blobToUpload = await prepareBlobForUpload(blob);
        if (!isCurrent()) return;
        const reference = await uploadToAttachments(
          `record_${crypto.randomUUID()}.${extensionForMedia(blob.type, mediaType)}`,
          blobToUpload,
          blobToUpload.type || blob.type,
        );
        await deliver(reference);
      } else {
        const dataUrl = await readAsDataUrl(blob);
        await deliver(dataUrl);
      }
    } catch (err) {
      if (!isCurrent()) return;
      if (isNetworkError(err)) {
        try {
          await deliver(null, blob);
          return;
        } catch (queueError) {
          if (isCurrent()) alert('Не удалось сохранить запись: ' + queueError.message);
          return;
        }
      }
      alert('Ошибка при сохранении сообщения: ' + err.message);
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = async (event) => {
    if (isBlocked) return;
    const file = event.target.files[0];
    if (!file) return;

    try {
      await uploadFileDirectly(file, validateChatMedia(file));
    } catch (error) {
      alert(error.message);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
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
