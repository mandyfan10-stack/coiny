import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runtime, labManifest, labPackagerMetadata, sha256, verifyZip, verifyIntegrityEntry, noDotEnv, viteEnvironment } from './manifest.mjs';

const pkg = JSON.parse(await readFile(new URL('../../package.json',import.meta.url)));
test('matches production app identity but does not include build, scripts, or dependencies', () => {
  assert.deepEqual(labManifest(pkg), {name:'coingram-chat',version:pkg.version,main:'electron-main.cjs',type:'module'});
  for (const bad of [{name:'Coiny'}, {main:'index.js'}, {build:{...pkg.build,appId:'other'}},
    {devDependencies:{...pkg.devDependencies,electron:'latest'}}]) assert.throws(()=>labManifest({...pkg,...bad}));
});
test('pinned packager needs no author or other package metadata from the host', async () => {
  // Exercise the locked upstream inference routine itself, without downloads or
  // a 150MB Electron fixture in ordinary unit tests. No production import of
  // this private dependency module; an upstream update must recheck the contract.
  const { getMetadataFromPackageJSON } = await import(new URL('./infer.js', import.meta.resolve('@electron/packager')));
  const root = await mkdtemp(path.join(tmpdir(), 'coiny-metadata-test-'));
  const stage = path.join(root, 'staged payload');
  try {
    await mkdir(stage);
    await writeFile(path.join(stage, 'package.json'), JSON.stringify(labManifest(pkg)));
    const meta = labPackagerMetadata(labManifest(pkg));
    assert.deepEqual(meta.win32metadata, { ProductName: 'Coiny', CompanyName: 'GitHub, Inc.' });
    await writeFile(path.join(root, 'package.json'), '{ invalid package json');
    // Without explicit CompanyName the old option set walks into the parent.
    const old = { ...meta, dir:stage, win32metadata:{ProductName:'Coiny'} };
    await assert.rejects(getMetadataFromPackageJSON(['win32'],old,stage), SyntaxError);
    assert.deepEqual(await getMetadataFromPackageJSON(['win32'],{...meta,dir:stage},stage), {});
    await writeFile(path.join(root, 'package.json'), JSON.stringify({author:'Unrelated host package'}));
    assert.deepEqual(await getMetadataFromPackageJSON(['win32'],{...meta,dir:stage},stage), {});
    const inherited = await getMetadataFromPackageJSON(['win32'],old,stage);
    assert.equal(inherited.win32metadata.CompanyName,'Unrelated host package');
  } finally { await rm(root,{recursive:true,force:true}); }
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
