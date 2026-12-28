// Read-only evidence, not a production gate. Run only on the two data files
// specified in UPDATER-PROVENANCE.md. Never load or execute archived app code.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const [asar, templates, ...extra] = process.argv.slice(2);
assert.ok(asar && templates && !extra.length, 'Expected historical app.asar and pinned app-builder-lib npm archive');
const digest = (data, alg = 'sha256') => createHash(alg).update(data).digest('hex');
async function pinned(file, alg, hash, max) {
  const stat = await lstat(file);
  assert.ok(stat.isFile() && stat.size <= max, 'Expected a regular pinned input within size bound');
  const bytes = await readFile(file);
  assert.equal(digest(bytes, alg), hash, 'Evidence input digest mismatch');
  return bytes;
}
const bytes = await pinned(asar, 'sha256', '975e1ccb79e684c68409eeda8ccd1f77f1d4091e748c97b6cd70e7211c29b0ca', 55355796);
const archive = await pinned(templates, 'sha512', '971f8a92e09264771b1027f8477200702f55385934f9c314c258ceeb7b39cbccaa4b52f0d2c4469a33da5ac3f03f7cefde885961b32152f8d77a24175d98495c', 32 << 20);
const start = 8 + bytes.readUInt32LE(4), end = 16 + bytes.readUInt32LE(12);
assert.ok(end <= start && start <= bytes.length);
const files = new Map();
function inspect(entries, prefix = '') {
  for (const [name, e] of Object.entries(entries)) {
    const file = prefix + name;
    if (e.files) { inspect(e.files, file + '/'); continue; }
    assert.ok(!e.unpacked && !e.link);
    const offset = Number(e.offset);
    assert.ok(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(e.size) && e.size >= 0 && start + offset + e.size <= bytes.length);
    files.set(file, bytes.subarray(start + offset, start + offset + e.size));
  }
}
inspect(JSON.parse(bytes.toString('utf8', 16, end)).files);
assert.equal(files.size, 5051);
const sources = [...files].filter(([name]) => /\.(?:[mc]?js|json|html)$/.test(name));
assert.equal(sources.length, 2594);
for (const [name, source] of sources) assert.doesNotMatch(source.toString(), /electron-updater|autoUpdater|elevate\.exe|app-update\.yml/i, name);
const pkg = JSON.parse(files.get('package.json'));
assert.equal(pkg.main,'electron-main.cjs');
const main = files.get(pkg.main).toString().replaceAll('\r\n','\n');
assert.equal(digest(main), '82519414924f0e5ea098747b86787a1814aed04ebbfc290428ffb29fc0d38c2f'); // v1.20.97 git object contents with LF
assert.match(main, /setWindowOpenHandler/); assert.match(main, /shell\.openExternal\(url\)/);
const renderer = files.get('dist/assets/index-CWZrRPgA.js').toString();
assert.ok(renderer.includes('https://api.github.com/repos/mandyfan10-stack/coingram-chat/releases/latest'));
assert.match(renderer, /\.html_url;.{0,80}downloadUrl:/);
assert.match(renderer, /href:.{0,30}downloadUrl.{0,165}Скачать обновление/);
const tar = member => execFileSync('tar',['-xzOf','-', 'package/'+member], {input:archive,encoding:'utf8'});
const list = execFileSync('tar',['-tzf','-'], {input:archive,encoding:'utf8'}).split(/\r?\n/);
const nsis = list.filter(name=>/^package\/templates\/nsis\/.*\.ns[hi]$/.test(name));
assert.equal(nsis.length,20);
for (const name of nsis) assert.doesNotMatch(tar(name.slice(8)), /elevate\.exe|app-update\.yml/i,name);
assert.match(tar('templates/nsis/multiUserUi.nsh'),/!insertmacro UAC_RunElevated/);
assert.match(tar('templates/nsis/include/UAC.nsh'),/UAC::_ 0/);
assert.match(tar('templates/nsis/include/installUtil.nsh'),/ExecWait[^\n]*\/KEEP_APP_DATA/);
assert.match(tar('out/targets/nsis/nsisUtil.js'),/isPackElevateHelper === false && target\.options\.perMachine === true/);
console.log('Verified manual update path in pinned v1.20.97 ASAR (5051 files; 2594 JS, JSON or HTML) and 20 pinned installer source templates. Static evidence only; no installer was run.');
