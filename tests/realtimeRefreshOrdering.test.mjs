import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Real hook callback bodies, fake React setters and explicit clock/transport barriers.
const hookBody = readFileSync(new URL('../src/context/chat/useChatRealtime.js', import.meta.url), 'utf8')
  .split('export function useChatRealtime')[1];

function fixture() {
  const callbacks = new Map(), timers = new Map(), pending = [];
  let tick = 0, cleanup, typing = {};
  let chats = [{ id: 'one', messages: [], members: [{ id: 'peer', name: 'Peer' }], unread_count: 3 }];
  const schedule = (fn, delay) => { const id = ++tick; timers.set(id, { fn, delay }); return id; };
  const cancel = id => timers.delete(id);
  const channel = name => {
    const handle = {
      on(event, opt, fn) { callbacks.set([name, event, opt.table, opt.event].join('/'), fn); return handle; },
      subscribe() { return handle; }, unsubscribe() {},
    };
    return handle;
  };
  const context = { setTimeout: schedule, clearTimeout: cancel, navigator: { onLine: true },
    window: { setTimeout: schedule, clearTimeout: cancel, addEventListener() {}, removeEventListener() {} },
    document: { addEventListener() {}, removeEventListener() {} }, console,
    createRecentReaders: () => ({ get: () => [], add() {} }), supabase: { channel },
    dataService: { isLive: () => true, fetchUnreadChatCounts: () => new Promise(resolve => pending.push(resolve)) },
    useEffect(fn) { const result = fn(); if (result) cleanup = result; }, useRef: current => ({ current }) };
  const hook = vm.runInNewContext('(function ' + hookBody + ')', context);
  const props = { currentUser: { id: 'self' }, setChats: fn => { chats = fn(chats); }, fetchChats() {}, fetchStories() {},
    setTypingStatuses: fn => { typing = fn(typing); }, typingChannelRef: { current: null },
    typingTimeoutsRef: { current: {} }, activeChatIdRef: { current: null } };
  return {
    mount(ids) { hook({ ...props, chats, realtimeChatIds: ids }); },
    unmount() { cleanup(); },
    receipt(id) { callbacks.get('db-messages/postgres_changes/message_reads/INSERT')({ new: { profile_id: 'self', message_id: id } }); },
    type() { callbacks.get('typing:chat:one/broadcast//typing')({ payload: { chatId: 'one', userId: 'peer', isTyping: true } }); },
    run(ms) { for (const [id, t] of [...timers]) if (t.delay === ms) { timers.delete(id); t.fn(); } },
    resolve(i, count) { pending[i](new Map([['one', count]])); return new Promise(resolve => setImmediate(resolve)); },
    count: () => chats[0].unread_count, label: () => typing.one?.peer,
    localCount(count) { chats = chats.map(c => ({ ...c, unread_count: count })); }
  };
}

test('newest count request wins and a late count never overwrites a local change', async () => {
  const f = fixture(); f.mount('one');
  f.receipt('m1'); f.run(300); f.receipt('m2'); f.run(300);
  await f.resolve(1, 0); await f.resolve(0, 1); assert.equal(f.count(), 0);
  f.receipt('m3'); f.run(300); f.localCount(2); await f.resolve(2, 0); assert.equal(f.count(), 2);
});

test('subscription rebuild removes old typing labels without affecting the next lease', () => {
  const f = fixture(); f.mount('one'); f.type(); assert.equal(f.label(), 'Peer');
  f.unmount(); f.mount('one,two'); assert.equal(f.label(), undefined);
  f.type(); assert.equal(f.label(), 'Peer'); f.run(6000); assert.equal(f.label(), undefined);
});
