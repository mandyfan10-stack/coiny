import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Published SHA-256 from the installed official electron@43.8.3 checksums.json.
// Update deliberately alongside the project Electron pin, not from caller input.
export const runtime = Object.freeze({
  version: '43.8.3',
  zip: 'electron-v43.8.3-win32-x64.zip',
  sha256: '98efbd2d1c7bd44150c0aa800cd9ac5fefcefd2d44fd94958a95d6744d86c6de',
});
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function labManifest(pkg) {
  assert.equal(pkg.name, 'coingram-chat', 'Do not change the Electron profile identity');
  assert.equal(pkg.main, 'electron-main.cjs');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.build?.productName, 'Coiny');
  assert.equal(pkg.build?.appId, 'com.coingram.chat');
  assert.equal(pkg.devDependencies?.electron, runtime.version, 'Review and pin the new runtime');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  // Do not add productName here: legacy runtime manifest has name coingram-chat.
  return { name: pkg.name, version: pkg.version, type: pkg.type, main: pkg.main };
}

// All metadata that packager would otherwise infer from an ancestor package.json.
// The official v1.20.97 Coiny.exe retained Electron's original CompanyName
// "GitHub, Inc." in VERSIONINFO. Preserve that resource, not a publisher claim:
// it is independent of the app manifest, app ID and any Authenticode signer.
export function labPackagerMetadata(manifest) {
  return {
    name: 'Coiny', executableName: 'Coiny', appVersion: manifest.version, electronVersion: runtime.version,
    win32metadata: { ProductName: 'Coiny', CompanyName: 'GitHub, Inc.' },
  };
}

export function verifyZip(digest, declared) {
  assert.equal(declared?.[runtime.zip], runtime.sha256, 'Unexpected official npm checksum');
  assert.equal(digest, runtime.sha256, 'Wrong Electron Windows archive');
}

export function noDotEnv(names) {
  for (const name of names) {
    if (/^\.env(?:$|\.)/.test(name) && name !== '.env.example')
      throw new Error('Use a clean checkout without local env files for this isolated lab');
  }
}

export function viteEnvironment(host) {
  const clean = { VITE_ALLOW_MOCK: 'true', NODE_ENV: 'production' };
  const allowed = new Set(['path','systemroot','windir','temp','tmp','tmpdir','comspec','pathext','localappdata','home','userprofile']);
  for (const [k,v] of Object.entries(host)) if (allowed.has(k.toLowerCase())) clean[k] = v;
  return clean;
}

export function verifyIntegrityEntry(entries, expectedHeaderDigest) {
  const matching = entries.filter(e => e.type === 'INTEGRITY' && e.id === 'ELECTRONASAR');
  assert.equal(matching.length, 1, 'Expected one ASAR integrity resource in Coiny.exe');
  assert.deepEqual(JSON.parse(Buffer.from(matching[0].bin).toString('utf8')), [
    { file: 'resources\\app.asar', alg: 'SHA256', value: expectedHeaderDigest },
  ]);
}
