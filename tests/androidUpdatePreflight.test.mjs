import test from 'node:test';
import assert from 'node:assert/strict';
import { baseline, checkIdentity, inspectMetadata } from '../scripts/qa/android-update.mjs';

const badging = "package: name='com.coingram.chat' versionCode='1020099' versionName='1.20.99' compileSdkVersion='36'\nsdkVersion:'24'\ntargetSdkVersion:'36'\n";
const verification = 'Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nNumber of signers: 1\nSigner #1 certificate SHA-256 digest: ' + baseline.signer + '\n';
const read = (manifest = badging, signature = verification) => inspectMetadata(manifest, signature);
const artifact = { sha256: 'a'.repeat(64), bytes: 42 };
const check = (info, version = '1.20.99') => checkIdentity(info, artifact, version);

test('standalone candidate with the same signer, correct package and higher encoded version matches the baseline profile', () => {
  const info = read();
  assert.equal(info.code, 1020099);
  assert.doesNotThrow(() => check(info));
  assert.doesNotThrow(() => check({ ...info, minSdk: 23, targetSdk: 37 }));
});
test('historical mode requires exact independently published bytes and digest, not only the original signer/version', () => {
  assert.doesNotThrow(() => checkIdentity(baseline, baseline, '--baseline'));
  assert.throws(() => checkIdentity(baseline, { ...baseline, bytes: 42 }, '--baseline'), /pinned/);
  assert.throws(() => checkIdentity(baseline, { ...baseline, sha256: artifact.sha256 }, '--baseline'), /pinned/);
});
test('a different valid signing certificate is not an update to installed clients', () => {
  assert.throws(() => check(read(badging, verification.replace(baseline.signer, 'b'.repeat(64)))), /signer differs/);
});
test('old, relabelled, wrong application ID, wrong code, and malformed versions are rejected', () => {
  const info = read();
  assert.throws(() => check({ ...info, package: 'com.example' }), /embedded version/);
  assert.throws(() => check({ ...info, version: '1.20.97' }), /embedded version/);
  assert.throws(() => check({ ...info, code: 1020097 }), /embedded version/);
  for (const tag of ['1.20.97', '1.20.96', '1.20.099', '1.20.1000', '2101.0.0', 'v1.20.99']) assert.throws(() => check(info, tag));
});
test('unsupported minimum/target SDK changes do not silently drop old devices or lower target', () => {
  assert.throws(() => check({ ...read(), minSdk: 25 }), /minimum Android/);
  assert.throws(() => check({ ...read(), targetSdk: 35 }), /target SDK/);
});
test('missing verified v2 signature or ambiguous signer information fails closed', () => {
  for (const text of [verification.replace('Verifies\n',''), verification.replace(': true', ': false'),
    verification.replace('signers: 1','signers: 2'), verification.replace('Signer #1','Signer #2'),
    verification + 'Signer #2 certificate SHA-256 digest: ' + baseline.signer,
    verification.replace('SHA-256', 'SHA-1')]) assert.throws(() => read(badging, text));
});
test('split, debuggable, incomplete, duplicate, or non-numeric metadata does not pass as standalone release', () => {
  for (const text of [badging.replace(" name=", " split='feature' name="), badging + "uses-split:'extra'\n",
    badging + 'application-debuggable\n', badging.replace('sdkVersion:', 'other:'), badging + "sdkVersion:'24'\n",
    badging.replace('1020099', '1020099.0'), badging.replace(" name=", " name='coiny' name=")]) assert.throws(() => read(text));
});
