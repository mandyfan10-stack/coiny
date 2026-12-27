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
  const [dir, manifestPath, ...extra] = process.argv.slice(2);
  assert.ok(dir && manifestPath && !extra.length,'Expected an extraction directory and verified QA manifest');
  const manifest = JSON.parse(await readFile(manifestPath,'utf8'));
  assert.equal(Object.keys(manifest).length,77,'Unexpected pinned payload inventory count');
  assert.equal(manifest['resources/app-update.yml'],oldRelease.configSha256);
  assert.equal(manifest['resources/elevate.exe'],oldRelease.helperSha256);
  for (const n of ['Coiny.exe','resources/app.asar']) assert.ok(Object.hasOwn(manifest,n));
  const result = await verifyArchivedPayload(dir,manifest);
  console.log('Verified '+result.payload+' archived payload digests and '+result.supplemental+' expected installer-only files. No installer ran.');
}
