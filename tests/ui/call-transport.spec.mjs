import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

// This fixture owns its synthetic signaling bus. Keep development hot updates
// from replacing a mounted provider while a transport scenario is in progress.
test.use({ permissions: ['microphone', 'camera'] });
test.beforeEach(async ({ page, browserName }) => {
  await page.routeWebSocket(/.*/, () => {});
  if (browserName === 'webkit') await page.addInitScript(() => { window.__callTransportNativeMockCapture = true; });
});

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const diagnostics = await page.evaluate(() => {
    const control = window.__callTransportTest;
    return control ? {
      events: control.events, remainingDrops: control.drops, operations: control.operations,
      captures: control.captures.map(item => ({ kind: item.kind, tracks: item.stream.getTracks().map(track => ({ id: track.id, state: track.readyState })) })),
      attempts: control.captureAttempts,
      peers: control.pcs.map(pc => ({ state: pc.signalingState, errors: pc.fixtureErrors })),
      sides: Object.fromEntries(Object.entries(control.apis).map(([id, api]) => [id, {
        status: api.callState.status, remoteScreen: api.callState.isRemoteScreenSharing, screen: api.isScreenSharing, error: api.mediaError,
        localTracks: api.localVideoStream?.getTracks().map(track => ({ id: track.id, state: track.readyState })),
        remoteTracks: api.remoteVideoStream?.getTracks().map(track => ({ id: track.id, state: track.readyState }))
      }]))
    } : null;
  }).catch(error => ({ diagnosticFailure: error.message }));
  console.log('[call-transport-safe]', JSON.stringify(diagnostics));
  await writeFile(testInfo.outputPath('call-safe.json'), JSON.stringify(diagnostics, null, 2));
  await testInfo.attach('call-transport-safe-diagnostics', { body: JSON.stringify(diagnostics, null, 2), contentType: 'application/json' });
});

async function open(page, query = '') {
  await page.goto(`/tests/ui/call-transport-fixture.html${query}`);
  await expect(page.getByTestId('status-A')).toHaveText('idle');
  await expect(page.getByTestId('status-B')).toHaveText('idle');
}
async function start(page) {
  await page.getByRole('button', { name: 'Start A', exact: true }).click();
  await expect(page.getByTestId('status-B')).toHaveText('incoming');
  await page.getByRole('button', { name: 'Accept B', exact: true }).click();
}
async function snapshot(page) {
  return page.evaluate(() => window.__callTransportTest.snapshot());
}
async function connected(page, count = 2) {
  await expect.poll(async () => {
    const state = await snapshot(page);
    return state.peers.filter(peer => peer.connection === 'connected' && peer.incoming > 0 && peer.outgoing > 0).length;
  }, { timeout: 15_000 }).toBe(count);
  await expect(page.getByTestId('transport-A')).toHaveText('connected');
  await expect(page.getByTestId('transport-B')).toHaveText('connected');
}
async function advancing(page, before) {
  await expect.poll(async () => {
    const state = await snapshot(page);
    return state.peers.length === before.peers.length && state.peers.every((peer, index) =>
      peer.connection === 'connected' && peer.incoming > before.peers[index].incoming && peer.outgoing > before.peers[index].outgoing
      && (before.peers[index].incomingEnergy === null || peer.incomingEnergy > before.peers[index].incomingEnergy));
  }, { timeout: 8_000 }).toBe(true);
}

test('connected overlay catches up after a throttled minute without counting timer callbacks', async ({ page, browserName }) => {
  await page.clock.install();
  await open(page, '?overlay=A');
  await page.getByRole('button', { name: 'Start A', exact: true }).click();
  await expect(page.getByTestId('status-B')).toHaveText('incoming');
  // The actual overlay intentionally covers the fixture controls on narrow screens.
  await page.getByRole('button', { name: 'Accept B', exact: true }).evaluate(button => button.click());
  const timer = page.locator('.call-header-timer-pill');
  // Allow the same ICE/DTLS startup window as the other real-media scenarios.
  await expect(timer).toHaveText(/^\d+:\d{2}$/, { timeout: 15_000 });
  if (browserName === 'chromium') await advancing(page, await snapshot(page));
  const seconds = async () => {
    const [minutes, seconds] = (await timer.textContent()).split(':').map(Number);
    return 60 * minutes + seconds;
  };
  const initial = await seconds();
  // Suspended tabs miss timer ticks; on resume timers fire at most once.
  await page.clock.fastForward(65_000);
  await expect.poll(seconds).toBeGreaterThanOrEqual(initial + 64);
  if (browserName === 'chromium') await advancing(page, await snapshot(page));
});

for (const [side, actionTitle] of [['A', 'Завершить звонок'], ['B', 'Ответить на звонок']]) {
  test(`leaving a ringing session stops the ${side === 'A' ? 'outgoing' : 'incoming'} overlay tone`, async ({ page }) => {
    await page.addInitScript(() => {
      const Native = window.AudioContext || window.webkitAudioContext;
      window.__ringContexts = [];
      window.AudioContext = class extends Native {
        constructor(...args) { super(...args); window.__ringContexts.push(this); }
      };
    });
    await open(page, `?overlay=${side}`);
    await page.getByRole('button', { name: 'Start A', exact: true }).click();
    await expect(page.getByTitle(actionTitle, { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__ringContexts.length)).toBe(1);
    // Session replacement is controlled by auth, not an overlay action.
    await page.getByRole('button', { name: `Leave session ${side}` }).evaluate(button => button.click());
    await expect(page.getByTitle(actionTitle, { exact: true })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__ringContexts[0].state)).toBe('closed');
  });
}

for (const action of ['caller hangs up', 'keyboard decline', 'another field is active']) {
  test(`incoming call dismissal restores the interrupted field unless focus moved: ${action}`, async ({ page }) => {
    await open(page, '?overlay=B');
    await page.evaluate(() => {
      for (const id of ['interrupted-draft', 'next-field']) {
        const input = document.createElement('textarea');
        input.id = id;
        document.body.append(input);
      }
    });
    const draft = page.locator('#interrupted-draft');
    await draft.fill('draft');
    // Remote invitation: starting it must not itself move the recipient's focus.
    await page.getByRole('button', { name: 'Start A', exact: true }).evaluate(button => button.click());
    const accept = page.getByTitle('Ответить на звонок', { exact: true });
    await expect(accept).toBeFocused();
    if (action === 'keyboard decline') {
      await page.keyboard.press('Escape');
    } else {
      if (action === 'another field is active') await page.locator('#next-field').focus();
      await page.getByRole('button', { name: 'End A', exact: true }).evaluate(button => button.click());
    }
    await expect(page.getByTestId('status-B')).toHaveText(/ended|idle/);
    const target = action === 'another field is active' ? page.locator('#next-field') : draft;
    await expect(target).toBeFocused();
    await page.keyboard.type('!');
    await expect(target).toHaveValue(action === 'another field is active' ? '!' : 'draft!');
  });
}

test('accepting on one device stops ringing on the other and starts media negotiation', async ({ page }) => {
  await open(page, '?second=1');
  await page.getByRole('button', { name: 'Start A', exact: true }).click();
  await expect(page.getByTestId('status-B')).toHaveText('incoming');
  await expect(page.getByTestId('status-B2')).toHaveText('incoming');
  await page.getByRole('button', { name: 'Accept B', exact: true }).click();
  await expect(page.getByTestId('status-B2')).toHaveText(/ended|idle/);
  await expect(page.getByTestId('status-A')).toHaveText('connected');
  await expect(page.getByTestId('status-B')).toHaveText('connected');
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.events
    .some(event => event.type === 'offer'))).toBe(true);
  expect((await snapshot(page)).captures.flat()).toEqual(['live', 'live']);
});

for (const group of [false, true]) {
  test(`declining a ${group ? 'group' : 'personal'} invitation stops ringing on both devices of the same account`, async ({ page }) => {
    await open(page, `?second=1${group ? '&group=1' : ''}`);
    await page.getByRole('button', { name: 'Start A', exact: true }).click();
    await expect(page.getByTestId('status-B')).toHaveText('incoming');
    await expect(page.getByTestId('status-B2')).toHaveText('incoming');
    await page.getByRole('button', { name: 'Reject B', exact: true }).click();
    await expect(page.getByTestId('status-B')).toHaveText(/ended|idle/);
    await expect(page.getByTestId('status-B2')).toHaveText(/ended|idle/);
    if (group) {
      // The decision is for B's account, not for the remaining invitees.
      await expect(page.getByTestId('status-C')).toHaveText('incoming');
      await expect(page.getByTestId('status-A')).toHaveText('connected');
    } else await expect(page.getByTestId('status-A')).toHaveText(/ended|idle/);
  });
}

test('a late same-account decline does not end a call already accepted on another device', async ({ page, browserName }) => {
  await open(page, '?second=1&encrypted=1');
  await page.getByRole('button', { name: 'Start A', exact: true }).click();
  await expect(page.getByTestId('status-B')).toHaveText('incoming');
  await expect(page.getByTestId('status-B2')).toHaveText('incoming');
  const acceptedId = await page.evaluate(() => window.__callTransportTest.apis.B2.callState.callId);
  // Delay only the actual decline at the fixture's delivery boundary; no
  // fabricated call IDs or stale test callbacks are sent to the provider.
  await page.evaluate(() => {
    const control = window.__callTransportTest;
    control.heldDeclines = [];
    for (const channel of control.channels) {
      for (const listener of channel.listeners.filter(item => item.event === 'call-rejected')) {
        const deliver = listener.callback;
        listener.callback = message => control.heldDeclines.push(() => deliver(message));
      }
    }
  });
  await page.getByRole('button', { name: 'Reject B', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.heldDeclines.length)).toBe(2);
  await page.getByRole('button', { name: 'Accept B2', exact: true }).click();
  await expect(page.getByTestId('status-B2')).toHaveText('connected');
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.events.some(event => event.type === 'answer'))).toBe(true);
  await page.evaluate(() => Promise.all(window.__callTransportTest.heldDeclines.splice(0).map(deliver => deliver())));
  // Headless WPE can exchange SDP without exposing a host ICE candidate.
  // Check accepted call identity and live mics on both engines; separately
  // require advancing bidirectional loopback RTP where the fixture supports it.
  if (browserName === 'chromium') await advancing(page, await snapshot(page));
  expect((await snapshot(page)).captures.flat()).toEqual(['live', 'live']);
  await expect(page.getByTestId('status-A')).toHaveText('connected');
  await expect(page.getByTestId('status-B2')).toHaveText('connected');
  expect(await page.evaluate(() => ['A', 'B2'].map(id => window.__callTransportTest.apis[id].callState.callId)))
    .toEqual([acceptedId, acceptedId]);
});

test('declining microphone access ends the call for both sides with an explanation', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.__callTransportTest.rejectNextAudio = true; });
  await start(page);
  await expect(page.getByTestId('status-A')).toHaveText('ended');
  await expect(page.getByTestId('status-B')).toHaveText('ended');
  const state = await snapshot(page);
  expect(state.ui.A.mediaError).toContain('Собеседник');
  expect(state.ui.B.mediaError).toContain('микрофон');
  expect(state.captures.flat()).not.toContain('live');
});

test('a browser without microphone capture exits cleanly', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await open(page);
  await page.evaluate(() => { delete navigator.mediaDevices.getUserMedia; });
  await start(page);
  await expect(page.getByTestId('status-A')).toHaveText('ended');
  await expect(page.getByTestId('status-B')).toHaveText('ended');
  expect(pageErrors).toEqual([]);
});

test('a failed media-channel subscription can be retried from the call', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.__callTransportTest.failNextMediaSubscription = true; });
  await start(page);
  await expect.poll(async () => {
    const state = await snapshot(page);
    return Object.entries(state.ui).find(([, info]) => info.transport === 'failed')?.[0];
  }).toMatch(/^[AB]$/);
  const state = await snapshot(page);
  const [failedSide] = Object.entries(state.ui).find(([, info]) => info.transport === 'failed');
  await page.getByRole('button', { name: `Retry ${failedSide}`, exact: true }).click();
  await expect(page.getByTestId(`transport-${failedSide}`)).not.toHaveText('failed');
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.events
    .some(event => event.type === 'answer'))).toBe(true);
  const captures = (await snapshot(page)).captures.flat();
  expect(captures.filter(state => state === 'ended')).toHaveLength(1);
  expect(captures.filter(state => state === 'live')).toHaveLength(2);
});

test('actual provider retains bidirectional audio, peer connections and microphone after profile updates', async ({ page }) => {
  await open(page);
  await start(page);
  await connected(page);
  const before = await snapshot(page);
  await page.getByRole('button', { name: 'Profile A', exact: true }).click();
  await page.getByRole('button', { name: 'Profile B', exact: true }).click();
  await advancing(page, before);
  const after = await snapshot(page);
  expect(after.captures).toEqual([['live'], ['live']]);
  expect(after.peers.map(peer => peer.offers)).toEqual(before.peers.map(peer => peer.offers));
  await expect.poll(() => page.evaluate(() => Object.values(window.__callTransportTest.apis)
    .every(api => api.callQuality.peers.some(peer => peer.selectedPair && peer.inbound.active && peer.outbound.active))),
  { timeout: 8_000 }).toBe(true);
});

test('lost initial answer recovers after signaling rejoins without reopening microphone', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.__callTransportTest.drops.answer = 1; });
  await start(page);
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.drops.answer)).toBe(0);
  await page.evaluate(() => window.__callTransportTest.rejoin());
  await connected(page);
  const state = await snapshot(page);
  expect(state.peers).toHaveLength(2);
  expect(state.captures).toHaveLength(2);
  await advancing(page, state);
});

test('an SDP audio track does not report a connected call before real ICE/DTLS connects', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.__callTransportTest.drops.answer = 100; });
  await start(page);
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.events.some(event => event.type === 'answer'))).toBe(true);
  await expect(page.getByTestId('transport-A')).toHaveText('connecting');
  await expect(page.getByTestId('transport-B')).toHaveText('connecting');
  const blocked = await snapshot(page);
  expect(blocked.peers.every(peer => peer.connection !== 'connected')).toBe(true);
  await page.evaluate(() => { window.__callTransportTest.drops.answer = 0; window.__callTransportTest.rejoin(); });
  await connected(page);
});

test('simultaneous explicit ICE restart resolves glare and keeps both audio directions', async ({ page }) => {
  await open(page);
  await start(page);
  await connected(page);
  await page.evaluate(() => Promise.all(Object.values(window.__callTransportTest.apis).map(api => api.retryCallConnection())));
  await expect.poll(async () => (await snapshot(page)).peers.reduce((sum, peer) => sum + peer.restarts, 0)).toBe(1);
  await connected(page);
  await expect.poll(async () => (await snapshot(page)).peers.every(peer => peer.signaling === 'stable')).toBe(true);
  await advancing(page, await snapshot(page));
});

test('a healed call does not restart healthy media after losing the first restart request', async ({ page }) => {
  test.setTimeout(45_000); // Includes two real media startups on slower mobile emulators.
  await open(page);
  await start(page);
  await connected(page);
  const before = await snapshot(page);
  const requests = await page.evaluate(async () => {
    const control = window.__callTransportTest;
    const index = control.pcs.findIndex(pc => pc.fixtureOwner === 'A'); // A is the polite peer.
    if (index < 0) throw new Error('Missing established caller transport');
    const count = () => control.events.filter(event => event.type === 'restart-request').length;
    const initial = count();
    control.drops['restart-request'] = 1;
    control.fail(index);
    // Restore the reported transport as soon as the first request is lost.
    // The local host-only ICE path is real and remains available throughout.
    const limit = performance.now() + 3_000;
    while (control.drops['restart-request'] && performance.now() < limit) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const pc = control.pcs[index];
    pc.fixtureFailure = false;
    pc.dispatchEvent(new Event('connectionstatechange'));
    return initial;
  });
  await connected(page);
  // Observe beyond the request's one-second retry, independent of how fast RTP advances.
  await page.waitForTimeout(1_200);
  expect(await page.evaluate(() => window.__callTransportTest.events.filter(event => event.type === 'restart-request').length)).toBe(requests + 1);
  const after = await snapshot(page);
  expect(after.peers.map(peer => peer.restarts)).toEqual(before.peers.map(peer => peer.restarts));
  await advancing(page, after);
});

test('lost and reordered trickle candidates recover through bounded SDP retransmission', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const control = window.__callTransportTest;
    control.drops.candidate = 2;
    control.delays.offer = 150;
    control.delays.answer = 150;
  });
  await start(page);
  await connected(page);
  expect(await page.evaluate(() => window.__callTransportTest.drops.candidate)).toBe(0);
  await advancing(page, await snapshot(page));
});

test('a third member rejecting an invitation does not end the working group audio', async ({ page }) => {
  await open(page, '?group=1');
  await start(page);
  await expect(page.getByTestId('status-C')).toHaveText('incoming');
  await connected(page);
  const before = await snapshot(page);
  await page.getByRole('button', { name: 'Reject C', exact: true }).click();
  await expect(page.getByTestId('status-C')).toHaveText('ended');
  await expect(page.getByTestId('status-A')).toHaveText('connected');
  await expect(page.getByTestId('status-B')).toHaveText('connected');
  await advancing(page, before);
});

test('group recovery restarts only the failing peer and retains healthy media', async ({ page }) => {
  await open(page, '?group=1');
  await start(page);
  await page.getByRole('button', { name: 'Accept C', exact: true }).click();
  await connected(page, 6);
  // Under CPU load a peer can take a spontaneous ICE restart while the group
  // is still settling; take the baseline only once the restart count is stable
  // so the injected failure is not swallowed by that earlier recovery.
  const totalRestarts = async () => (await snapshot(page)).peers.reduce((sum, peer) => sum + peer.restarts, 0);
  let settled = -1;
  await expect.poll(async () => { const previous = settled; settled = await totalRestarts(); return settled === previous; }, { intervals: [1_000], timeout: 15_000 }).toBe(true);
  await connected(page, 6);
  const before = await snapshot(page);
  const previousRestarts = before.peers.reduce((sum, peer) => sum + peer.restarts, 0);
  const affected = await page.evaluate(() => [0, window.__callTransportTest.counterpart(0)]);
  expect(affected[1]).toBeGreaterThanOrEqual(0);
  // Inject a browser failure notification into one actual connection. The
  // recovery itself performs a real ICE restart; the other four remain real.
  await page.evaluate(() => window.__callTransportTest.fail(0));
  // A polite peer delegates via restart-request, retried after 1 s, 2 s and 4 s.
  await expect.poll(totalRestarts, { timeout: 15_000 }).toBe(previousRestarts + 1);
  await connected(page, 6);
  const after = await snapshot(page);
  expect(after.peers.filter((peer, index) => peer.restarts > before.peers[index].restarts)).toHaveLength(1);
  after.peers.forEach((peer, index) => { if (!affected.includes(index)) expect(peer.restarts).toBe(before.peers[index].restarts); });
  await advancing(page, after);
});

test('ending during delayed microphone grant stops the late track and never creates a peer', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.__callTransportTest.holdCapture = true; });
  await start(page);
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.captures.length)).toBe(2);
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.captures.every(capture => typeof capture.release === 'function'))).toBe(true);
  await page.getByRole('button', { name: 'End A', exact: true }).click();
  await expect(page.getByTestId('status-A')).toHaveText('ended');
  await expect(page.getByTestId('status-B')).toHaveText('ended');
  await page.evaluate(() => window.__callTransportTest.captures.forEach(capture => capture.release()));
  await expect.poll(async () => (await snapshot(page)).captures.flat().every(state => state === 'ended')).toBe(true);
  expect((await snapshot(page)).peers).toHaveLength(0);
});


test('real audio worklet toggles preserve audio and mute and stop the hidden microphone on hangup', async ({ page }) => {
  await open(page);
  await start(page);
  await connected(page);
  await page.getByRole('button', { name: 'Mute A', exact: true }).click();
  await page.getByRole('button', { name: 'Voice A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.A.voiceEnhancementEnabled)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.A.callState.muted)).toBe(true);
  expect(await page.evaluate(() => window.__callTransportTest.captures.every(capture => capture.stream.getAudioTracks()
    .every(track => track.readyState === 'live')))).toBe(true);
  await page.getByRole('button', { name: 'Mute A', exact: true }).click();
  await advancing(page, await snapshot(page));
  await page.getByRole('button', { name: 'Voice A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.A.voiceEnhancementEnabled)).toBe(false);
  await advancing(page, await snapshot(page));
  await page.getByRole('button', { name: 'Voice A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.A.voiceEnhancementEnabled)).toBe(true);
  await page.getByRole('button', { name: 'End A', exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).captures.flat().every(state => state === 'ended')).toBe(true);
});


test('lost call acceptance is retransmitted and both users establish real audio', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.__callTransportTest.drops['call-accepted'] = 1; });
  await start(page);
  await connected(page);
  const state = await snapshot(page);
  expect(state.peers).toHaveLength(2);
  await expect(page.getByTestId('status-A')).toHaveText('connected');
  await expect(page.getByTestId('status-B')).toHaveText('connected');
  await advancing(page, state);
});


test('encrypted hangup finishes after media teardown while encryption was still awaiting', async ({ page }) => {
  await open(page, '?encrypted=1');
  await start(page);
  await connected(page);
  await page.evaluate(() => {
    window.__callTransportTest.holdHangup = true;
    window.__callTransportTest.drops['call-rejected'] = 100; // Isolate the encrypted media-channel terminal fallback.
  });
  await page.getByRole('button', { name: 'End A', exact: true }).click();
  await expect(page.getByTestId('status-A')).toHaveText('ended');
  await expect(page.getByTestId('status-B')).toHaveText('connected');
  await expect.poll(() => page.evaluate(() => typeof window.__callTransportTest.releaseEncryption)).toBe('function');
  await page.evaluate(() => window.__callTransportTest.releaseEncryption());
  await expect(page.getByTestId('status-B')).toHaveText('ended');
});

for (const change of ['remove', 'membership']) {
  test(`active call is closed when its chat ${change === 'remove' ? 'is removed' : 'loses account membership'}`, async ({ page }) => {
    await open(page, change === 'membership' ? '?group=1' : '');
    await start(page);
    await connected(page);
    await page.evaluate(change => window.__callTransportTest.chatUpdates.A(change), change);
    await expect(page.getByTestId('status-A')).toHaveText('ended');
    await expect.poll(async () => (await snapshot(page)).peers.filter(peer => peer.connection === 'closed').length).toBeGreaterThanOrEqual(1);
    await expect.poll(async () => (await snapshot(page)).captures.flat().filter(state => state === 'ended').length).toBeGreaterThanOrEqual(1);
  });
}

for (const kind of ['Camera', 'Screen']) {
  test(`late ${kind.toLowerCase()} permission after hangup cannot restore media or leak a track`, async ({ page }) => {
    await open(page);
    await start(page);
    await connected(page);
    await page.evaluate(() => { window.__callTransportTest.holdVideo = true; });
    await page.getByRole('button', { name: `${kind} A`, exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__callTransportTest.captures.filter(capture => capture.kind).length)).toBe(1);
    await page.getByRole('button', { name: 'End A', exact: true }).click();
    await expect(page.getByTestId('status-A')).toHaveText('ended');
    await page.evaluate(() => window.__callTransportTest.captures.filter(capture => capture.kind).forEach(capture => capture.release()));
    await expect.poll(async () => (await snapshot(page)).captures.flat().every(state => state === 'ended')).toBe(true);
    expect(await page.evaluate(() => window.__callTransportTest.apis.A.localVideoStream)).toBe(null);
    expect(await page.evaluate(() => window.__callTransportTest.apis.A.isScreenSharing)).toBe(false);
  });
}

test('quality details fit narrow and low screens and expose keyboard focus', async ({ page }) => {
  for (const width of [320, 390, 640]) {
    await page.setViewportSize({ width, height: 360 });
    await open(page);
    const quality = page.getByTestId('quality-A');
    await quality.locator('summary').focus();
    await expect(quality.locator('summary')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(quality.locator('dl')).toBeVisible();
    expect(await quality.evaluate(element => {
      const rect = element.querySelector('.call-quality').getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
    })).toBe(true);
    await expect(quality).toContainText('RTT — время туда и обратно.');
    await expect(quality).toContainText('Определяется');
  }
});

test('callee hanging up while every acceptance is lost also cancels the still-ringing caller', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.__callTransportTest.drops['call-accepted'] = 100; });
  await start(page);
  await expect(page.getByTestId('status-A')).toHaveText('calling');
  await expect(page.getByTestId('status-B')).toHaveText('connected');
  await page.getByRole('button', { name: 'End B', exact: true }).click();
  await expect(page.getByTestId('status-A')).toHaveText('ended');
  await expect(page.getByTestId('status-B')).toHaveText('ended');
});

test('caller ring timeout ends the accepted side when its acceptance never arrives', async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.evaluate(() => { window.__callTransportTest.drops['call-accepted'] = 100; });
  await start(page);
  await expect(page.getByTestId('status-A')).toHaveText('calling');
  await expect(page.getByTestId('status-B')).toHaveText('connected');
  await expect.poll(async () => (await snapshot(page)).captures.flat()).toContain('live');
  await page.clock.fastForward(61_000);
  await expect(page.getByTestId('status-A')).toHaveText(/ended|idle/);
  await expect(page.getByTestId('status-B')).toHaveText(/ended|idle/);
  expect((await snapshot(page)).captures.flat()).not.toContain('live');
});

test('group host hanging up cancels an unanswered invitation without waiting for ring timeout', async ({ page }) => {
  await open(page, '?group=1');
  await start(page);
  await connected(page);
  await expect(page.getByTestId('status-C')).toHaveText('incoming');
  await page.getByRole('button', { name: 'End A', exact: true }).click();
  await expect(page.getByTestId('status-A')).toHaveText('ended');
  await expect(page.getByTestId('status-C')).toHaveText('ended');
});

for (const group of [false, true]) {
  test(`${group ? 'group' : 'personal'} camera off clears the remote video presentation and preserves audio`, async ({ page }) => {
    await open(page, group ? '?group=1' : '');
    await start(page);
    await connected(page);
    const originalPeerCount = (await snapshot(page)).peers.length;
    for (let cycle = 0; cycle < 2; cycle++) {
      await page.getByRole('button', { name: 'Camera A', exact: true }).click();
      await expect.poll(() => page.evaluate(group => {
        const remote = window.__callTransportTest.apis.B;
        if (!group) return Boolean(remote.remoteVideoStream);
        const participant = remote.groupCallParticipants.find(item => item.id === 'A');
        return Boolean(participant?.cameraStream && participant?.videoStream && participant?.isCameraActive);
      }, group)).toBe(true);
      await page.getByRole('button', { name: 'Camera A', exact: true }).click();
      await expect.poll(() => page.evaluate(group => {
        const remote = window.__callTransportTest.apis.B;
        if (!group) return remote.remoteVideoStream === null;
        const participant = remote.groupCallParticipants.find(item => item.id === 'A');
        return Boolean(participant && participant.cameraStream === null && participant.videoStream === null && participant.isCameraActive === false);
      }, group)).toBe(true);
      await advancing(page, await snapshot(page));
      expect((await snapshot(page)).peers).toHaveLength(originalPeerCount);
    }
  });
}


for (const initialEnhancement of [true, false]) {
  test(`voice processing ${initialEnhancement ? 'disable' : 'enable'} during a native glare audio repair restores the current live track`, async ({ page }) => {
    await open(page);
    await start(page);
    await connected(page);
    if (initialEnhancement) {
      await page.getByRole('button', { name: 'Voice A', exact: true }).click();
      await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.A.voiceEnhancementEnabled)).toBe(true);
    }
    const originalPeerCount = (await snapshot(page)).peers.length;
    await page.evaluate(async () => {
      const control = window.__callTransportTest;
      control.holdAudioRepair = true;
      control.delays['renegotiate-offer'] = 100;
      await Promise.all([control.apis.A.toggleCallVideo(), control.apis.B.toggleCallVideo()]);
    });
    await expect.poll(() => page.evaluate(() => Boolean(window.__callTransportTest.heldRepair))).toBe(true);
    expect(await page.evaluate(() => window.__callTransportTest.heldRepair.sender.track === null)).toBe(true);
    await page.getByRole('button', { name: 'Voice A', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.A.voiceEnhancementEnabled)).toBe(!initialEnhancement);
    if (initialEnhancement) expect(await page.evaluate(() => window.__callTransportTest.heldRepair.previousTrack.readyState)).toBe('ended');
    await page.evaluate(() => window.__callTransportTest.heldRepair.release());
    await expect.poll(() => page.evaluate(() => {
      const { sender, previousTrack } = window.__callTransportTest.heldRepair;
      return sender.track?.readyState === 'live' && sender.track !== previousTrack;
    })).toBe(true);
    await connected(page);
    await advancing(page, await snapshot(page));
    expect((await snapshot(page)).peers).toHaveLength(originalPeerCount);
    expect(await page.evaluate(() => window.__callTransportTest.pcs.every(pc => pc.getSenders()
      .filter(sender => sender.track?.kind === 'audio').some(sender => sender.track.readyState === 'live')))).toBe(true);
  });
}


test('removing a remote group member closes its existing media path without cooperation from that member', async ({ page }) => {
  await open(page, '?group=1');
  await start(page);
  await page.getByRole('button', { name: 'Accept C', exact: true }).click();
  await connected(page, 6);
  await expect.poll(() => page.evaluate(() => {
    const control = window.__callTransportTest;
    return control.pcs.every((pc, index) => pc.signalingState === 'stable' && pc.fixtureOwner && control.counterpart(index) >= 0);
  })).toBe(true);
  const links = await page.evaluate(() => {
    const control = window.__callTransportTest;
    return control.pcs.map((pc, index) => ({ index, owner: pc.fixtureOwner, remote: control.pcs[control.counterpart(index)]?.fixtureOwner }));
  });
  const removed = links.find(link => link.owner === 'A' && link.remote === 'C')?.index;
  const preserved = links.find(link => link.owner === 'A' && link.remote === 'B')?.index;
  expect(removed).toBeDefined();
  expect(preserved).toBeDefined();
  const before = await snapshot(page);
  await page.evaluate(() => window.__callTransportTest.chatUpdates.A({ removeMember: 'C' }));
  await expect.poll(async () => (await snapshot(page)).peers[removed].connection).toBe('closed');
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.A.groupCallParticipants.some(member => member.id === 'C'))).toBe(false);
  // C keeps its old membership view and does not hang up or acknowledge removal.
  await expect(page.getByTestId('status-C')).toHaveText('connected');
  await expect(page.getByTestId('status-A')).toHaveText('connected');
  await expect(page.getByTestId('status-B')).toHaveText('connected');
  await expect.poll(async () => {
    const peer = (await snapshot(page)).peers[preserved];
    const previous = before.peers[preserved];
    return peer.connection === 'connected' && peer.incoming > previous.incoming && peer.outgoing > previous.outgoing
      && (previous.incomingEnergy === null || peer.incomingEnergy > previous.incomingEnergy);
  }).toBe(true);
  expect((await snapshot(page)).peers).toHaveLength(before.peers.length);
});

async function videoAdvancing(page) {
  const before = await snapshot(page);
  await expect.poll(async () => {
    const after = await snapshot(page);
    return after.peers.some((peer, index) => peer.videoOutgoing > before.peers[index].videoOutgoing)
      && after.peers.some((peer, index) => peer.videoIncoming > before.peers[index].videoIncoming);
  }, { timeout: 8_000 }).toBe(true);
}

for (const group of [false, true]) {
  test(`${group ? 'group' : 'personal'} screen source metadata follows camera replacement and restoration`, async ({ page }) => {
    await open(page, group ? '?group=1' : '');
    await start(page);
    await connected(page);
    const remoteKind = () => page.evaluate(group => {
      const remote = window.__callTransportTest.apis.B;
      if (!group) return remote.remoteVideoStream ? remote.callState.isRemoteScreenSharing ? 'screen' : 'camera' : null;
      const member = remote.groupCallParticipants.find(item => item.id === 'A');
      if (!member?.videoStream) return null;
      return member.screenStream && member.isScreenSharing && !member.cameraStream ? 'screen'
        : member.cameraStream && member.isCameraActive && !member.screenStream ? 'camera' : 'inconsistent';
    }, group);
    await page.getByRole('button', { name: 'Screen A', exact: true }).click();
    await expect.poll(remoteKind).toBe('screen');
    await videoAdvancing(page);
    const display = await page.evaluate(() => window.__callTransportTest.apis.A.localVideoStream.getVideoTracks()[0].id);
    await page.getByRole('button', { name: 'Camera A', exact: true }).click();
    await expect.poll(remoteKind).toBe('camera');
    await videoAdvancing(page);
    expect(await page.evaluate(() => window.__callTransportTest.apis.A.isScreenSharing)).toBe(false);
    expect(await page.evaluate(id => window.__callTransportTest.captures.flatMap(capture => capture.stream.getVideoTracks())
      .find(track => track.id === id)?.readyState, display)).toBe('ended');
    await page.getByRole('button', { name: 'Screen A', exact: true }).click();
    await expect.poll(remoteKind).toBe('screen');
    await videoAdvancing(page);
    await page.getByRole('button', { name: 'Screen A', exact: true }).click();
    await expect.poll(remoteKind).toBe('camera');
    await videoAdvancing(page);
    expect(await page.evaluate(() => window.__callTransportTest.captures.filter(capture => capture.kind)
      .map(capture => capture.stream.getVideoTracks().map(track => track.readyState))))
      .toEqual([['ended'], ['ended'], ['ended'], ['live']]);
    await advancing(page, await snapshot(page));
  });
}

test('denied camera permission preserves the current display and its remote source', async ({ page }) => {
  await open(page);
  await start(page);
  await connected(page);
  await page.getByRole('button', { name: 'Screen A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.B.callState.isRemoteScreenSharing)).toBe(true);
  const id = await page.evaluate(() => {
    const control = window.__callTransportTest;
    control.rejectNextCamera = true;
    return control.apis.A.localVideoStream.getVideoTracks()[0].id;
  });
  await page.getByRole('button', { name: 'Camera A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.A.mediaError)).toContain('камере');
  expect(await page.evaluate(id => {
    const api = window.__callTransportTest.apis.A;
    const track = api.localVideoStream.getVideoTracks()[0];
    return api.isScreenSharing && track.id === id && track.readyState === 'live';
  }, id)).toBe(true);
  expect(await page.evaluate(() => window.__callTransportTest.apis.B.callState.isRemoteScreenSharing)).toBe(true);
  await advancing(page, await snapshot(page));
});

test('legacy SDP without source metadata remains compatible and uses ordinary video presentation', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.__callTransportTest.stripVideoKinds = true; });
  await start(page);
  await connected(page);
  await page.getByRole('button', { name: 'Screen A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__callTransportTest.apis.B.remoteVideoStream))).toBe(true);
  expect(await page.evaluate(() => window.__callTransportTest.apis.B.callState.isRemoteScreenSharing)).toBe(false);
  expect((await snapshot(page)).peers.flatMap(peer => peer.errors)).toEqual([]);
  await advancing(page, await snapshot(page));
});

test('foreign account and old-call metadata cannot change the current remote source', async ({ page }) => {
  await open(page);
  await start(page);
  await connected(page);
  await page.getByRole('button', { name: 'Screen A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.B.callState.isRemoteScreenSharing)).toBe(true);
  await page.evaluate(() => {
    const control = window.__callTransportTest;
    for (const channel of control.channels.filter(item => item.connected && item.topic.endsWith(':media'))) {
      for (const listener of channel.listeners.filter(item => item.event === 'signal')) {
        listener.callback({ payload: { type: 'offer', senderId: 'outsider', callId: control.apis.A.callState.callId,
          negotiationId: 'foreign', videoKind: 'camera', sdp: 'invalid' } });
        listener.callback({ payload: { type: 'offer', senderId: 'A', callId: 'previous-call',
          negotiationId: 'stale', videoKind: 'camera', sdp: 'invalid' } });
      }
    }
  });
  expect(await page.evaluate(() => window.__callTransportTest.apis.B.callState.isRemoteScreenSharing)).toBe(true);
  expect((await snapshot(page)).peers.flatMap(peer => peer.errors)).toEqual([]);
});

test('group video metadata addressed to another member cannot change the current remote source', async ({ page }) => {
  await open(page, '?group=1');
  await start(page);
  await connected(page);
  await page.getByRole('button', { name: 'Screen A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.B.groupCallParticipants
    .some(item => item.id === 'A' && item.isScreenSharing))).toBe(true);
  await page.evaluate(() => {
    for (const channel of window.__callTransportTest.channels.filter(item => item.connected && item.topic.endsWith(':media'))) {
      for (const listener of channel.listeners.filter(item => item.event === 'signal')) {
        listener.callback({ payload: { type: 'offer', senderId: 'A', targetId: 'C',
          negotiationId: 'another-target', videoKind: 'camera', sdp: 'invalid' } });
      }
    }
  });
  expect(await page.evaluate(() => window.__callTransportTest.apis.B.groupCallParticipants
    .some(item => item.id === 'A' && item.isScreenSharing))).toBe(true);
  expect((await snapshot(page)).peers.flatMap(peer => peer.errors)).toEqual([]);
});

test('encrypted video metadata is retained when another member joins an active screen share', async ({ page }) => {
  await open(page, '?group=1&encrypted=1');
  await start(page);
  await connected(page);
  await page.getByRole('button', { name: 'Screen A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.B.groupCallParticipants
    .some(item => item.id === 'A' && item.isScreenSharing))).toBe(true);
  await page.getByRole('button', { name: 'Accept C', exact: true }).click();
  await connected(page, 6);
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.C.groupCallParticipants
    .some(item => item.id === 'A' && item.isScreenSharing && item.screenStream && !item.cameraStream))).toBe(true);
  await page.evaluate(() => window.__callTransportTest.rejoin());
  await advancing(page, await snapshot(page));
  expect(await page.evaluate(() => window.__callTransportTest.apis.C.groupCallParticipants
    .some(item => item.id === 'A' && item.isScreenSharing && item.screenStream))).toBe(true);
});

test('native display stop while SDP negotiation is awaiting restores the previous camera', async ({ page }) => {
  await open(page);
  await start(page);
  await connected(page);
  await page.getByRole('button', { name: 'Camera A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__callTransportTest.apis.B.remoteVideoStream))).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.pcs.every(pc => pc.signalingState === 'stable'))).toBe(true);
  await page.evaluate(() => {
    const control = window.__callTransportTest;
    for (const pc of control.pcs) {
      const original = pc.createOffer.bind(pc);
      let held = false;
      pc.createOffer = async (...args) => {
        if (!held) { held = true; await new Promise(resolve => { control.releaseScreenOffer = resolve; }); }
        return original(...args);
      };
    }
  });
  await page.getByRole('button', { name: 'Screen A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof window.__callTransportTest.releaseScreenOffer)).toBe('function');
  const stoppedId = await page.evaluate(() => {
    const track = window.__callTransportTest.apis.A.localVideoStream.getVideoTracks()[0];
    track.stop(); track.dispatchEvent(new Event('ended'));
    return track.id;
  });
  await page.evaluate(() => window.__callTransportTest.releaseScreenOffer());
  await expect.poll(() => page.evaluate(id => {
    const api = window.__callTransportTest.apis.A;
    const track = api.localVideoStream?.getVideoTracks()[0];
    return !api.isScreenSharing && track?.readyState === 'live' && track.id !== id;
  }, stoppedId)).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const api = window.__callTransportTest.apis.B;
    return Boolean(api.remoteVideoStream) && !api.callState.isRemoteScreenSharing;
  })).toBe(true);
  await advancing(page, await snapshot(page));
});

test('joining a group during native display replacement receives the committed live capture', async ({ page }) => {
  await open(page, '?group=1');
  await start(page);
  await connected(page);
  await page.getByRole('button', { name: 'Camera A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.B.groupCallParticipants.some(item => item.id === 'A' && item.videoStream))).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.pcs.every(pc => pc.signalingState === 'stable'))).toBe(true);
  await page.evaluate(() => {
    const control = window.__callTransportTest;
    // The fixture intercepts the native method at its prototype. An override
    // on an unretained WebKit sender wrapper can disappear during capture.
    control.holdDisplayReplace = true;
  });
  await page.getByRole('button', { name: 'Screen A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof window.__callTransportTest.releaseDisplayReplace)).toBe('function');
  await page.getByRole('button', { name: 'Accept C', exact: true }).click();
  await connected(page, 6);
  await page.evaluate(() => window.__callTransportTest.releaseDisplayReplace());
  await expect.poll(() => page.evaluate(() => {
    const control = window.__callTransportTest;
    const track = control.apis.A.localVideoStream?.getVideoTracks()[0];
    return control.apis.A.isScreenSharing && control.pcs.filter(pc => pc.fixtureOwner === 'A').every(pc =>
      pc.getSenders().some(sender => sender.track === track && sender.track.readyState === 'live'));
  })).toBe(true);
  await expect.poll(() => page.evaluate(() => ['B', 'C'].every(id => window.__callTransportTest.apis[id].groupCallParticipants
    .some(item => item.id === 'A' && item.isScreenSharing && item.screenStream && !item.cameraStream)))).toBe(true);
  await advancing(page, await snapshot(page));
});

for (const first of ['A', 'B']) {
  test(`simultaneous personal dialing started by ${first} converges on one real audio call`, async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      window.__callTransportTest.delays['incoming-call'] = 500;
      window.__callTransportTest.drops['call-accepted'] = 1;
    });
    await page.getByRole('button', { name: `Start ${first}`, exact: true }).click();
    await page.getByRole('button', { name: `Start ${first === 'A' ? 'B' : 'A'}`, exact: true }).click();
    await connected(page);
    expect(await page.evaluate(() => {
      const { A, B } = window.__callTransportTest.apis;
      return A.callState.callId === B.callState.callId && A.callState.isOutgoing && !B.callState.isOutgoing;
    })).toBe(true);
    await advancing(page, await snapshot(page));
  });
}

test('minimized calls keep both negotiated peers and live microphone tracks through keyboard restore', async ({page}) => {
  await open(page, '?overlay=A');
  await page.getByRole('button', {name:'Start A', exact:true}).click();
  await expect(page.getByTestId('status-B')).toHaveText('incoming');
  await page.getByRole('button', {name:'Свернуть', exact:true}).press('Enter');
  const restore = page.getByRole('button', {name:/^Развернуть звонок/});
  await expect(restore).toBeFocused();
  const accept = page.getByRole('button', {name:'Accept B', exact:true});
  await accept.click();
  // Linux WebKit does not always focus a button from pointer input. Mimic
  // a keyboard user in a separate surface; the caller must not consume Esc.
  await accept.focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('status-A')).toHaveText('connected');
  await expect(page.getByTestId('status-B')).toHaveText('connected');
  // This is a window-lifecycle regression, independent of the host's network.
  // Both production providers must negotiate native peers and keep their media;
  // the existing transport tests separately assert packets and audio energy.
  const mediaState = () => page.evaluate(() => {
    const {pcs, captures} = window.__callTransportTest;
    return {
      stable: pcs.filter(pc => pc.signalingState === 'stable' && pc.localDescription && pc.remoteDescription).length,
      streams: captures.map(capture => capture.stream.getAudioTracks().map(t => [t.id, t.readyState]))
    };
  });
  await expect.poll(async () => (await mediaState()).stable).toBe(2);
  const before = await mediaState();
  expect(before.streams.map(tracks => tracks.map(([, state]) => state))).toEqual([['live'], ['live']]);
  await expect(restore).toBeVisible();
  await restore.press('Space');
  await expect(page.getByRole('button', {name:'Свернуть', exact:true})).toBeFocused();
  // Negotiation can briefly leave stable while normal SDP retry messages
  // finish; compare the microphone identity, then wait for both peers again.
  expect((await mediaState()).streams).toEqual(before.streams);
  await expect.poll(async () => (await mediaState()).stable).toBe(2);
  await page.getByRole('button',{name:'Завершить звонок',exact:true}).press('Enter');
  await expect(page.getByTestId('status-B')).toHaveText(/ended|idle/);
});

// A browser may cancel a finger gesture (app switch, OS gesture, etc.) without
// a touchend. Synthetic touch event data also runs on desktop WebKit where
// Playwright has no native multi-touch dispatch.
async function touchOn(locator, type, x, y) {
  return locator.evaluate((el, [type, x, y]) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const touch = { identifier: 1, clientX: x, clientY: y, target: el };
    Object.defineProperties(event, {
      touches: { value: ['touchend', 'touchcancel'].includes(type) ? [] : [touch] },
      changedTouches: { value: [touch] }
    });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  }, [type, x, y]);
}

for (const interruption of ['touchcancel', 'remote hangup']) {
  test(`an interrupted minimized-call drag releases chat scrolling after ${interruption}`, async ({page}) => {
    await open(page, '?overlay=A');
    await page.getByRole('button', {name:'Start A', exact:true}).click();
    await expect(page.getByTestId('status-B')).toHaveText('incoming');
    await page.getByRole('button', {name:'Свернуть', exact:true}).click();
    const bubble = page.getByRole('button', {name:/^Развернуть звонок/});
    const box = await bubble.boundingBox();
    await touchOn(bubble, 'touchstart', box.x + 12, box.y + 12);
    expect(await touchOn(bubble, 'touchmove', box.x - 25, box.y - 35)).toBe(true);
    await expect.poll(async () => (await bubble.boundingBox()).x).toBeLessThan(box.x - 10);
    if (interruption === 'touchcancel') {
      await touchOn(bubble, 'touchcancel', box.x - 25, box.y - 35);
    } else {
      await page.getByRole('button', {name:'Reject B', exact:true}).evaluate(button => button.click());
      await expect(bubble).toHaveCount(0);
    }
    const underlying = page.getByTestId('status-A');
    await touchOn(underlying, 'touchstart', 10, 100);
    expect(await touchOn(underlying, 'touchmove', 10, 40)).toBe(false);
    await touchOn(underlying, 'touchend', 10, 40);
    if (interruption === 'touchcancel') {
      // The cancelled gesture cannot move the bubble during another swipe.
      expect((await bubble.boundingBox()).x).toBeCloseTo(box.x - 37, 0);
      await bubble.press('Enter');
      await page.getByRole('button', {name:'Завершить звонок', exact:true}).click();
      await expect(page.getByTestId('status-B')).toHaveText(/ended|idle/);
    }
  });
}

async function openCallerOverlayCall(page) {
  // Synthetic calls need only this fixture's local origin, including assets.
  await page.route(/^https?:/, route => {
    const host = new URL(route.request().url()).hostname;
    return ['127.0.0.1', 'localhost', '[::1]'].includes(host) ? route.continue() : route.abort();
  });
  await open(page, '?overlay=A');
  await page.getByRole('button', {name:'Start A', exact:true}).click();
  await expect(page.getByTestId('status-B')).toHaveText('incoming');
  // The fixture renders two independent users in one document. On a phone,
  // A's full-screen overlay correctly intercepts pointers over B's fixture
  // controls. Activate B's own handler, not a click through A's actual UI.
  await page.getByRole('button', {name:'Accept B', exact:true}).evaluate(button => button.click());
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.pcs.filter(pc =>
    pc.signalingState === 'stable' && pc.localDescription && pc.remoteDescription).length)).toBe(2);
}

test('losing an active camera clears the call tile and one click can enable video again', async ({page}) => {
  await openCallerOverlayCall(page);
  await page.evaluate(() => {
    const devices = navigator.mediaDevices, realCapture = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async constraints => {
      if (!constraints.video) return realCapture(constraints);
      devices.getUserMedia = realCapture; // The second click requests a new ordinary fixture camera.
      if (typeof MediaStreamTrackGenerator === 'function') {
        const track = new MediaStreamTrackGenerator({kind:'video'});
        const writer = track.writable.getWriter();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        canvas.getContext('2d').fillRect(0, 0, 32, 32);
        const timer = setInterval(() => {
          const frame = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) });
          writer.write(frame).catch(() => {});
          frame.close();
        }, 120);
        // Closing the source, unlike track.stop(), delivers the browser's own
        // ended event. No physical device or OS permissions are manipulated.
        window.__endCameraSource = () => { clearInterval(timer); return writer.close(); };
        return new MediaStream([track]);
      }
      const stream = await realCapture(constraints);
      const track = stream.getVideoTracks()[0];
      // Engines without a main-thread track generator exercise the same DOM
      // callback explicitly, with a genuinely ended synthetic camera track.
      window.__endCameraSource = () => { track.stop(); track.dispatchEvent(new Event('ended')); };
      return stream;
    };
  });
  const enable = page.getByRole('button', {name:'Включить камеру', exact:true});
  await enable.click();
  await expect(page.getByRole('button', {name:'Выключить камеру', exact:true})).toBeVisible();
  await expect(page.locator('.discord-stage-video')).toBeVisible();
  const hasRemoteVideo = () => page.evaluate(() => Boolean(window.__callTransportTest.apis.B.remoteVideoStream));
  await expect.poll(hasRemoteVideo).toBe(true);
  await page.evaluate(() => window.__endCameraSource());
  await expect(enable).toBeVisible();
  await expect(page.locator('.discord-stage-video')).toHaveCount(0);
  await expect.poll(hasRemoteVideo).toBe(false);
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.events.filter(e => e.type === 'video-stopped' && e.sender === 'A').length)).toBe(1);
  await enable.click();
  await expect(page.getByRole('button', {name:'Выключить камеру', exact:true})).toBeVisible();
  expect(await page.evaluate(() => window.__callTransportTest.apis.A.localVideoStream.getVideoTracks()[0].readyState)).toBe('live');
  await expect.poll(hasRemoteVideo).toBe(true);
  await expect(page.getByTestId('status-B')).toHaveText('connected');
});

test('camera loss during a native display handoff keeps the remote screen attached', async ({page}) => {
  await openCallerOverlayCall(page);
  await page.getByRole('button', {name:'Включить камеру', exact:true}).click();
  await expect.poll(() => page.evaluate(() => !!window.__callTransportTest.apis.B.remoteVideoStream)).toBe(true);
  await page.evaluate(() => { window.__callTransportTest.holdDisplayReplace = true; });
  await page.getByRole('button', {name:'Демонстрация экрана', exact:true}).click();
  await expect.poll(() => page.evaluate(() => typeof window.__callTransportTest.releaseDisplayReplace)).toBe('function');
  await page.evaluate(() => {
    const control = window.__callTransportTest;
    const track = control.apis.A.localVideoStream.getVideoTracks()[0];
    track.stop(); track.dispatchEvent(new Event('ended'));
    // Native replacement already assigned the screen. Only completion is held.
    control.releaseDisplayReplace();
  });
  await expect(page.getByRole('button', {name:'Остановить демонстрацию экрана'})).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const {apis:{A,B}, pcs} = window.__callTransportTest;
    return B.callState.isRemoteScreenSharing && Boolean(B.remoteVideoStream)
      && pcs.some(pc => pc.getSenders().some(s => s.track === A.localVideoStream?.getVideoTracks()[0]));
  })).toBe(true);
});

for (const [muted, enhanced] of [[false, false], [true, false], [false, true]]) test(`lost microphone can be explicitly recovered without rebuilding the call (muted=${muted}, enhanced=${enhanced})`, async ({ page }) => {
  await openCallerOverlayCall(page);
  await connected(page);
  const rawId = await page.evaluate(() => {
    const c = window.__callTransportTest;
    const raw = c.pcs.find(p => p.fixtureOwner === 'A').getSenders().find(s => s.track?.kind === 'audio').track;
    c.originalMicrophoneForTest = raw;
    return raw.id;
  });
  if (muted) await page.getByTitle('Отключить микрофон', { exact: true }).click();
  if (enhanced) {
    await page.getByRole('button', { name: 'Шумоподавление: Выключено', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.A.voiceEnhancementEnabled)).toBe(true);
    expect(await page.evaluate(() => window.__callTransportTest.pcs.find(p => p.fixtureOwner === 'A').getSenders()
      .find(s => s.track?.kind === 'audio').track.id)).not.toBe(rawId);
  }
  const before = await page.evaluate(() => {
    const c = window.__callTransportTest;
    const captureCount = c.captureAttempts.filter(a => a.kind === 'audio').length;
    // Calling stop() doesn't dispatch a native ended event. Deliver the device-loss
    // notification explicitly, on the now genuinely ended physical-source stand-in.
    c.originalMicrophoneForTest.stop();
    c.originalMicrophoneForTest.dispatchEvent(new Event('ended'));
    return { captureCount, pcs: c.pcs.length };
  });
  const button = page.getByTitle('Восстановить микрофон', { exact: true });
  await expect(button).toBeVisible();
  expect(await page.evaluate(() => window.__callTransportTest.captureAttempts.filter(a => a.kind === 'audio').length)).toBe(before.captureCount);
  await button.click();
  await expect(page.getByTitle(muted ? 'Включить микрофон' : 'Отключить микрофон', { exact: true })).toBeVisible();
  const after = await page.evaluate(() => {
    const c = window.__callTransportTest;
    const pc = c.pcs.find(p => p.fixtureOwner === 'A');
    const track = pc.getSenders().find(s => s.track?.kind === 'audio').track;
    return { enabled: track.enabled, state: track.readyState, connection: pc.connectionState,
      captures: c.captureAttempts.filter(a => a.kind === 'audio').length, pcs: c.pcs.length };
  });
  expect(after).toEqual({ enabled: !muted, state: 'live', connection: 'connected', captures: before.captureCount + 1, pcs: before.pcs });
});

for (const stage of ['permission', 'replacement']) test(`native display end during camera ${stage} preserves the explicit switch`, async ({ page }) => {
  await openCallerOverlayCall(page);
  await page.getByRole('button', { name: 'Включить камеру', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__callTransportTest.apis.B.remoteVideoStream))).toBe(true);
  await page.getByRole('button', { name: 'Демонстрация экрана', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__callTransportTest.apis.B.callState.isRemoteScreenSharing)).toBe(true);
  await page.evaluate(stage => {
    const c = window.__callTransportTest;
    if (stage === 'permission') c.holdVideo = true;
    else {
      const replace = RTCRtpSender.prototype.replaceTrack;
      RTCRtpSender.prototype.replaceTrack = async function (track) {
        const result = await replace.call(this, track);
        if (!c.cameraAssigned && c.captures.some(x => x.kind === 'camera' && x.stream.getTracks().includes(track))) {
          await new Promise(resolve => { c.cameraAssigned = resolve; });
        }
        return result;
      };
    }
  }, stage);
  await page.getByRole('button', { name: 'Включить камеру', exact: true }).click();
  await expect.poll(() => page.evaluate(stage => {
    const c = window.__callTransportTest;
    return typeof (stage === 'permission' ? c.captures.at(-1)?.release : c.cameraAssigned);
  }, stage)).toBe('function');
  const requestedTrackId = await page.evaluate(stage => {
    const c = window.__callTransportTest;
    const pending = c.captures.at(-1);
    const display = c.apis.A.localVideoStream.getVideoTracks()[0];
    display.stop(); display.dispatchEvent(new Event('ended'));
    c.holdVideo = false;
    (stage === 'permission' ? pending.release : c.cameraAssigned)();
    return pending.stream.getVideoTracks()[0].id;
  }, stage);
  await expect(page.getByRole('button', { name: 'Выключить камеру', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(id => {
    const { apis: { A, B }, pcs, captures } = window.__callTransportTest;
    const track = A.localVideoStream?.getVideoTracks()[0];
    return track?.id === id && track.readyState === 'live' && !A.isScreenSharing
      && pcs.some(pc => pc.fixtureOwner === 'A' && pc.getSenders().some(sender => sender.track === track))
      && captures.filter(c => c.kind === 'camera').length === 2
      && Boolean(B.remoteVideoStream) && !B.callState.isRemoteScreenSharing;
  }, requestedTrackId)).toBe(true);
});

for (const group of [false, true]) test(`${group ? 'group' : 'personal'} replacement audio arriving before retirement of the old track plays only once`, async ({ page }) => {
  await open(page, group ? '?group=1' : '');
  await start(page);
  await connected(page);
  await page.evaluate(() => {
    const c = window.__callTransportTest;
    const source = c.pcs.find(pc => pc.fixtureOwner === 'A');
    const remote = c.pcs.find(pc => pc.fixtureOwner === 'B');
    const old = remote.getReceivers().find(r => r.track?.kind === 'audio').track;
    c.originalIncomingAudio = old;
    // Some clients renegotiate a new microphone before retiring the old
    // transceiver. Use two real RTP tracks; do not mock the ontrack handler.
    const extra = source.getSenders().find(s => s.track?.kind === 'audio').track.clone();
    source.addTrack(extra, new MediaStream([extra]));
  });
  // Toggle from the application UI to run its normal renegotiation.
  await page.getByRole('button', { name: 'Camera A', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const c = window.__callTransportTest;
    const recv = c.pcs.find(pc => pc.fixtureOwner === 'B').getReceivers();
    return recv.filter(r => r.track?.kind === 'audio' && r.track.readyState === 'live').length;
  })).toBe(2);
  const sinks = page.locator('audio.webrtc-remote-audio-feed[data-call-peer="A"]');
  await expect(sinks).toHaveCount(1);
  await expect.poll(() => sinks.evaluate(el => el.srcObject?.getAudioTracks()[0] !== window.__callTransportTest.originalIncomingAudio)).toBe(true);
  await page.evaluate(() => {
    const previous = window.__callTransportTest.originalIncomingAudio;
    previous.stop();
    previous.dispatchEvent(new Event('ended'));
  });
  await expect(sinks).toHaveCount(1);
  expect(await sinks.evaluate(el => el.srcObject?.getAudioTracks()[0]?.readyState)).toBe('live');
  await advancing(page, await snapshot(page));
});

test('a later gesture can start remote call audio after the first retry was also blocked', async ({ page }) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if (this.classList.contains('webrtc-remote-audio-feed') && this.id.startsWith('webrtc-audio-A-')) {
        if (this.testPlaybackBinding !== this.srcObject) {
          this.testPlaybackBinding = this.srcObject;
          this.dataset.playAttempts = '0';
          this.dataset.playDenials = '0';
          delete this.dataset.started;
        }
        this.dataset.playAttempts = String(Number(this.dataset.playAttempts) + 1);
        if (!window.__allowRemotePlayback) {
          this.dataset.playDenials = String(Number(this.dataset.playDenials) + 1);
          this.autoplay = false;
          this.pause();
          return Promise.reject(new DOMException('Gesture required', 'NotAllowedError'));
        }
        return play.apply(this, args).then(() => { this.dataset.started = 'true'; });
      }
      return play.apply(this, args);
    };
  });
  await open(page);
  await start(page);
  const remote = page.locator('audio.webrtc-remote-audio-feed[data-call-peer="A"]');
  await expect(remote).toHaveCount(1);
  // Isolate autoplay from ICE: feed the receiver a continuously producing
  // local fixture track. Other transport tests assert actual bilateral RTP.
  // The fixture only identifies peer ownership when it sends SDP. A receiver
  // ontrack can precede that send (especially on WebKit).
  await expect.poll(() => page.evaluate(() => {
    const c = window.__callTransportTest;
    const pc = c.pcs.find(peer => peer.fixtureOwner === 'B');
    return typeof pc?.ontrack === 'function' && c.captures.some(cap =>
      cap.stream.getAudioTracks().some(track => track.readyState === 'live'));
  })).toBe(true);
  const sourceId = await page.evaluate(() => {
    const c = window.__callTransportTest;
    const source = c.captures.flatMap(cap => cap.stream.getAudioTracks()).find(track => track.readyState === 'live');
    const pc = c.pcs.find(peer => peer.fixtureOwner === 'B');
    pc.ontrack({ track: source, streams: [] });
    return source.id;
  });
  await expect.poll(() => remote.evaluate(el => el.srcObject.getAudioTracks()[0].id)).toBe(sourceId);
  await expect(remote).toHaveAttribute('data-play-attempts', '1');
  await page.keyboard.press('Shift');
  await expect(remote).toHaveAttribute('data-play-attempts', '2');
  // Native autoplay heuristics may resume a live MediaStream independently
  // of our deliberately rejected application calls (notably on WebKit).
  // Assert both denials and that no application play promise succeeded yet.
  await expect(remote).toHaveAttribute('data-play-denials', '2');
  expect(await remote.getAttribute('data-started')).toBeNull();
  await page.evaluate(() => { window.__allowRemotePlayback = true; });
  await page.getByRole('button', { name: 'Mute B', exact: true }).click();
  await expect(remote).toHaveAttribute('data-started', 'true');
  await expect.poll(() => remote.evaluate(el => !el.paused && el.srcObject.getAudioTracks()[0].readyState === 'live')).toBe(true);
});

for (const kind of ['camera', 'display']) test(`repeat ${kind} click during native handoff keeps the live video sender`, async ({ page }) => {
  await openCallerOverlayCall(page);
  const targetScreen = kind === 'display';
  const camera = page.getByTitle('Включить камеру', { exact: true });
  const screen = page.getByTitle('Демонстрация экрана', { exact: true });
  await (targetScreen ? camera : screen).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__callTransportTest.apis.B.remoteVideoStream))).toBe(true);
  await page.evaluate(kind => {
    const c = window.__callTransportTest;
    const native = RTCRtpSender.prototype.replaceTrack;
    RTCRtpSender.prototype.replaceTrack = async function(track) {
      await native.call(this, track);
      if (!c.finishVideoHandoff && c.captures.some(x => x.kind === kind && x.stream.getVideoTracks().includes(track))) {
        await new Promise(resolve => { c.finishVideoHandoff = resolve; });
      }
    };
  }, kind);
  const button = targetScreen ? screen : camera;
  await button.click();
  await expect.poll(() => page.evaluate(() => typeof window.__callTransportTest.finishVideoHandoff)).toBe('function');
  await page.evaluate(kind => {
    const c = window.__callTransportTest;
    const method = kind === 'display' ? 'getDisplayMedia' : 'getUserMedia';
    c.extraPickerCount = 0;
    navigator.mediaDevices[method] = async () => {
      c.extraPickerCount++;
      throw new DOMException('Second picker dismissed', 'NotAllowedError');
    };
  }, kind);
  await button.click();
  await page.evaluate(() => window.__callTransportTest.finishVideoHandoff());
  await expect.poll(() => page.evaluate(({ kind, targetScreen }) => {
    const c = window.__callTransportTest;
    const a = c.apis.A, b = c.apis.B;
    const track = c.captures.find(x => x.kind === kind)?.stream.getVideoTracks()[0];
    return { pickers: c.extraPickerCount, nativeTrack: track?.readyState,
      sender: c.pcs.some(pc => pc.fixtureOwner === 'A' && pc.getSenders().some(s => s.track === track)),
      local: a.localVideoStream?.getVideoTracks()[0] === track && a.isScreenSharing === targetScreen,
      remote: Boolean(b.remoteVideoStream) && Boolean(b.callState.isRemoteScreenSharing) === targetScreen,
      error: a.mediaError };
  }, { kind, targetScreen })).toEqual({ pickers: 0, nativeTrack: 'live', sender: true, local: true, remote: true, error: null });
});

for (const group of [false, true]) {
  test(`${group ? 'group' : 'personal'} audio levels update speaking indicators without replacing an unchanged roster`, async ({ page }) => {
    // Keep native tracks, analyzers and RTC. Control just the measured volume
    // so a speaking transition and a steady level are both deterministic.
    await page.addInitScript(() => {
      const probe = window.__levelProbe = { value: 0, samples: 0 };
      const measure = AnalyserNode.prototype.getByteFrequencyData;
      AnalyserNode.prototype.getByteFrequencyData = function (buffer) {
        measure.call(this, buffer);
        buffer.fill(probe.value);
        probe.samples++;
      };
    });
    await open(page, group ? '?group=1' : '');
    await start(page);
    await connected(page);
    for (const value of [64, 0]) {
      await page.evaluate(value => { window.__levelProbe.value = value; }, value);
      await expect.poll(() => page.evaluate(group => {
        const a = window.__callTransportTest.apis.A;
        return [Boolean(a.callState.isLocalSpeaking), Boolean(group
          ? a.groupCallParticipants.find(member => member.id === 'B')?.speaking
          : a.callState.isRemoteSpeaking)];
      }, group)).toEqual([Boolean(value), Boolean(value)]);
      // Initial presence/SDP can still publish a legitimate roster update after
      // RTP starts. Look for an unchanged window, not a particular first frame.
      await page.evaluate(() => { window.__levelProbe.roster = null; });
      await expect.poll(() => page.evaluate(() => {
        const probe = window.__levelProbe;
        const roster = window.__callTransportTest.apis.A.groupCallParticipants;
        if (probe.roster !== roster) {
          probe.roster = roster;
          probe.start = probe.samples;
        }
        return probe.samples - probe.start;
      }), { intervals: [75, 100, 150] }).toBeGreaterThan(20);
    }
  });
}

test('floating video controls stay reachable after docking a voice call and narrowing the window', async ({page, browserName, isMobile}) => {
  await page.setViewportSize({ width: 820, height: 680 });
  await openCallerOverlayCall(page);
  const card = page.locator('.call-card');
  const drag = async (locator, deltaX, deltaY) => {
    const box = await locator.boundingBox();
    const x = box.x + 5, y = box.y + box.height / 2;
    if (isMobile) {
      await touchOn(locator, 'touchstart', x, y);
      await touchOn(locator, 'touchmove', x + deltaX, y + deltaY);
      await touchOn(locator, 'touchend', x + deltaX, y + deltaY);
      return;
    }
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + deltaX, y + deltaY, { steps: 4 }); await page.mouse.up();
  };
  const header = page.locator('.call-header-chat-name');
  await drag(header, 390, 180);
  expect((await card.boundingBox()).x).toBeGreaterThan(450);
  await page.getByTitle('Включить камеру', {exact:true}).click();
  await expect(page.locator('.discord-stage-video')).toBeVisible();
  await expect.poll(async () => Math.round((await card.boundingBox()).width)).toBe(540);
  const fits = () => card.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  });
  await expect.poll(fits).toBe(true);
  // Start the next drag at the rendered, clamped location, not the pre-video anchor.
  const before = await card.boundingBox();
  await drag(header, -44, -30);
  await expect.poll(async () => Math.round((await card.boundingBox()).x - before.x)).toBe(-44);
  await drag(page.getByTitle('Растянуть окно'), 30, 0);
  await expect.poll(async () => Math.round((await card.boundingBox()).width)).toBe(570);
  await page.setViewportSize({width:504,height:582});
  await expect.poll(fits).toBe(true);
  await page.getByTitle('Свернуть', {exact:true}).click();
  await page.getByRole('button', {name:/Развернуть звонок/}).click();
  await expect.poll(fits).toBe(true);
  if (browserName === 'chromium') await advancing(page, await snapshot(page));
  await page.getByTitle('Завершить звонок', {exact:true}).click();
  await expect(page.getByTestId('status-B')).toHaveText(/ended|idle/);
});

test('turning on self-view does not take the spotlight away from the other caller', async ({page, browserName}) => {
  await openCallerOverlayCall(page);
  const remoteClick = async name => page.getByRole('button', {name, exact:true}).evaluate(button => button.click());
  const focus = () => page.locator('.discord-stage-video').evaluate(video => {
    const caller = window.__callTransportTest.apis.A;
    if (caller.remoteVideoStream && video.srcObject === caller.remoteVideoStream) {
      return caller.callState.isRemoteScreenSharing ? 'remote-screen' : 'remote-camera';
    }
    return caller.localVideoStream && video.srcObject === caller.localVideoStream ? 'self' : 'none';
  });
  const stage = page.locator('.discord-stage-video');
  await remoteClick('Camera B');
  await expect(stage).toBeVisible();
  await expect.poll(focus).toBe('remote-camera');
  await page.getByTitle('Включить камеру', {exact:true}).click();
  const self = page.getByTitle('Переключить на: Вы (Камера)', {exact:true});
  await expect(self).toBeVisible();
  await expect.poll(focus).toBe('remote-camera');
  if (browserName === 'chromium') {
    await connected(page);
    const before = await snapshot(page);
    await expect.poll(async () => (await snapshot(page)).peers.every((peer, i) =>
      peer.videoIncoming > before.peers[i].videoIncoming && peer.videoOutgoing > before.peers[i].videoOutgoing)).toBe(true);
    await advancing(page, before);
  }

  // A deliberate self-pin, unlike the default self preview, should survive
  // the other camera being toggled. A new presentation still gets the stage.
  await self.click();
  await expect.poll(focus).toBe('self');
  await remoteClick('Camera B');
  await expect(page.locator('.discord-filmstrip-item')).toHaveCount(1);
  await remoteClick('Camera B');
  await expect(page.locator('.discord-filmstrip-item')).toHaveCount(2);
  await expect.poll(focus).toBe('self');
  await remoteClick('Screen B');
  await expect.poll(focus).toBe('remote-screen');
  await remoteClick('Screen B');
  await expect.poll(focus).toBe('remote-camera');
  await page.getByTitle('Завершить звонок', {exact:true}).click();
  await expect(page.getByTestId('status-B')).toHaveText(/ended|idle/);
});

test('keyboard users can choose either camera in the grid and keep focus on its spotlight control', async ({page}) => {
  await openCallerOverlayCall(page);
  await page.getByRole('button', {name:'Camera B', exact:true}).evaluate(button => button.click());
  await page.getByTitle('Включить камеру', {exact:true}).click();
  const gridToggle = page.getByTitle('Сетка (Grid View)', {exact:true});
  for (const [index, key] of [[0, 'Enter'], [1, 'Space']]) {
    await gridToggle.focus();
    await page.keyboard.press('Enter');
    const tiles = page.locator('.discord-grid-tile');
    await expect(tiles).toHaveCount(2);
    // Navigate from the persistent toolbar, not by focusing the tile from JS.
    for (let i = 0; i < 8 && !(await tiles.nth(index).evaluate(el => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(tiles.nth(index)).toBeFocused();
    const label = await tiles.nth(index).locator('.discord-tile-name-tag span').last().textContent();
    await page.keyboard.press(key);
    await expect(page.locator('.discord-stage-name')).toHaveText(label);
    const selected = page.getByTitle('Переключить на: ' + label, {exact:true});
    await expect(selected).toBeFocused();
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
  }
  await page.getByTitle('Завершить звонок', {exact:true}).click();
  await expect(page.getByTestId('status-B')).toHaveText(/ended|idle/);
});

test('Escape closes focused call quality details without hanging up an active call', async ({ page, browserName }) => {
  await open(page, '?overlay=A');
  await page.getByRole('button', { name: 'Start A', exact: true }).click();
  await page.getByRole('button', { name: 'Accept B', exact: true }).evaluate(button => button.click());
  const overlay = page.getByRole('region', { name: /^Активный звонок:/ });
  const quality = overlay.locator('details.call-quality');
  const summary = quality.locator('summary');
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(quality).toHaveAttribute('open', '');
  if (browserName === 'chromium') await connected(page);
  await page.keyboard.press('Escape');
  await expect(quality).not.toHaveAttribute('open', '');
  await expect(page.getByTestId('status-A')).toHaveText('connected');
  await expect(page.getByTestId('status-B')).toHaveText('connected');
  await expect(summary).toBeFocused();
  if (browserName === 'chromium') await advancing(page, await snapshot(page));
  // Once the disclosure is closed, the overlay keeps its normal hangup shortcut.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('status-A')).toHaveText('ended');
});

test('voice diagnostics leave the floating microphone and hangup controls in reach', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 820, height: 680 });
  await openCallerOverlayCall(page);
  const card = page.locator('.call-card');
  const summary = card.locator('.call-quality summary');
  await summary.click();
  await expect(card.locator('.call-quality')).toHaveAttribute('open', '');
  const stage = card.locator('.call-voice-stage-container');
  // Tablets also use the floating card. A swipe inside overflowing diagnostics
  // must not be captured by the card drag handler and cancel native scrolling.
  expect(await stage.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  const box = await summary.boundingBox();
  await touchOn(summary, 'touchstart', box.x + 12, box.y + 12);
  expect(await touchOn(summary, 'touchmove', box.x + 12, box.y - 36)).toBe(false);
  await touchOn(summary, 'touchend', box.x + 12, box.y - 36);
  // Hit-test before clicking: Playwright can otherwise scroll a clipped
  // ancestor on the user's behalf, concealing the inaccessible call controls.
  const hangup = card.getByTitle('Завершить звонок', { exact: true });
  const mic = card.getByTitle('Отключить микрофон', { exact: true });
  for (const button of [mic, hangup]) {
    await expect.poll(() => button.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })).toBe(true);
  }
  await mic.click();
  const unmute = card.getByTitle('Включить микрофон', { exact: true });
  await expect(unmute).toBeVisible();
  await unmute.click();
  if (browserName === 'chromium') await advancing(page, await snapshot(page));
  await hangup.click();
  await expect(page.getByTestId('status-B')).toHaveText(/ended|idle/);
});
