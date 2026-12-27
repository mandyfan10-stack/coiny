import path from 'node:path';
import { viteEnvironment } from './manifest.mjs';
import { checkUnsignedEnvironment } from '../../scripts/qa/nsis/assemble.mjs';

// Reviewed source change, not an operator-provided bypass flag, must remove this
// barrier after native old→new and signed-path rehearsal with vetted helper.
// The public legacy helper is useful for QA but its production support status
// has not been established. Do not remove the barrier merely because npm is clean.
export const PRODUCTION_PROMOTION_READY = false;
export function requireProductionApproval(platform = process.platform) {
  if (!PRODUCTION_PROMOTION_READY) throw new Error('Production packaging blocked: native upgrade, signing and approved updater helper not established.');
  if (platform !== 'win32') throw new Error('Production installer requires native Windows verification');
}
function required(env, name) {
  const value = env[name];
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim()) throw new Error('Missing or malformed ' + name);
  return value;
}
function hosted(env,name) {
  const ref = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(required(env,name))?.[1];
  if (!ref) throw new Error('Canonical hosted Supabase URL required: ' + name);
  return ref;
}
function checkPublicKey(value, ref) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return;
  const parts = value.split('.');
  if (parts.length === 3 && parts.every(p => /^[A-Za-z0-9_-]+$/.test(p))) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1],'base64url'));
      if (payload.role === 'anon' && payload.ref === ref) return;
    } catch { /* never include keys in logs */ }
  }
  throw new Error('Production browser key must be publishable or a matching legacy anon key');
}
export function productionEnvironment(env, version) {
  if (env.CI !== 'true' || env.GITHUB_REF_TYPE !== 'tag' ||
    env.GITHUB_REF_NAME !== 'v' + version || env.GITHUB_REPOSITORY?.toLowerCase() !== 'mandyfan10-stack/coiny') throw new Error('Exact tagged Coiny release CI required');
  if (['VITE_ALLOW_MOCK','VITE_FORCE_MOCK','VITE_MOCK','VITE_E2EE_V2_ENABLED','VITE_E2EE_V2_AUDIT_APPROVED'].some(k => env[k] && !/^(?:false|0)$/i.test(env[k])))
    throw new Error('Unexpected mock mode or gated E2EE feature');
  if (env.VITE_GITHUB_REPO && env.VITE_GITHUB_REPO.toLowerCase() !== 'mandyfan10-stack/coiny') throw new Error('Unexpected update repository');
  const prod = hosted(env,'VITE_SUPABASE_URL'), qa = hosted(env,'QA_SUPABASE_URL');
  if (prod === qa || prod !== required(env,'COINY_PRODUCTION_SUPABASE_REF')) throw new Error('Production target differs from independently configured release target or is the QA project');
  const browserKey = required(env,'VITE_SUPABASE_PUBLISHABLE_KEY');
  checkPublicKey(browserKey,prod);
  // Only release's intended public browser config enters Vite; no signing,
  // admin/service or QA private values. Production Vite output checked offline.
  return { ...viteEnvironment(env), VITE_ALLOW_MOCK:'false', VITE_MOCK:'false', VITE_FORCE_MOCK:'false',
    VITE_SUPABASE_URL:'https://' + prod + '.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY:browserKey,
    VITE_TENOR_API_KEY:required(env,'VITE_TENOR_API_KEY'), VITE_WEB_PUSH_PUBLIC_KEY:env.VITE_WEB_PUSH_PUBLIC_KEY || '',
    VITE_GITHUB_REPO:'mandyfan10-stack/coiny' };
}
export function signingPlan(env) {
  if (env.EXPECT_SIGNED === 'false') {
    checkUnsignedEnvironment(env);
    if (env.EXPECT_THUMBPRINT) throw new Error('Unsigned mode cannot carry a configured certificate pin');
    return { mode:'unsigned-qa' };
  }
  if (env.EXPECT_SIGNED !== 'true') throw new Error('Explicit EXPECT_SIGNED required');
  const thumbprint = required(env,'EXPECT_THUMBPRINT');
  if (!/^[0-9a-f]{40}$/i.test(thumbprint) || env.CSC_IDENTITY_AUTO_DISCOVERY === 'true') {
    throw new Error('Signed mode requires one pinned certificate, without identity auto-discovery');
  }
  // Existing release prepares this exact local PFX and matching thumbprint.
  // Never look in alternate certificate stores or print either credential.
  const certificatePath = required(env,'WIN_CSC_LINK');
  if (!path.win32.isAbsolute(certificatePath) || !/^[a-zA-Z]:[\\/].+\.pfx$/i.test(certificatePath)) throw new Error('Signing requires an explicit local certificate file');
  const password = env.WIN_CSC_KEY_PASSWORD;
  if (typeof password !== 'string' || password.length === 0) throw new Error('Signing password not provided');
  return { mode:'signed', thumbprint, certificatePath, password };
}
