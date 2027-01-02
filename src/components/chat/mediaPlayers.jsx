import React, { useState, useEffect, useRef } from 'react';
import { Play, Pause, VolumeX, Volume2, Maximize2, RotateCcw } from 'lucide-react';
import StickerMessage from '../StickerMessage';
import useResolvedMedia from '../../hooks/useResolvedMedia';
import useImageFallback from '../../hooks/useImageFallback';
import { getGifImageSources } from '../../utils/gifImageSources';
import { bindLocalRecordingSource } from '../../utils/localWebmPlayback';
import { prepareFiniteMediaDuration } from '../../utils/mediaDuration';

// A storage miss while offline is not a permanent failure. Retry only the
// requested bubble, without reopening the chat or refetching every attachment.
function useRetryableAttachment(mediaUrl, chatId, mimeType) {
  const [attempt, setAttempt] = useState(0);
  const media = useResolvedMedia(mediaUrl, chatId, mimeType, attempt);
  return { ...media, retry: media.error ? () => setAttempt(n => n + 1) : null };
}

function AttachmentUnavailable({ compact = false, retry }) {
  return (
    <div className={'bubble-media-error' + (compact ? ' bubble-media-error-compact' : '')}>
      <span>Вложение недоступно</span>
      {retry && <button type="button" className="bubble-image-retry" onClick={event => {
        event.stopPropagation();
        retry();
      }}>Повторить</button>}
    </div>
  );
}

function DecryptedImage({ mediaUrl, chatId, onOpen }) {
  const { url, loading, error, retry } = useRetryableAttachment(mediaUrl, chatId, 'image/png');
  const image = useImageFallback(getGifImageSources(url));
  if (loading) {
    return (
      <div className="bubble-media-loading" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '150px', background: 'rgba(0,0,0,0.1)', borderRadius: '8px' }}>
        <div className="spinner" style={{ border: '2px solid rgba(255,255,255,0.3)', borderTop: '2px solid #fff', width: '20px', height: '20px' }}></div>
      </div>
    );
  }
  if (error || !url) return <AttachmentUnavailable retry={retry} />;
  if (image.failed) return <div className="bubble-media-error bubble-image-error" role="status">
    <span>Не удалось загрузить изображение</span>
    <button type="button" className="bubble-image-retry" onClick={(event) => { event.stopPropagation(); image.retry(); }}>Повторить</button>
  </div>;
  return (
    <button type="button" className="bubble-media-open" onClick={(event) => { event.stopPropagation(); if (image.loaded) onOpen?.(image.src); }} aria-label="Открыть изображение">
      <img ref={image.ref} src={image.src} alt="Изображение" className="bubble-media" onLoad={image.onLoad} onError={image.onError} />
    </button>
  );
}

function DecryptedVideoPlayer({ mediaUrl, chatId }) {
  const { url, loading, error, retry } = useRetryableAttachment(mediaUrl, chatId, 'video/webm');
  if (loading) {
    return (
      <div className="bubble-media-loading" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '120px', background: 'rgba(0,0,0,0.1)', borderRadius: '8px' }}>
        <div className="spinner" style={{ border: '2px solid rgba(255,255,255,0.3)', borderTop: '2px solid #fff', width: '20px', height: '20px' }}></div>
      </div>
    );
  }
  if (error || !url) return <AttachmentUnavailable retry={retry} />;
  return <VideoMessagePlayer videoUrl={url} />;
}

function DecryptedRegularVideoPlayer({ mediaUrl, chatId, onOpen }) {
  const { url, loading, error, retry } = useRetryableAttachment(mediaUrl, chatId, 'video/mp4');
  if (loading) {
    return (
      <div className="bubble-media-loading" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '160px', background: 'rgba(0,0,0,0.1)', borderRadius: '12px' }}>
        <div className="spinner" style={{ border: '2px solid rgba(255,255,255,0.3)', borderTop: '2px solid #fff', width: '24px', height: '24px' }}></div>
      </div>
    );
  }
  if (error || !url) return <AttachmentUnavailable retry={retry} />;
  return <RegularVideoPlayer key={url} videoUrl={url} onOpen={onOpen} />;
}

function DecryptedVoicePlayer({ mediaUrl, chatId, duration }) {
  const { url, loading, error, retry } = useRetryableAttachment(mediaUrl, chatId, 'audio/webm');
  if (loading) {
    return (
      <div className="voice-player-bubble-loading" style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 12px', background: 'rgba(255,255,255,0.05)', borderRadius: '16px' }}>
        <div className="spinner" style={{ border: '2px solid rgba(255,255,255,0.3)', borderTop: '2px solid #fff', width: '12px', height: '12px' }}></div>
        <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Загрузка голосового сообщения...</span>
      </div>
    );
  }
  if (error || !url) return <AttachmentUnavailable compact retry={retry} />;
  return <VoiceMessagePlayer audioUrl={url} duration={duration} />;
}

function DecryptedSticker({ mediaUrl, chatId }) {
  const { url, loading, error, retry } = useRetryableAttachment(mediaUrl, chatId);
  if (loading) {
    return (
      <div
        className="bubble-media-loading"
        style={{ width: '130px', height: '130px', borderRadius: '12px' }}
      />
    );
  }
  if (error || !url) return <AttachmentUnavailable retry={retry} />;
  return <StickerMessage mediaUrl={url} sourceUrl={mediaUrl} />;
}

// Only voice notes share playback ownership. Calls, videos and metadata probes do not.
let playingVoiceNote = null;

function VoiceMessagePlayer({ audioUrl, duration = 0 }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [maxDuration, setMaxDuration] = useState(duration || 0);
  const [loadFailed, setLoadFailed] = useState(false);
  const audioRef = useRef(null);

  // Safely probe WebM duration on an off-screen Audio probe without corrupting the main player's currentTime
  useEffect(() => {
    if (!audioUrl) return;

    if (duration > 0) {
      setMaxDuration(duration);
    }

    let probe = new Audio();
    probe.preload = 'metadata';
    probe.src = audioUrl;

    const handleProbeCompute = () => {
      if (probe && probe.duration && !isNaN(probe.duration) && probe.duration !== Infinity) {
        setMaxDuration(probe.duration);
        probe.src = '';
      } else if (probe && probe.duration === Infinity) {
        const onSeeked = () => {
          if (probe) {
            probe.removeEventListener('seeked', onSeeked);
            if (probe.duration && !isNaN(probe.duration) && probe.duration !== Infinity) {
              setMaxDuration(probe.duration);
            }
            probe.src = '';
          }
        };
        probe.addEventListener('seeked', onSeeked);
        probe.currentTime = 1e101;
      }
    };

    probe.addEventListener('loadedmetadata', handleProbeCompute);
    probe.addEventListener('durationchange', handleProbeCompute);

    return () => {
      if (probe) {
        probe.removeEventListener('loadedmetadata', handleProbeCompute);
        probe.removeEventListener('durationchange', handleProbeCompute);
        probe.src = '';
        probe = null;
      }
    };
  }, [audioUrl, duration]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const releasePlayback = () => {
      if (playingVoiceNote === audio) playingVoiceNote = null;
    };
    const handleError = () => {
      if (!audio.error) return;
      releasePlayback();
      setIsPlaying(false);
      setLoadFailed(true);
    };
    const handlePlay = () => {
      if (audio.paused) return;
      if (playingVoiceNote && playingVoiceNote !== audio) playingVoiceNote.pause();
      playingVoiceNote = audio;
      setIsPlaying(true);
    };
    const handlePause = () => {
      if (!audio.paused) return;
      releasePlayback();
      setCurrentTime(audio.currentTime);
      setIsPlaying(false);
    };
    const handleEnded = () => {
      releasePlayback();
      setIsPlaying(false);
      setCurrentTime(0);
      audio.currentTime = 0;
    };

    const handleTimeUpdate = () => {
      if (audio.paused) {
        setCurrentTime(audio.currentTime);
      }
      if (audio.duration && !isNaN(audio.duration) && audio.duration !== Infinity) {
        setMaxDuration(audio.duration);
      }
    };

    const handleLoadedMetadata = () => {
      setLoadFailed(false);
      if (audio.duration && !isNaN(audio.duration) && audio.duration !== Infinity) {
        setMaxDuration(audio.duration);
      }
      audio.currentTime = 0;
      setCurrentTime(0);
    };

    setLoadFailed(Boolean(audio.error));
    audio.addEventListener('error', handleError);
    audio.addEventListener('play', handlePlay);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('loadedmetadata', handleLoadedMetadata);

    setIsPlaying(false);
    setCurrentTime(0);
    audio.currentTime = 0;

    return () => {
      audio.removeEventListener('error', handleError);
      audio.removeEventListener('play', handlePlay);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      releasePlayback();
      audio.pause();
    };
  }, [audioUrl]);

  // Smooth 60fps progress update loop while playing
  useEffect(() => {
    if (!isPlaying) return undefined;
    let animId;
    const updateSmoothProgress = () => {
      const audio = audioRef.current;
      if (audio) {
        setCurrentTime(audio.currentTime);
        if (audio.duration && !isNaN(audio.duration) && audio.duration !== Infinity) {
          setMaxDuration(audio.duration);
        }
      }
      animId = requestAnimationFrame(updateSmoothProgress);
    };
    animId = requestAnimationFrame(updateSmoothProgress);
    return () => cancelAnimationFrame(animId);
  }, [isPlaying]);

  const togglePlay = (e) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio) return;
    // play() alone reuses a failed resource. Reload only this note, and only
    // on a user gesture, so a failed attachment never loops in the background.
    if (audio.error) {
      setLoadFailed(false);
      audio.load();
      audio.play().catch(() => {});
      return;
    }
    if (!audio.paused) {
      audio.pause();
    } else {
      if (audio.ended || (maxDuration > 0 && audio.currentTime >= maxDuration - 0.05)) {
        audio.currentTime = 0;
        setCurrentTime(0);
      }
      audio.play().catch(err => console.error("Error playing audio:", err));
    }
  };

  const handleSeek = (e) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio) return;
    const val = parseFloat(e.target.value);
    audio.currentTime = val;
    setCurrentTime(val);
  };

  const formatTime = (time) => {
    if (isNaN(time) || time === Infinity || time < 0) return '0:00';
    const m = Math.floor(time / 60);
    const s = Math.floor(time % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const progressPercent = maxDuration > 0 ? Math.min(100, Math.max(0, (currentTime / maxDuration) * 100)) : 0;

  return (
    <div className="voice-player-bubble" onClick={(e) => e.stopPropagation()}>
      <audio ref={audioRef} src={audioUrl} preload="metadata" />
      <button type="button" className="voice-play-btn" onClick={togglePlay} aria-label={loadFailed ? "Повторить воспроизведение" : isPlaying ? "Пауза" : "Воспроизвести"}>
        {loadFailed ? <RotateCcw size={14} aria-hidden="true" /> : isPlaying ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style={{ marginLeft: '2px' }}>
            <path d="M8 5v14l11-7z"/>
          </svg>
        )}
      </button>
      <div className="voice-player-details">
        <input
          type="range"
          className="voice-seek-bar"
          disabled={loadFailed}
          aria-label="Перемотка голосового сообщения"
          min={0}
          max={maxDuration || 100}
          step={0.01}
          value={currentTime}
          onChange={handleSeek}
          style={{ '--voice-progress': `${progressPercent}%` }}
        />
        <div className="voice-player-meta">
          {loadFailed ? <span role="status">Не удалось воспроизвести</span> :
            <span>{formatTime(currentTime)} / {formatTime(maxDuration)}</span>}
        </div>
      </div>
    </div>
  );
}

function VideoMessagePlayer({ videoUrl }) {
  const videoRef = useRef(null);
  const [isMuted, setIsMuted] = useState(true);
  const progressRingRef = useRef(null);
  const r = 88;
  const circ = 2 * Math.PI * r;
  const [isPlaying, setIsPlaying] = useState(true);
  const [hasEnded, setHasEnded] = useState(false);
  const isCalculatingRef = useRef(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let frame = null;
    let durationTimer = null;
    let durationSeeked = null;
    isCalculatingRef.current = false;

    // Use the media clock on display frames instead of sparse timeupdate
    // events. Update only the ring, without rerendering the message.
    const drawProgress = () => {
      if (isCalculatingRef.current) return;
      const fraction = Number.isFinite(video.duration) && video.duration > 0
        ? Math.min(1, Math.max(0, video.currentTime / video.duration)) : 0;
      const offset = String(circ * (1 - fraction));
      const ring = progressRingRef.current;
      if (ring && ring.getAttribute('stroke-dashoffset') !== offset) {
        ring.setAttribute('stroke-dashoffset', offset);
      }
    };
    const stopFrames = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    };
    const tick = () => {
      frame = null;
      drawProgress();
      if (!video.paused && !video.ended && !video.seeking && !document.hidden) {
        frame = requestAnimationFrame(tick);
      }
    };
    const startFrames = () => {
      drawProgress();
      if (frame === null && !video.paused && !video.ended && !video.seeking && !document.hidden) {
        frame = requestAnimationFrame(tick);
      }
    };
    const handleTimeUpdate = () => {
      if (frame === null) drawProgress();
    };
    const handleEnded = () => {
      stopFrames();
      drawProgress();
      setIsPlaying(false);
      setHasEnded(true);
    };
    const handlePlay = () => {
      setIsPlaying(true);
      setHasEnded(false);
      drawProgress();
    };
    const handlePause = () => {
      stopFrames();
      drawProgress();
      setIsPlaying(false);
    };
    const handleWaiting = () => {
      stopFrames();
      drawProgress();
    };
    const handleSeeked = () => startFrames();
    const handleVisibility = () => {
      if (document.hidden) stopFrames();
      else startFrames();
    };

    const handleDurationCompute = () => {
      if (video.duration === Infinity && !isCalculatingRef.current) {
        isCalculatingRef.current = true;
        video.currentTime = 1e101;
        
        durationSeeked = () => {
          video.removeEventListener('seeked', durationSeeked);
          durationSeeked = null;
          video.currentTime = 0;
          durationTimer = setTimeout(() => {
            isCalculatingRef.current = false;
            startFrames();
          }, 150);
        };
        video.addEventListener('seeked', durationSeeked);
      }
    };

    drawProgress();
    const handleRateChange = () => drawProgress();
    video.addEventListener('ratechange', handleRateChange);
    video.addEventListener('playing', startFrames);
    video.addEventListener('waiting', handleWaiting);
    video.addEventListener('seeking', handleWaiting);
    video.addEventListener('seeked', handleSeeked);
    document.addEventListener('visibilitychange', handleVisibility);
    video.addEventListener('timeupdate', handleTimeUpdate);
    video.addEventListener('ended', handleEnded);
    video.addEventListener('play', handlePlay);
    video.addEventListener('pause', handlePause);
    video.addEventListener('loadedmetadata', handleDurationCompute);
    video.addEventListener('durationchange', handleDurationCompute);

    video.play().catch(() => {
      setIsPlaying(false);
    });

    return () => {
      stopFrames();
      clearTimeout(durationTimer);
      if (durationSeeked) video.removeEventListener('seeked', durationSeeked);
      video.removeEventListener('ratechange', handleRateChange);
      video.removeEventListener('playing', startFrames);
      video.removeEventListener('waiting', handleWaiting);
      video.removeEventListener('seeking', handleWaiting);
      video.removeEventListener('seeked', handleSeeked);
      document.removeEventListener('visibilitychange', handleVisibility);
      video.removeEventListener('timeupdate', handleTimeUpdate);
      video.removeEventListener('ended', handleEnded);
      video.removeEventListener('play', handlePlay);
      video.removeEventListener('pause', handlePause);
      video.removeEventListener('loadedmetadata', handleDurationCompute);
      video.removeEventListener('durationchange', handleDurationCompute);
    };
  }, [videoUrl, circ]);

  const togglePlaybackAndMute = (e) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;

    if (isMuted) {
      if (hasEnded) video.currentTime = 0;
      video.muted = false;
      setIsMuted(false);
      video.play().then(() => setIsPlaying(true)).catch(err => console.error(err));
    } else {
      if (isPlaying) {
        video.pause();
      } else {
        if (hasEnded) video.currentTime = 0;
        video.play().then(() => setIsPlaying(true)).catch(err => console.error(err));
      }
    }
  };

  const handleMuteBtnClick = (e) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  };


  return (
    <div className="round-video-wrapper">
      <video
        ref={videoRef}
        src={videoUrl}
        className="round-video-element"
        muted={isMuted}
        playsInline
        autoPlay
      />
      
      <svg className="video-progress-ring" viewBox="0 0 184 184">
        <circle
          ref={progressRingRef}
          className="video-progress-ring-circle"
          cx="92"
          cy="92"
          r={r}
          stroke="var(--accent-color)"
          strokeWidth="3"
          fill="transparent"
          strokeDasharray={circ}
          strokeDashoffset={circ}
          transform="rotate(-90 92 92)"
        />
      </svg>

      <button type="button" className="round-video-playback" onClick={togglePlaybackAndMute}
        aria-label={isMuted ? 'Воспроизвести видеосообщение со звуком' :
          isPlaying ? 'Приостановить видеосообщение' : 'Воспроизвести видеосообщение'}>
        {!isPlaying && <span className="round-video-play-icon" aria-hidden="true">
          <Play size={16} fill="currentColor" />
        </span>}
      </button>
      <button type="button" className="video-mute-icon-overlay" onClick={handleMuteBtnClick}
        aria-label={isMuted ? 'Включить звук видеосообщения' : 'Выключить звук видеосообщения'}>
        {isMuted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
      </button>
    </div>
  );
}

// WebKit can synchronously unmute when play() reapplies a non-default
// playback rate. Keep a user's mute, without overriding a muted autoplay policy.
function playKeepingMute(video) {
  const muted = video.muted;
  const started = video.play();
  if (muted && !video.muted) video.muted = true;
  return started;
}

function RegularVideoPlayer({ videoUrl, onOpen }) {
  const videoRef = useRef(null);
  const fullscreenRequest = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [isHovered, setIsHovered] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let probe = null;
    let stopWatching = null;
    let attempted = false;
    let probedDuration = 0;

    const releaseProbe = () => {
      if (!probe) return;
      stopWatching?.();
      stopWatching = null;
      probe.removeEventListener('error', releaseProbe);
      probe.removeAttribute('src');
      probe.load();
      probe = null;
    };
    const syncDuration = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setDuration(video.duration);
        releaseProbe();
        return;
      }
      setDuration(probedDuration);
      // A downloaded recording can be complete but have no duration header.
      // Seek a detached player only for already-local bytes; don't disturb
      // playback or issue a second network request for a remote/live source.
      if (video.duration !== Infinity || attempted || video.getAttribute('src') !== videoUrl ||
          !/^(?:blob|data):/i.test(videoUrl)) return;
      attempted = true;
      probe = document.createElement('video');
      probe.preload = 'metadata';
      probe.addEventListener('error', releaseProbe);
      stopWatching = prepareFiniteMediaDuration(probe, value => {
        probedDuration = value;
        setDuration(value);
        releaseProbe();
      });
      probe.src = videoUrl;
    };
    const onTimeUpdate = () => setCurrentTime(Number.isFinite(video.currentTime) ? video.currentTime : 0);
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onEnded = () => {
      setIsPlaying(false);
      onTimeUpdate();
    };

    const releaseSource = bindLocalRecordingSource(video, videoUrl);
    syncDuration();
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('loadedmetadata', syncDuration);
    video.addEventListener('durationchange', syncDuration);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);

    return () => {
      fullscreenRequest.current = null;
      releaseSource();
      releaseProbe();
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('loadedmetadata', syncDuration);
      video.removeEventListener('durationchange', syncDuration);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
    };
  }, [videoUrl]);

  const togglePlay = (e) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      if (video.ended) video.currentTime = 0;
      playKeepingMute(video).catch(() => {});
    } else {
      video.pause();
    }
  };

  const handleSeek = (e) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video || !Number.isFinite(duration) || duration <= 0) return;
    const seekTime = (Number(e.target.value) / 100) * duration;
    video.currentTime = seekTime;
    setCurrentTime(seekTime);
  };

  const toggleMute = (e) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  };

  const openFullscreen = async event => {
    event.stopPropagation();
    const video = videoRef.current;
    if (!video) return;
    const requestedSrc = video.getAttribute('src');
    const request = {};
    fullscreenRequest.current = request;
    if (typeof video.requestFullscreen === 'function') {
      try {
        await video.requestFullscreen();
        return;
      } catch {
        // Some embedded browsers expose the API but reject fullscreen.
      }
    }
    if (!onOpen || fullscreenRequest.current !== request || videoRef.current !== video ||
        video.getAttribute('src') !== requestedSrc) return;
    // The fallback viewer owns a second player. Don't leave this one audible.
    const playback = {
      time: video.currentTime, muted: video.muted, rate: video.playbackRate, playing: !video.paused && !video.ended,
      returnFrom(viewer) {
        if (fullscreenRequest.current !== request || videoRef.current !== video || !video.paused ||
            video.getAttribute('src') !== requestedSrc || !Number.isFinite(video.duration)) return;
        // Closing the viewer is not a request for background playback.
        video.currentTime = Math.max(0, Math.min(viewer.currentTime, video.duration));
        video.playbackRate = viewer.playbackRate;
        video.muted = viewer.muted;
        setIsMuted(video.muted);
        setCurrentTime(video.currentTime);
      },
    };
    video.pause();
    onOpen(videoUrl, playback);
  };

  const formatVideoTime = (secs) => {
    if (!Number.isFinite(secs) || secs <= 0) return '0:00';
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const progressPercent = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  return (
    <div
      className="regular-video-wrapper"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <video
        ref={videoRef}
        className="regular-video-element"
        playsInline
        muted={isMuted}
        onClick={togglePlay}
      />

      {/* Center Play button overlay when paused */}
      {!isPlaying && (
        <button
          type="button"
          className="regular-video-center-btn"
          onClick={togglePlay}
          aria-label="Воспроизвести видео"
        >
          <Play size={24} fill="currentColor" style={{ marginLeft: '3px' }} />
        </button>
      )}

      {/* Bottom controls bar */}
      <div className={`regular-video-controls ${!isPlaying || isHovered ? 'visible' : ''}`}>
        <button
          type="button"
          className="regular-video-ctrl-btn"
          onClick={togglePlay}
          title={isPlaying ? 'Пауза' : 'Воспроизвести'}
        >
          {isPlaying ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}
        </button>

        <span className="regular-video-time">
          {formatVideoTime(currentTime)} / {duration > 0 ? formatVideoTime(duration) : '–:––'}
        </span>

        <input
          type="range"
          min="0"
          max="100"
          step="0.1"
          value={progressPercent}
          onChange={handleSeek}
          disabled={duration <= 0}
          aria-label="Перемотка видео"
          className="regular-video-seek"
          style={{ '--video-progress': `${progressPercent}%` }}
        />

        <button
          type="button"
          className="regular-video-ctrl-btn"
          onClick={toggleMute}
          title={isMuted ? 'Включить звук' : 'Выключить звук'}
        >
          {isMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>

        <button
          type="button"
          className="regular-video-ctrl-btn"
          onClick={openFullscreen}
          title="Во весь экран"
        >
          <Maximize2 size={15} />
        </button>
      </div>
    </div>
  );
}

export {
  AttachmentUnavailable,
  DecryptedImage,
  DecryptedVideoPlayer,
  DecryptedRegularVideoPlayer,
  DecryptedVoicePlayer,
  DecryptedSticker,
  VoiceMessagePlayer,
  VideoMessagePlayer,
  RegularVideoPlayer,
  playKeepingMute
};
