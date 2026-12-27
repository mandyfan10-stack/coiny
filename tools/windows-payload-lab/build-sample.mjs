// Source-only experiment. No installer signing, release workflow or remote targets.
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';
import { getRawHeader, extractFile, listPackage, statFile } from '@electron/asar';
import { NtExecutable, NtExecutableResource, Resource } from 'resedit';
import applyFuses from '../../scripts/apply-electron-fuses.cjs';
import { runtime, labManifest, labPackagerMetadata, sha256, verifyZip, verifyIntegrityEntry, noDotEnv, viteEnvironment } from './manifest.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const [zipPath, workParent = tmpdir(), ...extra] = process.argv.slice(2);
if (!zipPath || extra.length) throw new Error('Usage: build-sample.mjs <official Electron zip> [existing work parent]');
const pkg = JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
const manifest = labManifest(pkg);
noDotEnv(await fs.readdir(root));
const work = await fs.mkdtemp(path.join(path.resolve(workParent),'coiny-unsigned-lab-'));
const stage = path.join(work,'stage');
const zipDir = path.join(work,'runtime');
await fs.mkdir(zipDir); await fs.mkdir(stage);
// Copy once, then hash the private staged copy used by packager.
const copy = path.join(zipDir, runtime.zip);
await fs.copyFile(path.resolve(zipPath), copy);
const official = JSON.parse(await fs.readFile(path.join(root,'node_modules/electron/checksums.json'),'utf8'));
verifyZip(sha256(await fs.readFile(copy)), official);

execFileSync(process.execPath, [path.join(root,'node_modules/vite/bin/vite.js'),'build','--mode','mock','--outDir',path.join(stage,'dist')], {
  cwd:root,env:viteEnvironment(process.env),stdio:'inherit',
});
await fs.copyFile(path.join(root,manifest.main),path.join(stage,manifest.main));
await fs.writeFile(path.join(stage,'package.json'),JSON.stringify(manifest));

const metadata = labPackagerMetadata(manifest);
const [out] = await packager({ dir:stage, out:path.join(work,'package'), platform:'win32', arch:'x64',
  ...metadata, electronZipDir:zipDir, asar:true, prune:false, icon:path.join(root,'build/icon.ico') });
await applyFuses({packager:{appInfo:{productFilename:'Coiny'}},electronPlatformName:'win32',appOutDir:out});
const exe = path.join(out,'Coiny.exe'), asar = path.join(out,'resources','app.asar');
execFileSync(process.execPath,[path.join(root,'scripts/verify-electron-fuses.mjs'),exe],{stdio:'inherit'});
const resources = NtExecutableResource.from(NtExecutable.from(await fs.readFile(exe))).entries;
verifyIntegrityEntry(resources,sha256(getRawHeader(asar).headerString));
const versionInfos = Resource.VersionInfo.fromEntries(resources);
assert.equal(versionInfos.length, 1, 'Expected one Windows VERSIONINFO resource');
const languages = versionInfos[0].getAllLanguagesForStringValues();
assert.equal(languages.length, 1, 'Expected one Windows VERSIONINFO string language');
const actualMetadata = versionInfos[0].getStringValues(languages[0]);
for (const [k,v] of Object.entries(metadata.win32metadata))
  assert.equal(actualMetadata[k],v,`Unexpected Windows VERSIONINFO ${k}`);
assert.deepEqual(await fs.readdir(path.join(out,'resources')),['app.asar']);
assert.deepEqual(JSON.parse(extractFile(asar,'package.json').toString('utf8')),manifest);

// Require every staged file to be represented exactly once. No unpacked entries,
// extraneous code, local environment, node_modules or source checkout in ASAR.
async function inventory(dir, base='') {
  const result = [];
  for (const e of await fs.readdir(dir,{withFileTypes:true})) {
    const rel = base + e.name;
    if (e.isDirectory()) result.push(...await inventory(path.join(dir,e.name),rel + '/'));
    else { assert.ok(e.isFile(), 'Unexpected non-file in staging directory'); result.push(rel); }
  }
  return result;
}
const expected = new Set(await inventory(stage)); const count = expected.size;
for (const raw of listPackage(asar)) {
  const file = raw.replaceAll('\\','/').replace(/^\//,'');
  const st = statFile(asar,file);
  if (st.files) continue;
  assert.ok(expected.delete(file) && !st.link && !st.unpacked, 'Unexpected ASAR entry');
  if (file !== 'package.json') assert.equal(sha256(extractFile(asar,file)),sha256(await fs.readFile(path.join(stage,file))));
}
assert.equal(expected.size,0,'Missing ASAR files');
console.log(`Verified ${count} files in unsigned, mock-only Windows payload: ${out}`);
