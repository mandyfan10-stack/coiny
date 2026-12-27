import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assemble, checkUnsignedEnvironment, compilerEnvironment, inspectPayload, legacyConfig, legacyGuid, sources } from '../scripts/qa/nsis/assemble.mjs';
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('lab refuses to silently drift from the legacy registry and install contract', () => {
  assert.equal(legacyConfig(pkg), pkg.version);
  assert.equal(legacyGuid, 'a4e8c80e-80f2-571c-8caf-7e6f8201fead');
  for (const [k,v] of [['oneClick',true],['allowToChangeInstallationDirectory',false],['deleteAppDataOnUninstall',true],['guid','different']]) {
    const next = structuredClone(pkg); next.build.nsis[k] = v;
    assert.throws(() => legacyConfig(next), /contract/);
  }
  assert.throws(() => legacyConfig({ ...pkg, version: '4.3.65536' }), /version/i);
});
test('native/template archive pins do not depend on root package install or builder runtime', () => {
  assert.match(sources.compiler.url, /^https:\/\/github\.com\/electron-userland\/electron-builder-binaries\/releases\/download\//);
  assert.match(sources.compiler.hex, /^[0-9a-f]{64}$/);
  assert.equal(Buffer.from(sources.templates.hex, 'hex').toString('base64'), 'lx+KkuCSZHcbECf4R3IAcC9VOFk0+cMUwljO63s5y8yqS1Lw0sRGmjPaWsPwP3zv3ohZYbMhUvjXeiQXXZhJXA==');
});
test('child environments carry neither authentication nor signing/proxy secrets', () => {
  assert.deepEqual(compilerEnvironment({ PATH:'bin', TEMP:'tmp', Lang:'en', GITHUB_TOKEN:'token', WIN_CSC_LINK:'pfx', VITE_STUFF:'backend', HTTPS_PROXY:'secret' },'nsisdir'),
    { PATH:'bin',TEMP:'tmp',Lang:'en',NSISDIR:'nsisdir' });
});
test('unsigned is opt-in and never an auth fallback', async () => {
  assert.doesNotThrow(() => checkUnsignedEnvironment({CSC_IDENTITY_AUTO_DISCOVERY:'false', EXPECT_SIGNED:'false'}));
  for (const name of ['WIN_CSC_LINK','CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD','WINDOWS_CERTIFICATE_BASE64','WINDOWS_CERTIFICATE_PASSWORD','CERT_B64','CERT_PASS','CSC_IDENTITY_AUTO_DISCOVERY','WIN_CSC_IDENTITY_AUTO_DISCOVERY','EXPECT_SIGNED']) {
    assert.throws(() => checkUnsignedEnvironment({ [name]:'set' }), /downgrade/);
  }
  await assert.rejects(assemble({}), /Explicit signing mode/);
  await assert.rejects(assemble({ signing:{mode:'signed'} }), /native signer/);
});
test('source trees or unexpected files cannot become runtime payload', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'coiny-test-layout-'));
  try {
    await mkdir(path.join(dir, 'resources')); await writeFile(path.join(dir, '.env'), 'fake=fixture');
    await assert.rejects(inspectPayload(dir,'43.8.3'), /layout/);
  } finally { await rm(dir, { recursive:true, force:true }); }
});
