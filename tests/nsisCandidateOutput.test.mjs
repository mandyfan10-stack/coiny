import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { publishPreparedOutput as publish } from '../tools/windows-payload-lab/output-transaction.mjs';
async function fixture(t) {
  const parent = await fs.mkdtemp(path.join(tmpdir(), 'Coiny профиль QA '));
  t.after(() => fs.rm(parent, {recursive:true,force:true}));
  return {parent,out:path.join(parent,'QA Ёж [24]')};
}
const names=['QA.txt','sample.exe.sha256','sample.exe'];
const prepare=async stage=>{for (const name of names) await fs.writeFile(path.join(stage,name),name);return 42;};
test('complete build publishes exact filenames and bytes, and cleans private staging',async t=>{
  const {parent,out}=await fixture(t);assert.equal(await publish(out,names,prepare),42);
  for (const n of names) assert.equal(await fs.readFile(path.join(out,n),'utf8'),n);
  assert.deepEqual(await fs.readdir(parent),[path.basename(out)]);
});
test('failed or incomplete build leaves no output',async t=>{
  const {parent,out}=await fixture(t);
  await assert.rejects(publish(out,names,async stage=>{await fs.writeFile(path.join(stage,'sample.exe'),'partial');throw Error('compile failed');}),/compile failed/);
  await assert.rejects(publish(out,names,async()=>{}),/Incomplete/);
  assert.deepEqual(await fs.readdir(parent),[]);
});
test('preexisting and concurrently created directories, including empty ones, survive',async t=>{
  const {parent,out}=await fixture(t);await fs.mkdir(out);
  await assert.rejects(publish(out,names,prepare),/already exists/);await fs.rmdir(out);
  await assert.rejects(publish(out,names,async stage=>{await prepare(stage);await fs.mkdir(out);await fs.writeFile(path.join(out,'память.txt'),'preserve');}),{code:'EEXIST'});
  assert.equal(await fs.readFile(path.join(out,'память.txt'),'utf8'),'preserve');
  assert.deepEqual(await fs.readdir(parent),[path.basename(out)]);
});
test('partial transfer rolls back only its own links, preserving unrelated files',async t=>{
  const {parent,out}=await fixture(t);
  await assert.rejects(publish(out,names,prepare,async(src,dst)=>{
    if (dst.endsWith('.sha256')) {await fs.writeFile(dst,'someone else');}
    await fs.link(src,dst);
  }),{code:'EEXIST'});
  assert.deepEqual(await fs.readdir(out),['sample.exe.sha256']);
  assert.equal(await fs.readFile(path.join(out,'sample.exe.sha256'),'utf8'),'someone else');
  assert.deepEqual(await fs.readdir(parent),[path.basename(out)]);
});
