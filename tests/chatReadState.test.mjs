import test from 'node:test';
import assert from 'node:assert/strict';
import { canMarkVisibleChat, isUnreadIncoming } from '../src/utils/chatReadState.js';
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
