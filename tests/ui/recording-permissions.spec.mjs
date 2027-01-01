import { test, expect } from '@playwright/test';

// Exercise the real composer, MediaRecorder and MediaStream tracks, with a
// silent synthetic audio source instead of requesting the machine's devices.
async function openRecorder(page, { delayed = false, adapter = false } = {}) {
  const linuxWebKit = test.info().project.use.browserName === 'webkit' && process.platform === 'linux';
  test.skip(adapter && !linuxWebKit, 'Lifecycle-only coverage for Linux WebKit without a native recorder.');
  await page.addInitScript(({ delayed, linuxWebKit, adapter }) => {
    window.__fixtureNativeRecorder = typeof MediaRecorder === 'function';
    // WPE builds without an encoder still expose real MediaStreamTracks.
    // In that case test capture lifetime, not encoding. Chromium must use its native recorder.
    if (adapter && linuxWebKit && !window.__fixtureNativeRecorder) {
      window.MediaRecorder = class {
        state = 'inactive';
        mimeType = 'audio/webm';
        static isTypeSupported(type) { return type.startsWith('audio/webm'); }
        start() { this.state = 'recording'; }
        pause() { this.state = 'paused'; }
        resume() { this.state = 'recording'; }
        stop() {
          this.state = 'inactive';
          queueMicrotask(() => this.onstop?.());
        }
      };
    }
    const capture = { tracks: [], requests: 0 };
    window.__fixtureCapture = capture;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          capture.requests++;
          const context = capture.context ||= new AudioContext();
          const stream = context.createMediaStreamDestination().stream;
          capture.tracks.push(...stream.getTracks());
          if (delayed && capture.requests === 1) {
            await new Promise(resolve => { capture.grant = resolve; });
          }
          return stream;
        },
      },
    });
  }, { delayed, linuxWebKit, adapter });
  await page.routeWebSocket(/.*/, () => {});
  await page.goto('/tests/ui/interface-fixture.html');
  await expect(page.getByRole('button', { name: 'Голосовое сообщение', exact: true })).toBeVisible();
  const nativeRecorder = await page.evaluate(() => window.__fixtureNativeRecorder);
  test.skip(!adapter && linuxWebKit && !nativeRecorder, 'This Linux WebKit build has no MediaRecorder; see track-lifecycle cases.');
  test.skip(adapter && nativeRecorder, 'Native recording is covered directly on this build.');
}

const trackStates = page => page.evaluate(() => window.__fixtureCapture.tracks.map(track => track.readyState));
const record = page => page.getByRole('button', { name: 'Голосовое сообщение', exact: true }).press('Enter');
const setSettings = (page, settings) => page.evaluate(patch => {
  window.__interfaceTest.setChats(chats => chats.map(chat => chat.id === 'design'
    ? { ...chat, settings: { ...chat.settings, ...patch } } : chat));
}, settings);

for (const adapter of [false, true]) {
  test.describe(adapter ? 'WebKit track lifecycle (simulated encoder)' : 'native recorder', () => {
    test('duration reflects capture time after delayed ticks and excludes pauses', async ({ page }) => {
      await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
      await openRecorder(page, { adapter });
      // Compress elapsed time, not the capture lifecycle: the composer uses a
      // real encoder on Chromium and a real audio track on both engines.
      await page.evaluate(() => {
        let clock = 10000;
        Object.defineProperty(performance, 'now', { configurable: true, value: () => clock });
        window.advanceCaptureClock = ms => { clock += ms; };
      });
      const advance = ms => page.evaluate(ms => window.advanceCaptureClock(ms), ms);
      const timer = page.locator('.record-timer');
      const pause = page.getByRole('button', { name: 'Приостановить запись', exact: true });
      const resume = page.getByRole('button', { name: 'Продолжить запись', exact: true });
      const discard = page.getByRole('button', { name: 'Удалить запись', exact: true });

      await record(page);
      await expect(timer).toHaveText('0:00');
      await advance(65750);
      await expect(timer).toHaveText('1:05'); // first delayed timer tick catches up
      await pause.click();
      await expect(resume).toBeVisible();
      await advance(120000);
      await expect(timer).toHaveText('1:05');
      await resume.click();
      await expect(pause).toBeVisible();
      await advance(250);
      await pause.click(); // partial seconds before and after the pause add up
      await expect(timer).toHaveText('1:06');
      await discard.click();
      await expect(timer).toHaveCount(0);
      await expect.poll(() => trackStates(page)).toEqual(['ended']);
      await advance(10000);
      await record(page);
      await expect(timer).toHaveText('0:00');
      await advance(2000);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(timer).toHaveText('0:02');
      await discard.click();
      await expect.poll(() => trackStates(page)).toEqual(['ended', 'ended']);
      await expect(page.locator('.message-row')).toHaveCount(6);
    });

    test('a rejected recorder pause or resume does not change the displayed capture state', async ({ page }) => {
      await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
      await openRecorder(page, { adapter });
      await record(page);
      const pause = page.getByRole('button', { name: 'Приостановить запись', exact: true });
      const resume = page.getByRole('button', { name: 'Продолжить запись', exact: true });
      for (const [method, button, after] of [['pause', pause, resume], ['resume', resume, pause]]) {
        // Simulate only the browser refusing this operation. The retry uses
        // the original encoder, track and same button without remounting.
        await page.evaluate(method => {
          const proto = MediaRecorder.prototype;
          const original = proto[method];
          proto[method] = function () {
            proto[method] = original;
            throw new DOMException('Recorder transition refused', 'InvalidStateError');
          };
        }, method);
        await button.click();
        await expect(button).toBeVisible();
        await expect(after).toHaveCount(0);
        await button.click();
        await expect(after).toBeVisible();
      }
      await page.getByRole('button', { name: 'Удалить запись', exact: true }).click();
      await expect.poll(() => trackStates(page)).toEqual(['ended']);
    });

    for (const [restriction, settings] of [
      ['all posting', { only_admins_can_post: true }],
      ['media only', { allow_media: false }],
    ]) {
      test(`changing group permissions during locked recording: ${restriction}`, async ({ page }) => {
        await openRecorder(page, { adapter });
        await record(page);
        await expect(page.locator('.recording-panel.locked')).toBeVisible();
        await expect.poll(() => trackStates(page)).toEqual(['live']);
        await setSettings(page, settings);
        await expect.poll(() => trackStates(page)).toEqual(['ended']);
        await expect(page.locator('.recording-panel')).toHaveCount(0);
        await expect(page.locator('.message-row')).toHaveCount(6);

        await setSettings(page, { allow_media: true, only_admins_can_post: false });
        await record(page);
        await expect(page.locator('.recording-panel.locked')).toBeVisible();
        await page.getByRole('button', { name: 'Удалить запись' }).click();
        await expect.poll(() => trackStates(page)).toEqual(['ended', 'ended']);
        await expect(page.locator('.message-row')).toHaveCount(6);
      });
    }

    test('permission loss cancels a pending capture even if posting is restored before device access arrives', async ({ page }) => {
      await openRecorder(page, { delayed: true, adapter });
      await record(page);
      await expect(page.getByRole('button', { name: 'Подготовка записи' })).toBeVisible();
      await setSettings(page, { allow_media: false });
      await expect(page.getByRole('button', { name: 'Отправка медиа ограничена' })).toBeVisible();
      await setSettings(page, { allow_media: true });
      await page.evaluate(() => window.__fixtureCapture.grant());
      await expect.poll(() => trackStates(page)).toEqual(['ended']);
      await expect(page.locator('.recording-panel')).toHaveCount(0);
      await expect(page.locator('.message-row')).toHaveCount(6);
    });
  });
}

test('recording size guard keeps a complete take for explicit send or download and clears the duration timer', async ({page}) => {
  test.setTimeout(90000);
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await page.routeWebSocket(/.*/, () => {});
  await page.addInitScript(() => {
    window.MediaRecorder = class {
      state = 'inactive'; mimeType = 'audio/webm';
      static isTypeSupported() { return true; }
      constructor() { window.__recorder = this; }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; queueMicrotask(() => this.onstop?.()); }
    };
    Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})}});
    const schedule = window.setInterval.bind(window), clear = window.clearInterval.bind(window);
    window.__cleared = [];
    window.setInterval = (fn, delay, ...rest) => {
      const id = schedule(fn, delay, ...rest); if (delay === 1000) window.__recordTimer = id; return id;
    };
    window.clearInterval = id => { window.__cleared.push(id); return clear(id); };
  });
  await page.goto('/tests/ui/interface-fixture.html?mock=1');
  const mic = page.getByRole('button',{name:'Голосовое сообщение',exact:true});
  for (const mib of [14,16]) {
    await mic.press('Enter'); await expect(page.locator('.recording-panel.locked')).toBeVisible();
    await page.evaluate(size => {
      const chunk = new Blob([new Uint8Array(size * 1024 * 1024)], {type:'audio/webm'});
      window.__recorder.ondataavailable({data:chunk});
    },mib);
    const download = page.getByRole('link',{name:'Скачать запись'});
    await expect(download).toBeVisible();
    const size = await download.evaluate(async a => (await (await fetch(a.href)).blob()).size);
    expect(size).toBe(mib * 1024 * 1024);
    expect(await page.evaluate(()=>window.__cleared.includes(window.__recordTimer))).toBe(true);
    const explicit = page.getByRole('button',{name:'Отправить запись',exact:true});
    if (mib === 14) await expect(explicit).toBeEnabled(); else await expect(explicit).toHaveCount(0);
    await page.getByRole('button',{name:'Удалить запись'}).click(); await expect(download).toHaveCount(0);
    await expect(page.locator('.message-row')).toHaveCount(6);
  }
  await mic.press('Enter'); await expect(page.locator('.recording-panel.locked')).toBeVisible();
  page.once('dialog',dialog=>dialog.dismiss());
  await page.evaluate(()=>window.__recorder.stop()); await expect(page.locator('.recording-panel')).toHaveCount(0);
  expect(await page.evaluate(()=>window.__cleared.includes(window.__recordTimer))).toBe(true);
});

test('finishing an attachment keeps the newer reply selected in the same conversation', async ({page}) => {
  test.setTimeout(90000);
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await page.routeWebSocket(/.*/, () => {});
  await page.addInitScript(() => {
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function(file) { window.__completeUpload = () => read.call(this,file); };
  });
  await page.goto('/tests/ui/interface-fixture.html?mock=1');
  // Invoke actual row actions; touch layouts use the accessible sheet.
  async function replyTo(id) {
    const bubble = page.locator('[data-message-id="' + id + '"] .message-bubble');
    if (await page.evaluate(() => matchMedia('(min-width:769px) and (hover:hover) and (pointer:fine)').matches)) {
      await bubble.hover(); await page.locator('[data-message-actions-for="'+id+'"] button[title="Ответить"]').click();
    } else {
      await bubble.dispatchEvent('contextmenu', {bubbles:true});
      await page.getByRole('dialog',{name:'Действия с сообщением'}).getByRole('menuitem',{name:'Ответить',exact:true}).click();
    }
  }
  await replyTo('intro'); await page.locator('.chat-footer-input input[type=file]').setInputFiles('public/logo192.png');
  await page.waitForFunction(()=>typeof window.__completeUpload === 'function');
  await replyTo('last'); await expect(page.locator('.reply-bar-desc')).toContainText('после обеда');
  await page.evaluate(()=>window.__completeUpload()); await expect(page.locator('.message-row')).toHaveCount(7);
  await expect(page.locator('.reply-bar-desc')).toContainText('после обеда');
});

test('a change of capture tracks cannot silently send an interrupted hands-free recording', async ({page, browserName}) => {
  test.slow(); // Three complete native encoder sessions, including two device interruptions.
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await page.routeWebSocket(/.*/, () => {});
  await page.addInitScript(() => {
    const Native = window.MediaRecorder;
    if (!Native) return;
    window.MediaRecorder = class extends Native {
      constructor(...args) {
        super(...args);
        window.__captureRecorder = this;
        window.__captureHasBytes = false;
        window.__captureErrored = false;
        this.addEventListener('error', () => { window.__captureErrored = true; });
        this.addEventListener('dataavailable', e => {
          if (e.data.size) window.__captureHasBytes = true;
        });
      }
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: async () => {
        const ctx = new AudioContext();
        const dest = ctx.createMediaStreamDestination();
        const tone = ctx.createOscillator();
        tone.connect(dest);
        tone.start();
        await ctx.resume();
        window.__addCaptureTrack = () => dest.stream.addTrack(ctx.createMediaStreamDestination().stream.getAudioTracks()[0]);
        return dest.stream;
      },
    } });
  });
  await page.goto('/tests/ui/interface-fixture.html?mock=1');
  const nativeRecorder = await page.evaluate(() => typeof MediaRecorder === 'function');
  test.skip(!nativeRecorder && browserName === 'webkit' && process.platform === 'linux', 'Linux WebKit build without a native recorder.');
  expect(nativeRecorder).toBe(true);
  const mic = page.getByRole('button', {name:'Голосовое сообщение',exact:true});
  await mic.press('Enter');
  await expect(page.locator('.recording-panel.locked')).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!window.__captureHasBytes)).toBe(true);
  // A real track-set change makes the native recorder fire error, final data and stop.
  await page.evaluate(() => window.__addCaptureTrack());
  await expect.poll(() => page.evaluate(() => !!window.__captureErrored)).toBe(true);
  await expect(page.locator('.recording-panel')).toHaveCount(0);
  await expect(page.getByRole('link',{name:'Скачать запись'})).toBeVisible();
  await expect(page.locator('.message-row')).toHaveCount(6);
  await expect(page.locator('.recording-saved-take [role=status]')).toContainText('Запись прервалась');
  expect(await page.evaluate(() => window.__captureRecorder.stream.getTracks().every(t => t.readyState === 'ended'))).toBe(true);
  await page.getByRole('button', {name:'Отправить запись',exact:true}).click();
  await expect(page.locator('.message-row')).toHaveCount(7);
  await expect(page.getByRole('link',{name:'Скачать запись'})).toHaveCount(0);

  // Losing all input tracks can also produce a plain stop without an error event.
  await mic.press('Enter');
  await expect(page.locator('.recording-panel.locked')).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!window.__captureHasBytes)).toBe(true);
  await page.evaluate(() => window.__captureRecorder.stream.getTracks().forEach(track => track.stop()));
  await expect(page.getByRole('link',{name:'Скачать запись'})).toBeVisible();
  await expect(page.locator('.message-row')).toHaveCount(7);
  await page.getByRole('button',{name:'Удалить запись',exact:true}).click();
  await expect(page.getByRole('link',{name:'Скачать запись'})).toHaveCount(0);

  // Normal explicit send must still deliver immediately, without a second prompt.
  await mic.press('Enter');
  const panel = page.locator('.recording-panel.locked');
  await expect(panel).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!window.__captureHasBytes)).toBe(true);
  await panel.getByRole('button',{name:'Отправить',exact:true}).click();
  await expect(page.locator('.message-row')).toHaveCount(8);
  await expect(page.getByRole('link',{name:'Скачать запись'})).toHaveCount(0);
});

test('a rejected normal send preserves the finished recording and retries the same message without another upload', async ({page, browserName}) => {
  test.slow();
  const uploads = [];
  await page.routeWebSocket(/.*/, () => {});
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => {
    const req = route.request();
    if (req.method() === 'POST' && req.url().includes('/storage/v1/object/chat-attachments/')) {
      uploads.push(req.url());
      return route.fulfill({ json: { Key: 'fixture-recording' } });
    }
    return route.abort();
  });
  await page.addInitScript(() => {
    const Native = window.MediaRecorder;
    if (!Native) return;
    window.MediaRecorder = class extends Native {
      constructor(...args) {
        super(...args);
        window.__capturedRecordingChunks = [];
        this.addEventListener('dataavailable', event => {
          if (event.data.size) window.__capturedRecordingChunks.push(event.data);
        });
      }
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: async () => {
        const ctx = new AudioContext(), dest = ctx.createMediaStreamDestination(), tone = ctx.createOscillator();
        tone.connect(dest); tone.start(); await ctx.resume();
        return dest.stream;
      },
    } });
  });
  await page.goto('/tests/ui/interface-fixture.html?surface=recording-retry');
  const nativeRecorder = await page.evaluate(() => typeof MediaRecorder === 'function');
  test.skip(!nativeRecorder && browserName === 'webkit' && process.platform === 'linux', 'No native recorder in this Linux WebKit build.');
  expect(nativeRecorder).toBe(true);
  await page.getByRole('button', {name:'Голосовое сообщение',exact:true}).press('Enter');
  const panel = page.locator('.recording-panel.locked');
  await expect(panel).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__capturedRecordingChunks.length)).toBeGreaterThan(0);
  await panel.getByRole('button',{name:'Отправить',exact:true}).click();
  const sends = () => page.evaluate(() => window.__interfaceTest.requests.filter(req => req.kind === 'recording-send'));
  await expect.poll(sends).toHaveLength(1);
  expect(uploads).toHaveLength(1);
  await expect(page.locator('.message-row')).toHaveCount(6);
  const download = page.getByRole('link',{name:'Скачать запись'});
  await expect(download).toBeVisible();
  expect(await download.evaluate(async link => {
    const saved = new Uint8Array(await (await fetch(link.href)).arrayBuffer());
    const captured = new Uint8Array(await new Blob(window.__capturedRecordingChunks).arrayBuffer());
    return saved.length > 0 && saved.length === captured.length && saved.every((value, i) => value === captured[i]);
  })).toBe(true);
  await expect(page.locator('.recording-saved-take [role=status]')).toContainText('Не удалось отправить');
  await page.getByRole('button',{name:'Отправить запись',exact:true}).click();
  await expect(page.locator('.message-row')).toHaveCount(7);
  await expect(download).toHaveCount(0);
  const attempts = await sends();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(uploads).toHaveLength(1);
});

for (const missingAck of ['upload', 'message']) {
  test('an explicitly retried recording reconciles a lost ' + missingAck + ' acknowledgement after durable queue failure', async ({page}) => {
    test.slow();
    const uploads = [], inserts = [], lookups = [];
    await page.routeWebSocket(/.*/, () => {});
    await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => {
      const req = route.request(), url = new URL(req.url());
      if (url.pathname.startsWith('/storage/v1/object/chat-attachments/') && req.method() === 'POST') {
        uploads.push(url.pathname);
        if (missingAck === 'upload') {
          if (uploads.length === 1) return route.abort('failed');
          return route.fulfill({status:409, json:{code: uploads.length === 2 ? 'ResourceLocked' : 'ResourceAlreadyExists', statusCode:'409'}});
        }
        return route.fulfill({json:{Key:'fixture-recording'}});
      }
      if (url.pathname === '/rest/v1/messages' && req.method() === 'POST') {
        const row = req.postDataJSON();
        inserts.push(row);
        if (missingAck === 'message') return inserts.length === 1 ? route.abort('failed')
          : route.fulfill({status:409, json:{code:'23505',message:'Duplicate primary key'}});
        return route.fulfill({json:{ ...row, created_at:new Date().toISOString() }});
      }
      if (url.pathname === '/rest/v1/messages' && req.method() === 'GET') {
        lookups.push(Object.fromEntries(url.searchParams));
        return route.fulfill({json:[{...inserts[0], created_at:new Date().toISOString()}]});
      }
      return route.abort();
    });
    // This case exercises network acknowledgement/IDB fallback and uses exactly
    // one synthetic encoder packet (native capturing is tested separately).
    await page.addInitScript(() => {
      const append = FormData.prototype.append;
      window.__uploadPackets = [];
      FormData.prototype.append = function(name, value, ...rest) {
        if (name === '' && value instanceof Blob) window.__uploadPackets.push(value);
        return append.call(this, name, value, ...rest);
      };
      window.MediaRecorder = class {
        state = 'inactive'; mimeType = 'audio/webm';
        static isTypeSupported() { return true; }
        start() { this.state = 'recording'; }
        stop() {
          this.state = 'inactive';
          this.ondataavailable?.({data:new Blob(['fixture-recording'], {type:this.mimeType})});
          this.onstop?.();
        }
      };
      Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})}});
    });
    await page.goto('/tests/ui/interface-fixture.html?surface=recording-transport');
    await page.waitForFunction(() => !!window.__interfaceTest);
    if (missingAck === 'upload') await page.evaluate(async () => {
      // Use the real personal-chat attachment path with an ephemeral fixture key.
      window.__fixtureRecordingKeys = {design:await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])};
      window.__interfaceTest.setChats(chats => chats.map(chat => chat.id !== 'design' ? chat : {
        ...chat, type:'personal', members:chat.members.slice(0,2).map(member => ({...member,hasE2ee:true})),
      }));
    });
    await page.getByRole('button',{name:'Голосовое сообщение',exact:true}).press('Enter');
    await page.locator('.recording-panel').getByRole('button',{name:'Отправить',exact:true}).click();
    const saved = page.getByRole('link',{name:'Скачать запись'});
    await expect(saved).toBeVisible({timeout:15000});
    await expect(page.locator('.message-row')).toHaveCount(6);
    const retry = page.getByRole('button',{name:'Отправить запись',exact:true});
    await retry.click();
    if (missingAck === 'upload') {
      await expect.poll(() => uploads.length).toBe(2);
      await expect(retry).toBeEnabled();
      // An unrelated 409 is not a storage receipt, even on a retry.
      expect(inserts).toHaveLength(0);
      await expect(saved).toBeVisible({timeout:15000});
      await retry.click();
    }
    await expect(page.locator('.message-row')).toHaveCount(7);
    await expect(saved).toHaveCount(0,{timeout:15000});
    expect(new Set(uploads).size).toBe(1);
    if (missingAck === 'upload') {
      const packets = await page.evaluate(async () => Promise.all(window.__uploadPackets.map(async blob => [...new Uint8Array(await blob.arrayBuffer())])));
      expect(packets).toHaveLength(uploads.length);
      expect(packets[0].length).toBeGreaterThan('fixture-recording'.length);
      for (const packet of packets.slice(1)) expect(packet).toEqual(packets[0]);
    }
    expect(new Set(inserts.map(row => row.id)).size).toBe(1);
    expect(uploads).toHaveLength(missingAck === 'upload' ? 3 : 1);
    expect(inserts).toHaveLength(missingAck === 'message' ? 2 : 1);
    if (missingAck === 'message') {
      expect(lookups).toHaveLength(1);
      expect(lookups[0]).toMatchObject({id:'eq.' + inserts[0].id, chat_id:'eq.design', sender_id:'eq.preview-self'});
    }
  });
}
