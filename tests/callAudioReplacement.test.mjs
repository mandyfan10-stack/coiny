import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { detachRemoteAudioElement } from '../src/context/calls/mediaTrackHelpers.js';
import { createCallMicrophone } from '../src/context/calls/callMicrophone.js';

for (const freshId of ['same', 'new-id']) test(`replacing remote audio (${freshId}) leaves one playback sink and preserves the current speaking analyzer`, async t => {
  const effects = [], cleanups = [], refs = current => ({ current });
  const globals = ['window', 'navigator', 'MediaStream'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  t.after(() => {
    try { for (const cleanup of cleanups.reverse()) cleanup?.(); }
    finally { for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    } }
  });
  const mic = { kind: 'audio', readyState: 'live', stop() { this.readyState = 'ended'; } };
  const stream = { getTracks: () => [mic], getAudioTracks: () => [mic] };
  globalThis.window = new EventTarget();
  globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks; } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    mediaDevices: { getUserMedia: async () => stream }
  } });
  const noop = () => {};
  const pc = { connectionState: 'connected', addTrack: noop };
  const channel = { on() { return this; }, subscribe(f) { f('SUBSCRIBED'); }, async send() { return 'ok'; } };
  const sinks = new Map();
  const deps = {
    createCallMicrophone, useEffect: f => effects.push(f), useRef: refs,
    resetIceConfiguration: noop, refreshIceConfiguration: async () => ({}), createPeerConnection: () => pc,
    dataService: { isLive: () => true }, supabase: { channel: () => channel }, secureCallChannel: c => c,
    createCallPeerSession: () => ({ signalReady: noop, dispose: noop }),
    createCallQualitySampler: () => ({ sample: async () => null, reset: noop }), CALL_AUDIO_CONSTRAINTS: {},
    startAudioAnalyzer: () => ({ stops: 0, stop() { this.stops++; } }),
    detachRemoteAudioElement,
    attachRemoteAudioElement: (id, stream) => {
      if (!sinks.has(id)) sinks.set(id, { dataset: {}, removed: 0, remove() { this.removed++; } });
      const element = sinks.get(id);
      element.srcObject = stream;
      return element;
    }
  };
  const call = refs({ status: 'connected', ownerId: 'A', callId: '1', otherUserId: 'B', muted: false });
  const analyzers = refs({});
  const options = {
    status: 'connected', callId: '1', transportAttempt: 0, userId: 'A', callStateRef: call,
    callChatRef: refs({ id: 'group', type: 'personal', members: [{ id: 'A' }, { id: 'B' }] }),
    currentUserRef: refs({ id: 'A' }), peerSessionsRef: refs(new Map()), pcRef: refs(null), pcsRef: refs({}),
    localStreamRef: refs(null), localVideoStreamRef: refs(null), screenStreamRef: refs(null), videoRevisionRef: refs(0),
    activeCallChannelRef: refs(null), audioAnalyzersRef: analyzers, endingSignalingRef: refs(null),
    setCallState: f => { call.current = f(call.current); }, setMediaError: noop, setGroupCallParticipants: noop,
    setCallQuality: noop, endCallLocally: noop, teardownMedia: noop, onMicrophoneFailure: noop
  };
  const source = await readFile(new URL('../src/context/calls/useCallTransport.js', import.meta.url), 'utf8');
  const body = source.replace(/^import .*?;\n/gm, '').replaceAll('export ', '');
  const hook = new Function(...Object.keys(deps), body + '; return useCallTransport;')(...Object.values(deps));
  hook(options);
  for (const effect of effects) cleanups.push(effect());
  await new Promise(resolve => setImmediate(resolve));
  const first = { kind: 'audio', id: 'same' }, fresh = { kind: 'audio', id: freshId };
  pc.ontrack({ track: first, streams: [] });
  pc.ontrack({ track: fresh, streams: [] });
  const playing = [...sinks.values()].filter(el => el.srcObject !== null && !el.removed);
  assert.equal(playing.length, 1, 'a superseded track must not keep playing until its eventual ended event');
  const [sink] = playing;
  const current = analyzers.current.remote;
  first.onended();
  assert.equal(analyzers.current.remote, current);
  assert.equal(current.stops, 0);
  assert.equal(sink.srcObject.tracks[0], fresh);
  assert.equal(sink.removed, 0);
  fresh.onended();
  assert.equal(current.stops, 1);
  assert.equal(sink.srcObject, null);
  assert.equal(sink.removed, 1);
  assert.equal(analyzers.current.remote, undefined);
});
