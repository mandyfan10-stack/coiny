import test from 'node:test';
import assert from 'node:assert/strict';
import { canMarkVisibleChat, createRecentReaders, isUnreadIncoming, sameViewerUnreadState, mergeRealtimeReadState } from '../src/utils/chatReadState.js';
import { getFirstUnreadIndex } from '../src/components/chat/chatAreaModel.ts';

test('a different reader in a group does not clear the viewer unread count or move the divider', () => {
  const messages = [
    { id: 'read', senderId: 'peer', read: true, reads: ['viewer'] },
    { id: 'unread', senderId: 'peer', read: true, reads: ['other'] },
    { id: 'mine', senderId: 'viewer', read: false, reads: [] }
  ];
  assert.equal(isUnreadIncoming(messages[0], 'viewer'), false);
  assert.equal(isUnreadIncoming(messages[1], 'viewer'), true);
  assert.equal(isUnreadIncoming(messages[2], 'viewer'), false);
  assert.equal(getFirstUnreadIndex(messages, 1, 'viewer'), 1);
});

test('read receipts require both a visible document and focus', () => {
  assert.equal(canMarkVisibleChat({ visibilityState: 'hidden', hasFocus: () => true }), false);
  assert.equal(canMarkVisibleChat({ visibilityState: 'visible', hasFocus: () => false }), false);
  assert.equal(canMarkVisibleChat({ visibilityState: 'visible', hasFocus: () => true }), true);
});

test('early group readers are distinct, bounded by individual receipts and isolated per subscription', () => {
  const readers = createRecentReaders(3);
  for (const [id, reader] of [['a', '1'], ['a', '2'], ['a', '1'], ['b', '3']]) readers.add(id, reader);
  assert.deepEqual([...readers.get('a')], ['1', '2']);
  readers.add('c', '4');
  assert.deepEqual([...readers.get('a')], ['2']);
  readers.add('a', '1');
  assert.deepEqual([...readers.get('a')], ['1']);
  assert.deepEqual([...readers.get('b')], ['3']);
  assert.deepEqual([...createRecentReaders().get('a')], []);
});

test('a duplicate INSERT preserves a cached viewer receipt even without a viewer flag', () => {
  const cached = { senderId: 'peer', reads: ['self', 'first'], read: true };
  const merged = mergeRealtimeReadState(cached, false, 'self', false, ['first', 'second']);
  assert.deepEqual(merged, { read: true, reads: ['self', 'first', 'second'], readForViewer: true });
  assert.equal(isUnreadIncoming({ ...cached, ...merged }, 'self'), false);
  assert.deepEqual(mergeRealtimeReadState(undefined, false, 'self', false, ['first']),
    { read: true, reads: ['first'], readForViewer: false });
});

test('unread snapshots compare viewer-specific membership, not reactions, order or names', () => {
  const view = (messages, total = 2) => ({ id: 'group', unread_count: total, messages });
  const a = { id: 'a', senderId: 'peer', reads: ['someone-else'] };
  const b = { id: 'b', senderId: 'peer', readForViewer: false };
  const mine = { id: 'mine', senderId: 'self' };
  const base = view([a, b, mine]);
  assert.ok(sameViewerUnreadState(base, { ...base, name: 'renamed' }, 'self'));
  assert.ok(sameViewerUnreadState(base, view([b, { ...a, reactions: [] }]), 'self'));
  assert.equal(sameViewerUnreadState(base, view([{ ...a, reads: ['self'] }, b, { ...b, id: 'c' }]), 'self'), false);
  assert.equal(sameViewerUnreadState(base, view(base.messages, 1), 'self'), false);
  assert.equal(sameViewerUnreadState(undefined, base, 'self'), false);
});
