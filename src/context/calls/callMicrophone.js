// Device loss is independent of signaling/ICE. Recover only the audio source;
// healthy PCs, remote audio, camera and screen tracks stay attached.
export function createCallMicrophone({ isCurrent, getPeers, capture, beforeReplace,
  muted, onLost, onBusy, onReady, onFailed }) {
  let track = null, pending = false, disposed = false, lost = false, grant = null;
  const current = () => !disposed && isCurrent();
  const stopped = () => {
    if (!current() || !track || track.readyState !== 'ended' || lost) return;
    lost = true;
    onLost();
  };
  const bind = next => {
    track?.removeEventListener?.('ended', stopped);
    track = next;
    lost = false;
    track?.addEventListener?.('ended', stopped);
    stopped(); // Capture may have ended while another asynchronous step ran.
  };
  const stopGrant = () => { grant?.getTracks().forEach(t => t.stop()); grant = null; };
  const retry = async () => {
    if (!current() || !lost || pending) return;
    pending = true;
    onBusy(true);
    try {
      grant = await capture();
      if (!current()) return;
      const next = grant.getAudioTracks().find(t => t.readyState === 'live');
      if (!next) throw new Error('No live microphone');
      next.enabled = false; // Do not leak sound during partial group replacement.
      await beforeReplace();
      if (!current()) return;
      // A member may join while browsers await replaceTrack. Each iteration
      // snapshots freshly, with no await between the last check and commit.
      const attempted = new Set();
      for (;;) {
        const replacements = [];
        for (const pc of getPeers()) {
          if (pc.connectionState === 'closed' || pc.signalingState === 'closed') continue;
          for (const sender of pc.getSenders()) {
            if (sender.track === next) continue;
            const audio = sender.track?.kind === 'audio' || (!sender.track &&
              pc.getTransceivers?.().some(t => !t.stopped && t.sender === sender && t.receiver?.track?.kind === 'audio'));
            if (!audio) continue;
            if (attempted.has(sender)) throw new Error('Microphone sender changed during replacement');
            attempted.add(sender);
            replacements.push(Promise.resolve().then(() => sender.replaceTrack(next)).catch(e => {
              if (getPeers().includes(pc) && pc.connectionState !== 'closed' && pc.signalingState !== 'closed') throw e;
            }));
          }
        }
        if (!replacements.length) break;
        // Don't release a grant while another browser replacement is in flight.
        const results = await Promise.allSettled(replacements);
        if (!current()) return;
        if (results.some(r => r.status === 'rejected')) throw new Error('Microphone replacement failed');
      }
      if (next.readyState !== 'live') throw new Error('Microphone disconnected');
      const stream = grant;
      next.enabled = !muted();
      bind(next);
      onReady(stream);
      grant = null;
    } catch { if (current()) onFailed(); }
    finally {
      stopGrant();
      pending = false;
      if (current()) onBusy(false);
    }
  };
  return { bind, retry, dispose() {
    disposed = true;
    track?.removeEventListener?.('ended', stopped);
    stopGrant();
  } };
}
