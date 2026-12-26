import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);
const source = await readFile(new URL('../electron-main.cjs', import.meta.url), 'utf8');

function nativeSession(prompt) {
  const handlers = {};
  const session = {
    setPermissionCheckHandler: callback => { handlers.check = callback; },
    setPermissionRequestHandler: callback => { handlers.request = callback; },
    setDisplayMediaRequestHandler: () => {}
  };
  const page = 'app://coiny/index.html';
  const webContents = {
    session, getURL: () => page, isDestroyed: () => false,
    on: (event, callback) => { handlers[event] = callback; }
  };
  const window = { webContents, isDestroyed: () => false };
  const options = [];
  const electron = {
    app: { on: () => {}, whenReady: () => ({ then: () => {} }) },
    protocol: { registerSchemesAsPrivileged: () => {} },
    dialog: { showMessageBox: async (_window, settings) => { options.push(settings); return prompt(); } }
  };
  const module = { exports: {} };
  runInNewContext(source, {
    module, URL, require: name => name === 'electron' ? electron : require(name)
  });
  module.exports.configureSessionSecurity(window);
  return {
    options, newDocument: () => handlers['did-start-navigation']({ isMainFrame: true, isSameDocument: false }),
    check: type => handlers.check(webContents, 'media', 'app://coiny', { isMainFrame: true, mediaType: type }),
    request: mediaTypes => new Promise(resolve => handlers.request(webContents, 'media', resolve, {
      mediaTypes, securityOrigin: 'app://coiny/', isMainFrame: true, requestingUrl: page
    }))
  };
}

test('standard getUserMedia asks native consent and exposes only the approved media type', async () => {
  const session = nativeSession(async () => ({ response: 0 }));
  assert.equal(session.check('audio'), false);
  assert.equal(await session.request(['audio']), true);
  assert.match(session.options[0].message, /микрофон/);
  assert.equal(session.check('audio'), true);
  assert.equal(session.check('video'), false);
  session.newDocument();
  assert.equal(session.check('audio'), false);
});

test('declining native media consent leaves the camera unapproved', async () => {
  const session = nativeSession(async () => ({ response: 1 }));
  assert.equal(await session.request(['video']), false);
  assert.equal(session.check('video'), false);
});

test('desktop internal navigation accepts modern event.url and legacy detail, missing URLs fail closed', async () => {
  const handlers = {};
  const desktop = {
    app: { on() {}, whenReady: () => ({ then() {} }) },
    protocol: { registerSchemesAsPrivileged() {} }
  };
  const module = { exports: {} };
  runInNewContext(source + '\nmodule.exports.configureNavigationSecurity = configureNavigationSecurity;', {
    module, URL, require: name => name === 'electron' ? desktop : require(name)
  });
  module.exports.configureNavigationSecurity({ webContents: {
    on(name, fn) { handlers[name] = fn; }, setWindowOpenHandler() {}
  } });
  for (const name of ['will-navigate', 'will-frame-navigate']) {
    for (const [url, legacy, allow] of [
      ['app://coiny/index.html?view=messages', undefined, true],
      [undefined, 'app://coiny/index.html', true],
      [undefined, { url: 'app://coiny/index.html' }, true],
      ['https://example.invalid/', 'app://coiny/index.html', false],
      [undefined, undefined, false]
    ]) {
      let prevented = false;
      handlers[name]({ url, preventDefault() { prevented = true; } }, legacy);
      assert.equal(!prevented, allow, name);
    }
  }
});
