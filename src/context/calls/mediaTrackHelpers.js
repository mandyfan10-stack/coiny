/** @param {MediaStreamTrack} track */
export function isScreenTrack(track) {
  const label = track.label ? track.label.toLowerCase() : '';
  return label.includes('screen')
    || label.includes('window')
    || label.includes('display')
    || label.includes('desktop');
}

const pendingPlayback = new WeakMap();
const playbackGestures = ['click', 'touchstart', 'keydown'];

export function detachRemoteAudioElement(element) {
  pendingPlayback.get(element)?.();
  element.srcObject = null;
  element.remove();
}

/** Attach remote audio stream to a hidden autoplay element. */
export function attachRemoteAudioElement(elementId, remoteStream) {
  let audioEl = document.getElementById(elementId);
  if (!audioEl) {
    audioEl = document.createElement('audio');
    audioEl.id = elementId;
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.volume = 1.0;
    audioEl.muted = false;
    audioEl.className = 'webrtc-remote-audio-feed';
    document.body.appendChild(audioEl);
  }
  pendingPlayback.get(audioEl)?.();
  audioEl.muted = false;
  audioEl.volume = 1.0;
  audioEl.srcObject = remoteStream;
  let listening = false;
  let attempting = false;
  const cancel = () => {
    if (pendingPlayback.get(audioEl) !== cancel) return;
    pendingPlayback.delete(audioEl);
    if (listening) for (const type of playbackGestures) window.removeEventListener(type, play);
  };
  const play = () => {
    if (pendingPlayback.get(audioEl) !== cancel || attempting) return;
    attempting = true;
    // Call directly inside the gesture, not in a promise continuation.
    const result = audioEl.play();
    if (!result) { cancel(); return; }
    result.then(cancel, error => {
      attempting = false;
      if (error?.name !== 'NotAllowedError' && error?.name !== 'AbortError') { cancel(); return; }
      if (pendingPlayback.get(audioEl) !== cancel || listening) return;
      // A touchstart or modifier key may not grant user activation. Keep
      // listening until play succeeds or the call replaces/removes this sink.
      listening = true;
      for (const type of playbackGestures) window.addEventListener(type, play);
    });
  };
  pendingPlayback.set(audioEl, cancel);
  play();
  return audioEl;
}

/** @param {RTCPeerConnection} pcInstance */
export function removeVideoSender(pcInstance) {
  const senders = pcInstance.getSenders();
  const videoSender = senders.find((s) => s.track && s.track.kind === 'video');
  if (videoSender) pcInstance.removeTrack(videoSender);
}

/**
 * Replace existing video sender track or add a new one.
 * @param {RTCPeerConnection} pcInstance
 * @param {MediaStreamTrack} videoTrack
 * @param {MediaStream} stream
 */
export async function replaceOrAddVideoTrack(pcInstance, videoTrack, stream) {
  const senders = pcInstance.getSenders();
  const videoSender = senders.find((s) => s.track && s.track.kind === 'video');
  if (videoSender) {
    await videoSender.replaceTrack(videoTrack);
  } else {
    pcInstance.addTrack(videoTrack, stream);
  }
}

/** Stop all tracks on a stream if present. */
export function stopStreamTracks(stream) {
  if (!stream) return;
  stream.getTracks().forEach((track) => track.stop());
}
