import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useCallSignaling } from '../../src/context/calls/useCallSignaling';
import { supabase } from '../../src/supabaseClient';
import { dataService } from '../../src/services/dataLayer';

const control = { channels: [], sent: [], drop: 0, dropEvents: {}, failEncryption: 0, encryptionWait: null };
window.__callSignalingTest = control;
const query = new URLSearchParams(location.search);
const group = query.has('group');
const users = [{ id: 'A', name: 'Alice' }, { id: 'B', name: 'Bob' }, ...(group ? [{ id: 'C', name: 'Carol' }] : [])];
const chats = [{ id: 'chat', cryptoVersion: 2, type: group ? 'group' : 'personal', members: users }];
dataService.isLive = () => true;
supabase.channel = (topic, options) => {
  const owner = users[control.channels.length % users.length].id;
  const channel = {
    topic: `realtime:${topic}`, owner, options, listeners: [], connected: false,
    on(_type, filter, callback) { this.listeners.push({ event: filter.event, callback }); return this; },
    subscribe(callback) {
      this.subscription = callback;
      if (owner !== query.get('hold')) this.connect(true);
      return this;
    },
    connect(connected) {
      this.connected = connected;
      this.subscription(connected ? 'SUBSCRIBED' : 'CHANNEL_ERROR');
    },
    unsubscribe() { this.connected = false; },
    async send(message) {
      control.sent.push({ owner, event: message.event, counter: message.payload.envelope?.decoded.counter });
      if (control.drop > 0 && message.event === 'incoming-call') { control.drop--; return 'ok'; }
      if (control.dropEvents[message.event] > 0) { control.dropEvents[message.event]--; return 'ok'; }
      if (!this.connected) return 'timed out';
      for (const peer of control.channels.filter((item) => item !== this && item.connected)) {
        for (const listener of peer.listeners.filter((item) => item.event === message.event)) {
          await listener.callback({ payload: message.payload });
        }
      }
      return 'ok';
    }
  };
  control.channels.push(channel);
  return channel;
};

function Peer({ id }) {
  const [state, setState] = useState({ status: 'idle' });
  const [user, setUser] = useState({ id });
  const { sendSignalingMessage } = useCallSignaling({
    currentUser: user, chats, signalingChannelKey: 'chat:2', callState: state, setCallState: setState,
    onRemoteEnd: () => setState((previous) => ({ ...previous, status: 'ended' })),
    encryptEvent: async (chatId, eventType, decoded) => {
      if (control.failEncryption > 0) { control.failEncryption--; throw new Error('MLS conversation state is unavailable.'); }
      if (control.encryptionWait && decoded.event === 'incoming-call') await control.encryptionWait;
      if (control.acceptedWait && decoded.event === 'call-accepted') await control.acceptedWait;
      return { chatId, eventType, senderDeviceId: `device-${id}`, decoded };
    },
    decryptEvent: async (envelope) => {
      if (control.decryptionWait) await control.decryptionWait;
      return envelope.decoded;
    }
  });
  control[id] = { state, setState, setUser, send: sendSignalingMessage };
  return <output data-testid={id}>{state.status}</output>;
}

control.start = (callId = 'call-1') => {
  const payload = { callerId: 'A', chatId: 'chat', callId, expiresAt: Date.now() + 60_000 };
  control.A.setState({ status: group ? 'connected' : 'calling', chatId: 'chat', callId, otherUserId: group ? null : 'B', isOutgoing: true });
  control.A.send('chat', 'incoming-call', payload);
};
control.end = () => {
  const callId = control.A.state.callId;
  control.A.send('chat', 'call-rejected', { senderId: 'A', callerId: 'A', callId });
  control.A.setState((previous) => ({ ...previous, status: 'ended' }));
};
control.accept = (id = 'B') => {
  control[id].send('chat', 'call-accepted', { responderId: id, callId: control[id].state.callId });
  control[id].setState((previous) => ({ ...previous, status: 'connected' }));
};
control.reject = (id = 'B') => {
  control[id].send('chat', 'call-rejected', { senderId: id, callId: control[id].state.callId });
  control[id].setState(previous => ({ ...previous, status: 'ended' }));
};
control.inject = async (event, payload, recipient = 'B') => {
  const peer = control.channels.find((item) => item.owner === recipient);
  const counter = (control.injectionCounter = (control.injectionCounter || 1000) + 1);
  for (const listener of peer.listeners.filter((item) => item.event === event)) {
    await listener.callback({ payload: { e2ee: 2, envelope: {
      chatId: 'chat', eventType: 'call-signal', senderDeviceId: recipient === 'A' ? 'device-B' : 'device-A',
      decoded: { event, payload, counter, dtlsFingerprint: null }
    } } });
  }
};
createRoot(document.getElementById('root')).render(<>{users.map(user => <Peer key={user.id} id={user.id}/>)}</>);
