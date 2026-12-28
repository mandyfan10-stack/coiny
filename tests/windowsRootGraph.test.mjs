import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { verifyBaseline, verifyGraph } from '../scripts/qa/check-windows-root-graph.mjs';

const root = new URL('../', import.meta.url);
test('current root resolves pinned payload tools and retains exact runtime graph', async () => { await verifyGraph(); });
test('a runtime metadata change is rejected even when package counts and versions match', async () => {
  const {packages}=JSON.parse(await readFile(new URL('package-lock.json',root)));
  const pkg=JSON.parse(await readFile(new URL('package.json',root)));
  packages['node_modules/lottie-web'].integrity += 'x'; assert.throws(()=>verifyBaseline(packages,pkg),/metadata differs/);
});
test('the candidate default desktop build fails closed before production inputs are read', async () => {
  const {scripts}=JSON.parse(await readFile(new URL('package.json',root)));
  assert.equal(scripts['electron:build'],'node tools/windows-payload-lab/release-candidate.mjs --production');
  const result=spawnSync(process.execPath,['tools/windows-payload-lab/release-candidate.mjs','--production'],{cwd:root,encoding:'utf8'});
  assert.equal(result.status,1); assert.match(result.stderr,/Production packaging blocked: native upgrade/);
});
