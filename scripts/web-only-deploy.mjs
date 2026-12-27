// One-shot website-only release evidence. No network, publishing or credentials
// beyond comparing the public-browser QA/production target values in build jobs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const mainSource = 'b8782b4b2ebb07ed57d92fe6cab9527cbc678581';
export const graphSource = 'c8e6c5065c96fc0f063361684bfa851997f88036';
export const expectedPagesParent = 'fef2784a988dd5ecc41acf5aa77abfcbd90e3298';
export const version = '1.20.98';
const allowed = new Set([
  'package.json', 'package-lock.json', '.github/workflows/web-only-deploy.yml',
  'scripts/web-only-deploy.mjs', 'tests/webOnlyDeploy.test.mjs', 'docs/web-only-deploy.md',
]);
const digest = value => createHash('sha256').update(value).digest('hex');
const git = (args, encoding = 'utf8') => execFileSync('git', args, { encoding, maxBuffer: 40*1024*1024 });
const head = () => git(['rev-parse','HEAD']).trim();

export function assertApprovedSource() {
  git(['merge-base','--is-ancestor',mainSource,'HEAD']);
  assert.ok(git(['diff','--name-only','--no-renames','-z',mainSource,'HEAD'])
    .split('\0').filter(Boolean).every(name => allowed.has(name)), 'Unexpected change from approved main source');
  // Connector promotion may combine the graph and workflow into a new commit.
  // Pin exact manifest+lock content, not the local graph commit object's SHA.
  assert.equal(digest(git(['show','HEAD:package.json'],'buffer')),
    'b7bf064863c815051e3887e7ef5ab55a9f7ce00bcc3696c11c45c5cc4728bd1f','Unreviewed web manifest');
  assert.equal(digest(git(['show','HEAD:package-lock.json'],'buffer')),
    '7f30f5a30b385aa60f40282d439b6ce5b5b083e98ca8f62923f7252a819c9610','Unreviewed web lockfile');
  git(['diff','--exit-code','HEAD','--']);
  assert.equal(JSON.parse(git(['show','HEAD:package.json'])).version,version);
}

export async function fileDigests(root, relative = '') {
  const values = Object.create(null);
  for (const e of (await readdir(path.join(root,relative),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
    assert.ok(!e.name.includes('\\') && !e.name.includes('\n'), 'Invalid artifact path');
    const key = relative ? relative + '/' + e.name : e.name;
    if (e.isDirectory()) Object.assign(values,await fileDigests(root,key));
    else {
      assert.ok(e.isFile(), 'Unexpected non-file in artifact');
      values[key] = digest(await readFile(path.join(root,key)));
    }
  }
  return Object.fromEntries(Object.entries(values));
}

export async function assertNoQaBytes(root, { qaUrl, qaKey, productionUrl, productionKey }) {
  // check-live-qa.mjs targets separately checks canonical refs and public keys.
  const qaRef = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(qaUrl || '')?.[1];
  const prodRef = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(productionUrl || '')?.[1];
  assert.ok(qaRef && prodRef && qaRef !== prodRef && qaKey && productionKey && qaKey !== productionKey,
    'Missing or non-isolated browser configuration');
  const files = await fileDigests(root);
  for (const filename of Object.keys(files)) {
    assert.ok(filename === '.nojekyll' || filename.split('/').every(part=>!part.startsWith('.')),
      'Unexpected hidden production artifact');
    const bytes = await readFile(path.join(root,filename));
    assert.ok(!bytes.includes(qaRef) && !bytes.includes(qaKey), 'Production artifact contains a QA target or key');
  }
  return files;
}

export function evidence(source, files) {
  assert.ok(/^[a-f0-9]{40}$/.test(source));
  assert.ok(files['index.html'] && Object.keys(files).some(f=>f.startsWith('assets/') && f.endsWith('.js')),
    'Missing built website');
  return { version, mainSource, graphSource, source, files };
}

export async function verifyArtifact(root, proof, source) {
  assert.deepEqual(proof,evidence(source,await fileDigests(root)), 'Production artifact does not match build evidence');
}

export async function verifyStage(root, source, proof, built = 'dist') {
  await verifyArtifact(built,proof,source);
  const marker = JSON.parse(await readFile(path.join(root,'.coiny-pages-release.json'),'utf8'));
  assert.deepEqual(marker,{version,source},'Staged release marker does not identify exact build commit');
  const currentAssets = JSON.parse(await readFile(path.join(root,'.coiny-current-assets.json'),'utf8'));
  assert.deepEqual(currentAssets,Object.keys(proof.files).filter(f=>f.startsWith('assets/')).sort(),
    'Staged asset manifest does not describe the production build');
  const actual = await fileDigests(root);
  assert.equal(actual['.nojekyll'],digest(''),'Missing or nonempty Pages .nojekyll');
  for (const [file,hash] of Object.entries(proof.files)) {
    if (file !== 'index.html' && file !== '.nojekyll')
      assert.equal(actual[file],hash,'Staged production file changed');
  }
  const originalIndex = (await readFile(path.join(built,'index.html'),'utf8')).replace(/<!-- deploy-timestamp:.*?-->\s*$/m,'');
  const stagedIndex = await readFile(path.join(root,'index.html'),'utf8');
  assert.ok(stagedIndex.startsWith(originalIndex + '\n') &&
    /^<!-- deploy-timestamp: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z -->\n$/.test(stagedIndex.slice(originalIndex.length+1)),
    'Staged index changed except deployment timestamp');
  for (const name of Object.keys(actual)) assert.ok(Object.hasOwn(proof.files,name) ||
    ['.coiny-pages-release.json','.coiny-current-assets.json','.nojekyll'].includes(name) ||
    name.startsWith('assets/'),'Unexpected file in staged website');
  return actual;
}

function validAsset(name) {
  return typeof name === 'string' && name.startsWith('assets/') && !name.includes('\\')
    && name.split('/').every(part=>part && part !== '.' && part !== '..');
}
export function verifyRetainedAssets(actual, produced, parent) {
  const historical = new Map();
  for (const commit of git(['rev-list','--max-count=12',parent]).trim().split(/\s+/)) {
    const hasManifest = git(['ls-tree','--name-only',commit,'--','.coiny-current-assets.json']).trim();
    const members = hasManifest ? JSON.parse(git(['show',commit + ':.coiny-current-assets.json'])) :
      git(['ls-tree','-r','-z','--name-only',commit,'--','assets/']).split('\0').filter(Boolean);
    assert.ok(Array.isArray(members) && members.every(validAsset),'Invalid historical asset inventory');
    for (const name of members) {
      if (historical.has(name)) continue;
      historical.set(name,digest(git(['show',commit + ':' + name],'buffer')));
    }
  }
  for (const [name,oldHash] of historical) {
    assert.equal(actual[name],oldHash,'Missing, changed or conflicting historical asset');
    if (Object.hasOwn(produced,name)) assert.equal(produced[name],oldHash,'Hashed asset collision');
  }
  for (const name of Object.keys(actual)) if (name.startsWith('assets/') && !Object.hasOwn(produced,name))
    assert.ok(historical.has(name),'Unexpected retained asset');
}

async function verifyCommit(commit, source, proof) {
  const actual = await verifyStage('dist-pages',source,proof);
  assert.equal(git(['show','-s','--format=%P',commit]).trim(),expectedPagesParent,'Staging commit parent changed');
  verifyRetainedAssets(actual,proof.files,expectedPagesParent);
  const files = git(['ls-tree','-r','-z','--name-only',commit]).split('\0').filter(Boolean);
  assert.deepEqual(files.sort(),Object.keys(actual).sort(),'Staging git tree contents differ');
  for (const file of files) assert.equal(digest(git(['show',commit + ':' + file], 'buffer')),actual[file],
    'Staging git tree bytes differ');
  console.log('Verified exact staged Git tree, parent, marker and every file digest.');
  console.log('Staged index SHA256: ' + actual['index.html']);
  console.log('Staged asset-manifest SHA256: ' + actual['.coiny-current-assets.json']);
}

async function main(mode, commit) {
  assertApprovedSource();
  const source = head();
  if (mode === 'source') return;
  if (mode === 'seal') {
    const files = await assertNoQaBytes('dist',{
      qaUrl:process.env.QA_SUPABASE_URL, qaKey:process.env.QA_SUPABASE_PUBLISHABLE_KEY,
      productionUrl:process.env.VITE_SUPABASE_URL, productionKey:process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    });
    assert.ok(['VITE_MOCK','VITE_FORCE_MOCK','VITE_ALLOW_MOCK'].every(n=>process.env[n] === 'false'),
      'Production mock modes must be explicitly disabled');
    await writeFile('web-build-proof.json',JSON.stringify(evidence(source,files))+'\n',{flag:'wx'});
    return;
  }
  const proof = JSON.parse(await readFile('web-build-proof.json','utf8'));
  if (mode === 'verify') await verifyArtifact('dist',proof,source);
  else if (mode === 'commit' && /^[a-f0-9]{40}$/.test(commit || '')) await verifyCommit(commit,source,proof);
  else throw new Error('Expected source|seal|verify|commit');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  // Errors can involve a production artifact or key. Never dump raw values.
  try { await main(process.argv[2],process.argv[3]); } catch {
    console.error('Web-only source, artifact or staging verification failed.');
    process.exitCode = 1;
  }
}
