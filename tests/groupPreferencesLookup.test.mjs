import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createClient } from '@supabase/supabase-js';
import { saveGroupPreference } from '../src/services/groupSettingsPatch.js';

const makeClient = fetch => createClient('http://127.0.0.1:9999', 'fixture-public', {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch },
});
const ok = object => new Response(JSON.stringify(object), { status: 200, headers: { 'Content-Type': 'application/json' } });

test('concurrent independent clients patch one field at a time without overwriting a winning edit', async () => {
  let row = { allow_media: true, only_admins_can_post: false, future_key: 42 };
  let reads = 0, writes = 0, conflicts = 0, release;
  const gate = new Promise(r => { release = r; });
  const fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.searchParams.get('id'), 'eq.group-one');
    if (init.method === 'GET') {
      const current = structuredClone(row);
      if (++reads === 2) release();
      await gate;
      return ok({ settings: current });
    }
    assert.equal(init.method, 'PATCH');
    ++writes;
    const expected = JSON.parse(url.searchParams.get('settings').slice(3));
    if (JSON.stringify(expected) !== JSON.stringify(row)) { ++conflicts; return ok([]); }
    row = JSON.parse(init.body).settings;
    return ok([{ settings: row }]);
  };
  await Promise.all([
    saveGroupPreference(makeClient(fetch), 'group-one', 'only_admins_can_post', true),
    saveGroupPreference(makeClient(fetch), 'group-one', 'allow_media', false)
  ]);
  assert.equal(conflicts, 1);
  assert.equal(writes, 3);
  assert.deepEqual(row, { allow_media: false, only_admins_can_post: true, future_key: 42 });
});

test('update gives an actionable failure after persistent conflicts without unconditional overwrite', async () => {
  let writes = 0;
  const client = makeClient(async (input, init) => {
    if (init.method === 'GET') return ok({ settings: null });
    assert.equal(new URL(input).searchParams.get('settings'), 'is.null');
    ++writes;
    return ok([]);
  });
  await assert.rejects(saveGroupPreference(client, 'group-one', 'allow_media', true), /повторите/);
  assert.equal(writes, 4);
  await assert.rejects(saveGroupPreference(client, 'group-one', 'not_a_preference', true), /Некорректная/);
});

test('abandoned session does not issue pending preference write', async () => {
  let active = true;
  const client = makeClient(async (_, init) => {
    assert.equal(init.method, 'GET');
    active = false;
    return ok({ settings: {} });
  });
  assert.equal(await saveGroupPreference(client, 'group-one', 'allow_media', true, () => active), null);
});

test('exact username survives 10 partial matches, limit, duplicates, excluded owner and stable ordering', async () => {
  const match = { id: 'target', username: 'exact_1', display_name: 'Same' };
  const partials = Array.from({ length: 10 }, (_, n) => ({ id: String(n), username: 'aexact_1' + n, display_name: 'Other' }));
  const requests = [];
  const client = makeClient(async input => {
    const url = new URL(input), p = url.searchParams;
    assert.equal(p.get('id'), 'neq.self');
    assert.equal(p.get('order'), 'username.asc,id.asc');
    requests.push(p.toString());
    if (p.get('username') === 'eq.exact_1') return ok([match]);
    if (p.has('username')) return ok(partials);
    return ok([match]);
  });
  const src = await readFile(new URL('../src/services/chatService.js', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(src.replaceAll('import.meta.env', 'testEnvironment'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, testEnvironment: {}, require: name =>
    name.includes('supabaseClient') ? { supabase: client, isSupabaseConfigured: true }
      : name.includes('mockOnlyBots') ? { isMockOnlyBotProfile: () => false } : {}
  });
  const found = await exports.chatService.searchProfiles(' @EXACT_1 ', 'self', 10);
  assert.equal(requests.length, 3);
  assert.equal(found.length, 10);
  assert.equal(found[0].id, 'target');
  assert.equal(found.filter(profile => profile.id === 'target').length, 1);
});
