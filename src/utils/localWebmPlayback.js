import { MAX_CHAT_MEDIA_BYTES } from './mediaValidation.ts';

const HEADER_BYTES = 64 * 1024;

// Read only EBML element boundaries, never search compressed frame data for
// marker bytes. Unfamiliar, incomplete or unusually large headers use native playback.
function element(bytes, at, limit) {
  function vint(keepMarker, maxWidth) {
    const first = bytes[at++];
    if (!first) return NaN;
    const width = Math.clz32(first) - 23;
    if (width > maxWidth || at + width - 1 > limit) return NaN;
    let n = keepMarker ? first : first & (255 >> width);
    let unknown = !keepMarker && n === (255 >> width);
    for (let i = 1; i < width; i++) {
      const b = bytes[at++];
      unknown &&= b === 255;
      n = n * 256 + b;
    }
    return unknown ? Infinity : n;
  }
  const id = vint(true, 4), size = vint(false, 8);
  return Number.isFinite(id) && (size === Infinity || Number.isSafeInteger(size))
    ? { id, start: at, end: at + size } : null;
}

export function isDurationlessWebmHeader(bytes) {
  const end = bytes.length;
  const header = element(bytes, 0, end);
  if (header?.id !== 0x1a45dfa3 || header.end > end) return false;
  let webm = false;
  for (let at = header.start; at < header.end;) {
    const child = element(bytes, at, header.end);
    if (!child || child.end > header.end) return false;
    if (child.id === 0x4282 && child.end - child.start === 4) {
      webm = String.fromCharCode(...bytes.subarray(child.start, child.end)) === 'webm';
    }
    at = child.end;
  }
  const segment = element(bytes, header.end, end);
  if (!webm || segment?.id !== 0x18538067) return false;
  const limit = Math.min(end, segment.end);
  for (let at = segment.start; at < limit;) {
    const child = element(bytes, at, limit);
    if (!child || child.end > limit) return false;
    if (child.id === 0x1549a966) { // Segment Info
      for (let i = child.start; i < child.end;) {
        const prop = element(bytes, i, child.end);
        if (!prop || prop.end > child.end || prop.id === 0x4489) return false; // Duration
        i = prop.end;
      }
      return true;
    }
    at = child.end;
  }
  return false;
}

// WPE/GStreamer may publish a finite, *partial* seekable range for a completed
// streaming WebM. Passing the local bytes through its standard MediaSource
// demuxer and signaling EOF gives the actual timeline to the visible player.
export function bindLocalRecordingSource(video, url) {
  const MS = globalThis.MediaSource;
  if (!url.startsWith('blob:') || !MS?.isTypeSupported?.('video/webm')) {
    video.src = url;
    return () => {};
  }
  const controller = new AbortController();
  const { signal } = controller;
  let objectUrl;
  let timer;
  const release = () => {
    controller.abort();
    clearTimeout(timer);
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  };
  const restoreOriginal = () => {
    if (signal.aborted) return;
    const resume = objectUrl && !video.paused;
    release();
    video.src = url;
    if (resume) video.play().catch(() => {});
  };
  const prepare = async () => {
    const response = await fetch(url, { headers: { Range: `bytes=0-${HEADER_BYTES - 1}` }, signal });
    const length = Number(response.headers.get('content-length'));
    const range = response.headers.get('content-range')?.match(/^bytes 0-(\d+)\/(\d+)$/i);
    const total = range ? Number(range[2]) : length;
    if (signal.aborted) return;
    const validSize = length > 0 && length <= HEADER_BYTES && length <= total && total <= MAX_CHAT_MEDIA_BYTES;
    const validRange = response.status !== 206 || (range && Number(range[1]) === length - 1);
    if (!response.ok || !validSize || !validRange) return restoreOriginal();
    // Bound the sniff even for a mislabeled mp4 or a platform ignoring Range.
    const header = await response.arrayBuffer();
    if (signal.aborted) return;
    if (header.byteLength !== length || !isDurationlessWebmHeader(new Uint8Array(header))) return restoreOriginal();
    const mime = response.headers.get('content-type') || '';
    const type = mime.split(';')[0].trim().toLowerCase() === 'video/webm' ? mime : 'video/webm';
    if (!MS.isTypeSupported(type)) return restoreOriginal();
    if (signal.aborted) return;
    const source = new MS();
    // Never leave an ordinary playable file stranded if a device advertises
    // support but rejects this particular codec/stream or never opens the source.
    clearTimeout(timer);
    timer = setTimeout(restoreOriginal, 8000);
    source.addEventListener('sourceopen', async () => {
      try {
        const buffer = source.addSourceBuffer(type);
        buffer.addEventListener('error', restoreOriginal, { once: true, signal });
        buffer.addEventListener('updateend', () => {
          try {
            source.endOfStream();
            if (!(Number.isFinite(source.duration) && source.duration > 0)) return restoreOriginal();
            clearTimeout(timer);
          } catch { restoreOriginal(); }
        }, { once: true, signal });
        let bytes = header;
        if (header.byteLength !== total) {
          const full = await fetch(url, { signal });
          if (!full.ok || Number(full.headers.get('content-length')) !== total) return restoreOriginal();
          bytes = await full.arrayBuffer();
        }
        if (!signal.aborted && bytes.byteLength === total) buffer.appendBuffer(bytes);
        else restoreOriginal();
      } catch { restoreOriginal(); }
    }, { once: true, signal });
    objectUrl = URL.createObjectURL(source);
    video.addEventListener('error', restoreOriginal, { once: true, signal });
    video.src = objectUrl;
  };
  // A slow local URL lookup must not leave the original attachment unplayable.
  timer = setTimeout(restoreOriginal, 750);
  prepare().catch(restoreOriginal);
  return release;
}
