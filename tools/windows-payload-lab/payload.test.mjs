import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPackage, createPackageWithOptions } from '@electron/asar';
import { archiveMemberPath, verifyArchiveInventory } from './archive.mjs';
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

test('ASAR paths keep portable inventory keys and native lookup separators', () => {
  const key = 'dist/assets/CallOverlay-BgniWojz.js';
  const w = archiveMemberPath('\\dist\\assets\\CallOverlay-BgniWojz.js', path.win32);
  const p = archiveMemberPath('/' + key, path.posix);
  assert.deepEqual(w, { key, native: path.win32.join('dist','assets','CallOverlay-BgniWojz.js') });
  assert.deepEqual(p, { key, native:key });
  // This is the pinned ASAR directory walk: dirname().split(path.sep).
  assert.deepEqual(path.win32.dirname(w.native).split(path.win32.sep), ['dist','assets']);
  assert.notDeepEqual(path.win32.dirname(key).split(path.win32.sep), ['dist','assets']);
  for (const bad of ['/dist/../secret', '/a//b', '/a\\b', '//a', '/C:/a', '/.', '/']) {
    assert.throws(() => archiveMemberPath(bad,path.posix), /Invalid ASAR/);
  }
  for (const bad of ['\\dist\\..\\secret','\\a/b','C:\\a','\\a\\']) {
    assert.throws(() => archiveMemberPath(bad,path.win32), /Invalid ASAR/);
  }
});
test('real nested ASAR inventory verifies all members and rejects content/shape mismatches', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'coiny-archive-test-'));
  const stage = path.join(root,'staged payload');
  const asar = path.join(root,'app.asar');
  const manifest = labManifest(pkg);
  const member = path.join(stage,'dist','assets','CallOverlay-BgniWojz.js');
  try {
    await mkdir(path.dirname(member),{recursive:true});
    await writeFile(member,'real nested content');
    await writeFile(path.join(stage,'empty.txt'),'');
    await writeFile(path.join(stage,'package.json'),JSON.stringify(manifest,null,2));
    await createPackage(stage,asar);
    assert.equal(await verifyArchiveInventory(stage,asar,manifest),3);
    await writeFile(path.join(stage,'package.json'),JSON.stringify(manifest));
    assert.equal(await verifyArchiveInventory(stage,asar,manifest),3);
    await writeFile(path.join(stage,'package.json'),JSON.stringify({...manifest,name:'other'}));
    await assert.rejects(verifyArchiveInventory(stage,asar,manifest),/deep-equal/);
    await writeFile(path.join(stage,'package.json'),JSON.stringify(manifest));
    await writeFile(member,'wrong content');
    await assert.rejects(verifyArchiveInventory(stage,asar,manifest),/byte mismatch/);
    await writeFile(member,'real nested content');
    await writeFile(path.join(stage,'extra.txt'),'extra');
    await assert.rejects(verifyArchiveInventory(stage,asar,manifest),/Missing ASAR/);
    await rm(path.join(stage,'extra.txt'));
    await rm(path.join(stage,'empty.txt'));
    await assert.rejects(verifyArchiveInventory(stage,asar,manifest),/Unexpected ASAR entry/);
    await writeFile(path.join(stage,'empty.txt'),'');
    const loose = path.join(root,'loose.asar');
    await createPackageWithOptions(stage,loose,{unpack:'*.js'});
    await assert.rejects(verifyArchiveInventory(stage,loose,manifest),/unpacked entry/);
  } finally { await rm(root,{recursive:true,force:true}); }
});
