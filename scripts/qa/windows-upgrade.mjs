// A QA-only candidate gate. No downloading, publishing, credentials or user machines.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readdir, stat } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkLegacyUpdater } from './nsis/legacy-updater.mjs';

export const legacy = Object.freeze({ version: '1.20.97', bytes: 119395909,
  sha256: '6820794b15e9cecb7d47ac8e52d97e5eaa9e0ec8772b398824fc2d2774736054',
  guid: 'a4e8c80e-80f2-571c-8caf-7e6f8201fead', appId: 'com.coingram.chat' });

export async function inspectPE(file) {
  const size = (await stat(file)).size;
  const handle = await open(file, 'r');
  try {
    const header = Buffer.alloc(64), pe = Buffer.alloc(6);
    if ((await handle.read(header, 0, 64, 0)).bytesRead !== 64 || header.readUInt16LE(0) !== 0x5a4d) throw Error('Not a Windows executable');
    const offset = header.readUInt32LE(60);
    if (offset < 64 || offset > size-6 || (await handle.read(pe, 0, 6, offset)).bytesRead !== 6 || pe.readUInt32LE(0) !== 0x4550 || ![0x14c,0x8664].includes(pe.readUInt16LE(4))) throw Error('Invalid x86/x64 PE');
  } finally { await handle.close(); }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { bytes: size, sha256: hash.digest('hex') };
}

export function validateInputs({ old, candidate, candidateSha, version, scope }) {
  if (old.bytes !== legacy.bytes || old.sha256 !== legacy.sha256) throw Error('Wrong historical installer');
  if (!/^[a-f0-9]{64}$/i.test(candidateSha) || candidate.sha256 !== candidateSha.toLowerCase() || candidate.sha256 === legacy.sha256) throw Error('Unverified or identical candidate');
  // Refuse to test a downgrade or an ambiguous version string as an upgrade.
  const parse = s => /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(s) && s.split('.').map(Number);
  const next = parse(version), prev = parse(legacy.version);
  if (!next || !(next.map((n,i)=>n-prev[i]).find(n=>n!==0)>0)) throw Error('Candidate version must be newer than baseline');
  if (!['currentuser','allusers'].includes(scope)) throw Error('Invalid install scope');
}

export async function verifyAsar(file, version) {
  const { extractFile } = await import('@electron/asar');
  const pkg = JSON.parse(extractFile(file, 'package.json', false).toString('utf8'));
  if (pkg.name !== 'coingram-chat' || pkg.version !== version || pkg.main !== 'electron-main.cjs') throw Error('Installed app.asar identity/version/entry point mismatch');
  for (const entry of [pkg.main,path.join('dist','index.html')]) if (!extractFile(file,entry,false).length) throw Error('Incomplete installed application payload');
}

// A new install path was known pristine at the start; no residual entries belong here.
export async function assertInstallDirectoryClear(directory, {attempts = 100, delay = 250} = {}) {
  for (let i = 0; i < attempts; i++) {
    try {
      const entry = await lstat(directory);
      if (!entry.isDirectory()) throw Error('Uninstall left a non-directory installation path');
      if ((await readdir(directory)).length === 0) return;
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (i + 1 < attempts) await sleep(delay);
  }
  throw Error('Uninstall left entries in the installation directory; preserve failure evidence in VM');
}

export async function main([mode, baseline, next, candidateSha, version, scope, ...rest]) {
  // Current offline fixture expects the byte-identical unsigned 1.20.97 helper.
  // Never infer its identity from the installed tree, and never execute it here.
  // A future intentionally signed/changed helper needs its own reviewed contract.
  if (mode === '--check-installed-updater') {
    if (!baseline || next !== undefined) throw Error('Expected only the installed payload directory');
    await checkLegacyUpdater(baseline, false);
    return;
  }
  if (mode === '--check-install-removed' && baseline && !next) { await assertInstallDirectoryClear(baseline); return; }
  if (mode === '--check-asar' && next && !candidateSha) { await verifyAsar(baseline, next); return; }
  if (!['--check-files','--run'].includes(mode) || !scope || rest.length) throw Error('Usage: windows-upgrade.mjs --check-files|--run OLD.exe NEXT.exe EXPECTED_NEXT_SHA256 NEXT_VERSION currentuser|allusers');
  const oldFile = path.resolve(baseline), nextFile = path.resolve(next);
  validateInputs({old:await inspectPE(oldFile), candidate:await inspectPE(nextFile), candidateSha, version, scope});
  if (mode === '--check-files') { console.log('Installer bytes verified. No installation or compatibility test was performed.'); return; }
  if (process.platform !== 'win32' || process.env.COINY_DISPOSABLE_QA !== 'fresh-offline-windows-vm') throw Error('Run only in an explicitly disposable offline Windows VM');
  const script = fileURLToPath(new URL('./windows-upgrade.ps1',import.meta.url));
  const args = ['-NoProfile','-NonInteractive','-File',script,'-OldSetup',oldFile,'-NewSetup',nextFile,'-CandidateSha',candidateSha,'-Version',version,'-Scope',scope];
  const p = spawnSync('powershell.exe',args,{stdio:'inherit',timeout:600000,windowsHide:false});
  if (p.error || p.status !== 0) throw Error('Windows upgrade rehearsal failed; discard VM and investigate');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await main(process.argv.slice(2)); } catch(error) { console.error(error.message); process.exitCode = 1; }
}
