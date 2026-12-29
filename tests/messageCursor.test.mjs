import assert from 'node:assert/strict';
import test from 'node:test';
import { compareMessages, getMessageCursor, replaceMessageInOrder } from '../src/utils/messageCursor.ts';
import { createHistorySnapshot, retainCachedMessage, staleArchiveIds } from '../src/utils/messageHistory.js';
import { normalizeCachedMessage, denormalizeCachedMessage } from '../src/utils/indexedDbHelper.js';

const timestamp = '2026-10-06T12:00:00.123456+00:00';
const message = (id, time = timestamp) => ({ id, createdAt: time, timestamp: new Date(time) });

test('cursor retains server microseconds through mapping and cache normalization', () => {
  const original = message('c');
  const cached = denormalizeCachedMessage(normalizeCachedMessage(original, 'chat', 'owner'));
  assert.deepEqual(getMessageCursor(original), { timestamp, id: 'c' });
  assert.deepEqual(getMessageCursor(cached), getMessageCursor(original));
  assert.equal(getMessageCursor({ id: 'c', timestamp: 'invalid' }), null);
});

test('message order follows time, including sub-millisecond precision, then ID', () => {
  const messages = [message('a', '2026-10-06T12:00:00.123457Z'), message('c'), message('b')];
  assert.deepEqual(messages.sort(compareMessages).map(item => item.id), ['b', 'c', 'a']);
  assert.equal(compareMessages(message('c'), message('c')), 0);
});

test('an empty or short authoritative history drops stale confirmed cache entries and keeps unsent messages', () => {
  for (const incoming of [[], [message('fresh')]]) {
    const snapshot = createHistorySnapshot(incoming, 100);
    assert.equal(retainCachedMessage(message('deleted', '2020-01-01T00:00:00Z'), snapshot), false);
    for (const flag of ['isPending', 'isOptimistic', 'isFailed']) {
      assert.equal(retainCachedMessage({ ...message('local'), [flag]: true }, snapshot), true);
    }
    assert.equal(snapshot.hasMore, false);
  }
});

test('a full page verifies only its covered (time, ID) range', () => {
  const snapshot = createHistorySnapshot([message('c'), message('d')], 2);
  assert.equal(retainCachedMessage(message('b'), snapshot), true);
  assert.equal(retainCachedMessage(message('c'), snapshot), true);
  assert.equal(retainCachedMessage(message('missing'), snapshot), false);
  assert.equal(retainCachedMessage(message('a', '2026-10-06T12:00:00.123457Z'), snapshot), false);
  assert.equal(snapshot.hasMore, true);
});

test('archive replacement is bounded by the raw cursor and protects edits, new confirmations and local outbox', () => {
  const row = (id, flags = {}) => ({ id, timestamp: '2026-10-06T12:00:00.123456Z', ...flags });
  const rows = ['a','b','c','d','e','f','g','h','i','j','k','l'].map(id => row(id));
  rows[5].isFailed = true;
  rows[6].isPending = true;
  rows[7].isOptimistic = true;
  const baseline = new Map(rows.map(m => [m.id, m]));
  const current = [...rows, row('dd')];
  current[4] = { ...current[4], reactions: ['new'] };
  const page = [rows[1], rows[3]];
  assert.deepEqual([...staleArchiveIds(current, baseline, page, row('k'), 2)], ['c','i','j']);
  const prunedIds = staleArchiveIds(current, baseline, page, row('k'), 30);
  assert.deepEqual([...prunedIds], ['a','c','i','j']);
  assert.equal(retainCachedMessage(rows[0], { prunedIds }), false);
  assert.equal(retainCachedMessage(row('a', { isPending: true }), { prunedIds }), true);
  assert.equal(retainCachedMessage(row('bb'), { prunedIds }), true);
});

test('server confirmations relocate in either direction and preserve input and unmodified rows', () => {
  const a = message('a'), b = message('b'), c = message('c');
  const before = Object.freeze([a, b, c]);
  const later = { ...a, createdAt: '2026-10-06T12:00:00.123457+00:00' };
  const earlier = { ...c, createdAt: '2026-10-06T12:00:00.123455+00:00' };
  assert.deepEqual(replaceMessageInOrder(before, 0, later), [b, c, later]);
  assert.deepEqual(replaceMessageInOrder(before, 2, earlier), [earlier, a, b]);
  const unchanged = { ...b, read: true };
  const after = replaceMessageInOrder(before, 1, unchanged);
  assert.deepEqual(after, [a, unchanged, c]); assert.equal(after[0], a); assert.equal(before[1], b);
});
