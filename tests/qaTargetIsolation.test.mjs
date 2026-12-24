import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/check-live-qa.mjs', import.meta.url));
const ref = 'abcdefghijklmnopqrst';
const prodRef = 'zyxwvutsrqponmlkjihg';
const fixture = {
  VITE_SUPABASE_URL: `https://${ref}.supabase.co`,
  PROD_SUPABASE_URL: `https://${prodRef}.supabase.co`,
  VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fakeQaFixture',
  PROD_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fakeProdFixture',
};
const accounts = Object.fromEntries(['A','B'].flatMap(s => ['USER','PASSWORD','ENCRYPTION_PASSWORD'].map(n => [`E2E_${n}_${s}`, `fixture_${n}_${s}`])));
const run = (mode, env, cwd) => spawnSync(process.execPath, [cli, mode], { cwd, env, encoding:'utf8' });
const jwt = (ref, role) => 'x.' + Buffer.from(JSON.stringify({ ref, role })).toString('base64url') + '.x';

test('target preflight accepts distinct hosted QA and production with public keys', () => {
  for (const key of [fixture.VITE_SUPABASE_PUBLISHABLE_KEY, jwt(ref,'anon')]) {
    const result = run('targets', {...fixture, VITE_SUPABASE_PUBLISHABLE_KEY:key});
    assert.equal(result.status, 0, result.stderr);
  }
});
test('target preflight rejects absent or ambiguous environments, shared/privileged keys and remote/mock override before any E2E', () => {
  const cases = [
    ...Object.keys(fixture).map(n => ({ [n]:'' })),
    ...[fixture.PROD_SUPABASE_URL + '/', 'https://qa.example.test', fixture.VITE_SUPABASE_URL + '/path', fixture.VITE_SUPABASE_URL + '?x', 'http://127.0.0.1:54321', fixture.VITE_SUPABASE_URL + ':444'].map(url => ({VITE_SUPABASE_URL:url})),
    ...[fixture.PROD_SUPABASE_PUBLISHABLE_KEY, 'sb_secret_doNotEcho', 'your-supabase-publishable-key', jwt(ref,'service_role'), jwt(prodRef,'anon')].map(key => ({VITE_SUPABASE_PUBLISHABLE_KEY:key})),
    {E2E_BASE_URL:'https://example.test'}, {VITE_MOCK:'1'}, {VITE_FORCE_MOCK:'true'}, {VITE_ALLOW_MOCK:'true'}
  ];
  for (const diff of cases) {
    const result = run('targets', {...fixture,...diff});
    assert.equal(result.status, 1, JSON.stringify(Object.keys(diff)));
    assert.doesNotMatch(result.stderr, /doNotEcho|sb_publishable_fake|https:\/\/|abcdefghijklmnopqrst|zyxwvutsrqponmlkjihg/);
  }
});
test('config requires two distinct test accounts and all six account values', () => {
  assert.equal(run('accounts',accounts).status, 0);
  for (const name of Object.keys(accounts)) {
    assert.equal(run('accounts',{...accounts, [name]:' '}).status, 1, name);
  }
  assert.equal(run('accounts',{...accounts, E2E_USER_B:'  ' + accounts.E2E_USER_A.toUpperCase()}).status, 1);
});
test('artifact guard reads emitted HTML and JS; a stale/wrong bundle fails', () => {
  const dir=mkdtempSync(join(tmpdir(),'coiny-target-'));
  try {
    mkdirSync(join(dir,'dist','assets'), {recursive:true});
    writeFileSync(join(dir,'dist','index.html'), fixture.VITE_SUPABASE_URL);
    const asset=join(dir,'dist','assets','app.js');
    for (const [url, key, expected] of [[fixture.PROD_SUPABASE_URL,fixture.VITE_SUPABASE_PUBLISHABLE_KEY,1],[fixture.VITE_SUPABASE_URL,fixture.PROD_SUPABASE_PUBLISHABLE_KEY,1],[fixture.VITE_SUPABASE_URL,fixture.VITE_SUPABASE_PUBLISHABLE_KEY,0]]) {
      writeFileSync(asset, JSON.stringify({url,key}));
      assert.equal(run('artifact',fixture,dir).status,expected);
    }
    writeFileSync(join(dir,'dist','index.html'), fixture.PROD_SUPABASE_URL);
    assert.equal(run('artifact',fixture,dir).status,1);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
const read = file => readFileSync(new URL('../.github/workflows/'+file+'.yml',import.meta.url),'utf8');
const job = (file, name) => read(file).split('\n  '+name+':\n')[1]?.split(/\n  [a-z][\w-]*:\n/)[0] || '';
test('live jobs have only staging build settings; production refs are scoped to the comparison step', () => {
  for (const [file,name] of [['release','validate'],['ci','live-e2e']]) {
    const content = job(file,name);
    assert.ok(content.includes('VITE_SUPABASE_URL: ${{ secrets.QA_SUPABASE_URL }}'));
    assert.ok(content.includes('VITE_SUPABASE_PUBLISHABLE_KEY: ${{ secrets.QA_SUPABASE_PUBLISHABLE_KEY }}'));
    assert.match(content, /PROD_SUPABASE_URL: .*\n.*PROD_SUPABASE_PUBLISHABLE_KEY: .*\n *run: node scripts\/check-live-qa\.mjs targets/);
    assert.match(content, /E2E_BASE_URL: ''/);
    const guard = content.indexOf('mjs targets'), build = content.indexOf('mjs artifact'), login = content.indexOf('mjs accounts');
    assert.ok(guard>=0 && build>guard && login>build && content.indexOf('npx playwright test')>login);
    assert.doesNotMatch(content, /VITE_SUPABASE_(?:URL|PUBLISHABLE_KEY): \$\{\{ secrets\.VITE|production-web-dist|continue-on-error/);
  }
});
test('web, Android and Windows rebuild with production settings only; Pages uploads only production output', () => {
  for (const name of ['production-web','android','windows']) {
    const content = job('release',name);
    assert.match(content, /needs: validate/);
    assert.ok(content.includes('VITE_SUPABASE_URL: ${{ secrets.VITE_SUPABASE_URL }}'));
    assert.ok(content.includes('VITE_SUPABASE_PUBLISHABLE_KEY: ${{ secrets.VITE_SUPABASE_PUBLISHABLE_KEY }}'));
    assert.match(content, /mjs artifact/);
    assert.doesNotMatch(content,/secrets\.QA_|E2E_USER|E2E_PASSWORD/);
  }
  assert.match(job('release','production-web'),/mjs artifact[\s\S]*name: production-web-dist\s*path: dist/);
  assert.match(job('release','deploy'),/needs: production-web[\s\S]*name: production-web-dist\s*path: dist/);
});
