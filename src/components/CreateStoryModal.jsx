import './Stories.css';
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useChat } from '../context/ChatContext';
import { isSupabaseConfigured } from '../supabaseClient';
import {
  X,
  Camera,
  RefreshCw,
  Image as ImageIcon,
  Send,
  RotateCcw,
  Clock
} from 'lucide-react';
import { uploadSanitizedPublicImage } from '../services/publicMediaService';
import { triggerHaptic } from '../hooks/useMessageTouch';

const QUICK_EMOJIS = ['🔥', '❤️', '😂', '👍', '✨', '🪙', '😍', '🎉'];

export default function CreateStoryModal() {
  const {
    currentUser,
    isCreateStoryOpen,
    setIsCreateStoryOpen,
    publishStory
  } = useChat();

  const [mode, setMode] = useState('camera'); // 'camera' | 'editor'
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState('');
  const [caption, setCaption] = useState('');
  const [captionLocked, setCaptionLocked] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [facingMode, setFacingMode] = useState('user');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState(null);
  const [isFlashActive, setIsFlashActive] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const fileInputRef = useRef(null);
  const cameraGeneration = useRef(0);
  const draftGeneration = useRef(0);
  const publication = useRef(null);
  const flashTimerRef = useRef(null);
  const ownerId = currentUser?.id;
  const studioScope = useRef({ ownerId, open: isCreateStoryOpen });
  if (studioScope.current.ownerId !== ownerId || studioScope.current.open !== isCreateStoryOpen) {
    studioScope.current = { ownerId, open: isCreateStoryOpen };
  }

  const stopCamera = useCallback(() => {
    cameraGeneration.current++;
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraActive(false);
  }, []);

  useEffect(() => {
    const invalidateDraft = () => {
      publication.current = null;
      draftGeneration.current++;
      clearTimeout(flashTimerRef.current);
    };
    invalidateDraft();
    setImageFile(null);
    setCaption('');
    setMode('camera');
    setIsSubmitting(false);
    setCaptionLocked(false);
    setIsFlashActive(false);
    setDragActive(false);
    return invalidateDraft;
  }, [isCreateStoryOpen, ownerId]);

  useEffect(() => {
    if (!isCreateStoryOpen || !ownerId || mode !== 'camera') return undefined;
    const generation = ++cameraGeneration.current;
    const scope = studioScope.current;
    const isCurrent = () => cameraGeneration.current === generation && studioScope.current === scope;
    setCameraError(null);
    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Камера не поддерживается вашим браузером');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode, width: { ideal: 1080 }, height: { ideal: 1920 } },
          audio: false
        });
        if (!isCurrent() || !videoRef.current) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        streamRef.current = stream;
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
        setCameraActive(true);
      } catch (error) {
        if (!isCurrent()) return;
        console.warn('Camera access error:', error);
        setCameraError('Доступ к камере заблокирован или не поддерживается');
      }
    };
    void startCamera();
    return stopCamera;
  }, [isCreateStoryOpen, ownerId, mode, facingMode, stopCamera]);

  useEffect(() => {
    if (!imageFile || !isCreateStoryOpen) {
      setImagePreview('');
      return undefined;
    }
    const url = URL.createObjectURL(imageFile);
    setImagePreview(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile, isCreateStoryOpen]);

  if (!currentUser) return null;

  const handleClose = () => {
    draftGeneration.current++;
    stopCamera();
    setIsCreateStoryOpen(false);
  };

  const handleToggleCamera = () => {
    triggerHaptic(12);
    draftGeneration.current++;
    stopCamera();
    setFacingMode(value => value === 'user' ? 'environment' : 'user');
  };

  const handleCapturePhoto = () => {
    if (!videoRef.current || !cameraActive) return;
    const scope = studioScope.current;
    const generation = ++draftGeneration.current;

    triggerHaptic([15, 30, 20]);
    setIsFlashActive(true);
    clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setIsFlashActive(false), 220);

    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 720;
    canvas.height = video.videoHeight || 1280;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (facingMode === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob || generation !== draftGeneration.current || studioScope.current !== scope) return;
      setImageFile(new File([blob], `story-${Date.now()}.jpg`, { type: 'image/jpeg' }));
      stopCamera();
      setMode('editor');
    }, 'image/jpeg', 0.92);
  };

  const handleFileSelect = (file) => {
    if (!file || !file.type.startsWith('image/')) {
      alert('Пожалуйста, выберите файл изображения!');
      return;
    }
    draftGeneration.current++;
    publication.current = null;
    setIsSubmitting(false);
    setCaptionLocked(false);
    setImageFile(file);
    stopCamera();
    setMode('editor');
  };

  const handleRetake = () => {
    draftGeneration.current++;
    publication.current = null;
    setIsSubmitting(false);
    setCaptionLocked(false);
    setImageFile(null);
    setCaption('');
    setMode('camera');
  };

  const handleDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileSelect(e.dataTransfer.files[0]);
    }
  };

  const uploadImageToSupabase = async (file) => {
    if (isSupabaseConfigured) {
      const { reference } = await uploadSanitizedPublicImage(file, 'story');
      return reference;
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('Не удалось прочитать изображение.'));
      reader.readAsDataURL(file);
    });
  };

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    if (!imageFile) {
      alert('Пожалуйста, сделайте фото или выберите изображение!');
      return;
    }

    const scope = studioScope.current;
    const generation = draftGeneration.current;
    // Claim this draft synchronously: click, Enter and form submission can race.
    if (publication.current?.generation !== generation || publication.current?.scope !== scope) {
      publication.current = { generation, scope, id: crypto.randomUUID(), busy: false, media: null, caption: caption.trim() };
    }
    const attempt = publication.current;
    if (attempt.busy) return;
    attempt.busy = true;
    const isCurrent = () => studioScope.current === scope && draftGeneration.current === generation;
    setIsSubmitting(true);
    setCaptionLocked(true);
    triggerHaptic(18);
    try {
      const mediaUrl = attempt.media ?? await uploadImageToSupabase(imageFile);
      if (!isCurrent()) return;
      attempt.media = mediaUrl;
      const story = await publishStory(mediaUrl, attempt.caption, attempt.id);
      if (story && isCurrent()) handleClose();
    } catch (err) {
      console.error(err);
      if (isCurrent()) {
        // Only a failure before publication is known not to have committed.
        // Once sent, retry the same immutable payload to reconcile a lost reply.
        if (!attempt.media) {
          publication.current = null;
          setCaptionLocked(false);
        }
        alert(`Ошибка при публикации истории: ${err.message || err}${attempt.media ? '\nПовторите отправку, чтобы проверить публикацию с исходной подписью.' : ''}`);
      }
    } finally {
      attempt.busy = false;
      if (isCurrent()) setIsSubmitting(false);
    }
  };

  return (
    <div
      className={`settings-modal-overlay story-studio-overlay ${isCreateStoryOpen ? 'open' : ''}`}
      inert={!isCreateStoryOpen}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        className={`story-studio-card ${dragActive ? 'drag-active' : ''}`}
        onDragEnter={handleDrag}
        onDragOver={handleDrag}
        onDragLeave={handleDrag}
        onDrop={handleDrop}
      >
        {/* Shutter flash effect */}
        <div className={`story-studio-flash ${isFlashActive ? 'active' : ''}`} />

        {/* =========================================================
            MODE 1: CAMERA VIEWFINDER
           ========================================================= */}
        {mode === 'camera' && (
          <div className="story-studio-camera-layer">
            <video
              ref={videoRef}
              className={`story-camera-stream ${facingMode === 'user' ? 'mirrored' : ''}`}
              playsInline
              autoPlay
              muted
            />

            {/* If camera is not available or disabled */}
            {!cameraActive && (
              <div className="story-camera-fallback">
                <Camera size={54} className="story-fallback-icon" />
                <h4 className="story-fallback-title">Создание истории</h4>
                <p className="story-fallback-desc">
                  {cameraError || 'Включите камеру или выберите готовое фото из галереи устройства'}
                </p>
                <button
                  type="button"
                  className="story-pick-gallery-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <ImageIcon size={18} />
                  <span>Выбрать из галереи</span>
                </button>
              </div>
            )}

            {/* Top camera controls */}
            <div className="story-studio-topbar">
              <button
                type="button"
                className="story-studio-icon-btn"
                onClick={handleClose}
                aria-label="Закрыть"
              >
                <X size={22} />
              </button>

              <div className="story-duration-pill" title="Время жизни истории в Coiny">
                <Clock size={13} />
                <span>24 часа</span>
              </div>

              {cameraActive && (
                <button
                  type="button"
                  className="story-studio-icon-btn"
                  onClick={handleToggleCamera}
                  aria-label="Переключить камеру"
                  title="Переключить камеру"
                >
                  <RefreshCw size={19} />
                </button>
              )}
            </div>

            {/* Bottom Camera Toolbar: Gallery | Shutter | Placeholder */}
            {cameraActive && <div className="story-studio-bottom-toolbar">
              {/* Gallery button */}
              <button
                type="button"
                className="story-toolbar-btn gallery"
                onClick={() => fileInputRef.current?.click()}
                title="Выбрать из файлов"
              >
                <ImageIcon size={22} />
              </button>

              {/* Shutter capture button */}
              <button
                type="button"
                className="story-shutter-btn"
                onClick={handleCapturePhoto}
                disabled={!cameraActive}
                aria-label="Сделать снимок"
                title={cameraActive ? 'Сделать фото' : 'Камера недоступна'}
              >
                <div className="story-shutter-inner" />
              </button>

              {/* Extra camera flip button for bottom bar on mobile */}
              <button
                type="button"
                className="story-toolbar-btn flip"
                onClick={handleToggleCamera}
                disabled={!cameraActive}
                title="Перевернуть камеру"
              >
                <RefreshCw size={20} />
              </button>
            </div>}
          </div>
        )}

        {/* =========================================================
            MODE 2: STORY EDITOR (Image preview + Telegram-style caption)
           ========================================================= */}
        {mode === 'editor' && (
          <div className="story-studio-editor-layer">
            <img
              src={imagePreview || undefined}
              alt="Предпросмотр истории"
              className="story-editor-media"
            />
            <div className="story-editor-gradient-top" />
            <div className="story-editor-gradient-bottom" />

            {/* Top Editor Bar */}
            <div className="story-studio-topbar">
              <button
                type="button"
                className="story-studio-retake-btn"
                onClick={handleRetake}
              >
                <RotateCcw size={16} />
                <span>Переснять</span>
              </button>

              <div className="story-duration-pill">
                <Clock size={13} />
                <span>24 часа</span>
              </div>

              <button
                type="button"
                className="story-studio-icon-btn"
                onClick={handleClose}
                aria-label="Закрыть"
              >
                <X size={22} />
              </button>
            </div>

            {/* Floating In-Story Caption & Publishing Box */}
            <form onSubmit={handleSubmit} className="story-editor-caption-container">
              <small className="story-audience-note">История видна всем вошедшим в Coiny в течение 24 часов.</small>
              {/* Quick Emojis strip */}
              <div className="story-quick-emojis">
                {QUICK_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    className="story-quick-emoji-btn"
                    disabled={captionLocked}
                    onClick={() => setCaption((prev) => `${prev} ${emoji}`.trim())}
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              {/* Leave ordinary Enter to the form; candidate selection must not implicitly submit it. */}
              <div className="story-caption-pill">
                <input
                  type="text"
                  className="story-caption-input"
                  placeholder="Добавить подпись..."
                  value={caption}
                  readOnly={captionLocked}
                  maxLength={150}
                  onChange={(e) => setCaption(e.target.value)}
                  onKeyDown={(e) => {
                    // Safari may end composition before the confirming keydown (229).
                    if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)) {
                      e.preventDefault();
                    }
                  }}
                  autoFocus
                />

                <button
                  type="submit"
                  className="story-publish-send-btn"
                  disabled={isSubmitting}
                  title="Опубликовать историю"
                >
                  {isSubmitting ? (
                    <div className="spinner story-publish-spinner" />
                  ) : (
                    <Send size={18} className="story-send-icon" />
                  )}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Hidden File Input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="file-upload-input-hidden"
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files && e.target.files[0]) {
              handleFileSelect(e.target.files[0]);
            }
          }}
        />
      </div>
    </div>
  );
}
