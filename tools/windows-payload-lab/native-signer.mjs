import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { compilerEnvironment } from '../../scripts/qa/nsis/assemble.mjs';
import { verifyWindowsSignature } from '../../scripts/verify-windows-signature.mjs';
import { requireProductionApproval } from './release-plan.mjs';

// Untested native signer proposal. Nothing calls this on the QA path. Microsoft
// documents Set-AuthenticodeSignature & Get-AuthenticodeSignature for Windows.
// Timestamp trust and PFX handling must pass a native sacrificial signing test.
export function nativeSigning(plan, host = process.env) {
  requireProductionApproval();
  if (plan.mode !== 'signed') return plan;
  const script = fileURLToPath(new URL('./native-authenticode.ps1',import.meta.url));
  function run(file, signing) {
    // Don't expose the password in arguments, exceptions or compiler environment.
    let result;
    try {
      const env = { ...compilerEnvironment(host,''), COINY_SIGN_MODE:signing?'sign':'inspect',COINY_SIGN_PE:file,
        COINY_SIGNER:plan.thumbprint, ...(signing?{COINY_PFX:plan.certificatePath,COINY_PFX_PASS:plan.password}: {}) };
      result = JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',script],
        { env,encoding:'utf8',stdio:['ignore','pipe','pipe'] }).trim().replace(/^\uFEFF/,''));
    } catch { throw new Error('Native signing or inspection did not complete'); }
    verifyWindowsSignature({...result,expectedSigned:'true',expectedThumbprint:plan.thumbprint});
    return result;
  }
  return { mode:'signed',thumbprint:plan.thumbprint,signAndInspect:file=>run(file,true),inspect:file=>run(file,false) };
}
