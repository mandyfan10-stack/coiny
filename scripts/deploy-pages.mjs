/**
 * Stage and publish Vite dist/ while keeping recent builds' hashed assets.
 * Open tabs can lazy-load their original JS after a new HTML version ships.
 * BUILD_FIRST=1 builds before deployment; PAGES_STAGE_ONLY=1 never pushes.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
const stagingDir = path.join(root, 'dist-pages');
const assetManifest = '.coiny-current-assets.json';
const pagesRef = 'refs/heads/gh-pages';
const keepCommits = Number(process.env.PAGES_KEEP_COMMITS || 12);
if (!Number.isInteger(keepCommits) || keepCommits < 1 || keepCommits > 50) {
  throw new Error('PAGES_KEEP_COMMITS must be an integer from 1 to 50');
}

function git(args, options = {}) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', ...options });
}

function isAsset(rel) {
  return typeof rel === 'string' && rel.startsWith('assets/') && !rel.includes('\\')
    && rel.split('/').every(part => part && part !== '.' && part !== '..');
}

function listCurrentAssets(base, directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return listCurrentAssets(base, file);
    if (!entry.isFile()) return [];
    return [path.relative(base, file).split(path.sep).join('/')];
  });
}

function listPublishedAssets(commit) {
  const hasManifest = spawnSync('git', ['cat-file', '-e', `${commit}:${assetManifest}`], {
    cwd: root, stdio: 'ignore'
  }).status === 0;
  if (hasManifest) {
    const files = JSON.parse(git(['show', `${commit}:${assetManifest}`]));
    if (!Array.isArray(files) || !files.every(isAsset)) throw new Error('Invalid Pages asset manifest');
    return files;
  }
  // Existing deployments predate the manifest. Use their actual assets once,
  // but do not record retained historical assets in the new build's manifest.
  return git(['ls-tree', '-r', '-z', '--name-only', commit, '--', 'assets/'])
    .split('\0').filter(isAsset);
}

if (process.env.BUILD_FIRST === '1') {
  execFileSync(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build'], {
    cwd: root, stdio: 'inherit'
  });
}
if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  throw new Error('dist/index.html missing: run npm run build first');
}

fs.rmSync(stagingDir, { recursive: true, force: true });
fs.cpSync(distDir, stagingDir, { recursive: true });
// Release artifacts exclude hidden files. Pages must serve these prebuilt files
// as-is even when the downloaded dist no longer contains public/.nojekyll.
fs.writeFileSync(path.join(stagingDir, '.nojekyll'), '');
const builtAssets = listCurrentAssets(stagingDir, path.join(stagingDir, 'assets')).sort();
fs.writeFileSync(path.join(stagingDir, assetManifest), JSON.stringify(builtAssets) + '\n');

const existingBranch = spawnSync('git', ['ls-remote', '--exit-code', 'origin', pagesRef], {
  cwd: root, stdio: ['ignore', 'ignore', 'inherit']
});
if (existingBranch.status === 0) {
  // Release checkout is shallow and may have no origin/gh-pages tracking ref.
  git(['fetch', '--no-tags', `--depth=${keepCommits}`, 'origin', pagesRef], { stdio: 'inherit' });
  const commits = git(['rev-list', `--max-count=${keepCommits}`, 'FETCH_HEAD']).trim().split(/\s+/).filter(Boolean);
  let restored = 0;
  for (const commit of commits) {
    for (const rel of listPublishedAssets(commit)) {
      const dest = path.join(stagingDir, rel);
      if (fs.existsSync(dest)) continue;
      const content = git(['show', `${commit}:${rel}`], { encoding: 'buffer', maxBuffer: 40 * 1024 * 1024 });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
      restored += 1;
    }
  }
  console.log(`Preserved ${restored} historical asset file(s) for cache-safe deploys.`);
} else if (existingBranch.status !== 2) {
  // Do not publish a cache-breaking partial release after a network/auth error.
  throw new Error('Could not read the previous Pages branch');
}

const indexPath = path.join(stagingDir, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8').replace(/<!-- deploy-timestamp:.*?-->\s*$/m, '');
fs.writeFileSync(indexPath, `${html}\n<!-- deploy-timestamp: ${new Date().toISOString()} -->\n`);

if (process.env.PAGES_STAGE_ONLY !== '1') {
  const args = [path.join(root, 'node_modules/gh-pages/bin/gh-pages.js'), '-t', '-d', stagingDir, '-x'];
  if (process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY) {
    args.push('-r', `https://x-access-token:${process.env.GITHUB_TOKEN}@github.com/${process.env.GITHUB_REPOSITORY}.git`);
  }
  // Do not print a command line that could include an Actions credential.
  const published = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (published.status !== 0) throw new Error('GitHub Pages publishing failed');
  console.log('GitHub Pages deploy finished.');
}
