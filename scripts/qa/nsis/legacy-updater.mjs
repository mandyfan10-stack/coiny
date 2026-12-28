// Public byte-level compatibility fixture from Coiny's immutable v1.20.97 setup.
// No executable is downloaded or run by this module; the untrusted input is
// copied only after matching an independently recorded digest.
import { createHash } from 'node:crypto';
import { readFile, lstat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const oldRelease = Object.freeze({
  url: 'https://github.com/mandyfan10-stack/coiny/releases/download/v1.20.97/CoinGram-Setup-1.20.97.exe',
  sha256: '6820794b15e9cecb7d47ac8e52d97e5eaa9e0ec8772b398824fc2d2774736054',
  helperSha256: '9b1fbf0c11c520ae714af8aa9af12cfd48503eedecd7398d8992ee94d1b4dc37',
  configSha256: '8932210fb7f20496044ccfa005d2b81a74fa1797cd224624665095cbfe8080a8',
  licenseSha256: '5154e165bd6c2cc0cfbcd8916498c7abab0497923bafcd5cb07673fe8480087d',
});
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
async function checkedFile(file, digest, maxBytes) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('Invalid public legacy updater resource');
  const bytes = await readFile(file);
  if (sha256(bytes) !== digest) throw new Error('Legacy updater resource pin mismatch');
  return bytes;
}
export async function restoreLegacyUpdater({ payload, extractedOld }) {
  // Preserve the actual legacy helper for compatibility testing only.
  const source = path.join(extractedOld,'resources'), target = path.join(payload,'resources');
  const config = await checkedFile(path.join(source,'app-update.yml'), oldRelease.configSha256, 4096);
  const helper = await checkedFile(path.join(source,'elevate.exe'), oldRelease.helperSha256, 2 * 1024 * 1024);
  // Electron's license contents are still identical to the published release.
  await checkedFile(path.join(payload,'LICENSE'), oldRelease.licenseSha256, 64 * 1024);
  await writeFile(path.join(target,'app-update.yml'), config, { flag:'wx' });
  await writeFile(path.join(target,'elevate.exe'), helper, { flag:'wx' });
}
export async function checkLegacyUpdater(payload, signed = false) {
  const resources = path.join(payload, 'resources');
  await checkedFile(path.join(resources, 'app-update.yml'), oldRelease.configSha256, 4096);
  const helper = path.join(resources, 'elevate.exe');
  if (!signed) await checkedFile(helper, oldRelease.helperSha256, 2 * 1024 * 1024);
  // For signed images, original bytes are checked before signing; OS trust +
  // exact leaf pin and a separately verified post-sign snapshot are mandatory.
}

// Unlike restoreLegacyUpdater, the manual QA variant never requests or reads
// the old EXE. This is the complete, public 96-byte v1.20.97 configuration.
export const manualUpdateConfig = 'owner: mandyfan10-stack\nrepo: coiny\nprovider: github\nupdaterCacheDirName: coingram-chat-updater\n';
export async function addManualUpdateConfig(payload) {
  if (sha256(manualUpdateConfig) !== oldRelease.configSha256) throw new Error('Public metadata pin mismatch');
  await checkedFile(path.join(payload,'LICENSE'), oldRelease.licenseSha256, 64 * 1024);
  const target = path.join(payload,'resources');
  await requireHelperAbsent(target);
  await writeFile(path.join(target,'app-update.yml'), manualUpdateConfig, {flag:'wx'});
}
async function requireHelperAbsent(dir) {
  try { await lstat(path.join(dir,'elevate.exe')); }
  catch (e) { if (e.code === 'ENOENT') return; throw e; }
  throw new Error('Manual QA payload must omit elevate.exe');
}
export async function checkManualUpdate(payload) {
  const dir = path.join(payload,'resources');
  await requireHelperAbsent(dir);
  await checkedFile(path.join(dir,'app-update.yml'),oldRelease.configSha256,4096);
}
