import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Exercise the real hosted-service serializer with a purely in-memory Supabase adapter.
const source = (await readFile(new URL('../src/services/authService.js', import.meta.url), 'utf8'))
  .replace(/^import[\s\S]*?;\s*/gm, '')
  .replace('export const authService', 'const authService');

function fixture({ missingBanner = false } = {}) {
  const profile = { id: 'alice', public_key: 'old-key', has_e2ee: true };
  const writes = [];
  const supabase = { from(table) {
    assert.equal(table, 'profiles');
    return { update(patch) { return { eq: async (column, owner) => {
      assert.equal(column, 'id');
      assert.equal(owner, profile.id);
      writes.push({ ...patch });
      if (missingBanner && 'banner' in patch) return { error: { code: '42703' } };
      Object.assign(profile, patch);
      return { error: null };
    } }; } };
  } };
  const service = new Function('supabase', 'isSupabaseConfigured', source + '; return authService;')(supabase, true);
  return { profile, writes, update: fields => service.updateProfile(profile.id, fields) };
}

test('hosted reset clears both persisted profile fields, not just the flag', async () => {
  const { profile, writes, update } = fixture();
  await update({ public_key: null, has_e2ee: false });
  assert.deepEqual(writes, [{ public_key: null, has_e2ee: false }]);
  assert.equal(profile.public_key, null);
  assert.equal(profile.has_e2ee, false);
});

test('unrelated profile edits preserve identity; camel alias remains compatible', async () => {
  const { profile, writes, update } = fixture();
  await update({ bio: 'hi' });
  assert.deepEqual(writes[0], { bio: 'hi' });
  assert.equal(profile.public_key, 'old-key');
  await update({ publicKey: 'replacement', hasE2EE: true });
  assert.deepEqual(writes[1], { public_key: 'replacement', has_e2ee: true });
  await update({ public_key: undefined, publicKey: 'alias' });
  assert.deepEqual(writes[2], { public_key: 'alias' });
});

test('an explicit canonical clear wins over a stale alias, also on the banner fallback', async () => {
  const { profile, writes, update } = fixture({ missingBanner: true });
  await update({ public_key: null, publicKey: 'stale', has_e2ee: false, banner: null });
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], { public_key: null, has_e2ee: false });
  assert.equal(profile.public_key, null);
});
