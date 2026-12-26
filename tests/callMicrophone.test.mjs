import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallMicrophone } from '../src/context/calls/callMicrophone.js';
class Track extends EventTarget {
  kind = 'audio'; readyState = 'live'; enabled = true;
  stop() { this.readyState = 'ended'; }
  unplug() { this.stop(); this.dispatchEvent(new Event('ended')); }
}
const streamOf = t => ({ getTracks: () => [t], getAudioTracks: () => [t] });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };
function harness() {
  const original = new Track();
  const sender = { track: original, async replaceTrack(track) { this.track = track; } };
  const h = { original, sender, peers: [{ getSenders: () => [sender] }], calls: 0, current: true, muted: false, lost: 0, busy: [], failed: 0 };
  h.mic = createCallMicrophone({
    isCurrent: () => h.current, getPeers: () => h.peers, capture() { h.calls++; return h.grant; },
    beforeReplace: async () => {}, muted: () => h.muted, onLost() { h.lost++; },
    onBusy(x) { h.busy.push(x); }, onReady(s) { h.ready = s; }, onFailed() { h.failed++; }
  }); h.mic.bind(original); return h;
}
test('loss prompts but never automatically captures; recovery preserves mute and single-flights the prompt', async () => {
  const h = harness(); const d = deferred(); h.grant = d.promise;
  h.original.unplug(); assert.equal(h.lost, 1); assert.equal(h.calls, 0);
  const a = h.mic.retry(), b = h.mic.retry(); h.muted = true;
  const next = new Track(); d.resolve(streamOf(next)); await Promise.all([a,b]);
  assert.equal(h.calls, 1); assert.equal(h.sender.track, next); assert.equal(next.enabled, false);
  assert.deepEqual(h.busy, [true,false]); assert.equal(h.ready.getTracks()[0], next);
  h.original.unplug(); assert.equal(h.lost, 1); next.unplug(); assert.equal(h.lost, 2);
});
test('late microphone grant after disposal stops without touching newer session', async () => {
  const h = harness(); const d = deferred(); h.grant = d.promise; h.original.unplug();
  const pending = h.mic.retry(); h.current = false; h.mic.dispose();
  const late = new Track(); d.resolve(streamOf(late)); await pending;
  assert.equal(late.readyState, 'ended'); assert.equal(h.sender.track, h.original); assert.equal(h.ready, undefined);
});
test('partial group replacement stays silent and can be retried on all peers', async () => {
  const h = harness(); const second = { track: h.original, async replaceTrack() { throw new Error('unavailable'); } };
  h.peers.push({ getSenders: () => [second] }); h.original.unplug(); const partial = new Track(); h.grant = streamOf(partial);
  await h.mic.retry(); assert.equal(h.failed, 1); assert.equal(partial.readyState, 'ended'); assert.equal(partial.enabled, false);
  second.replaceTrack = async function(track) { this.track = track; };
  const working = new Track(); h.grant = streamOf(working); await h.mic.retry();
  assert.equal(h.sender.track, working); assert.equal(second.track, working); assert.ok(working.enabled);
});
