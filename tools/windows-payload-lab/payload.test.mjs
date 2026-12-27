import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runtime, labManifest, sha256, verifyZip, verifyIntegrityEntry, noDotEnv, viteEnvironment } from './manifest.mjs';

const pkg = JSON.parse(await readFile(new URL('../../package.json',import.meta.url)));
test('matches production app identity but does not include build, scripts, or dependencies', () => {
  assert.deepEqual(labManifest(pkg), {name:'coingram-chat',version:pkg.version,main:'electron-main.cjs',type:'module'});
  for (const bad of [{name:'Coiny'}, {main:'index.js'}, {build:{...pkg.build,appId:'other'}},
    {devDependencies:{...pkg.devDependencies,electron:'latest'}}]) assert.throws(()=>labManifest({...pkg,...bad}));
});
test('both trusted checksum pin and actual zip hash must agree', () => {
  assert.doesNotThrow(()=>verifyZip(runtime.sha256,{[runtime.zip]:runtime.sha256}));
  assert.throws(()=>verifyZip('wrong',{[runtime.zip]:runtime.sha256}));
  assert.throws(()=>verifyZip(runtime.sha256,{[runtime.zip]:'unexpected'}));
});
test('one entry must bind exact resource path, algorithm, and header digest', () => {
  const digest = sha256('example ASAR header'), entry = overrides => ({type:'INTEGRITY',id:'ELECTRONASAR',
    bin:Buffer.from(JSON.stringify([{file:'resources\\app.asar',alg:'SHA256',value:digest,...overrides}]))});
  assert.doesNotThrow(()=>verifyIntegrityEntry([entry({})],digest));
  for (const rows of [[],[entry({}),entry({})],[entry({file:'app.asar'})],[entry({alg:'other'})],[entry({value:'wrong'})]])
    assert.throws(()=>verifyIntegrityEntry(rows,digest));
});
test('mock build excludes inherited Vite, signing, project, node and QA environment', () => {
  const clean = viteEnvironment({PATH:'test', SystemRoot:'test', VITE_SUPABASE_URL:'omit', NODE_OPTIONS:'omit',
    WINDOWS_CERTIFICATE_PASSWORD:'omit', E2E_PASSWORD_A:'omit', VITE_ALLOW_MOCK:'false', NODE_ENV:'development'});
  assert.deepEqual(clean,{VITE_ALLOW_MOCK:'true',NODE_ENV:'production',PATH:'test',SystemRoot:'test'});
  noDotEnv(['.env.example','src']);
  for (const filename of ['.env','.env.local','.env.production','.env.mock.local'])
    assert.throws(()=>noDotEnv(['.env.example',filename]));
});
