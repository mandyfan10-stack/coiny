import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertNoQaBytes, evidence, fileDigests, verifyArtifact, verifyStage } from '../scripts/web-only-deploy.mjs';

const workflow = await readFile(new URL('../.github/workflows/web-only-deploy.yml',import.meta.url),'utf8');
test('one-shot web flow validates all gates before non-production candidate branch write',()=>{
  assert.match(workflow,/branches:\s*\n\s*- deploy\/web-v1\.20\.98-20261227/);
  assert.match(workflow,/npm audit --audit-level=low/);
  assert.match(workflow,/npm audit --omit=dev --audit-level=low/);
  assert.match(workflow,/COINY_MANDATORY_LIVE_E2E: 'true'/);
  assert.match(workflow,/needs: \[production-web, main-evidence\]/);
  assert.match(workflow,/PAGES_STAGE_ONLY: '1'/);
  assert.match(workflow,/git push origin "\$candidate:\$STAGING_REF"/);
  assert.doesNotMatch(workflow,/--force-with-lease|git push.*gh-pages|gh release|cap:sync|electron:build/);
  assert.ok(workflow.includes('52105546208') && workflow.includes('coiny-production-pages-promotion'));
});

test('public artifact evidence rejects QA leakage, changed bytes, and wrong staged identity', async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'coiny-web-proof-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const built=path.join(root,'dist'), staged=path.join(root,'dist-pages');
  await mkdir(path.join(built,'assets'),{recursive:true});
  await writeFile(path.join(built,'index.html'),'<html>production</html>');
  const asset=path.join(built,'assets','entry.js');
  const cfg={productionUrl:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',productionKey:'sb_publishable_prod',
    qaUrl:'https://bbbbbbbbbbbbbbbbbbbb.supabase.co',qaKey:'sb_publishable_qa'};
  await writeFile(asset,cfg.qaKey);
  await assert.rejects(assertNoQaBytes(built,cfg),/QA target or key/);
  await writeFile(asset,cfg.productionUrl);
  const source='a'.repeat(40);
  const proof=evidence(source,await assertNoQaBytes(built,cfg));
  await verifyArtifact(built,proof,source);
  await cp(built,staged,{recursive:true});
  await writeFile(path.join(staged,'.nojekyll'),'');
  await writeFile(path.join(staged,'.coiny-pages-release.json'),JSON.stringify({version:'1.20.98',source}));
  await writeFile(path.join(staged,'.coiny-current-assets.json'),'["assets/entry.js"]');
  await writeFile(path.join(staged,'index.html'),'<html>production</html>\n<!-- deploy-timestamp: 2026-12-27T00:00:00.000Z -->\n');
  await verifyStage(staged,source,proof,built);
  await writeFile(path.join(staged,'assets','entry.js'),'changed');
  await assert.rejects(verifyStage(staged,source,proof,built),/Staged production file changed/);
  await writeFile(asset,'altered');
  await assert.rejects(verifyArtifact(built,proof,source),/match build evidence/);
  assert.ok(Object.keys(await fileDigests(built)).includes('assets/entry.js'));
});
