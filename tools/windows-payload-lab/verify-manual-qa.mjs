// Positive, fail-closed static evidence on the *new* ASAR, complementary
// to pinned v1.20.97 evidence. Never load archived JS or launch Electron.
import assert from 'node:assert/strict';
import { extractFile, listPackage, statFile } from '@electron/asar';
import { archiveMemberPath } from './archive.mjs';

export function inspectManualUpdateAsar(asar) {
  let main = false, check = false, link = false;
  for (const raw of listPackage(asar)) {
    const {key, native} = archiveMemberPath(raw);
    assert.ok(!/(?:^|\/)elevate\.exe$/i.test(key),'Unexpected bundled updater helper');
    if (!/\.(?:[cm]?js|json|html)$/i.test(key)) continue;
    const entry = statFile(asar,native,false);
    assert.ok(!entry.unpacked && !('link' in entry) && !('files' in entry),'Unexpected ASAR source entry');
    const text = extractFile(asar,native,false).toString('utf8');
    assert.doesNotMatch(text,/electron-updater|autoUpdater|elevate\.exe|app-update\.yml/i,key);
    if (key === 'electron-main.cjs') main = /setWindowOpenHandler/.test(text) && /shell\.openExternal\(url\)/.test(text);
    if (key.startsWith('dist/assets/') && key.endsWith('.js')) {
      check ||= text.includes('https://api.github.com/repos/mandyfan10-stack/coiny/releases/latest') && /\.html_url/.test(text);
      link ||= /href:.{0,110}downloadUrl.{0,220}Скачать обновление/.test(text);
    }
  }
  assert.ok(main && check && link,'Manual release link, canonical feed or main external-launch evidence changed; re-audit');
}
