import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir,mkdtemp,writeFile,readdir,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { productionEnvironment, PRODUCTION_PROMOTION_READY, requireProductionApproval, signingPlan } from '../tools/windows-payload-lab/release-plan.mjs';
import { oldRelease, restoreLegacyUpdater, sha256 } from '../scripts/qa/nsis/legacy-updater.mjs';
import { nativeSigning } from '../tools/windows-payload-lab/native-signer.mjs';

const version='1.20.98';
const fakeProd='abcdefghijklmnopqrst', fakeQa='zyxwvutsrqponmlkjihg';
const release = {
  CI:'true',GITHUB_REF_TYPE:'tag',GITHUB_REF_NAME:'v'+version,GITHUB_REPOSITORY:'mandyfan10-stack/coiny',
  VITE_SUPABASE_URL:'https://'+fakeProd+'.supabase.co', QA_SUPABASE_URL:'https://'+fakeQa+'.supabase.co',
  COINY_PRODUCTION_SUPABASE_REF:fakeProd,VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fake',
  VITE_TENOR_API_KEY:'synthetic-gif-key',GITHUB_TOKEN:'synthetic-token',
  VITE_SUPABASE_SERVICE_KEY:'must-not-cross',WIN_CSC_KEY_PASSWORD:'synthetic-password',QA_E2E_PASSWORD_A:'private',
};
test('offline production env builder is strictly tag/project/public-key scoped and cannot fall back to mock', () => {
  const clean=productionEnvironment(release,version);
  assert.equal(clean.VITE_ALLOW_MOCK,'false');
  assert.equal(clean.VITE_SUPABASE_URL,release.VITE_SUPABASE_URL);
  for (const k of ['GITHUB_TOKEN','WIN_CSC_KEY_PASSWORD','VITE_SUPABASE_SERVICE_KEY','QA_E2E_PASSWORD_A','QA_SUPABASE_URL']) assert.ok(!(k in clean));
  for (const patch of [
    {CI:'false'}, {GITHUB_REF_NAME:'v1.0.0'}, {GITHUB_REF_TYPE:'branch'},{GITHUB_REPOSITORY:'other/coiny'},
    {VITE_SUPABASE_URL:release.QA_SUPABASE_URL}, {VITE_SUPABASE_URL:'https://an-alias.example'},
    {COINY_PRODUCTION_SUPABASE_REF:fakeQa}, {VITE_SUPABASE_PUBLISHABLE_KEY:'sb_secret_x'},
    {VITE_MOCK:'true'}, {VITE_FORCE_MOCK:'1'}, {VITE_E2EE_V2_ENABLED:'true'}, {VITE_GITHUB_REPO:'other/repo'},
    {VITE_TENOR_API_KEY:''},
  ]) assert.throws(()=>productionEnvironment({...release,...patch},version));
});
test('unsigned is explicit and signed expects the exact configured leaf and explicit local PFX', ()=>{
  assert.deepEqual(signingPlan({EXPECT_SIGNED:'false',CSC_IDENTITY_AUTO_DISCOVERY:'false'}),{mode:'unsigned-qa'});
  const valid={EXPECT_SIGNED:'true',EXPECT_THUMBPRINT:'a'.repeat(40),WIN_CSC_LINK:'C:\\Work\\sample.pfx', WIN_CSC_KEY_PASSWORD:'fake', CSC_IDENTITY_AUTO_DISCOVERY:'false'};
  assert.equal(signingPlan(valid).thumbprint,valid.EXPECT_THUMBPRINT);
  for (const patch of [
    {EXPECT_SIGNED:''}, {EXPECT_THUMBPRINT:'bad'}, {WIN_CSC_LINK:''}, {WIN_CSC_KEY_PASSWORD:''},
    {WIN_CSC_LINK:'\\\\remote\\share\\cert.pfx'}, {CSC_IDENTITY_AUTO_DISCOVERY:'true'}, {EXPECT_SIGNED:'false'},
  ]) assert.throws(()=>signingPlan({...valid,...patch}));
  assert.throws(()=>signingPlan({EXPECT_SIGNED:'false',EXPECT_THUMBPRINT:'a'.repeat(40)}),/certificate pin/);
});
test('no environment flag, native platform or apparent signer can bypass production readiness', ()=>{
  assert.equal(PRODUCTION_PROMOTION_READY,false);
  assert.throws(()=>requireProductionApproval('win32'),/native upgrade/);
  assert.throws(()=>nativeSigning({mode:'signed'}),/native upgrade/);
});
test('old historical fixture cannot substitute unrelated updater metadata or arbitrary executable',async()=>{
  const base=await mkdtemp(path.join(tmpdir(),'coiny-old-fixture-'));
  try {
    const old=path.join(base,'old'), payload=path.join(base,'payload');
    await mkdir(path.join(old,'resources'),{recursive:true}); await mkdir(path.join(payload,'resources'),{recursive:true});
    await writeFile(path.join(old,'resources/app-update.yml'),'not pinned');
    await writeFile(path.join(old,'resources/elevate.exe'),'arbitrary executable');
    await assert.rejects(restoreLegacyUpdater({payload,extractedOld:old}),/pin mismatch/);
    const config='owner: mandyfan10-stack\nrepo: coiny\nprovider: github\nupdaterCacheDirName: coingram-chat-updater\n';
    assert.equal(sha256(config),oldRelease.configSha256);
    await writeFile(path.join(old,'resources/app-update.yml'),config);
    await assert.rejects(restoreLegacyUpdater({payload,extractedOld:old}),/pin mismatch/);
    assert.deepEqual(await readdir(path.join(payload,'resources')),[]);
  } finally {await rm(base,{recursive:true,force:true});}
});
