import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { verifyArchivedPayload } from '../scripts/qa/nsis/verify-archive-readback.mjs';

test('reader verifies nested payload bytes and checks the exact supplemental inventory',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'nsis-qa-readback ')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const key='resources/файл.dat', payload=path.join(dir,key), helper='Uninstall Coiny.exe';
  await mkdir(path.dirname(payload)); await writeFile(payload,'sample'); await writeFile(path.join(dir,helper),'fixture');
  const manifest={[key]:createHash('sha256').update('sample').digest('hex')};
  assert.deepEqual(await verifyArchivedPayload(dir,manifest,[helper]),{payload:1,supplemental:1});
  await assert.rejects(verifyArchivedPayload(dir,manifest,[key]),/overlap/);
  await assert.rejects(verifyArchivedPayload(dir,manifest,[]),/Unexpected archive entry/);
  await assert.rejects(verifyArchivedPayload(dir,manifest,[helper,'missing']),/Missing archive entry/);
  await writeFile(payload,'different'); await assert.rejects(verifyArchivedPayload(dir,manifest,[helper]),/Archive payload mismatch/);
});
