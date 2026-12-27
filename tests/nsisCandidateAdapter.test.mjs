import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assemble, assertTemplateInputs, checkUnsignedEnvironment, compilerEnvironment, inspectPayload, legacyConfig, legacyGuid, nsisBuildPath, sourceText, sources, templateMembers } from '../scripts/qa/nsis/assemble.mjs';
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('lab refuses to silently drift from the legacy registry and install contract', () => {
  assert.equal(legacyConfig(pkg), pkg.version);
  assert.equal(legacyGuid, 'a4e8c80e-80f2-571c-8caf-7e6f8201fead');
  for (const [k,v] of [['oneClick',true],['allowToChangeInstallationDirectory',false],['deleteAppDataOnUninstall',true],['guid','different']]) {
    const next = structuredClone(pkg); next.build.nsis[k] = v;
    assert.throws(() => legacyConfig(next), /contract/);
  }
  assert.throws(() => legacyConfig({ ...pkg, version: '4.3.65536' }), /version/i);
});
test('native/template archive pins do not depend on root package install or builder runtime', () => {
  assert.match(sources.compiler.url, /^https:\/\/github\.com\/electron-userland\/electron-builder-binaries\/releases\/download\//);
  assert.match(sources.compiler.hex, /^[0-9a-f]{64}$/);
  assert.equal(Buffer.from(sources.templates.hex, 'hex').toString('base64'), 'lx+KkuCSZHcbECf4R3IAcC9VOFk0+cMUwljO63s5y8yqS1Lw0sRGmjPaWsPwP3zv3ohZYbMhUvjXeiQXXZhJXA==');
});
test('child environments carry neither authentication nor signing/proxy secrets', () => {
  assert.deepEqual(compilerEnvironment({ PATH:'bin', TEMP:'tmp', Lang:'en', GITHUB_TOKEN:'token', WIN_CSC_LINK:'pfx', VITE_STUFF:'backend', HTTPS_PROXY:'secret' },'nsisdir'),
    { PATH:'bin',TEMP:'tmp',Lang:'en',NSISDIR:'nsisdir' });
});
test('unsigned is opt-in and never an auth fallback', async () => {
  assert.doesNotThrow(() => checkUnsignedEnvironment({CSC_IDENTITY_AUTO_DISCOVERY:'false', EXPECT_SIGNED:'false'}));
  for (const name of ['WIN_CSC_LINK','CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD','WINDOWS_CERTIFICATE_BASE64','WINDOWS_CERTIFICATE_PASSWORD','CERT_B64','CERT_PASS','CSC_IDENTITY_AUTO_DISCOVERY','WIN_CSC_IDENTITY_AUTO_DISCOVERY','EXPECT_SIGNED']) {
    assert.throws(() => checkUnsignedEnvironment({ [name]:'set' }), /downgrade/);
  }
  await assert.rejects(assemble({}), /Explicit signing mode/);
  await assert.rejects(assemble({ signing:{mode:'signed'} }), /native signer/);
});
test('source trees or unexpected files cannot become runtime payload', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'coiny-test-layout-'));
  try {
    await mkdir(path.join(dir, 'resources')); await writeFile(path.join(dir, '.env'), 'fake=fixture');
    await assert.rejects(inspectPayload(dir,'43.8.3'), /layout/);
  } finally { await rm(dir, { recursive:true, force:true }); }
});

test('native makensis filesystem paths are quoted using the host path separators', () => {
  const temp=String.raw`C:\Users\RUNNER~1\AppData\Local\Temp\coiny-nsis-abc`;
  assert.equal(nsisBuildPath(temp,'win32'), '"' + temp + '"');
  assert.equal(nsisBuildPath('C:/Program Files/Coiny/include/StdUtils.nsh','win32'),
    String.raw`"C:\Program Files\Coiny\include\StdUtils.nsh"`);
  assert.equal(nsisBuildPath('/tmp/nsis setup/include/StdUtils.nsh','linux'),'"/tmp/nsis setup/include/StdUtils.nsh"');
  assert.equal(nsisBuildPath('/tmp/nsis setup/build/icon.ico','darwin'),'"/tmp/nsis setup/build/icon.ico"');
  for (const bad of [String.raw`C:\QA\$name`, 'C:\\bad"name','C:\\line\nname',String.raw`\\host\share\input`,
    'C:relative','C:\\bad:stream','C:\\%temp%\\input','C:\\bad!input']) {
    assert.throws(()=>nsisBuildPath(bad,'win32'),/Unsupported/);
  }
  for(const bad of ['relative/path',String.raw`/tmp/actual\backslash`,'/tmp/$variable','/tmp/"quoted"']) assert.throws(()=>nsisBuildPath(bad,'linux'),/Unsupported/);
});
test('all generated compiler include, icon and payload paths use native Windows separators',()=>{
  const input={templates:String.raw`C:\Users\RUNNER~1\Templates With Space`,payload:'D:/work/pkg/payload',version:'1.20.98',kib:1024,
    uninstall:true,platform:'win32',icon:'D:/workspace/build/icon.ico',messages:'D:/workspace/scripts/qa/nsis/messages.nsh'};
  const generated=sourceText(input);
  const fsLines=generated.split('\n').filter(line=>/^(?:!include |!addincludedir |!define (?:APP_BUILD_DIR|MUI_ICON|MUI_UNICON) )/.test(line));
  assert.equal(fsLines.length,8);
  assert.ok(fsLines.every(line=>!line.includes('/')));
  assert.ok(generated.includes(String.raw`!include "C:\Users\RUNNER~1\Templates With Space\include\StdUtils.nsh"`));
  assert.ok(generated.includes(String.raw`!define APP_BUILD_DIR "D:\work\pkg\payload"`));
  assert.ok(generated.includes(String.raw`!include "D:\workspace\scripts\qa\nsis\messages.nsh"`));
  assert.ok(generated.includes(String.raw`!define MUI_ICON "D:\workspace\build\icon.ico"`));
  const linux=sourceText({...input,platform:'linux',templates:'/tmp/templates',payload:'/tmp/payload',icon:'/project/build/icon.ico',messages:'/project/messages.nsh'});
  assert.ok(linux.includes('!include "/tmp/templates/include/StdUtils.nsh"'));
  assert.ok(linux.includes('!define APP_BUILD_DIR "/tmp/payload"'));
  // Installer-runtime Windows paths are still NSIS literals, not host paths.
  assert.ok(linux.includes(String.raw`!define APP_INSTALLER_STORE_FILE "coingram-chat-updater\installer.exe"`));
});
test('missing exact template member is identified before any compiler runs',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'nsis-template-inputs-'));
  try {
    assert.equal(templateMembers.length,24);
    for(const member of templateMembers) {
      const file=path.join(dir,...member.split('/'));
      await mkdir(path.dirname(file),{recursive:true});
      if(member!=='include/StdUtils.nsh') await writeFile(file,member==='empty-license.txt'?'':'dummy');
    }
    await assert.rejects(assertTemplateInputs(dir),/Missing pinned NSIS input before compiler: package\/templates\/nsis\/include\/StdUtils.nsh/);
    const stdUtils=path.join(dir,'include','StdUtils.nsh');
    await writeFile(stdUtils,'');
    await assert.rejects(assertTemplateInputs(dir),/Invalid pinned NSIS input before compiler: package\/templates\/nsis\/include\/StdUtils.nsh/);
    await writeFile(stdUtils,'fixture');
    await assert.doesNotReject(assertTemplateInputs(dir));
  } finally { await rm(dir,{recursive:true,force:true}); }
});
