import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Offline preflight. Compare canonical hosted project refs, not arbitrary/custom
// domains: different domain aliases could still point to the same live database.
// Never print URLs, identifiers, keys or account values in Actions logs.
function required(name) {
  const value = process.env[name];
  if (!value || !value.trim()) throw new Error(`Missing ${name}; configure dedicated QA secrets separately from production (docs/live-e2e.md).`);
  return value;
}

function project(name) {
  const url = required(name);
  const match = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(url);
  if (!match || url !== url.trim()) throw new Error(`${name} must be the canonical HTTPS URL for a hosted Supabase project, not an alias or preview URL.`);
  return match[1];
}

function publicKey(name, ref) {
  const key = required(name);
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && key === key.trim()) return key;
  // Legacy public anon JWTs have a project ref. Inspect their labels only:
  // server-side Supabase auth still verifies the issued key when E2E runs.
  const parts = key.split('.');
  if (parts.length === 3 && parts.every(p => /^[A-Za-z0-9_-]+$/.test(p))) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url'));
      if (payload.role === 'anon' && payload.ref === ref) return key;
    } catch { /* Do not include parsed input or decoder errors in logs. */ }
  }
  throw new Error(`${name} must be a browser publishable key or matching legacy anon key, never a service/secret key.`);
}

try {
  if (process.argv[2] === 'targets') {
    const prod = project('PROD_SUPABASE_URL');
    const qa = project('VITE_SUPABASE_URL');
    if (prod === qa) throw new Error('Production and QA must be different Supabase projects. Live E2E will not run against production.');
    if (publicKey('PROD_SUPABASE_PUBLISHABLE_KEY', prod) === publicKey('VITE_SUPABASE_PUBLISHABLE_KEY', qa)) throw new Error('Production and QA must have separate publishable keys.');
    if (process.env.E2E_BASE_URL || ['VITE_MOCK','VITE_FORCE_MOCK','VITE_ALLOW_MOCK'].some(n => ['1','true'].includes((process.env[n] || '').trim().toLowerCase()))) throw new Error('Live QA must use the locally built staging client, without a remote preview override or mock mode.');
  } else if (process.argv[2] === 'accounts') {
    for (const suffix of ['A', 'B']) {
      for (const field of ['USER','PASSWORD','ENCRYPTION_PASSWORD']) required(`E2E_${field}_${suffix}`);
    }
    if (process.env.E2E_USER_A.trim().toLowerCase() === process.env.E2E_USER_B.trim().toLowerCase()) throw new Error('Two distinct staging QA accounts are required.');
  } else if (process.argv[2] === 'artifact') {
    // Check the bytes we are about to serve/package, not only the workflow env.
    const ref = project('VITE_SUPABASE_URL');
    const key = publicKey('VITE_SUPABASE_PUBLISHABLE_KEY', ref);
    const origin = `https://${ref}.supabase.co`;
    const html = readFileSync('dist/index.html', 'utf8');
    const bundles = readdirSync('dist/assets').filter(name => name.endsWith('.js'));
    if (!html.includes(origin) || !bundles.some(name => {
      const js = readFileSync(join('dist/assets', name), 'utf8');
      return js.includes(origin) && js.includes(key);
    })) throw new Error('Client artifact does not contain its intended browser Supabase configuration.');
  } else throw new Error('Usage: node scripts/check-live-qa.mjs targets|accounts|artifact');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
