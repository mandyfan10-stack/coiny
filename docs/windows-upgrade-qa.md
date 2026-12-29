# Windows installer migration rehearsal (pre-release, not deployment)

Passing npm audit is not proof an installer can upgrade Coiny. In particular, changing from NSIS to another installer can orphan an existing custom installation or user profile. This opt-in harness checks the installed product. It never tags or uploads a release, uses no account credentials, and is not part of ordinary CI.

## Inputs and optional CI preflight

Use a reviewed candidate built for testing (x64 Coiny payload, NSIS bootstrap may itself be x86). Install Node 24 and the locked QA dependencies, including `@electron/asar` and `@electron/fuses`. Obtain the [historical v1.20.97 release](https://github.com/mandyfan10-stack/coiny/releases/tag/v1.20.97) `CoinGram-Setup-1.20.97.exe` (119,395,909 bytes, SHA-256 `6820794b15e9cecb7d47ac8e52d97e5eaa9e0ec8772b398824fc2d2774736054`). Supply the candidate SHA-256 **from its trusted build output**, not from rehashing an unexplained executable. No network downloads are performed by the harness. Verification of byte identity here does not replace release signing/attestation checks.

A no-secret, non-deploying candidate job can take both local artifact paths, the expected candidate digest and version and run:

```
node --test tests/windowsUpgradeContract.test.mjs
node scripts/qa/windows-upgrade.mjs --check-files OLD.exe CANDIDATE.exe EXPECTED_CANDIDATE_SHA256 1.20.98 currentuser
```

This works without Windows; it checks both PE headers, the frozen baseline bytes and candidate pin. A green preflight alone does **not** prove upgrade compatibility. No hosted job is enabled by adding this script.

## Native test: one disposable offline Windows x64 VM per scope

Prepare **two separate clean Windows VMs** with an interactive synthetic user, pre-staged artifacts and dependencies. Ensure the VMs have no credentials, existing Coiny installation or app profile. Disconnect all guest network adapters **before** starting either rehearsal; the old release may otherwise contact its ordinary backend on first launch. Don't disconnect a live hosted runner. For CI integration, a connected controller can stage inputs into offline disposable guests, wait for their exit reports, then discard both guests. A controller itself is not a suitable target.

Use a standard non-elevated user shell to test `currentuser` and an elevated shell in the *other* VM to test `allusers`. From an x64 PowerShell console in the checkout:

```powershell
$env:COINY_DISPOSABLE_QA = 'fresh-offline-windows-vm'
node scripts/qa/windows-upgrade.mjs --run 'C:\inputs\CoinGram-Setup-1.20.97.exe' 'C:\inputs\Candidate.exe' $env:CANDIDATE_SHA256 1.20.98 currentuser
# In the second, elevated VM: same command, last argument allusers.
```

The native phase requires a supported PowerShell script execution policy; use an approved/signed copy if your lab requires one. The harness doesn't relax policy, remove network adapters, alter firewall settings or auto-elevate. It refuses to run on a non-VM, a connected guest, a dirty known Coiny profile or registry, or the wrong privilege level. Use new VMs on a failed or incomplete attempt; don't clean an existing user's registry or data to force this check through.

The test installs the historical build silently under a unique non-default directory with spaces, then validates the ARP record, actual ASAR manifest/version and entry files, both shortcut targets and `System.AppUserModel.ID`, and the local updater-cache installer digest. It launches the old client offline, waits for a real top-level window and identifies the profile holding the Chromium local-storage lock. The only test data added to it is a random sentinel file. It then invokes the candidate with the same scope but **without `/D`**, checks the old custom path and registration, fresh payload, updated installer-cache digest, all nine installed Electron fuses, successful launch, same active profile and unchanged sentinel. LS lock acquisition is deliberately fail-closed if the runner backend or Electron layout differs, not a reason to consider the test passed. Finally it runs the scoped uninstaller by its known path, without deleting application data, and checks for removal of binaries, registry entries, shortcuts and all install-directory entries (including hidden and leftover DLLs or locale directories), and preservation of the sentinel. Nothing left in the install directory is silently cleaned by the harness. Discard both VMs after the run. There is no installer cleanup or retry against another scope on failure.

This is an upgrade/install/profile test, not a test of code signing, automatic update discovery, the full Windows user interface, online backend, store delivery, or publishing. Require successful native evidence for both scopes, strict audits, existing signature/attestation gates and the other release checks before switching installation technology.

### Explicit manual-update QA candidate (not a production installer)

Use the same pinned 1.20.97 baseline, candidate digest from the trusted build, and the same two fresh, disconnected VMs. For a build from the experimental `--mock-manual-no-helper-qa` lane **only**, replace `--run` above with `--run-manual-no-helper-qa`. The latter requires an unsigned candidate. The old installation must still contain the original helper and config. After installing the new build **over** the old one, the helper must be gone (a leftover fails; do not remove it by hand), the resource directory must contain exactly the new ASAR and pinned config, and the installed ASAR must contain the expected manual release feed, download link and external-link dispatch code. Historical `--run` still requires the original helper on both sides. Both modes keep all original scope, path, profile and removal checks.

The read-only command `--check-installed-manual-no-helper-qa DIRECTORY VERSION` can also inspect extracted files without launching them. It checks packaged code, not a click or an OS browser opening. Neither this readback nor the two file preflights substitute for real installation on both offline VMs, release signing or a behavioral test of the manual update handoff.
