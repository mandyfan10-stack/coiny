import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createPackage } from '@electron/asar';
import { inspectPE, validateInputs, legacy, main, verifyAsar, assertInstallDirectoryClear } from '../scripts/qa/windows-upgrade.mjs';

const candidate = { bytes: 256, sha256: 'a'.repeat(64) };
const inputs = {old:legacy, candidate, candidateSha:candidate.sha256, version:'1.20.98', scope:'currentuser'};
test('pins the historical installer and verifies the intended candidate in either scope', () => {
  for (const scope of ['allusers','currentuser']) validateInputs({...inputs,scope});
  for (const change of [{scope:'default'},{old:{...legacy,bytes:0}},{old:{...legacy,sha256:candidate.sha256}},{candidateSha:' '},{candidateSha:'b'.repeat(64)},{candidate:legacy,candidateSha:legacy.sha256},{version:legacy.version},{version:'1.19.999'},{version:'1..99'}]) assert.throws(()=>validateInputs({...inputs,...change}));
});
test('preflight reads a real PE header and hashes complete bytes; wrong architecture refused', async t=>{
  const d=await mkdtemp(path.join(tmpdir(),'coiny-inst-')); t.after(()=>rm(d,{recursive:true,force:true}));
  const f=path.join(d,'file.exe'), buf=Buffer.alloc(500);
  buf.writeUInt16LE(0x5a4d); buf.writeUInt32LE(128,60); buf.writeUInt32LE(0x4550,128); buf.writeUInt16LE(0x14c,132); await writeFile(f,buf);
  assert.deepEqual(await inspectPE(f),{bytes:500,sha256:createHash('sha256').update(buf).digest('hex')});
  buf.writeUInt16LE(0xaa64,132);await writeFile(f,buf);await assert.rejects(inspectPE(f),/Invalid/);
  await writeFile(f,buf.subarray(0,20));await assert.rejects(inspectPE(f),/executable/);
});
test('verifies the manifest and entry files inside an actual ASAR, not just ARP version text', async t=>{
  const d=await mkdtemp(path.join(tmpdir(),'coiny-asar-'));t.after(()=>rm(d,{recursive:true,force:true}));
  const source=path.join(d,'app'), out=path.join(d,'app.asar'); await mkdir(path.join(source,'dist'),{recursive:true});
  await writeFile(path.join(source,'package.json'),JSON.stringify({name:'coingram-chat',version:'1.20.98',main:'electron-main.cjs'}));
  await writeFile(path.join(source,'electron-main.cjs'),'// QA fixture');await writeFile(path.join(source,'dist/index.html'),'<html></html>');
  await createPackage(source,out); await verifyAsar(out,'1.20.98'); await assert.rejects(verifyAsar(out,'1.20.97'),/version/);
  const entry=path.join(source,'dist','index.html');
  await rm(entry); const missing=path.join(d,'missing.asar'); await createPackage(source,missing);
  await assert.rejects(verifyAsar(missing,'1.20.98'),/not found/);
  await writeFile(entry,''); const empty=path.join(d,'empty.asar'); await createPackage(source,empty);
  await assert.rejects(verifyAsar(empty,'1.20.98'),/Incomplete/);
});
test('uninstall directory must disappear or be empty; leftover files and service directories must fail', async t => {
  const d=await mkdtemp(path.join(tmpdir(),'coiny-removal-')); t.after(()=>rm(d,{recursive:true,force:true}));
  const install=path.join(d,'custom install'); const options={attempts:1,delay:0};
  await assertInstallDirectoryClear(install, options); await mkdir(install);
  await assertInstallDirectoryClear(install, options);
  const dll=path.join(install,'.leftover.dll'); await writeFile(dll,'evidence');
  await assert.rejects(assertInstallDirectoryClear(install, options),/left entries/);
  assert.equal(await readFile(dll,'utf8'),'evidence');
  await rm(dll); const subdir=path.join(install,'locales'); await mkdir(subdir);
  await assert.rejects(assertInstallDirectoryClear(install, options),/left entries/);
  await rm(subdir,{recursive:true}); await assertInstallDirectoryClear(install, options);
});
test('installed updater parity check refuses missing/changed files and has no ignore-helper option', async t => {
  const d=await mkdtemp(path.join(tmpdir(),'coiny-installed-updater-')); t.after(()=>rm(d,{recursive:true,force:true}));
  const resources=path.join(d,'resources'); await mkdir(resources);
  const check=(...extra)=>main(['--check-installed-updater',d,...extra]);
  await assert.rejects(check(),{code:'ENOENT'});
  await writeFile(path.join(resources,'app-update.yml'),'wrong config');
  await assert.rejects(check(),/pin mismatch/);
  const config='owner: mandyfan10-stack\nrepo: coiny\nprovider: github\nupdaterCacheDirName: coingram-chat-updater\n';
  await writeFile(path.join(resources,'app-update.yml'),config);
  await assert.rejects(check(),{code:'ENOENT'});
  await writeFile(path.join(resources,'elevate.exe'),'not the fixture');
  await assert.rejects(check(),/pin mismatch/);
  await assert.rejects(check('signed'),/only the installed payload/);
});
test('native rehearsal is offline-only, checks the installed EXE and leaves release workflows untouched',async()=>{
  const ps=await readFile(new URL('../scripts/qa/windows-upgrade.ps1',import.meta.url),'utf8');
  assert(ps.indexOf('Disconnect the disposable guest')<ps.indexOf('Run-Installer $OldSetup'));assert.match(ps,/Run-Installer \$NewSetup "\/S \/\$Scope"/);
  assert.match(ps,/verify-electron-fuses\.mjs'\) \$exe/);assert.match(ps,/System\.AppUserModel\.ID/);
  const sharedInstallChecks = ps.slice(ps.indexOf('function Check-Install'),ps.indexOf('function Launch-Offline'));
  assert.match(sharedInstallChecks,/--check-installed-updater \$dir\s+if \(\$LASTEXITCODE -ne 0\) \{throw /);
  assert.match(ps,/coingram-chat-updater\\installer\.exe/);assert.match(ps,/Check-Install '1\.20\.97' \$oldPin/);assert.match(ps,/Check-Install \$Version \$CandidateSha/);
  assert.match(ps,/Get-FileHash -LiteralPath \$cache -Algorithm SHA256\)\.Hash -ne \$setupSha/);
  assert.match(ps,/Run-Installer \$uninstaller/);assert.match(ps,/--check-install-removed \$dir/);assert.doesNotMatch(ps,/Invoke-Expression|Remove-Item|--delete-app-data/i);
  const wf=await readFile(new URL('../.github/workflows/release.yml',import.meta.url),'utf8');assert.doesNotMatch(wf,/scripts\/qa\/windows-upgrade/);
});

test('installed manual QA mode requires the intended new app AND config without a leftover helper', async t => {
  const d = await mkdtemp(path.join(tmpdir(), 'coiny-manual-transition-'));
  t.after(() => rm(d, { recursive: true, force: true }));
  const r = path.join(d, 'resources'), src = path.join(d, 'input');
  await mkdir(r); await mkdir(path.join(src, 'dist', 'assets'), {recursive:true});
  await writeFile(path.join(src, 'package.json'), JSON.stringify({name:'coingram-chat',version:'1.20.98',main:'electron-main.cjs'}));
  await writeFile(path.join(src, 'electron-main.cjs'), 'setWindowOpenHandler();shell.openExternal(url)');
  await writeFile(path.join(src, 'dist', 'index.html'), '<script type="module" src="./assets/index.js"></script>');
  const renderer = path.join(src, 'dist', 'assets', 'index.js');
  const manual = () => main(['--check-installed-manual-no-helper-qa', d, '1.20.98']);
  const asar = path.join(r, 'app.asar');
  await writeFile(renderer, 'https://api.github.com/repos/mandyfan10-stack/coiny/releases/latest .html_url href:O(e.downloadUrl) Скачать обновление');
  await createPackage(src, asar);
  const c = path.join(r,'app-update.yml');
  const config = 'owner: mandyfan10-stack\nrepo: coiny\nprovider: github\nupdaterCacheDirName: coingram-chat-updater\n';
  await writeFile(c, config);
  await manual();
  // Default historical mode must not detect missing helper and silently change its contract.
  await assert.rejects(main(['--check-installed-updater', d]), {code:'ENOENT'});
  await assert.rejects(main(['--check-installed-manual-no-helper-qa',d,'1.20.99']), /version/);
  const leftover = path.join(r, 'elevate.exe');
  await writeFile(leftover, 'stale synthetic helper');
  await assert.rejects(manual(), /omit elevate/);
  assert.equal(await readFile(leftover,'utf8'), 'stale synthetic helper');
  await rm(leftover);
  await mkdir(path.join(r,'old'));
  await assert.rejects(manual(), /Unexpected installed/);
  await rm(path.join(r,'old'),{recursive:true});
  await writeFile(c,'changed');
  await assert.rejects(manual(), /pin mismatch/);
  // Archive readers may cache previously inspected paths. Each real check runs
  // in its own Node process; use an independent payload for this negative case.
  const next = path.join(d,'next'), nextResources = path.join(next,'resources');
  await mkdir(nextResources, {recursive:true});
  await writeFile(path.join(nextResources,'app-update.yml'),config);
  await writeFile(renderer, '/* missing manual link */');
  await createPackage(src, path.join(nextResources,'app.asar'));
  await assert.rejects(main(['--check-installed-manual-no-helper-qa',next,'1.20.98']), /Manual release link/);
});

test('manual QA dispatch is candidate-only and never runs either installer on the CI runner', async () => {
  const ps = await readFile(new URL('../scripts/qa/windows-upgrade.ps1',import.meta.url), 'utf8');
  assert.match(ps, /Check-Install '1\.20\.97' \$oldPin \$false/);
  assert.match(ps, /Check-Install \$Version \$CandidateSha \$ManualNoHelperQA\.IsPresent/);
  assert.match(ps, /if \(\$manualCandidate\) \{\s*& node[^\n]+--check-installed-manual-no-helper-qa \$dir \$v\s+if \(\$LASTEXITCODE -ne 0\)/);
  assert(ps.indexOf('Get-AuthenticodeSignature -LiteralPath $NewSetup') < ps.indexOf('Run-Installer $OldSetup'));
  const workflow = await readFile(new URL('../.github/workflows/windows-qa-preflight.yml', import.meta.url), 'utf8');
  assert.match(workflow, /--check-installed-manual-no-helper-qa/);
  assert.match(workflow, /'currentuser','allusers'[\s\S]+--check-files/);
  assert.doesNotMatch(workflow, /windows-upgrade\.mjs --run/);
});
