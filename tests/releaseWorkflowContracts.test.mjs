import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';

const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');

test('release workflow runs for semantic version tags', () => {
  assert.match(workflow, /tags:\s*\n\s*- 'v\*\.\*\.\*'/);
  assert.match(workflow, /npm run release:verify -- "\$GITHUB_REF_NAME"/);
});

test('ordinary and annotated git tags are accepted', () => {
  assert.doesNotMatch(workflow, /git verify-tag/);
  assert.match(workflow, /git rev-parse --verify "refs\/tags\/\$\{GITHUB_REF_NAME\}\^\{commit\}"/);
});

test('signed Android APK is a required release artifact', () => {
  assert.match(workflow, /Build signed Android APK/);
  assert.match(workflow, /"\$APKSIGNER" verify --verbose/);
  assert.match(workflow, /release\/\*\.apk/);
  assert.match(workflow, /Required Android APK is missing or empty/);
});

test('Electron EXE is a required release artifact', () => {
  assert.match(workflow, /Build Windows installer/);
  assert.match(workflow, /release\/\*\.exe/);
  assert.match(workflow, /Required Electron EXE is missing or empty/);
});

test('release is published only after both installers and deployment succeed', () => {
  assert.match(workflow, /needs:\s*\n\s*- android\s*\n\s*- windows\s*\n\s*- deploy/);
  assert.match(workflow, /gh release create "\$GITHUB_REF_NAME" "\$\{files\[@\]\}"/);
  assert.match(workflow, /--verify-tag/);
  assert.match(workflow, /--generate-notes/);
});

test('release validation runs only live E2E specs', () => {
  assert.match(workflow, /npx playwright test[\s\S]*two-user-call\.spec\.mjs[\s\S]*two-user-read-receipt\.spec\.mjs[\s\S]*reaction-drawer-layout\.spec\.mjs/);
  const liveStep = workflow.match(/- name: Run mandatory live E2E[\s\S]*?(?=\n\s*- name:)/)?.[0] ?? '';
  assert.doesNotMatch(liveStep, /lazy-loading|profile-rewards|message-send|npm run test:e2e/);
});

test('release validation serializes access to shared live E2E accounts', () => {
  const validateJob = workflow.match(/\n  validate:[\s\S]*?(?=\n  [a-z][\w-]*:)/)?.[0] ?? '';
  assert.match(validateJob, /concurrency:\s*\n\s*group: coingram-live-e2e-shared-accounts/);
  assert.match(validateJob, /cancel-in-progress: false/);
});

// Exercise the actual Ubuntu workflow shell locally. The fake gh records argv;
// these fixtures never contact GitHub or execute an installer.
function stepShell(name) {
  const section = workflow.split(`      - name: ${name}\n`)[1]?.split(/\n(?:      - name:|  \w+:)/)[0];
  assert.ok(section?.includes('        run: |\n'), `Missing shell step: ${name}`);
  return section.split('        run: |\n')[1].replace(/^          /gm, '');
}
const onLinux = { skip: process.platform !== 'linux' };
const apk = 'CoinGram-1.20.97-android.apk';
const exe = 'CoinGram-Setup-1.20.97.exe';

test('Android checksum verifies next to downloaded APK without a release subdirectory', onLinux, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'coiny-apk-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const built = join(dir, 'android/app/build/outputs/apk/release');
  await mkdir(built, { recursive: true });
  await writeFile(join(built, 'app-release.apk'), 'synthetic Android package');
  const step = stepShell('Verify and package APK');
  assert.match(step, /\nVERSION=/);
  const pkg = spawnSync('bash', ['-euc', step.slice(step.indexOf('\nVERSION='))], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_REF_NAME: 'v1.20.97' }
  });
  assert.equal(pkg.status, 0, pkg.stderr);
  const check = spawnSync('sha256sum', ['-c', apk + '.sha256'], { cwd: join(dir, 'release'), encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});

test('release uploads only intact, version-matched installer/checksum pairs', onLinux, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'coiny-downloads-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const downloads = join(dir, 'release-assets');
  await mkdir(downloads);
  const digest = name => createHash('sha256').update(name).digest('hex');
  for (const name of [apk, exe]) {
    await writeFile(join(downloads, name), name);
    // Windows PowerShell produces CRLF, Android produces LF.
    await writeFile(join(downloads, name + '.sha256'), `${digest(name)}  ${name}${name === exe ? '\r\n' : '\n'}`);
  }
  await writeFile(join(downloads, 'unrelated-old.exe'), 'leftover');
  const invoke = exists => spawnSync('bash', ['-euc', [
    'gh() { if [[ $2 == view ]]; then [[ $EXISTS == yes ]]; else printf "%s\\n" "$@"; fi; }',
    stepShell('Publish assets'),
  ].join('\n')], { cwd: dir, encoding: 'utf8', env: { ...process.env, EXISTS: exists, GITHUB_REF_NAME: 'v1.20.97', GITHUB_REPOSITORY: 'fixture/coiny' } });
  for (const [exists, command] of [['no', 'create'], ['yes', 'upload']]) {
    if (exists === 'yes') await writeFile(join(downloads, 'UNSIGNED-SMARTSCREEN-WARNING.txt'), 'fixture warning');
    const result = invoke(exists);
    assert.equal(result.status, 0, result.stderr);
    const args = result.stdout.trim().split('\n');
    assert.ok(args.includes(command));
    assert.equal(args.includes('UNSIGNED-SMARTSCREEN-WARNING.txt'), exists === 'yes');
    for (const name of [apk, exe, apk + '.sha256', exe + '.sha256']) assert.ok(args.some(arg => basename(arg) === name));
    assert.ok(!args.some(arg => basename(arg) === 'unrelated-old.exe'));
  }
  await writeFile(join(downloads, exe), 'changed');
  assert.notEqual(invoke('no').status, 0);
  await writeFile(join(downloads, exe), exe);
  await writeFile(join(downloads, apk + '.sha256'), `${digest(apk)}  release/${apk}\n`);
  assert.notEqual(invoke('yes').status, 0);
  await unlink(join(downloads, apk + '.sha256'));
  assert.notEqual(invoke('no').status, 0);
});
