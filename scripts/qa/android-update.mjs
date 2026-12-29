// Read-only, opt-in artifact preflight. It never uses adb, keys, a device or a network.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// GitHub release v1.20.97, APK asset 705647649. Only public identity data.
export const baseline = Object.freeze({
  package: 'com.coingram.chat', version: '1.20.97', code: 1020097, minSdk: 24, targetSdk: 36,
  bytes: 6638231, sha256: '5f587c64ca85ca433597cd383531d26bc3cd9503bf5c501f127b6daab479aa5f',
  signer: '19101b261bbfaf860d4209a9232b91c25797656d285f1a158a2340515bbd50d8'
});

function exactlyOne(matches, label) {
  if (matches.length !== 1) throw Error('Missing or ambiguous ' + label);
  return matches[0][1];
}

export function inspectMetadata(badging, verified) {
  const pkg = exactlyOne([...badging.matchAll(/^package: ([^\r\n]+)$/gm)], 'package row');
  const field = name => exactlyOne([...pkg.matchAll(new RegExp("(?:^| )" + name + "='([^']*)'(?= |$)", 'g'))], name);
  const number = (text, label) => {
    if (!/^(?:0|[1-9]\d*)$/.test(text) || !Number.isSafeInteger(Number(text))) throw Error('Invalid ' + label);
    return Number(text);
  };
  if (/(?:^| )split=/.test(pkg) || /^uses-split:/m.test(badging)) throw Error('Split APK not supported by this standalone preflight');
  if (/^application-debuggable(?:\s|$)/m.test(badging)) throw Error('Debuggable APK is not a release candidate');
  const sdk = name => number(exactlyOne([...badging.matchAll(new RegExp("^" + name + ":'([0-9]+)'$", 'gm'))], name), name);
  if (!/^Verifies$/m.test(verified) || !/^Verified using v2 scheme [^\r\n]*: true$/m.test(verified))
    throw Error('Expected verified APK Signature Scheme v2 for the API 24 baseline');
  const n = exactlyOne([...verified.matchAll(/^Number of signers: ([0-9]+)$/gm)], 'verified signer count');
  const signers = [...verified.matchAll(/^Signer #(\d+) certificate SHA-256 digest: ([0-9a-f]{64})$/gmi)];
  if (n !== '1' || signers.length !== 1 || signers[0][1] !== '1') throw Error('Expected one verified APK signing certificate');
  return { package: field('name'), version: field('versionName'), code: number(field('versionCode'), 'versionCode'),
    minSdk: sdk('sdkVersion'), targetSdk: sdk('targetSdkVersion'), signer: signers[0][2].toLowerCase() };
}

function versionCode(version) {
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/.test(version)) throw Error('Expected canonical MAJOR.MINOR.PATCH with minor/patch below 1000');
  const [major, minor, patch] = version.split('.').map(Number);
  const code = major * 1_000_000 + minor * 1000 + patch;
  if (!Number.isSafeInteger(code) || code <= 0 || code > 2_100_000_000) throw Error('Unsupported Android versionCode');
  return code;
}

export function checkIdentity(info, artifact, expected) {
  const old = expected === '--baseline';
  if (old && (artifact.sha256 !== baseline.sha256 || artifact.bytes !== baseline.bytes)) throw Error('Not the pinned published baseline APK');
  const wanted = old ? baseline.version : expected;
  const code = versionCode(wanted);
  if (!old && code <= baseline.code) throw Error('Candidate version must increase over the installed baseline');
  if (info.package !== baseline.package || info.version !== wanted || info.code !== code) throw Error('APK package name / embedded version does not match expected release');
  if (info.signer !== baseline.signer) throw Error('Verified signer differs from installed v1.20.97; this preflight does not approve signing-key rotation');
  if (info.minSdk < 1 || info.minSdk > baseline.minSdk || info.targetSdk < baseline.targetSdk || info.targetSdk < info.minSdk)
    throw Error('Candidate raises the minimum Android version or lowers the target SDK');
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw Error('SDK tool failed: ' + (r.error?.message || r.stderr.trim() || r.status));
  return r.stdout.replace(/\r\n/g, '\n');
}

export async function inspectApk(dir, file, expected) {
  const apk = resolve(file), size = (await stat(apk)).size;
  const hash = createHash('sha256'); for await (const chunk of createReadStream(apk)) hash.update(chunk);
  const artifact = { bytes: size, sha256: hash.digest('hex') };
  const sdk = resolve(dir);
  const verified = run('java', ['-jar', join(sdk, 'lib', 'apksigner.jar'), 'verify', '--verbose', '--print-certs', apk]);
  const badging = run(join(sdk, process.platform === 'win32' ? 'aapt.exe' : 'aapt'), ['dump', 'badging', apk]);
  const info = inspectMetadata(badging, verified);
  checkIdentity(info, artifact, expected);
  return { ...artifact, ...info };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [dir, apk, expected, ...extra] = process.argv.slice(2);
    if (!dir || !apk || !expected || extra.length) throw Error('Usage: android-update.mjs BUILD_TOOLS_DIR APK_FILE --baseline|MAJOR.MINOR.PATCH');
    console.log(JSON.stringify(await inspectApk(dir, apk, expected), null, 2));
    console.log('Read-only artifact check only. No installation, runtime or data migration was tested.');
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
