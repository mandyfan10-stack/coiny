// The Windows trust decision comes from Get-AuthenticodeSignature on the final staged EXE.
// Only public result fields are passed here; never pass certificate or PFX bytes.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function verifyWindowsSignature({ expectedSigned, status, signerThumbprint, expectedThumbprint }) {
  if (expectedSigned === 'false') {
    if (status !== 'NotSigned' || signerThumbprint || expectedThumbprint) {
      throw new Error('Unsigned mode requires an unsigned installer with no configured signer.');
    }
    return 'unsigned';
  }
  if (expectedSigned !== 'true') throw new Error('Missing signing mode.');
  if (status !== 'Valid') throw new Error('Windows did not validate the installer signature.');
  // X509Certificate2.Thumbprint identifies the configured leaf certificate; it is
  // not a substitute for OS signature and trust verification above.
  const isThumbprint = value => typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value);
  if (!isThumbprint(expectedThumbprint) || !isThumbprint(signerThumbprint)
      || expectedThumbprint.toUpperCase() !== signerThumbprint.toUpperCase()) {
    throw new Error('Installer signer does not match the configured certificate.');
  }
  return 'signed';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(`Verified installer signing mode: ${verifyWindowsSignature(JSON.parse(readFileSync(0, 'utf8')))}.`);
  } catch (error) {
    // Invalid input must fail closed; do not dump input to the build log.
    console.error(error instanceof SyntaxError ? 'Invalid signature result.' : error.message);
    process.exitCode = 1;
  }
}
