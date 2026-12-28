import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { publishPreparedOutput } from '../tools/windows-payload-lab/output-transaction.mjs';

const require = createRequire(import.meta.url);
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'coiny-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('modern glob can cancel; a canceled prepared build cleans only its private staging', async (t) => {
  const root = await fixture(t);
  const dir = path.join(root, 'Задача QA [1]');
  await mkdir(dir);
  const neighbor = path.join(dir, 'чужой.txt');
  await writeFile(neighbor, 'retain');
  const { glob } = require('glob');
  assert.deepEqual(await glob('*.txt', { cwd: dir }), ['чужой.txt']);
  await assert.rejects(publishPreparedOutput(path.join(dir, 'candidate'), ['own.txt'], async stage => {
    await writeFile(path.join(stage, 'own.txt'), 'partial');
    await glob('**/*', { cwd: stage, signal: AbortSignal.abort() });
  }), { name: 'AbortError' });
  assert.deepEqual(await readdir(dir), ['чужой.txt']);
  assert.equal(await readFile(neighbor, 'utf8'), 'retain');
});

test('the packager can require modern ASAR and preserve dotfiles, Unicode names and unpacked files', async (t) => {
  const root = await fixture(t);
  const input = path.join(root, 'source');
  await mkdir(input);
  await writeFile(path.join(input, 'index.html'), '<title>Coiny fixture</title>');
  await writeFile(path.join(input, '.hidden'), 'configuration');
  await writeFile(path.join(input, 'привет [1].txt'), 'Unicode content');
  await writeFile(path.join(input, 'addon.node'), 'native fixture');
  const asar = require('@electron/asar');
  const archive = path.join(root, 'app.asar');
  await asar.createPackageWithOptions(input, archive, { unpack: '*.node', dot: true });
  assert.equal(asar.extractFile(archive, 'index.html').toString(), '<title>Coiny fixture</title>');
  assert.equal(asar.extractFile(archive, 'привет [1].txt').toString(), 'Unicode content');
  assert.equal(asar.extractFile(archive, '.hidden').toString(), 'configuration');
  assert.equal(asar.statFile(archive, 'addon.node').unpacked, true);
  assert.equal(await readFile(path.join(root, 'app.asar.unpacked', 'addon.node'), 'utf8'), 'native fixture');
});

test('Windows separators cannot escape the candidate; literal Unicode and bracketed names publish without glob cleanup', async t => {
  const root = await fixture(t), out = path.join(root, 'Сборка QA [1]');
  const keep = 'сосед [1].txt';
  await writeFile(path.join(root, keep), 'unchanged');
  for (const bad of [String.raw`..\сосед [1].txt`, String.raw`C:\QA\oops.exe`, '../elsewhere']) {
    await assert.rejects(publishPreparedOutput(out, [bad], () => assert.fail('invalid name reached prepare')), /output basenames/);
  }
  const names = ['Coiny [1].exe', 'Сведения {x,y}.txt'];
  await publishPreparedOutput(out, names, async stage => {
    for (const n of names) await writeFile(path.join(stage, n), n);
  });
  await assert.rejects(publishPreparedOutput(out, names, () => assert.fail('existing output reached prepare')), /already exists/);
  for (const n of names) assert.equal(await readFile(path.join(out,n),'utf8'), n);
  assert.deepEqual((await readdir(root)).sort(), [path.basename(out),keep].sort());
  assert.equal(await readFile(path.join(root,keep),'utf8'), 'unchanged');
});

test('Pages publishing retains dotfiles and nested assets using only a disposable local repository', { timeout: 30_000 }, async (t) => {
  const root = await fixture(t);
  const input = path.join(root, 'site');
  const bare = path.join(root, 'remote.git');
  await mkdir(path.join(input, 'assets'), { recursive: true });
  await writeFile(path.join(input, 'index.html'), 'fixture site');
  await writeFile(path.join(input, '.nojekyll'), '');
  await writeFile(path.join(input, 'assets', 'entry.js'), 'fixture asset');
  execFileSync('git', ['init', '--bare', '--quiet', bare]);
  const { publish } = require('gh-pages');
  await publish(input, {
    repo: pathToFileURL(bare).href,
    branch: 'gh-pages',
    dotfiles: true,
    user: { name: 'Coiny test', email: 'test@example.invalid' },
    message: 'Local publication fixture',
    silent: true
  });
  const show = (name) => execFileSync('git', ['--git-dir', bare, 'show', `gh-pages:${name}`], { encoding: 'utf8' });
  assert.equal(show('index.html'), 'fixture site');
  assert.equal(show('assets/entry.js'), 'fixture asset');
  assert.equal(show('.nojekyll'), '');
});
