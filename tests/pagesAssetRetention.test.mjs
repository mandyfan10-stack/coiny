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
  await fs.writeFile(path.join(release,'package.json'), '{"version":"1.0.0"}');
  git(release, 'add', 'package.json');
  git(release, '-c', 'user.name=Local test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Fixture source');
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

test('actual publisher cannot replace a newer release or a same-version different commit', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'coiny-release-promotion-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const bare = path.join(temp, 'remote.git'), cwd = path.join(temp, 'source');
  await fs.mkdir(cwd);
  const local = { ...process.env, GITHUB_ACTIONS: 'false', GITHUB_TOKEN: '', BUILD_FIRST:'0', PAGES_STAGE_ONLY:'0',
    CACHE_DIR:path.join(temp,'cache'), GIT_ALLOW_PROTOCOL:'file', GIT_TERMINAL_PROMPT:'0',
    GIT_AUTHOR_NAME:'Test', GIT_AUTHOR_EMAIL:'local@example.invalid', GIT_COMMITTER_NAME:'Test', GIT_COMMITTER_EMAIL:'local@example.invalid' };
  const git=(dir,...args)=>execFileSync('git',args,{cwd:dir,env:local,encoding:'utf8',stdio:'pipe'}).trim();
  git(temp,'init','--bare',bare);
  git(cwd,'init','-b','main');
  git(cwd,'remote','add','origin',new URL('file://'+bare).href);
  await fs.mkdir(path.join(cwd,'scripts'));
  await fs.copyFile(deploymentScript,path.join(cwd,'scripts/deploy-pages.mjs'));
  await fs.copyFile(new URL('../scripts/check-pages-parent.cjs',import.meta.url),path.join(cwd,'scripts/check-pages-parent.cjs'));
  await fs.mkdir(path.join(cwd,'node_modules'));
  await fs.symlink(await fs.realpath(new URL('../node_modules/gh-pages',import.meta.url)),path.join(cwd,'node_modules/gh-pages'),'dir');
  await fs.mkdir(path.join(cwd,'dist'));
  git(cwd,'config','user.name','Local test'); git(cwd,'config','user.email','local@example.invalid');
  const prepare=async(version,body)=>{
    await fs.writeFile(path.join(cwd,'package.json'),JSON.stringify({version,description:body}));
    git(cwd,'add','package.json'); git(cwd,'commit','-m',body);
    await fs.writeFile(path.join(cwd,'dist/index.html'),body);
  };
  const publish=()=>execFileSync(process.execPath,['scripts/deploy-pages.mjs'],{cwd,env:local,stdio:'pipe'});
  await prepare('1.20.98','late candidate while Pages branch is absent');
  git(cwd,'tag','v1.20.99');
  git(cwd,'push','origin','refs/tags/v1.20.99');
  assert.throws(publish,/Superseded Pages bootstrap release/);
  assert.throws(()=>git(bare,'rev-parse','--verify','refs/heads/gh-pages'));
  await prepare('1.20.99','new release'); publish();
  const head=git(bare,'rev-parse','gh-pages');
  assert.equal(JSON.parse(git(bare,'show','gh-pages:.coiny-pages-release.json')).version,'1.20.99');
  await prepare('1.20.98','late previous release'); assert.throws(publish,/Superseded Pages release/);
  await prepare('1.20.99','different commit same tag'); assert.throws(publish,/Superseded Pages release/);
  assert.equal(git(bare,'rev-parse','gh-pages'),head);
  await prepare('1.20.100','compatible rollback in a new verified release'); publish();
  assert.match(git(bare,'show','gh-pages:index.html'),/^compatible rollback/);
});

test('Pages compare-and-swap refuses a parent changed since staging', async t => {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'coiny-parent-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:temp,encoding:'utf8'}).trim();
  git('init','-b','gh-pages');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-m','one');
  const previous=git('rev-parse','HEAD');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-m','two');
  const hook=new URL('../scripts/check-pages-parent.cjs',import.meta.url);
  const invoke=expected=>execFileSync(process.execPath,['-e','require(process.argv[1])({cwd:process.cwd()})',hook.pathname],{cwd:temp,stdio:'pipe',env:{...process.env,COINY_EXPECTED_PAGES_PARENT:expected}});
  assert.throws(()=>invoke(previous),/Pages changed during staging/);
  invoke(git('rev-parse','HEAD'));
});
