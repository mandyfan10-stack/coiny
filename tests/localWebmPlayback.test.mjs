import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bindLocalRecordingSource, isDurationlessWebmHeader } from '../src/utils/localWebmPlayback.js';

const short = readFileSync(new URL('./ui/assets/durationless-video.webm', import.meta.url));
const file = (info, doctype = 'webm') => Uint8Array.from([
  0x1a,0x45,0xdf,0xa3, 0x87, 0x42,0x82,0x84,...Buffer.from(doctype),
  0x18,0x53,0x80,0x67, 0xff, 0x15,0x49,0xa9,0x66, 0x80 + info.length,...info,
]);
const tick = () => new Promise(resolve => setImmediate(resolve));

test('only identifies a structurally complete WebM Info with no Duration', () => {
  assert.ok(isDurationlessWebmHeader(short));
  assert.ok(isDurationlessWebmHeader(file([0x4d,0x80,0x82,0x44,0x89]))); // marker inside a string
  assert.ok(!isDurationlessWebmHeader(file([0x44,0x89,0x84,0x40,0,0,0])));
  assert.ok(!isDurationlessWebmHeader(file([], 'mkv!')));
  assert.ok(!isDurationlessWebmHeader(file([0x44])));
  assert.ok(!isDurationlessWebmHeader(short.subarray(0, 40)));
  assert.ok(!isDurationlessWebmHeader(new Uint8Array([0x1a,0x45,0xdf,0xa3,0])));
  assert.ok(!isDurationlessWebmHeader(readFileSync(new URL('./ui/assets/fullscreen-test.mp4', import.meta.url))));
});

test('remote and unsupported sources directly use the original without fetching', t => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected fetch'); });
  const video = {};
  bindLocalRecordingSource(video, 'https://example.invalid/recording.webm')();
  assert.equal(video.src, 'https://example.invalid/recording.webm');
  bindLocalRecordingSource(video, 'blob:example')();
  assert.equal(video.src, 'blob:example');
  assert.equal(fetch.mock.callCount(), 0);
});

function platform(t) {
  class Source extends EventTarget {
    static isTypeSupported = type => type === 'video/webm';
    constructor() { super(); Source.last = this; }
    addSourceBuffer() { throw new Error('device rejected codec'); }
  }
  globalThis.MediaSource = Source;
  t.after(() => { delete globalThis.MediaSource; });
  t.mock.method(URL, 'createObjectURL', () => 'blob:normalized');
  const revoked = t.mock.method(URL, 'revokeObjectURL', () => {});
  return { Source, revoked };
}

test('failed MSE demux restores the original once and revokes its playback URL', async t => {
  const { Source, revoked } = platform(t);
  const original = 'blob:original';
  t.mock.method(globalThis, 'fetch', async () => new Response(short,
    { headers: { 'content-length': short.length, 'content-type': 'video/webm' } }));
  const video = Object.assign(new EventTarget(), { paused: true });
  const stop = bindLocalRecordingSource(video, original);
  await tick();
  assert.equal(video.src, 'blob:normalized');
  Source.last.dispatchEvent(new Event('sourceopen'));
  assert.equal(video.src, original);
  stop();
  assert.deepEqual(revoked.mock.calls.map(c => c.arguments[0]), ['blob:normalized']);
});

test('an unmounted attachment never attaches a late local recording or its fallback', async t => {
  const { Source } = platform(t);
  const { promise, resolve } = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', () => promise);
  const video = { src: 'newer-attachment' };
  const stop = bindLocalRecordingSource(video, 'blob:old');
  stop();
  resolve(new Response(short, { headers: { 'content-length': short.length } }));
  await tick();
  assert.equal(video.src, 'newer-attachment');
  assert.equal(Source.last, undefined);
});

test('declines oversized recordings without reading any body; first read is bounded', async t => {
  platform(t);
  let read = false;
  const req = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, status: 206,
    headers: new Headers({ 'content-length': 65536, 'content-range': 'bytes 0-65535/90000000' }),
    arrayBuffer() { read = true; throw Error('unexpected read'); } }));
  const video = {};
  const stop = bindLocalRecordingSource(video, 'blob:big');
  await tick();
  assert.equal(video.src, 'blob:big');
  assert.equal(req.mock.calls[0].arguments[1].headers.Range, 'bytes=0-65535');
  assert.equal(read, false);
  stop();
});

test('a stalled local header falls back promptly and late completion cannot replace playback', async t => {
  const { Source } = platform(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { promise, resolve } = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', () => promise);
  const video = {};
  const stop = bindLocalRecordingSource(video, 'blob:slow');
  t.mock.timers.tick(1000);
  assert.equal(video.src, 'blob:slow');
  resolve(new Response(short, { headers: { 'content-length': short.length } }));
  await tick();
  assert.equal(Source.last, undefined);
  stop();
});

test('large recording reads only the prefix until the supported source opens, then appends original bytes', async t => {
  const { Source } = platform(t);
  const bytes = Buffer.concat([short, Buffer.alloc(65536)]);
  let appended, openedType;
  const buffer = new EventTarget();
  buffer.appendBuffer = data => { appended = Buffer.from(data); buffer.dispatchEvent(new Event('updateend')); };
  Source.prototype.addSourceBuffer = type => { openedType = type; return buffer; };
  Source.prototype.endOfStream = function() { this.duration = 3; };
  const req = t.mock.method(globalThis, 'fetch', async (_url, init) => init.headers?.Range
    ? new Response(bytes.subarray(0, 65536), { status: 206, headers: { 'content-length': 65536,
      'content-range': `bytes 0-65535/${bytes.length}`, 'content-type': 'video/mp4' } })
    : new Response(bytes, { headers: { 'content-length': bytes.length } }));
  const video = Object.assign(new EventTarget(), { paused: true });
  const stop = bindLocalRecordingSource(video, 'blob:recording');
  await tick();
  assert.equal(video.src, 'blob:normalized');
  assert.equal(req.mock.callCount(), 1);
  Source.last.dispatchEvent(new Event('sourceopen'));
  await tick();
  assert.equal(req.mock.callCount(), 2);
  assert.equal(openedType, 'video/webm');
  assert.deepEqual(appended, bytes);
  stop();
});
