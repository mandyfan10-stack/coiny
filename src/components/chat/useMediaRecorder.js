import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getSupportedRecordingMimeTypes, normalizeRecordingMimeType } from '../../utils/mediaRecording';
import {
  RECORD_HOLD_DELAY_MS,
  MAX_RECORDING_BYTES,
  getRecordGesture,
  getRecordingConstraints,
  toggleRecordMode,
} from './chatAreaModel.ts';

function stopTracks(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

/**
 * Hold-to-record voice and round-video messages.
 *
 * A short tap on the record button toggles voice/video; holding starts
 * recording. While held, swiping left cancels and swiping up locks hands-free
 * recording. `onRecorded(blob, mode)` receives the finished, non-empty blob.
 */
export default function useMediaRecorder({ uploading, onRecorded, scopeKey }) {
  const [recordMode, setRecordMode] = useState('voice');
  const [isRecording, setIsRecording] = useState(false);
  const [isRecordingStarting, setIsRecordingStarting] = useState(false);
  const [isRecordingLocked, setIsRecordingLocked] = useState(false);
  const [isRecordingPaused, setIsRecordingPaused] = useState(false);
  const [savedTake, setSavedTake] = useState(null);
  const savedTakeRef = useRef(null);
  const [takePreview, setTakePreview] = useState(null);
  const [recordDuration, setRecordDuration] = useState(0);
  const [isLockActive, setIsLockActive] = useState(false);

  const isRecordingRef = useRef(false);
  const scopeRef = useRef({ key: scopeKey });
  if (scopeRef.current.key !== scopeKey) scopeRef.current = { key: scopeKey };
  const generationRef = useRef(0);
  const mountedRef = useRef(true);

  const holdTimeoutRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const requestedSendRef = useRef(null);
  const streamRef = useRef(null);
  const recordingTimerRef = useRef(null);
  const captureClock = useRef({ elapsedMs: 0, startedAt: null });
  const refreshDuration = useCallback(() => {
    const { elapsedMs, startedAt } = captureClock.current;
    if (startedAt !== null) {
      setRecordDuration(Math.floor((elapsedMs + performance.now() - startedAt) / 1000));
    }
  }, []);
  const recordStartX = useRef(0);
  const recordStartY = useRef(0);
  const isCancelledRef = useRef(false);
  const isLockedRef = useRef(false);
  const isPausedRef = useRef(false);
  const isRecordingStartingRef = useRef(false);
  const pointerReleasedRef = useRef(true);
  const activeRecordPointerIdRef = useRef(null);
  const recordPointerMoveHandlerRef = useRef(null);
  const recordPointerUpHandlerRef = useRef(null);
  const recordPointerCancelHandlerRef = useRef(null);
  const isLockActiveRef = useRef(false);
  const videoPreviewRef = useRef(null);
  const stopRecordingAndSendRef = useRef(null);

  // The record button captures the pointer, but listen on window too so a
  // release outside the button still ends the gesture. Unmount stops devices.
  useEffect(() => {
    const handleGlobalPointerMove = (event) => recordPointerMoveHandlerRef.current?.(event);
    const handleGlobalPointerUp = (event) => recordPointerUpHandlerRef.current?.(event);
    const handleGlobalPointerCancel = (event) => recordPointerCancelHandlerRef.current?.(event);

    mountedRef.current = true;
    document.addEventListener('visibilitychange', refreshDuration);
    window.addEventListener('pointermove', handleGlobalPointerMove, { passive: false });
    window.addEventListener('pointerup', handleGlobalPointerUp);
    window.addEventListener('pointercancel', handleGlobalPointerCancel);

    const cleanupRecorder = () => {
      mountedRef.current = false;
      generationRef.current++;
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      if (holdTimeoutRef.current) clearTimeout(holdTimeoutRef.current);
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        try {
          recorder.stop();
        } catch (error) {
          console.error('Failed to stop recorder during cleanup:', error);
        }
      }
      stopTracks(streamRef.current);
      streamRef.current = null;
      mediaRecorderRef.current = null;
    };

    return () => {
      document.removeEventListener('visibilitychange', refreshDuration);
      window.removeEventListener('pointermove', handleGlobalPointerMove);
      window.removeEventListener('pointerup', handleGlobalPointerUp);
      window.removeEventListener('pointercancel', handleGlobalPointerCancel);
      cleanupRecorder();
    };
  }, [refreshDuration]);

  // Timers can be throttled or suspended; count captured segments, not ticks.
  const startDurationTimer = () => {
    captureClock.current.startedAt = performance.now();
    recordingTimerRef.current = setInterval(refreshDuration, 1000);
  };

  const stopDurationTimer = () => {
    const clock = captureClock.current;
    if (clock.startedAt !== null) {
      clock.elapsedMs += performance.now() - clock.startedAt;
      clock.startedAt = null;
      setRecordDuration(Math.floor(clock.elapsedMs / 1000));
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!savedTake) { setTakePreview(null); return undefined; }
    const url = URL.createObjectURL(savedTake.blob);
    setTakePreview({ take: savedTake, url });
    return () => URL.revokeObjectURL(url);
  }, [savedTake]);
  const savedTakeUrl = takePreview?.take === savedTake ? takePreview?.url : null;

  const sendSavedTake = async () => {
    const take = savedTakeRef.current;
    if (!take || take.busy || !take.isCurrent() || take.blob.size > MAX_RECORDING_BYTES) return;
    take.busy = true;
    try {
      const confirmed = await take.deliver(take.blob, take.mode, take.isCurrent);
      if (confirmed === true && savedTakeRef.current === take) {
        savedTakeRef.current = null;
        setSavedTake(null);
      }
    } finally { take.busy = false; }
  };

  const clearHoldTimeout = () => {
    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
    }
  };

  const setLockHint = (active) => {
    isLockActiveRef.current = active;
    setIsLockActive(active);
  };

  const cleanupRecordingState = () => {
    isRecordingRef.current = false;
    isRecordingStartingRef.current = false;
    setIsRecording(false);
    setIsRecordingStarting(false);
    setIsRecordingLocked(false);
    setIsRecordingPaused(false);
    isLockedRef.current = false;
    isPausedRef.current = false;
    pointerReleasedRef.current = true;
    activeRecordPointerIdRef.current = null;
    setLockHint(false);
    captureClock.current = { elapsedMs: 0, startedAt: null };
    setRecordDuration(0);
    if (videoPreviewRef.current) {
      try {
        videoPreviewRef.current.srcObject = null;
      } catch (error) {
        console.error('Failed to clean up video preview:', error);
      }
    }
  };

  const createRecorder = (stream, mode) => {
    let lastRecorderError = null;
    for (const mimeType of [...getSupportedRecordingMimeTypes(mode, MediaRecorder), null]) {
      try {
        return mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      } catch (error) {
        lastRecorderError = error;
      }
    }
    throw lastRecorderError || new Error('MediaRecorder is unavailable');
  };

  const startRecording = async (mode, scope, deliver, lockOnStart = false) => {
    if (scopeRef.current !== scope || isRecordingStartingRef.current || mediaRecorderRef.current) return;
    if (savedTakeRef.current) return;
    const generation = ++generationRef.current;
    const isCurrent = () => (
      mountedRef.current && scopeRef.current === scope && generationRef.current === generation
    );

    isRecordingStartingRef.current = true;
    setIsRecordingStarting(true);

    try {
      const stream = await navigator.mediaDevices.getUserMedia(getRecordingConstraints(mode));

      // Permission prompts on mobile can outlive the original press. Never begin a
      // recording after the user has already released or cancelled that gesture.
      if (!isCurrent() || pointerReleasedRef.current || isCancelledRef.current) {
        stopTracks(stream);
        return;
      }

      streamRef.current = stream;

      if (mode === 'video') {
        setTimeout(() => {
          if (!isCurrent() || streamRef.current !== stream || !videoPreviewRef.current) return;
          try {
            videoPreviewRef.current.srcObject = stream;
            videoPreviewRef.current.play().catch(error => console.error('Preview play failed', error));
          } catch (error) {
            console.error('Preview setup failed', error);
          }
        }, 50);
      }

      const chunks = [];
      const recorder = createRecorder(stream, mode);

      let bytes = 0;
      let stoppedNearLimit = false;
      recorder.ondataavailable = ({ data }) => {
        if (!isCurrent() || !data?.size) return;
        chunks.push(data);
        bytes += data.size;
        // Leave headroom for the final encoder packet. Don't truncate media:
        // some containers are playable only with the recorder's final chunk.
        if (!stoppedNearLimit && bytes >= MAX_RECORDING_BYTES * 0.9 && recorder.state !== 'inactive') {
          stoppedNearLimit = true;
          recorder.stop();
        }
      };

      let captureFailed = false;
      recorder.onerror = () => {
        captureFailed = true;
        if (isCurrent()) stopDurationTimer();
      };
      recorder.onstop = async () => {
        stopTracks(stream);
        if (!isCurrent()) return;
        stopDurationTimer();
        streamRef.current = null;
        mediaRecorderRef.current = null;
        isRecordingRef.current = false;
        const interrupted = captureFailed || (!stoppedNearLimit && requestedSendRef.current !== recorder);
        requestedSendRef.current = null;
        const recordedMimeType = normalizeRecordingMimeType(recorder.mimeType || chunks[0]?.type, mode);
        cleanupRecordingState();

        if (isCancelledRef.current) return;

        const blob = new Blob(chunks, { type: recordedMimeType });
        if (blob.size === 0) {
          alert('Запись получилась пустой. Проверьте доступ к микрофону или камере и попробуйте ещё раз.');
          return;
        }

        const retainTake = reason => {
          if (!isCurrent()) return;
          const take = { blob, mode, deliver, isCurrent, reason, busy: false };
          savedTakeRef.current = take;
          setSavedTake(take);
        };

        // A device/encoder can stop itself. Final bytes are not consent to send.
        if (interrupted || stoppedNearLimit || blob.size > MAX_RECORDING_BYTES) {
          retainTake(interrupted ? 'interrupted' : 'size');
          return;
        }

        try {
          if (await deliver(blob, mode, isCurrent) === true) return;
        } catch (error) {
          if (isCurrent()) console.error('Failed to deliver recording:', error);
        }
        // Capture has ended: unless delivery (or durable queueing) succeeded,
        // this Blob is the user's only copy. Never attach it to a newer visit.
        retainTake('send-failed');
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);

      isRecordingRef.current = true;
      setIsRecording(true);
      if (lockOnStart) {
        isLockedRef.current = true;
        setIsRecordingLocked(true);
      }
      isRecordingStartingRef.current = false;
      setIsRecordingStarting(false);
      setRecordDuration(0);
      startDurationTimer();
    } catch (err) {
      if (!isCurrent()) return;
      console.error('Failed to start recording:', err);
      stopTracks(streamRef.current);
      streamRef.current = null;
      mediaRecorderRef.current = null;
      alert('Не удалось получить доступ к микрофону/камере: ' + err.message);
      cleanupRecordingState();
    } finally {
      if (isCurrent() && !isRecordingRef.current) {
        isRecordingStartingRef.current = false;
        setIsRecordingStarting(false);
      }
    }
  };

  const discardRecording = () => {
    generationRef.current++;
    isCancelledRef.current = true;
    requestedSendRef.current = null;
    savedTakeRef.current = null;
    setSavedTake(null);
    clearHoldTimeout();
    stopDurationTimer();
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch (error) {
          console.error('Error discarding media recorder:', error);
        }
      }
    }
    stopTracks(streamRef.current);
    streamRef.current = null;
    cleanupRecordingState();
  };

  /** Finish the recording; with `isCancel` the captured media is discarded. */
  const stopRecordingAndSend = (isCancel = false) => {
    if (isCancel) {
      discardRecording();
      return;
    }
    stopDurationTimer();
    try {
      if (mediaRecorderRef.current?.state !== 'inactive' && mediaRecorderRef.current) {
        requestedSendRef.current = mediaRecorderRef.current;
        mediaRecorderRef.current.stop();
      } else if (!mediaRecorderRef.current) {
        discardRecording();
      }
    } catch (error) {
      console.error('Error stopping media recorder:', error);
      discardRecording();
    }
  };
  stopRecordingAndSendRef.current = stopRecordingAndSend;

  const cancelRecording = useCallback(() => stopRecordingAndSendRef.current?.(true), []);
  useLayoutEffect(() => {
    cancelRecording();
  }, [scopeKey, cancelRecording]);

  const pauseRecording = () => {
    try {
      if (mediaRecorderRef.current?.state !== 'recording') return;
      mediaRecorderRef.current.pause();
    } catch (error) {
      console.error('Failed to pause media recorder:', error);
      return;
    }

    setIsRecordingPaused(true);
    isPausedRef.current = true;
    stopDurationTimer();

    if (recordMode === 'video' && videoPreviewRef.current) {
      try {
        videoPreviewRef.current.pause();
      } catch (error) {
        console.error('Preview pause failed', error);
      }
    }
  };

  const resumeRecording = () => {
    try {
      if (mediaRecorderRef.current?.state !== 'paused') return;
      mediaRecorderRef.current.resume();
    } catch (error) {
      console.error('Failed to resume media recorder:', error);
      return;
    }

    setIsRecordingPaused(false);
    isPausedRef.current = false;
    if (!recordingTimerRef.current) startDurationTimer();

    if (recordMode === 'video' && videoPreviewRef.current) {
      videoPreviewRef.current.play().catch(error => console.error('Preview resume play failed', error));
    }
  };

  const releaseRecordPointerCapture = (event) => {
    try {
      if (event.currentTarget?.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch (error) {
      console.error('Failed to release recording pointer capture:', error);
    }
  };

  const handlePointerDown = (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (
      activeRecordPointerIdRef.current !== null ||
      mediaRecorderRef.current ||
      isRecordingStartingRef.current ||
      uploading
    ) return;

    event.preventDefault();
    activeRecordPointerIdRef.current = event.pointerId;
    pointerReleasedRef.current = false;
    recordStartX.current = event.clientX;
    recordStartY.current = event.clientY;
    isCancelledRef.current = false;
    isLockedRef.current = false;
    isPausedRef.current = false;
    setIsRecordingLocked(false);
    setIsRecordingPaused(false);
    setLockHint(false);

    try {
      event.currentTarget?.setPointerCapture?.(event.pointerId);
    } catch (error) {
      console.error('Failed to capture recording pointer:', error);
    }

    const scope = scopeRef.current;
    holdTimeoutRef.current = setTimeout(() => {
      holdTimeoutRef.current = null;
      void startRecording(recordMode, scope, onRecorded);
    }, RECORD_HOLD_DELAY_MS);
  };

  const handlePointerMove = (event) => {
    if (event.pointerId !== activeRecordPointerIdRef.current) return;
    if (isLockedRef.current || isCancelledRef.current) return;

    event.preventDefault();
    const gesture = getRecordGesture({
      diffX: recordStartX.current - event.clientX,
      diffY: recordStartY.current - event.clientY,
      isLockActive: isLockActiveRef.current,
    });

    if (gesture.type === 'cancel') {
      releaseRecordPointerCapture(event);
      discardRecording();
    } else if (gesture.type === 'lock-hint' && gesture.active !== isLockActiveRef.current) {
      setLockHint(gesture.active);
    }
  };

  const handlePointerUp = (event) => {
    if (event.pointerId !== activeRecordPointerIdRef.current) return;
    event.preventDefault();
    releaseRecordPointerCapture(event);
    activeRecordPointerIdRef.current = null;
    pointerReleasedRef.current = true;

    if (isCancelledRef.current) return;

    if (holdTimeoutRef.current) {
      // Released before the hold delay: a tap toggles voice/video.
      clearHoldTimeout();
      setRecordMode(toggleRecordMode);
    } else if (isRecordingStartingRef.current && !isRecordingRef.current) {
      // Releasing the pointer cancels the outstanding permission request.
      discardRecording();
    } else if (isRecordingRef.current) {
      if (isLockActiveRef.current) {
        isLockedRef.current = true;
        setIsRecordingLocked(true);
        return;
      }
      if (isLockedRef.current) return;
      stopRecordingAndSend(false);
    }
  };

  const handlePointerCancel = (event) => {
    if (event.pointerId !== activeRecordPointerIdRef.current) return;
    event.preventDefault();
    releaseRecordPointerCapture(event);
    discardRecording();
  };

  const handleRecordActivation = event => {
    // Assistive activation/Enter/Space do not create a pointer gesture. Start
    // hands-free; the existing pause, send and discard buttons are keyboardable.
    if (event.detail !== 0 || uploading || activeRecordPointerIdRef.current !== null ||
        mediaRecorderRef.current || isRecordingStartingRef.current) return;
    pointerReleasedRef.current = false;
    isCancelledRef.current = false;
    void startRecording(recordMode, scopeRef.current, onRecorded, true);
  };

  recordPointerMoveHandlerRef.current = handlePointerMove;
  recordPointerUpHandlerRef.current = handlePointerUp;
  recordPointerCancelHandlerRef.current = handlePointerCancel;

  return {
    recordMode,
    savedTake, savedTakeUrl, sendSavedTake,
    isRecording,
    isRecordingStarting,
    isRecordingLocked,
    isRecordingPaused,
    isLockActive,
    recordDuration,
    videoPreviewRef,
    isRecordingRef,
    cancelRecording,
    stopRecordingAndSend,
    pauseRecording,
    resumeRecording,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
    handleRecordActivation,
  };
}
