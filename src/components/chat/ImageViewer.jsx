import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { VoiceMessagePlayer, playKeepingMute } from './mediaPlayers';
import { prepareFiniteMediaDuration } from '../../utils/mediaDuration';
import { bindLocalRecordingSource } from '../../utils/localWebmPlayback';
import { getMediaKindFromUrl } from '../../utils/mediaKindFromUrl';
import IconButton from '../ui/IconButton';
import './ImageViewer.css';

function viewerControls(viewer) {
  if (!viewer) return [];
  return [...viewer.querySelectorAll('button:not([disabled]), input:not([disabled]), a[href], video[controls], audio[controls], [tabindex]:not([tabindex="-1"]):not([data-focus-guard])')]
    .filter(element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden');
}

function viewerKind(url, isVideo) {
  const kind = getMediaKindFromUrl(url);
  if (kind === 'audio') return 'audio';
  if (typeof isVideo === 'boolean') return isVideo ? 'video' : 'image';
  return kind || 'image';
}

export default function ImageViewer({ imageUrl, isVideo: isVideoProp, initialPlayback, onClose }) {
  const videoRef = useRef(null);
  const closeButtonRef = useRef(null);
  const viewerRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const [videoReady, setVideoReady] = useState(false);
  const [renderType, setRenderType] = useState(() => viewerKind(imageUrl, isVideoProp));
  const localHandoff = Boolean(initialPlayback && imageUrl?.startsWith('blob:'));
  // Only deliberate dismissal hands a position back. Navigation/unmount can
  // discard this visit without seeking a detached or replacement player.
  const closeViewer = event => {
    event?.stopPropagation();
    const video = videoRef.current;
    if (videoReady && video && !video.error && Number.isFinite(video.currentTime)) {
      initialPlayback?.returnFrom?.(video);
    }
    onClose();
  };
  onCloseRef.current = closeViewer;

  useEffect(() => {
    setRenderType(viewerKind(imageUrl, isVideoProp));
  }, [imageUrl, isVideoProp]);

  useEffect(() => {
    setVideoReady(false);
    if (renderType !== 'video') return undefined;

    const video = videoRef.current;
    if (!video) return undefined;

    // Match the inline player's local timeline; a raw completed WebM may
    // otherwise expose only its first cluster in this second element.
    const releaseSource = localHandoff ? bindLocalRecordingSource(video, imageUrl) : null;
    const handleError = () => setVideoReady(true);
    const cleanupDuration = prepareFiniteMediaDuration(video, duration => {
      // Only a handoff from the inline player has a playback snapshot.
      // Independently opened gallery videos keep their ordinary autoplay.
      if (initialPlayback) {
        video.muted = initialPlayback.muted;
        video.playbackRate = initialPlayback.rate;
        if (Number.isFinite(initialPlayback.time)) {
          video.currentTime = Math.min(duration, Math.max(0, initialPlayback.time));
        }
      }
      setVideoReady(true);
      if (!initialPlayback || initialPlayback.playing) playKeepingMute(video).catch(() => {});
    });

    video.addEventListener('error', handleError);
    return () => {
      cleanupDuration();
      releaseSource?.();
      video.removeEventListener('error', handleError);
    };
  }, [imageUrl, renderType, initialPlayback, localHandoff]);

  // If it's a blob: URL and we aren't sure, inspect the blob type via fetch
  useEffect(() => {
    if (!imageUrl || typeof imageUrl !== 'string' || !imageUrl.startsWith('blob:')) return;
    if (typeof isVideoProp === 'boolean') return;

    let active = true;
    fetch(imageUrl)
      .then((res) => res.blob())
      .then((blob) => {
        if (active && blob && blob.type) {
          if (blob.type.startsWith('audio/')) {
            setRenderType('audio');
          } else if (blob.type.startsWith('video/')) {
            setRenderType('video');
          }
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [imageUrl, isVideoProp]);

  useEffect(() => {
    if (!imageUrl) return undefined;
    const returnFocus = document.activeElement;
    const handleKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    const keepFocusInside = event => {
      if (!viewerRef.current?.contains(event.target)) closeButtonRef.current?.focus({ preventScroll: true });
    };
    closeButtonRef.current?.focus({ preventScroll: true });
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('focusin', keepFocusInside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('focusin', keepFocusInside);
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
  }, [imageUrl]);

  if (!imageUrl) return null;

  const content = (
    <div
      ref={viewerRef}
      className="chat-image-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={renderType === 'audio' ? 'Аудио' : renderType === 'video' ? 'Просмотр видео' : 'Просмотр изображения'}
      onClick={closeViewer}
    >
      {/* Guards let the browser traverse native video/audio controls normally. */}
      <span className="chat-image-viewer-focus-guard" tabIndex={0} data-focus-guard aria-hidden="true"
        onFocus={() => viewerControls(viewerRef.current).at(-1)?.focus({ preventScroll: true })} />
      <IconButton
        ref={closeButtonRef}
        className="chat-image-viewer-close"
        onClick={closeViewer}
        label="Закрыть просмотр"
      >
        <X size={26} />
      </IconButton>
      {renderType === 'audio' ? (
        <div
          className="chat-image-viewer-audio-container"
          onClick={(event) => event.stopPropagation()}
        >
          <VoiceMessagePlayer audioUrl={imageUrl} />
        </div>
      ) : renderType === 'video' ? (
        <video
          ref={videoRef}
          src={localHandoff ? undefined : imageUrl}
          muted={initialPlayback?.muted}
          controls={videoReady}
          preload="metadata"
          playsInline
          aria-busy={!videoReady}
          className="chat-image-viewer-video"
          onClick={(event) => event.stopPropagation()}
        />
      ) : (
        <img
          src={imageUrl}
          alt="Просмотр изображения"
          onClick={(event) => event.stopPropagation()}
          onError={() => {
            // Auto fallback to video if image decoding fails on decrypted blob
            setRenderType('video');
          }}
        />
      )}
      <span className="chat-image-viewer-focus-guard" tabIndex={0} data-focus-guard aria-hidden="true"
        onFocus={() => closeButtonRef.current?.focus({ preventScroll: true })} />
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(content, document.body);
  }

  return content;
}
