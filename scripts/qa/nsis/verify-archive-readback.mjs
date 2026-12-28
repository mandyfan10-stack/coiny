// Independent byte comparison of a freshly extracted QA installer. Never runs it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { oldRelease } from './legacy-updater.mjs';

export const supplemental = Object.freeze(['StdUtils.dll','System.dll','UAC.dll','WinShell.dll','modern-wizard.bmp','nsDialogs.dll','nsExec.dll']
  .map(name => '$PLUGINSDIR/'+name).concat('Uninstall Coiny.exe'));
// x86-unicode plugin bytes and stock Wizard/win.bmp from the fixed compiler
// archive. Do not infer this independent allowlist from the installer itself.
const pinnedSupplemental = Object.freeze({
  'StdUtils.dll':'b72e9013a6204e9f01076dc38dabbf30870d44dfc66962adbf73619d4331601e',
  'System.dll':'996645d7f16a6294babb6da83478062aed7b72318d7a51b66e90ab5d3edc51a5',
  'UAC.dll':'2f7f8fc05dc4fd0d5cda501b47e4433357e887bbfed7292c028d99c73b52dc08',
  'WinShell.dll':'9be85b986ea66a6997dde658abe82b3147ed2a1a3dcb784bb5176f41d22815a6',
  'modern-wizard.bmp':'3ad2dc318056d0a2024af1804ea741146cfc18cc404649a44610cbf8b2056cf2',
  'nsDialogs.dll':'715a9b58de0995d1a08384c522ad9af210e2791aaf8e87a6c07bfe72ebfd2cb5',
  'nsExec.dll':'3a101fa91d4e8831dfb748a1e345ab74fd4a551e64254710bdf53972ba9b473c',
});
export function manualSupplemental(uninstallerDigest) {
  assert.match(uninstallerDigest,/^[a-f0-9]{64}$/,'Invalid independent detached uninstaller digest');
  assert.notEqual(uninstallerDigest,oldRelease.helperSha256, 'Unexpected old helper as uninstaller');
  return {...Object.fromEntries(Object.entries(pinnedSupplemental).map(([k,v])=>['$PLUGINSDIR/'+k,v])),
    'Uninstall Coiny.exe':uninstallerDigest};
}

export function assertManualInventory(manifest) {
  assert.equal(Object.keys(manifest).length,76,'Unexpected pinned manual QA inventory count');
  assert.equal(manifest['resources/app-update.yml'],oldRelease.configSha256);
  assert.deepEqual(Object.keys(manifest).filter(n=>n.startsWith('resources/')).sort(),['resources/app-update.yml','resources/app.asar']);
  for (const name of ['Coiny.exe','resources/app.asar']) assert.ok(Object.hasOwn(manifest,name));
  assert.ok(!Object.keys(manifest).some(n=>/(?:^|[/\\])elevate\.exe$/i.test(n)),'Manual QA must omit elevate.exe');
  assert.ok(!Object.values(manifest).includes(oldRelease.helperSha256), 'Historical helper bytes in manual QA manifest');
}
// These are two builds of the *same* checkout and build inputs, not an
// expected match to an old release's different application bundle.
export function compareQaInventories(legacy, manual) {
  assertManualInventory(manual);
  assert.equal(Object.keys(legacy).length,77,'Expected distinct historical-mode baseline');
  const {'resources/elevate.exe':helper, ...common} = legacy;
  assert.equal(helper,oldRelease.helperSha256,'Invalid baseline elevate.exe pin');
  assert.deepEqual(common,manual,'Only the exact historical helper may differ between the two built payloads');
}
export async function verifyArchivedPayload(directory, manifest, extras = supplemental) {
  assert.ok((await lstat(directory)).isDirectory(),'Expected extraction directory');
  const inventory = new Map(Object.entries(manifest));
  assert.ok(inventory.size && [...inventory.values()].every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)), 'Invalid payload digest manifest');
  const expected = new Set([...inventory.keys(),...extras]);
  assert.equal(expected.size,inventory.size+extras.length,'Archive extras must not overlap payload');
  const seen = new Set();
  async function visit(base) {
    for (const e of await readdir(path.join(directory,base), { withFileTypes:true })) {
      const key = base ? base+'/'+e.name : e.name;
      if (e.isDirectory()) { await visit(key); continue; }
      assert.ok(e.isFile() && expected.has(key),'Unexpected archive entry: '+key);
      seen.add(key);
      if (inventory.has(key)) {
        const h = createHash('sha256');
        for await (const chunk of createReadStream(path.join(directory,key))) h.update(chunk);
        assert.equal(h.digest('hex'),inventory.get(key),'Archive payload mismatch: '+key);
      }
    }
  }
  await visit('');
  for (const n of expected) assert.ok(seen.has(n),'Missing archive entry: '+n);
  return {payload:inventory.size, supplemental:extras.length};
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const manual = args[0] === '--manual-no-helper-qa';
  const [dir, manifestPath, ...extra] = manual ? args.slice(1) : args;
  assert.ok(dir && manifestPath && (manual ? extra.length <= 1 : !extra.length),'Expected an extraction directory and verified QA manifest');
  const manifest = JSON.parse(await readFile(manifestPath,'utf8'));
  if (manual) {
    assertManualInventory(manifest);
    if (extra.length) compareQaInventories(JSON.parse(await readFile(extra[0],'utf8')),manifest);
  }
  else {
    assert.equal(Object.keys(manifest).length,77,'Unexpected pinned payload inventory count');
    assert.equal(manifest['resources/app-update.yml'],oldRelease.configSha256);
    assert.equal(manifest['resources/elevate.exe'],oldRelease.helperSha256);
    for (const n of ['Coiny.exe','resources/app.asar']) assert.ok(Object.hasOwn(manifest,n));
  }
  if (manual) {
    const evidence = JSON.parse(await readFile(path.join(path.dirname(manifestPath),'QA-DETACHED-UNINSTALLER.json'),'utf8'));
    const additions = manualSupplemental(evidence.sha256);
    // Compare the archived uninstaller with the standalone compiler output
    // and the seven static assets with independently pinned upstream bytes.
    assert.equal(Object.keys({...manifest,...additions}).length,84,'Supplemental and app entries overlap');
    await verifyArchivedPayload(dir,{...manifest,...additions},[]);
    console.log('Verified 76 payload digests and all 8 installer-only digests, including separate UAC plugin and detached uninstaller. No installer ran.');
  } else {
    const result = await verifyArchivedPayload(dir,manifest);
    console.log('Verified '+result.payload+' archived payload digests and '+result.supplemental+' expected installer-only files. No installer ran.');
  }
}
