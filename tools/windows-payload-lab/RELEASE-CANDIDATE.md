# Complete installer candidate orchestration — isolated experiment

This experimental branch explicitly refuses the default production desktop build. No CI publication, version, tag, or production destination is changed. Mock clients cannot be put into
`release/` or `dist-electron/` by the wrapper. Even their output basename is
only for the compatibility harness; the output is flagged QA-only.

## Reproduce the full mock path

Use Node 24, a single audited root install,
native tar, official pinned NSIS/templates/runtime archives described in
`scripts/qa/nsis/README.md`, and an approved current NSIS/7-Zip archive reader
(as a reader only). Run both strict root audits and contract tests before starting.

Download the public historical setup from
https://github.com/mandyfan10-stack/coiny/releases/download/v1.20.97/CoinGram-Setup-1.20.97.exe.
First require SHA-256
`6820794b15e9cecb7d47ac8e52d97e5eaa9e0ec8772b398824fc2d2774736054`.
Without executing any PE, extract the member `$PLUGINSDIR/app-64.7z` from the
NSIS envelope, then extract **only** `resources/elevate.exe` and
`resources/app-update.yml` to a new scratch directory called here
`old-resources`. Both file hashes are checked again by the wrapper:

* Helper `9b1fbf0c11c520ae714af8aa9af12cfd48503eedecd7398d8992ee94d1b4dc37`
* Metadata `8932210fb7f20496044ccfa005d2b81a74fa1797cd224624665095cbfe8080a8`

The metadata fixes the same GitHub owner/repo/provider/updater cache path.
The old helper is a real unsigned x86 Windows PE; there is no evidence this
historical copy is supported today. The currently pinned compiler bundle's
helper differs, including the embedded usage strings: old
`Elevate [-?|-wait|-k] prog [args]` vs current
`elevate [(-c | -k) [-n] [-u]] [-w] command`. These are static PE readback,
not functional behavior. For the disposable compatibility fixture, exact old bytes
are the strongest apples-to-apples check. A production solution requires
independently reviewed current upstream provenance, license/notice obligations
and native behavior. Never reuse the historical executable in production based
solely on its digest.

From a clean checkout with no local env files:

```sh
npm ci --ignore-scripts
npm audit --audit-level=low
npm audit --omit=dev --audit-level=low
node scripts/qa/check-windows-root-graph.mjs
node --test tools/windows-payload-lab/payload.test.mjs tests/buildToolCompatibility.test.mjs tests/windowsRootGraph.test.mjs
node --test tests/nsisCandidateAdapter.test.mjs tests/nsisReleaseCandidatePlan.test.mjs
node tools/windows-payload-lab/release-candidate.mjs --mock-legacy-qa \
  /scratch/runtime.zip /scratch/compiler.tgz /scratch/templates.tgz \
  /scratch/old-resources /scratch/new-qa-output
```

The output path must not exist. The build child receives only the allowlisted
mock environment (no signing, production, service-role, or QA-account values).
Vite builds the actual current mock client into a private work directory.
Packager/x64 genuine Electron, version resource, app identity, ASAR content
and all nine fuses are verified. The updater fixtures are pinned and added,
the whole payload is independently verified again, and the archive assembler
checks the same tree after a private snapshot. It compiles the complete
installer and detached genuine uninstaller. Both `CoinGram-Setup-<version>.exe`
and `CoinGram-Setup-<version>.exe.sha256` are written beside
`QA-ONLY-DO-NOT-PUBLISH.txt`. No source tree or binary archives are retained.
The user-provided input archives and output belong to scratch storage.

## Production integration patch requirements — still blocked

`release-plan.mjs` contains an intentionally closed source-level promotion
gate, not a bypass environment variable. The historical helper has a second,
independent production rejection. Opening both requires reviewed source changes
and native evidence, not simply making the local audit green.

After native old→new current-user and all-user upgrade, launch, custom path,
shortcut, profile, uninstall and updater-helper support checks pass, and
the dependency graph and signed Windows pipeline are validated:

1. Keep the existing release validation of tagged source, full root and runtime
   audit, QA tests, Android/Web gates, release attestation and Pages safety.
2. Stage the reviewed public runtime/compiler/template assets with their hashes.
   Implement an approved current updater helper equivalent and metadata supplier;
   verify them before insertion. Do not copy the QA fixture into real releases.
3. Build from the reviewed tagged CI commit as `--production` on native Windows.
   The production env validator requires the expected public production project
   ref (`COINY_PRODUCTION_SUPABASE_REF`), a distinct `QA_SUPABASE_URL`, the
   existing canonical `VITE_SUPABASE_URL` and browser publishable/anon key,
   release Tenor key, optional public push key, and the expected owner/repository.
   Explicit mock flags, gated E2EE flags, aliases, wrong tags/project, service
   keys, local env and unlisted Vite/QA/credential values fail closed or never
   cross into the payload child. The same existing offline production bundle
   gate runs against the staged dist bytes before packaging.
4. Existing PFX prep must explicitly disable signer auto-discovery and pass
   `EXPECT_SIGNED`, exact `EXPECT_THUMBPRINT`, `WIN_CSC_LINK` (absolute local
   drive PFX path), `WIN_CSC_KEY_PASSWORD`. Partial configuration or an apparent
   signer in unsigned mode fails. The proposed native signer uses
   [Windows Authenticode signing](https://learn.microsoft.com/powershell/module/microsoft.powershell.security/set-authenticodesignature),
   SHA-256 and a trusted timestamp; credentials travel only to the signing
   child, never in arguments, compiler, bundler or result. The app and helper
   would be signed after all edits; a detached signed uninstaller is embedded;
   final installer signed last. Recheck native OS `Valid`, timestamp presence
   and exact configured leaf for every signed image and staged copy. The
   PFX ephemeral-key provider/timestamp chain/signing implementation has NOT
   been run; native disposable sacrificial signing validation is mandatory.
   Unsigned release mode remains an explicit operator choice, not a fallback.
5. Keep intermediate output private and stage only the verified installer and
   SHA sidecar under the existing expected release filename. Preserve the
   final native signature validation and unsigned SmartScreen warning step.
   Do not publish QA markers/mock bytes, intermediate EXEs or payload folders.

This source proposal builds a genuine full QA installer, not merely an unpacked
PE. It does **not** substitute archive inspection or a host compile for native
upgrade, installation, trust, legal notices, updater support, release, or deploy.

For independent archive readback, `QA-PAYLOAD-SHA256.json` records SHA-256
for every verified input member. Extract the built candidate in a fresh
scratch directory without executing it, then check every manifest path's
bytes with a separate archive reader. This QA-only inventory is not a
release asset or proof of native installer behavior.

The wrapper stages the complete output in a temporary sibling directory before
exposing it at the requested destination. The destination must be new, and its
filesystem must support same-volume hard links (e.g. NTFS). The QA warning and
digest files are linked first and the installer last. On failure it removes
only links it created; a pre-existing directory or unrelated file is never
recursively removed. This is staging hygiene, not evidence of a native upgrade.

Pushing reviewed source specifically to `qa/windows-integrated-candidate-20261228`
runs the separate Windows compile-and-readback lane. It downloads the pinned
public archives, extracts only the two legacy resource fixtures, builds the
full mock installer on the native compiler, compares each of 77 archived
payload members with the pre-assembly digest inventory and checks the eight
remaining installer-only filenames. It checks the extracted EXE fuses and
the final unsigned installer status. Both scope arguments are validated in
**file preflight mode only**. No installer is run or uploaded, no release
credentials are provided, and no release or deployment is triggered.

### Separate experiment: manual release-page update, without the app elevation helper

This **unsigned, mock-only** mode does not take the v1.20.97 installer or
any extracted old binary as input. From a clean root install, use the same
digest-pinned Electron runtime, NSIS compiler and app-builder-lib templates:

    node tools/windows-payload-lab/release-candidate.mjs --mock-manual-no-helper-qa RUNTIME.zip COMPILER.tgz TEMPLATES.tgz NEW-QA-DIRECTORY

Never use the resulting EXE on a user PC. Open it **as an archive** using
7-Zip into a fresh directory, then run:

    node scripts/qa/nsis/verify-archive-readback.mjs --manual-no-helper-qa READBACK NEW-QA-DIRECTORY/QA-PAYLOAD-SHA256.json

The alternative has a distinct QA filename. It checks the current built ASAR
for the external release-page link and absence of native updater references;
the 75 prepared files must remain byte-identical after adding only the pinned
96-byte metadata. Readback requires 76 payload files, the historical config hash,
no helper (including a renamed loose copy with its known digest) and the same
8 installer-only entries. The seven static entries must match the pinned compiler
bundle; the uninstaller must match the separate compiler-produced PE digest in
QA-DETACHED-UNINSTALLER.json next to the manifest. The baseline continues to require 77 payload files,
including the exact helper hash; the readback modes are not interchangeable.
The dual-mode QA workflow also passes the independent historical-mode manifest
as the last argument to the manual readback command: all 76 common file names
and all 76 SHA-256 values must match (same source tree and toolchain).

This models the upstream packElevateHelper:false option only for assisted scope
selection. The existing strict config refuses perMachine:true; no change to the
scope UI, NSIS UAC plugin, installer-cache copy, or previous-uninstaller logic.
It is not a workaround for a machine-only automatic updater. Static checks do
not establish compatibility of arbitrary external clients, UAC, startup, data
retention or old→new upgrades. The required, offline, two-scope interactive
Windows rehearsal (including no stale old helper after upgrade), manual click
through a synthetic release response, and separate signed path are outstanding.
The production and historical gates remain unchanged.

The existing windows-upgrade.ps1 and --check-installed-updater assert the legacy
77-file contract; do not use or weaken them as a no-helper pass. The separate
manual-mode native upgrade rehearsal has not been run.
