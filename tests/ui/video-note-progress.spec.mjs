import { test, expect } from '@playwright/test';
import { loadMessages, message, video as noteClip } from './message-layout-helpers.mjs';
const circumference = 2 * Math.PI * 88;
const fixture = '/tests/ui/video-note-progress-fixture.html';
async function ready(page) {
  await page.goto(fixture);
  await expect.poll(() => page.locator('video').evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  await page.locator('video').evaluate(async video => { video.pause(); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
}
test('ring moves on display frames with the actual video clock, preserving its appearance', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    const video = document.querySelector('video');
    const ring = document.querySelector('.video-progress-ring-circle');
    video.currentTime = 0;
    video.playbackRate = .1;
    await video.play();
    const samples = [];
    for (let frame = 0; frame < 65; frame++) {
      await new Promise(requestAnimationFrame);
      samples.push({ offset: Number(ring.getAttribute('stroke-dashoffset')), time: video.currentTime });
    }
    video.pause();
    return { samples, duration: video.duration, radius: ring.getAttribute('r'), width: ring.getAttribute('stroke-width'),
      stroke: ring.getAttribute('stroke'), transition: getComputedStyle(ring).transitionDuration,
      size: document.querySelector('.round-video-wrapper').getBoundingClientRect().width };
  });
  expect(new Set(result.samples.map(s => s.offset)).size).toBeGreaterThan(20);
  const deltas = result.samples.slice(1).map((s, i) => result.samples[i].offset - s.offset);
  expect(Math.min(...deltas)).toBeGreaterThanOrEqual(-.01);
  expect(Math.max(...deltas)).toBeLessThan(30);
  // Our sampling callback can run before the player's callback in the same
  // display frame. Allow that one frame of age, including dropped frames.
  for (const [index, sample] of result.samples.entries()) {
    const previousTime = index ? result.samples[index - 1].time : 0;
    expect(sample.offset).toBeGreaterThanOrEqual(circumference * (1 - sample.time / result.duration) - 5);
    expect(sample.offset).toBeLessThanOrEqual(circumference * (1 - previousTime / result.duration) + 5);
  }
  expect(result).toMatchObject({ radius: '88', width: '3', stroke: 'var(--accent-color)', transition: '0s', size: 180 });
});
test('pause, seek, ending and replay update immediately without a backwards transition', async ({ page }) => {
  await ready(page);
  await page.locator('video').evaluate(video => { video.currentTime = .25; });
  await expect.poll(() => page.locator('circle').evaluate(node => Number(node.getAttribute('stroke-dashoffset')))).toBeCloseTo(circumference / 2, 0);
  const paused = await page.locator('circle').getAttribute('stroke-dashoffset');
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)));
  expect(await page.locator('circle').getAttribute('stroke-dashoffset')).toBe(paused);
  await page.locator('video').evaluate(async video => { video.playbackRate = 1; await video.play(); });
  await expect.poll(() => page.locator('video').evaluate(video => video.ended)).toBe(true);
  await expect.poll(() => page.locator('circle').evaluate(node => Number(node.getAttribute('stroke-dashoffset')))).toBeCloseTo(0, 1);
  await page.locator('video').evaluate(video => { video.playbackRate = .1; });
  await page.locator('.round-video-wrapper').click();
  await expect.poll(() => page.locator('video').evaluate(video => video.paused)).toBe(false);
  await expect.poll(() => page.locator('circle').evaluate(node => Number(node.getAttribute('stroke-dashoffset')))).toBeGreaterThan(circumference * .8);
});
test('buffering stops animation and unmount cancels pending ring updates', async ({ page }) => {
  await page.addInitScript(() => {
    const schedule = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const pending = new Set();
    window.__ringFrames = pending;
    window.requestAnimationFrame = callback => {
      const id = schedule(time => { pending.delete(id); callback(time); });
      pending.add(id);
      return id;
    };
    window.cancelAnimationFrame = id => { pending.delete(id); cancel(id); };
  });
  await ready(page);
  await page.evaluate(() => {
    const video = document.querySelector('video');
    Object.defineProperty(video, 'paused', { configurable: true, value: false });
    video.dispatchEvent(new Event('playing'));
    video.dispatchEvent(new Event('waiting'));
  });
  const frozen = await page.locator('circle').getAttribute('stroke-dashoffset');
  await expect.poll(() => page.evaluate(() => window.__ringFrames.size)).toBe(0);
  expect(await page.locator('circle').getAttribute('stroke-dashoffset')).toBe(frozen);
  await page.evaluate(() => document.querySelector('video').dispatchEvent(new Event('playing')));
  await expect.poll(() => page.evaluate(() => window.__ringFrames.size)).toBe(1);
  await page.getByRole('button', { name: 'Показать / скрыть' }).click();
  await expect(page.locator('video')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__ringFrames.size)).toBe(0);
});

test('keyboard reaches both video-note controls and toggles playback without losing focus', async ({ page }) => {
  await ready(page);
  const video = page.locator('.round-video-wrapper video');
  await video.evaluate(el => { el.playbackRate = .1; });
  const primary = page.getByRole('button', { name: 'Воспроизвести видеосообщение со звуком', exact: true });
  const pause = page.getByRole('button', { name: 'Приостановить видеосообщение', exact: true });
  const resume = page.getByRole('button', { name: 'Воспроизвести видеосообщение', exact: true });
  await page.getByRole('button', { name: 'Показать / скрыть' }).focus();
  await page.keyboard.press('Tab');
  await expect(primary).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(pause).toBeFocused();
  await expect.poll(() => video.evaluate(el => [el.paused, el.muted])).toEqual([false, false]);
  await page.keyboard.press('Space');
  await expect(resume).toBeFocused();
  await expect.poll(() => video.evaluate(el => el.paused)).toBe(true);
  await page.keyboard.press('Tab');
  const mute = page.getByRole('button', { name: 'Выключить звук видеосообщения' });
  await expect(mute).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Включить звук видеосообщения' })).toBeFocused();
  await expect.poll(() => video.evaluate(el => [el.paused, el.muted])).toEqual([true, true]);
});

test('sound control fits inside the round clip and works independently by touch or mouse', async ({ page, isMobile }) => {
  await page.routeWebSocket(/.*/, () => {});
  await loadMessages(page, [message('round-control', 'Видеосообщение', { senderId: 'peer', media: noteClip })]);
  const player = page.locator('[data-message-id="round-control"] .round-video-wrapper');
  const media = player.locator('video');
  await expect.poll(() => media.evaluate(el => el.readyState)).toBeGreaterThanOrEqual(2);
  await media.evaluate(el => el.pause());
  const sound = player.getByRole('button', { name: 'Включить звук видеосообщения' });
  await expect(sound).toBeVisible();
  await sound.scrollIntoViewIfNeeded();
  const target = await sound.boundingBox();
  expect(target.width).toBeGreaterThanOrEqual(44);
  expect(target.height).toBeGreaterThanOrEqual(44);
  const hit = await sound.evaluate(button => {
    const rect = button.getBoundingClientRect();
    const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
    return [[0, 0], [15, 0], [0, 15], [-15, 0], [0, -15]].every(([dx, dy]) => button.contains(document.elementFromPoint(cx + dx, cy + dy)));
  });
  expect(hit).toBe(true);
  if (isMobile) await sound.tap(); else await sound.click();
  await expect.poll(() => media.evaluate(el => [el.paused, el.muted])).toEqual([true, false]);
  await expect(page.getByRole('dialog', { name: 'Действия с сообщением' })).toHaveCount(0);
});

// A 10s, locally generated black clip with a quiet sine tone exercises both playback owners.
const fullscreenClip = '/tests/ui/assets/fullscreen-test.mp4';

test('fullscreen fallback pauses the inline video instead of playing two copies', async ({ page }) => {
  await page.routeWebSocket(/.*/, () => {});
  await loadMessages(page, [message('clip', 'Видео', { media: fullscreenClip })]);
  const bubble = page.locator('[data-message-id="clip"]');
  const inline = bubble.locator('.regular-video-element');
  await expect.poll(() => inline.evaluate(el => el.readyState)).toBeGreaterThanOrEqual(2);
  // Only the platform fullscreen boundary is simulated; both players are native video elements.
  await inline.evaluate(el => { el.requestFullscreen = undefined; });
  await bubble.getByRole('button', { name: 'Воспроизвести видео', exact: true }).click();
  await expect.poll(() => inline.evaluate(el => !el.paused && el.currentTime > 0)).toBe(true);
  await bubble.locator('[title="Во весь экран"]').click();
  const viewer = page.getByRole('dialog', { name: 'Просмотр видео' });
  await expect(viewer).toBeVisible();
  await expect.poll(() => viewer.locator('video').evaluate(el => el.readyState)).toBeGreaterThanOrEqual(2);
  expect(await inline.evaluate(el => el.paused)).toBe(true);
  await viewer.getByRole('button', { name: 'Закрыть просмотр' }).click();
  await expect(viewer).toHaveCount(0);
  await expect(bubble.getByRole('button', { name: 'Воспроизвести видео', exact: true })).toBeVisible();
});

test('a late native fullscreen rejection cannot reopen a video after leaving its chat', async ({ page }) => {
  await page.routeWebSocket(/.*/, () => {});
  await loadMessages(page, [message('clip', 'Видео', { media: fullscreenClip })]);
  const bubble = page.locator('[data-message-id="clip"]');
  await bubble.locator('video').evaluate(el => {
    el.requestFullscreen = () => new Promise((_resolve, reject) => {
      window.rejectFullscreen = () => reject(new TypeError('Fullscreen unavailable'));
    });
  });
  await bubble.locator('[title="Во весь экран"]').click();
  await page.waitForFunction(() => typeof window.rejectFullscreen === 'function');
  await page.evaluate(() => window.__messengerTest.select('b'));
  await expect(bubble).toHaveCount(0);
  await page.evaluate(async () => {
    window.rejectFullscreen();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  await expect(page.getByRole('dialog', { name: 'Просмотр видео' })).toHaveCount(0);
});

test('successful native fullscreen keeps inline playback, a current rejection uses the viewer', async ({ page }) => {
  await page.routeWebSocket(/.*/, () => {});
  await loadMessages(page, [message('clip', 'Видео', { media: fullscreenClip })]);
  const bubble = page.locator('[data-message-id="clip"]');
  const inline = bubble.locator('.regular-video-element');
  await expect.poll(() => inline.evaluate(el => el.readyState)).toBeGreaterThanOrEqual(2);
  await inline.evaluate(el => {
    el.requestFullscreen = () => { el.dataset.requested = 'yes'; return Promise.resolve(); };
  });
  await bubble.getByRole('button', { name: 'Воспроизвести видео', exact: true }).click();
  await expect.poll(() => inline.evaluate(el => !el.paused && el.currentTime > 0)).toBe(true);
  await bubble.locator('[title="Во весь экран"]').click();
  await expect(inline).toHaveAttribute('data-requested', 'yes');
  expect(await inline.evaluate(el => el.paused)).toBe(false);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await inline.evaluate(el => { el.requestFullscreen = () => Promise.reject(new TypeError('Not available')); });
  await bubble.locator('[title="Во весь экран"]').click();
  await expect(page.getByRole('dialog', { name: 'Просмотр видео' })).toBeVisible();
  expect(await inline.evaluate(el => el.paused)).toBe(true);
});

test('inline recorded WebM shows a usable duration and scrubs without moving playback during metadata discovery', async ({ page }) => {
  await page.routeWebSocket(/.*/, () => {});
  await loadMessages(page, []);
  // Silent 3fps VP8 generated with ffmpeg -f webm -live 1: a completed file
  // with no duration header, as with browser recordings. Use the same blob:
  // URL boundary as a resolved chat attachment, not a mocked media element.
  await page.evaluate(async msg => {
    const blob = await (await fetch('/tests/ui/assets/durationless-video.webm')).blob();
    window.__messengerTest.replaceMessages('a', [{ ...msg, media: URL.createObjectURL(blob) }]);
  }, message('webm', 'Видео'));
  const player = page.locator('[data-message-id="webm"] .regular-video-wrapper');
  const native = player.locator('video');
  const seek = player.getByRole('slider');
  // Engines report the last frame timestamp or include its display duration.
  await expect(player.locator('.regular-video-time')).toHaveText(/^0:00 \/ 0:0[23]$/);
  expect(await native.evaluate(el => [el.paused, el.currentTime])).toEqual([true, 0]);
  await seek.click();
  await expect.poll(() => native.evaluate(el => el.currentTime)).toBeGreaterThan(0.9);
  expect(await native.evaluate(el => el.currentTime)).toBeLessThan(1.7);
  await player.getByRole('button', { name: 'Воспроизвести видео', exact: true }).click();
  await expect.poll(() => native.evaluate(el => el.currentTime)).toBeGreaterThan(1.7);
});

test('inline video disables seeking only while a remote duration is unknown and preserves the playhead', async ({ page }) => {
  await page.routeWebSocket(/.*/, () => {});
  await loadMessages(page, [message('clip', 'Видео', { media: fullscreenClip })]);
  const player = page.locator('[data-message-id="clip"] .regular-video-wrapper');
  const native = player.locator('video');
  const seek = player.getByRole('slider');
  await player.getByRole('button', { name: 'Воспроизвести видео', exact: true }).click();
  await expect.poll(() => native.evaluate(el => el.currentTime)).toBeGreaterThan(0.1);
  await native.click(); // Pause at the user's position, rather than a synthetic seek.
  await expect.poll(() => native.evaluate(el => el.paused)).toBe(true);
  const position = await native.evaluate(el => {
    // Simulate only the browser's duration transition, keeping real playback and controls.
    Object.defineProperty(el, 'duration', { configurable: true, value: Infinity });
    el.dispatchEvent(new Event('durationchange'));
    return el.currentTime;
  });
  await expect(seek).toBeDisabled();
  await expect(player.locator('.regular-video-time')).toContainText(' / –:––');
  await native.evaluate(el => { delete el.duration; el.dispatchEvent(new Event('durationchange')); });
  await expect(seek).toBeEnabled();
  expect(await native.evaluate(el => el.currentTime)).toBeCloseTo(position, 2);
  await seek.click();
  await expect.poll(() => native.evaluate(el => el.currentTime)).toBeGreaterThan(4);
  expect(await native.evaluate(el => el.currentTime)).toBeLessThan(6);
});

test('a completed 12-second local WebM can scrub into its last quarter before playing', async ({ page }) => {
  await page.routeWebSocket(/.*/, () => {});
  await loadMessages(page, []);
  await page.evaluate(async msg => {
    // Silent VP8, 3 fps, ffmpeg WebM live muxer; real duration is 12 seconds.
    const blob = await (await fetch('/tests/ui/assets/durationless-video-12s.webm')).blob();
    window.__messengerTest.replaceMessages('a', [{ ...msg, media: URL.createObjectURL(blob) }]);
  }, message('long-webm', 'Видео'));
  const player = page.locator('[data-message-id="long-webm"] .regular-video-wrapper');
  const native = player.locator('video');
  await expect(player.locator('.regular-video-time')).toHaveText(/^0:00 \/ 0:(11|12)$/);
  expect(await native.evaluate(el => [el.paused, el.currentTime])).toEqual([true, 0]);
  const seek = player.getByRole('slider');
  await seek.focus();
  await seek.press('End');
  await expect.poll(() => native.evaluate(el => el.currentTime)).toBeGreaterThan(10.5);
  expect(await native.evaluate(el => el.currentTime)).toBeLessThan(12.05);
});

// Generated from ffmpeg color + anullsrc (12 s of black video and silence). Only the browser's
// fullscreen denial is simulated: both inline and dialog are real media elements.
for (const playing of [false, true]) {
  test('fallback viewer preserves position, mute and ' + (playing ? 'playing' : 'paused') + ' state', async ({ page }) => {
    await page.routeWebSocket(/.*/, () => {});
    await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
    await loadMessages(page, [message('clip', 'Видео', { media: '/tests/ui/assets/silent-video-handoff.mp4' })]);
    const bubble = page.locator('[data-message-id="clip"]');
    const inline = bubble.locator('video');
    await expect.poll(() => inline.evaluate(el => el.readyState)).toBeGreaterThanOrEqual(2);
    await bubble.locator('[title="Выключить звук"]').click();
    await inline.evaluate(el => {
      el.requestFullscreen = () => Promise.reject(new TypeError('Embedded viewer'));
      el.playbackRate = .5;
    });
    await bubble.getByRole('slider').click(); // middle of the seek bar
    await expect.poll(() => inline.evaluate(el => !el.seeking && el.currentTime > 5)).toBe(true);
    await bubble.getByRole('button', { name: 'Воспроизвести видео', exact: true }).click();
    await expect.poll(() => inline.evaluate(el => !el.paused)).toBe(true);
    if (!playing) {
      await bubble.locator('[title="Пауза"]').click();
      await expect.poll(() => inline.evaluate(el => el.paused)).toBe(true);
    }
    await expect.poll(() => inline.evaluate(el => el.muted)).toBe(true);
    await bubble.locator('[title="Во весь экран"]').click();
    const modal = page.getByRole('dialog', { name: 'Просмотр видео' }).locator('video');
    await expect.poll(() => modal.evaluate(el => el.controls && !el.seeking)).toBe(true);
    const inlineAt = await inline.evaluate(el => el.currentTime);
    await expect.poll(() => modal.evaluate(el => ({
      keptTime: el.currentTime >= el.duration * .4, muted: el.muted, playing: !el.paused, rate: el.playbackRate
    }))).toEqual({ keptTime: true, muted: true, playing, rate: .5 });
    if (playing) await expect.poll(() => modal.evaluate(el => el.currentTime)).toBeGreaterThan(inlineAt + .1);
    else expect(await modal.evaluate(el => el.currentTime)).toBeCloseTo(inlineAt, 1);
    expect(await inline.evaluate(el => el.paused)).toBe(true);
    // Browser-native controls own the expanded player. Simulate their native
    // element settings, then dismiss through the actual close action.
    await modal.evaluate(async el => {
      el.pause();
      el.muted = false;
      el.playbackRate = 1.25;
      await new Promise(resolve => {
        el.addEventListener('seeked', resolve, { once: true });
        el.currentTime = 9;
      });
    });
    await page.getByRole('button', { name: 'Закрыть просмотр' }).click();
    await expect(modal).toHaveCount(0);
    await expect.poll(() => inline.evaluate(el => [Math.round(el.currentTime), el.muted, el.playbackRate, el.paused]))
      .toEqual([9, false, 1.25, true]);
    await expect(bubble.locator('[title="Выключить звук"]')).toBeVisible();
  });
}

test('fallback viewer keeps the complete local recording timeline on entry and Escape', async ({ page }) => {
  await page.routeWebSocket(/.*/, () => {});
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  await loadMessages(page, []);
  await page.evaluate(async msg => {
    const blob = await (await fetch('/tests/ui/assets/durationless-video-12s.webm')).blob();
    window.__messengerTest.replaceMessages('a', [{ ...msg, media: URL.createObjectURL(blob) }]);
  }, message('recorded', 'Видео'));
  const player = page.locator('[data-message-id="recorded"]');
  const inline = player.locator('video');
  await expect.poll(() => inline.evaluate(el => el.duration)).toBeGreaterThan(10);
  const seek = (player, position) => player.evaluate((el, t) => new Promise(resolve => {
    el.addEventListener('seeked', resolve, { once: true });
    el.currentTime = t;
  }), position);
  await inline.evaluate(el => { el.requestFullscreen = undefined; });
  await seek(inline, 9);
  await player.locator('[title="Во весь экран"]').click();
  const expanded = page.getByRole('dialog', { name: 'Просмотр видео' }).locator('video');
  await expect.poll(() => expanded.evaluate(el => el.controls && !el.seeking && el.paused && el.currentTime > 8.7)).toBe(true);
  await expect.poll(() => expanded.evaluate(el => el.duration)).toBeGreaterThan(10);
  await seek(expanded, 10);
  await page.keyboard.press('Escape');
  await expect(expanded).toHaveCount(0);
  await expect.poll(() => inline.evaluate(el => el.paused && el.currentTime > 9.7)).toBe(true);
});
