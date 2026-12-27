import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reactionProgress } from './e2e/reaction-diagnostics.mjs';

test('reaction breadcrumbs survive interruption and retries, without accepting arbitrary data', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'reaction-stages-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const attempt = reactionProgress(dir, 0);
  await attempt('recipient-setup');
  await attempt('open-chat');
  await assert.rejects(() => attempt('untrusted diagnostic text'));
  assert.throws(() => reactionProgress(dir, '../bad'));
  await reactionProgress(dir, 1)('recipient-setup');
  const read = async n => JSON.parse(await readFile(join(dir, `progress-${n}.json`), 'utf8'));
  assert.deepEqual(await read(0), {stages:['recipient-setup','open-chat']});
  assert.deepEqual(await read(1), {stages:['recipient-setup']});
});
