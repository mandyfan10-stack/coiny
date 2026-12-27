import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyWindowsSignature } from '../scripts/verify-windows-signature.mjs';

const script = fileURLToPath(new URL('../scripts/verify-windows-signature.mjs', import.meta.url));
const fingerprint = '0abc'.repeat(10);
const signed = { expectedSigned: 'true', status: 'Valid', signerThumbprint: fingerprint, expectedThumbprint: fingerprint.toUpperCase() };
const unsigned = { expectedSigned: 'false', status: 'NotSigned', signerThumbprint: '', expectedThumbprint: '' };

test('only an OS-valid signature from the configured signer passes signed mode', () => {
  assert.equal(verifyWindowsSignature(signed), 'signed');
  for (const status of ['HashMismatch', 'NotTrusted', 'UnknownError', 'NotSigned', undefined]) {
    assert.throws(() => verifyWindowsSignature({ ...signed, status }));
  }
  for (const wrong of ['f'.repeat(40), '', null]) {
    assert.throws(() => verifyWindowsSignature({ ...signed, signerThumbprint: wrong }));
  }
  assert.throws(() => verifyWindowsSignature({ ...signed, signerThumbprint: '', expectedThumbprint: '' }));
});
test('unsigned builds are explicitly distinguished from invalid or unexpected signatures', () => {
  assert.equal(verifyWindowsSignature(unsigned), 'unsigned');
  assert.equal(verifyWindowsSignature({ ...unsigned, expectedThumbprint: null }), 'unsigned');
  for (const bad of [{ status: 'HashMismatch' }, { status: 'Valid' }, { signerThumbprint: fingerprint }, { expectedSigned: '' }, { expectedThumbprint: fingerprint }]) {
    assert.throws(() => verifyWindowsSignature({ ...unsigned, ...bad }));
  }
});
test('release CLI succeeds and fails closed on the same JSON input path used on Windows', () => {
  for (const [result, exit] of [[signed, 0], [unsigned, 0], [{ ...signed, status: 'NotTrusted' }, 1], [null, 1]]) {
    assert.equal(spawnSync(process.execPath, [script], { input: JSON.stringify(result) }).status, exit);
  }
  assert.equal(spawnSync(process.execPath, [script], { input: 'not json' }).status, 1);
});
test('release uses the certificate loaded for signing and checks the staged EXE before attestation', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /thumbprint=\$\(\$cert\.Thumbprint\)/);
  assert.match(workflow, /EXPECT_THUMBPRINT: \$\{\{ steps\.win_cert\.outputs\.thumbprint \}\}/);
  const a = workflow.indexOf('Get-AuthenticodeSignature -LiteralPath $target -ErrorAction Stop');
  const b = workflow.indexOf('node scripts/verify-windows-signature.mjs', a);
  const c = workflow.indexOf('if ($LASTEXITCODE -ne 0) { throw', b);
  assert.ok(a > 0 && b > a && c > b && workflow.indexOf('- name: Attest Windows release artifacts') > c);
});
