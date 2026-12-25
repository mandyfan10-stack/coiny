import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const deploymentScript = new URL('../scripts/deploy-pages.mjs', import.meta.url);

test('Pages staging keeps recent lazy-loaded chunks but does not renew retired chunks', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'coiny-pages-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const bare = path.join(temp, 'remote.git');
  const previous = path.join(temp, 'previous');
  const release = path.join(temp, 'release');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git(temp, 'init', '--bare', bare);
  await fs.mkdir(previous);
  await fs.mkdir(release);
  const manifest = '.coiny-current-assets.json';
  git(previous, 'init', '-b', 'gh-pages');
  git(previous, 'config', 'user.name', 'Local test');
  git(previous, 'config', 'user.email', 'local-test@example.invalid');
  await fs.mkdir(path.join(previous, 'assets'));
  await fs.writeFile(path.join(previous, 'index.html'), 'initial');
  await fs.writeFile(path.join(previous, 'assets', 'retired.js'), 'retired');
  await fs.writeFile(path.join(previous, manifest), '["assets/retired.js"]\n');
  git(previous, 'add', '.');
  git(previous, 'commit', '-m', 'Initial Pages build');
  await fs.writeFile(path.join(previous, 'index.html'), 'previous');
  await fs.writeFile(path.join(previous, 'assets', 'previous.js'), 'retained');
  await fs.writeFile(path.join(previous, manifest), '["assets/previous.js"]\n');
  git(previous, 'add', '.');
  git(previous, 'commit', '-m', 'Second Pages build');
  git(previous, 'push', bare, 'gh-pages');

  git(release, 'init', '-b', 'main');
  git(release, 'remote', 'add', 'origin', bare);
  await fs.mkdir(path.join(release, 'scripts'));
  await fs.copyFile(deploymentScript, path.join(release, 'scripts', 'deploy-pages.mjs'));
  await fs.mkdir(path.join(release, 'dist', 'assets'), { recursive: true });
  await fs.writeFile(path.join(release, 'dist', 'index.html'), 'current');
  await fs.writeFile(path.join(release, 'dist', 'assets', 'current.js'), 'current');
  execFileSync(process.execPath, ['scripts/deploy-pages.mjs'], {
    cwd: release,
    env: { ...process.env, BUILD_FIRST: '0', PAGES_STAGE_ONLY: '1', PAGES_KEEP_COMMITS: '1' },
    stdio: 'pipe'
  });

  const artifact = path.join(release, 'dist-pages');
  // upload-artifact omits hidden files, including public/.nojekyll, from dist.
  // Recreate only the public Pages marker on staging, not every hidden file.
  assert.equal(await fs.readFile(path.join(artifact, '.nojekyll'), 'utf8'), '');
  assert.equal(await fs.readFile(path.join(artifact, 'assets', 'previous.js'), 'utf8'), 'retained');
  assert.equal(await fs.readFile(path.join(artifact, 'assets', 'current.js'), 'utf8'), 'current');
  await assert.rejects(fs.access(path.join(artifact, 'assets', 'retired.js')), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(artifact, manifest), 'utf8')), ['assets/current.js']);
  assert.match(await fs.readFile(path.join(artifact, 'index.html'), 'utf8'), /^current\n/);
  assert.equal(String(git(bare, 'show', 'gh-pages:index.html')), 'previous');
});
