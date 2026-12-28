// A root-only packaging experiment. The runtime baseline is from c56bde0;
// updating it requires an explicit comparison/review, not an installer rebuild.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const baseline = '79261260f903dcbbba1e1e2acb708ffbc31af4a97e8e84b6de95f24a8f77d59e';
const canonical = a => a && typeof a === 'object'
  ? Array.isArray(a) ? a.map(canonical) : Object.fromEntries(Object.keys(a).sort().map(k => [k,canonical(a[k])])) : a;
export function verifyBaseline(packages, pkg) {
  const runtime = Object.fromEntries(Object.entries(packages).filter(([p,v]) => p && !v.dev));
  assert.deepEqual(pkg.dependencies, packages[''].dependencies, 'Manifest and lock runtime dependencies differ');
  assert.equal(Object.keys(runtime).length,16,'Unexpected runtime package count');
  assert.equal(createHash('sha256').update(JSON.stringify(canonical({deps:pkg.dependencies,packages:runtime}))).digest('hex'), baseline,
    'Runtime dependency metadata differs from approved c56bde0 baseline');
}
export async function verifyGraph(root = fileURLToPath(new URL('../../',import.meta.url))) {
  const lab = path.join(root,'tools','windows-payload-lab');
  for (const dir of ['tools','tools/windows-payload-lab','scripts','scripts/qa','scripts/qa/nsis']) {
    const entry = path.join(root,dir,'node_modules');
    try { await lstat(entry); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    throw Error('A nested node_modules would shadow the audited root installation: '+dir);
  }
  for (const n of ['package-lock.json','npm-shrinkwrap.json','package.json']) {
    try { await lstat(path.join(lab,n)); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    throw Error('Unexpected second packaging manifest/lock: '+n);
  }
  const rootRequire = createRequire(path.join(root,'package.json'));
  const labRequire = createRequire(path.join(lab,'prepare-payload.mjs'));
  const pkg = JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
  const {packages} = JSON.parse(await readFile(path.join(root,'package-lock.json'),'utf8'));
  verifyBaseline(packages, pkg);
  for (const [name,version] of Object.entries({'@electron/packager':'20.3.1','@electron/asar':'4.3.4',resedit:'2.0.3'})) {
    assert.equal(pkg.devDependencies[name],version); assert.equal(packages['node_modules/'+name].version,version);
    assert.equal(labRequire.resolve(name), rootRequire.resolve(name), name+' is not root-resolved');
  }
  assert.ok(!Object.keys(packages).some(p=>/(?:^|\/)node_modules\/(?:electron-builder|electron-winstaller|app-builder-lib)$/.test(p)), 'Retired JavaScript installer tree present');
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await verifyGraph(); console.log('Verified root-only packaging dependencies and 16 unchanged runtime lock records.');
}
