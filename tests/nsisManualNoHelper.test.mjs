import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { oldRelease, manualUpdateConfig, checkManualUpdate, sha256 } from '../scripts/qa/nsis/legacy-updater.mjs';
import { assertManualInventory, compareQaInventories, manualSupplemental } from '../scripts/qa/nsis/verify-archive-readback.mjs';
import { inspectPayload } from '../scripts/qa/nsis/assemble.mjs';
import { buildCandidate } from '../tools/windows-payload-lab/release-candidate.mjs';
import { createPackage } from '@electron/asar';
import { inspectManualUpdateAsar } from '../tools/windows-payload-lab/verify-manual-qa.mjs';

const manual = '--mock-manual-no-helper-qa';
async function temp(t) {
  const dir = await mkdtemp(path.join(tmpdir(),'coiny-manual-qa-'));
  t.after(()=>rm(dir,{recursive:true,force:true})); return dir;
}
test('manual flag cannot accept a legacy input, include the old target or claim signing', async () => {
  await assert.rejects(buildCandidate({mode:manual,oldResources:'/not-read'}),/never accepts/);
  for (const opt of [{signed:true},{legacyUpdater:true}]) {
    await assert.rejects(inspectPayload('/not-read','43.8.3',{...opt,manualNoHelper:true}),/exclusive/);
  }
  await assert.rejects(buildCandidate({mode:'--production'}),/Production packaging blocked/);
});
test('manual updater metadata and helper absence required simultaneously', async t => {
  const dir=await temp(t), resources=path.join(dir,'resources');
  await mkdir(resources);
  assert.equal(sha256(manualUpdateConfig),oldRelease.configSha256);
  await writeFile(path.join(resources,'app-update.yml'),manualUpdateConfig);
  await checkManualUpdate(dir);
  await writeFile(path.join(resources,'elevate.exe'),'placeholder');
  await assert.rejects(checkManualUpdate(dir),/omit elevate/);
  await rm(path.join(resources,'elevate.exe'));
  await writeFile(path.join(resources,'app-update.yml'),manualUpdateConfig+'\n');
  await assert.rejects(checkManualUpdate(dir),/pin mismatch/);
});
test('manual manifest rejects renamed helper, helper digest, extra/missing and changed config',()=>{
  const base={...Object.fromEntries(Array.from({length:73},(_,i)=>['file'+i,'a'.repeat(64)])),'Coiny.exe':'b'.repeat(64),
    'resources/app.asar':'c'.repeat(64),'resources/app-update.yml':oldRelease.configSha256};
  assertManualInventory(base);
  const legacy={...base,'resources/elevate.exe':oldRelease.helperSha256};
  compareQaInventories(legacy,base);
  assert.throws(()=>compareQaInventories({...legacy,'Coiny.exe':'f'.repeat(64)},base),/may differ/);
  assert.throws(()=>compareQaInventories({...legacy,'resources/elevate.exe':'0'.repeat(64)},base),/pin/);
  assert.throws(()=>compareQaInventories(base,base),/historical-mode/);
  for (const delta of [{'resources/elevate.exe':'a'.repeat(64)},{file0:oldRelease.helperSha256},{'resources/app-update.yml':'0'.repeat(64)}]) {
    assert.throws(()=>assertManualInventory({...base,...delta}));
  }
  const rest={...base};delete rest.file0;
  assert.throws(()=>assertManualInventory(rest));
  assert.throws(()=>assertManualInventory({...rest,'other/ELEVATE.EXE':'b'.repeat(64)}));
});
test('manual ASAR gate needs positive link, release feed and external dispatch; native updater references invalidate it',async t=>{
  const dir=await temp(t), stage=path.join(dir,'stage');
  await mkdir(path.join(stage,'dist','assets'),{recursive:true});
  await writeFile(path.join(stage,'electron-main.cjs'),'setWindowOpenHandler();shell.openExternal(url)');
  const js=path.join(stage,'dist','assets','index.js');
  const positive='https://api.github.com/repos/mandyfan10-stack/coiny/releases/latest .html_url href:O(e.downloadUrl) Скачать обновление';
  for (const [i,text,ok] of [[0,positive,true],[1,positive.replace('downloadUrl','other'),false],[2,positive+' electron-updater',false]]) {
    await writeFile(js,text);
    const asar=path.join(dir,'sample'+i+'.asar');await createPackage(stage,asar);
    if (ok) inspectManualUpdateAsar(asar); else assert.throws(()=>inspectManualUpdateAsar(asar));
  }
});

test('manual supplemental evidence needs all seven upstream resources and the independent compiler uninstaller pin',()=>{
  const fake='2'.repeat(64);
  assert.throws(()=>manualSupplemental(''));
  assert.throws(()=>manualSupplemental(oldRelease.helperSha256));
  const spec=manualSupplemental(fake);
  assert.equal(Object.keys(spec).length,8);
  assert.equal(spec['Uninstall Coiny.exe'],fake);
  assert.equal(spec['$PLUGINSDIR/UAC.dll'],'2f7f8fc05dc4fd0d5cda501b47e4433357e887bbfed7292c028d99c73b52dc08');
});
