// Source-only experiment. No installer signing, release workflow or remote targets.
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { packager } from '@electron/packager';
import { getRawHeader } from '@electron/asar';
import { NtExecutable, NtExecutableResource, Resource } from 'resedit';
import { compilerEnvironment } from '../../scripts/qa/nsis/assemble.mjs';
import applyFuses from '../../scripts/apply-electron-fuses.cjs';
import { requireProductionApproval } from './release-plan.mjs';
import { verifyArchiveInventory } from './archive.mjs';
import { runtime, labManifest, labPackagerMetadata, sha256, verifyZip, verifyIntegrityEntry, noDotEnv } from './manifest.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

export async function preparePayload({ zipPath, work, mode, environment }) {
  assert.ok(['mock','production'].includes(mode), 'Invalid payload Vite mode');
  if (mode === 'production') requireProductionApproval();
  const pkg = JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
  const manifest = labManifest(pkg);
  noDotEnv(await fs.readdir(root));
  const stage = path.join(work,'stage');
  const zipDir = path.join(work,'runtime');
  await fs.mkdir(zipDir); await fs.mkdir(stage);
  // Copy once, then hash the private staged copy used by packager.
  const copy = path.join(zipDir, runtime.zip);
  await fs.copyFile(path.resolve(zipPath), copy);
  const official = JSON.parse(await fs.readFile(path.join(root,'node_modules/electron/checksums.json'),'utf8'));
  verifyZip(sha256(await fs.readFile(copy)), official);

  execFileSync(process.execPath, [path.join(root,'node_modules/vite/bin/vite.js'),'build','--mode',mode,'--outDir',path.join(stage,'dist')], {
    cwd:root,env:environment,stdio:'inherit',
  });
  if (mode === 'production') execFileSync(process.execPath,[path.join(root,'scripts/check-live-qa.mjs'),'artifact'],
    { cwd:stage,env:environment,stdio:'inherit' });
  await fs.copyFile(path.join(root,manifest.main),path.join(stage,manifest.main));
  await fs.writeFile(path.join(stage,'package.json'),JSON.stringify(manifest));

  const metadata = labPackagerMetadata(manifest);
  const [out] = await packager({ dir:stage, out:path.join(work,'package'), platform:'win32', arch:'x64',
    ...metadata, electronZipDir:zipDir, asar:true, prune:false, icon:path.join(root,'build/icon.ico') });
  await applyFuses({packager:{appInfo:{productFilename:'Coiny'}},electronPlatformName:'win32',appOutDir:out});

  await verifyPreparedPayload(out,stage,manifest,metadata);
  assert.deepEqual(await fs.readdir(path.join(out,'resources')),['app.asar']);
  return { payload:out, stage, manifest, metadata };
}

export async function verifyPreparedPayload(payload, stage, manifest, metadata=labPackagerMetadata(manifest), signed=false) {
  const exe = path.join(payload,'Coiny.exe'), asar = path.join(payload,'resources','app.asar');
  execFileSync(process.execPath,[path.join(root,'scripts/verify-electron-fuses.mjs'),exe],{stdio:'inherit',env:compilerEnvironment(process.env,'')});
  const resources = NtExecutableResource.from(NtExecutable.from(await fs.readFile(exe),{ignoreCert:signed})).entries;
  verifyIntegrityEntry(resources,sha256(getRawHeader(asar).headerString));
  const versionInfos = Resource.VersionInfo.fromEntries(resources);
  assert.equal(versionInfos.length, 1, 'Expected one Windows VERSIONINFO resource');
  const languages = versionInfos[0].getAllLanguagesForStringValues();
  assert.equal(languages.length, 1, 'Expected one Windows VERSIONINFO string language');
  const actualMetadata = versionInfos[0].getStringValues(languages[0]);
  for (const [k,v] of Object.entries(metadata.win32metadata))
    assert.equal(actualMetadata[k],v,`Unexpected Windows VERSIONINFO ${k}`);

  return await verifyArchiveInventory(stage, asar, manifest);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [zipPath,work,mode,...extra] = process.argv.slice(2);
  if (!zipPath || !work || extra.length) throw new Error('Private payload stage and explicit mode needed');
  // Caller passes only the allowlisted environment. Never promote this child
  // command when the production route remains closed.
  await preparePayload({zipPath,work,mode,environment:process.env});
}
