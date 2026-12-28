# Updater helper in the offline upgrade rehearsal

This is evidence for an unsigned QA fixture, not a production redistribution
decision. The rehearsal checks the two installed resources after **both**
installers, in each scope. It never runs the helper. NSIS's separate check
of its cached installer cannot establish that the resources were installed.

## What was independently matched

* The [Coiny v1.20.97 tag](https://github.com/mandyfan10-stack/coiny/tree/v1.20.97)
  locks electron-builder and app-builder-lib **26.18.0**. Its committed build
  config specifies no custom NSIS toolset. The published package's
  [toolset resolver](https://unpkg.com/app-builder-lib@26.18.0/out/toolsets/windows.js)
  defaults to the legacy bundle, whose archive digest it pins. Its resolver
  selects `elevate.exe` at the bundle root. This source trace is corroborated by
  comparing actual bytes, not by assuming the historical runner's environment.
* The official [builder bundle nsis-3.0.4.1](https://github.com/electron-userland/electron-builder-binaries/releases/tag/nsis-3.0.4.1)
  has archive SHA-256 `9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa`.
  Its root helper is also the [tagged repository blob](https://github.com/electron-userland/electron-builder-binaries/blob/fac48dd35372e2d25b7a2d20478ace2cc6df4d50/nsis/elevate.exe).
  The helper extracted from that archive and the separately retrieved Git blob
  match the historical Coiny installer's `resources/elevate.exe` exactly:
  107,520 bytes, SHA-256 `9b1fbf0c11c520ae714af8aa9af12cfd48503eedecd7398d8992ee94d1b4dc37`.
* The optional nsis@1.2.1 compiler bundle used by the QA build has a **different**
  helper, SHA-256 `bb01cf9f5e651ab16804d37a7269db932664989c34d26ccd204038995aa8fad3`.
  It is not a byte-compatible substitute. The [author's 1.0 release](https://github.com/jpassing/elevate/releases/tag/1.0)
  is not a byte-identical source for the installed binary either: its ZIP
  SHA-256 is `5008db23592fe5c3480907be0a26b6ae7f39406a59047d91a784e126e8093ec0`,
  and its x86 binary is 79,360 bytes, SHA-256
  `a28a2cf5ecfef2c1914d6da7a63bb3cd1f4d66aa18b7c91396b24bbe72061d54`.
* The old PE credits Johannes Passing. The author's tagged
  [LICENSE.md](https://github.com/jpassing/elevate/blob/d5cfc93d1ce06844a39d1a334a7a8081d26b6204/LICENSE.md)
  is an MIT template; the same tag's
  [main.c](https://github.com/jpassing/elevate/blob/d5cfc93d1ce06844a39d1a334a7a8081d26b6204/Elevate/main.c)
  names LGPL 2.1 or later. These identify a source project, not the exact
  source/build or license clearance for the old binary. Do not copy it into a
  production product, suppress notices, or change the promotion gate on this evidence.

## Where the old binary came from, and where the source trail breaks

The earliest upstream copy located here is [electron-sudo, April 8, 2016](https://github.com/automation-stack/electron-sudo/commit/22b8771cf04694a7f936eddfcd18ee5b52773b45).
That commit added only `win32/elevate.exe`. On July 1 the same maintainer
[added sources for the Windows helper](https://github.com/automation-stack/electron-sudo/commit/a09eaecedaa857a7e1a022b64c7fac368ff1b4d3),
without changing the EXE. The later [4.0 source tree](https://github.com/automation-stack/electron-sudo/tree/7244483a073c09a57f3bb7e8865bb9eee123c368/src/vendor/win32)
identifies this as a modified version of Johannes Passing's project. The
[electron-builder-binaries import on January 25, 2017](https://github.com/electron-userland/electron-builder-binaries/commit/b266aeda90e296ffb0d803d769b738d14148f72f)
added the EXE and changed the bundle version, but did not add helper source.
Static comparison of all five revisions (April import, July source addition,
4.0, builder import, and release tag) returned the same 107,520-byte file,
Git blob `66a74c0d0bbabfc0cbd83ad7233a642c495daa48`, and SHA-256
`9b1fbf0c11c520ae714af8aa9af12cfd48503eedecd7398d8992ee94d1b4dc37`.
This establishes shared bytes, not a documented transfer between maintainers.

**The source bundled next to the identical binary is not an exact match.**
The July [Visual Studio project](https://github.com/automation-stack/electron-sudo/blob/a09eaecedaa857a7e1a022b64c7fac368ff1b4d3/win32/src/Elevate/Elevate.vcxproj)
uses v140 and an x86 Release directory, consistent with the PE's linker major
14 and embedded PDB path. But a UTF-16LE search of the PE finds the help
argument `prog [args]`, not `program [args]`. The unconditional help string in
[July main.c](https://github.com/automation-stack/electron-sudo/blob/a09eaecedaa857a7e1a022b64c7fac368ff1b4d3/win32/src/Elevate/main.c)
uses `program [args]`; its help heading also drops `on Vista`, which is present
in the PE's help. The earlier author's main.c matches these strings, but the
binary in that author's release is different (above). Neither source can be
certified from the matching metadata or the historical tag alone.

The July directory's [license file](https://github.com/automation-stack/electron-sudo/blob/a09eaecedaa857a7e1a022b64c7fac368ff1b4d3/win32/src/LICENSE.md)
retains the MIT placeholder; its main.c retains the LGPL-2.1-or-later notice.
The [newer builder source recipe](https://github.com/electron-userland/electron-builder-binaries/blob/89ad33d37602356379fc4ed7209e0b2105d7a7a0/packages/nsis/assets/nsis-elevate.sh)
builds Kai Liu's different helper. Do not assign its notice to Passing's EXE.
Before production redistribution, establish which source revision corresponds
to the old binary and review the applicable redistribution terms, required
notices and source availability. Alternatively, review a replacement's source
and notices, define its expected identity, and prove its updater behavior in
both native scopes. Do not loosen the historical fixture hash for either path.

## Offline data-only check

After verifying the historical installer and extracting the two public
resources as described in `tools/windows-payload-lab/RELEASE-CANDIDATE.md`,
run `node scripts/qa/windows-upgrade.mjs --check-installed-updater <payload-root>`.
It verifies the bytes of both files against the existing fixed pins; the second
file is `resources/app-update.yml`, SHA-256
`8932210fb7f20496044ccfa005d2b81a74fa1797cd224624665095cbfe8080a8`.
No input can select a different expected hash, signer, or server. This is the
same check now used on the actual install path when running the gated disposable
Windows rehearsal. Passing it on extracted files is not evidence that an install
or upgrade ran. It does not cover elevation, signing trust, or future updater
behavior. A replacement or signed helper requires an independently reviewed
expected identity and native tests; do not make a failing file check optional.

## Candidate decision: rehearse the real manual update path before replacing the helper

The old release **contains** a helper. That is not evidence that the shipped
app **calls** it. We extracted only data from the digest-pinned public
v1.20.97 setup. Its `resources/app.asar` is 55,355,796 bytes, SHA-256
`975e1ccb79e684c68409eeda8ccd1f77f1d4091e748c97b6cd70e7211c29b0ca`.
Of 5,051 entries, 2,594 JavaScript/JSON/HTML files contain no literal
reference to electron-updater, Electron autoUpdater, the helper, or the update
YAML. This is a static observation, not proof about arbitrary native code.
The more important **positive** evidence is the shipped renderer: it polls the
GitHub latest release endpoint and uses its `html_url` for the
«Скачать обновление» link. Its verified main entry point handles the new window
by opening an external HTTPS link, not by starting an installer. The packaged
main matches [the tag's source](https://github.com/mandyfan10-stack/coiny/blob/v1.20.97/electron-main.cjs)
after CRLF normalization. The five assets actually listed on the
[public release](https://github.com/mandyfan10-stack/coiny/releases/tag/v1.20.97)
were the EXE, APK, their SHA-256 files and an unsigned-build warning; there
was no latest.yml or blockmap feed. The embedded renderer uses the *old repo
name*, coingram-chat. On 28 December 2026 its GitHub REST endpoint redirected
(301) to repository ID 1289100197 and returned (200) Coiny's v1.20.97 release.
Keep that alias working for old clients; new clients use the canonical name.
No app, installer or helper from that release was run for these observations.

Check the two inputs offline (archive extraction only, using a current
archive reader). Follow the initial installer hash check in RELEASE-CANDIDATE.md,
extract only the inner `$PLUGINSDIR/app-64.7z` and then `resources/app.asar`.
The second input is the already-pinned `app-builder-lib-26.18.0.tgz`:

    node scripts/qa/nsis/verify-manual-update-evidence.mjs /scratch/resources/app.asar /scratch/app-builder-lib-26.18.0.tgz

The same check reads all 20 NSIS source templates in the npm archive.
None references the helper or app-update.yml. Positive call paths matter:
multi-user install mode invokes the NSIS UAC plugin, and installUtil starts the
registered old uninstaller with KEEP_APP_DATA. The [builder's option](https://unpkg.com/app-builder-lib@26.18.0/out/targets/nsis/nsisOptions.d.ts)
documents the helper for **electron-updater** with per-machine installs;
[its implementation](https://unpkg.com/app-builder-lib@26.18.0/out/targets/nsis/nsisUtil.js)
honors packElevateHelper:false unless perMachine:true. Coiny uses an assisted
scope selector, not forced perMachine:true. This concerns the *app's* updater
helper; it is **not** a reason to remove NSIS UAC or change install scope.

**Proposed separate experiment, not clearance:** preserve the baseline exact
legacy-helper rehearsal. Build a *separate* future candidate for the explicit
manual-update contract: omit the legacy helper, preserve the update metadata
and installer cache, require exact expected payload/absence of the helper, and
do not distribute an unknown executable. Prove the old installer and new
candidate in isolated desktop Windows for both scopes, including standard-user
launch, a normal UAC prompt with an administrator for all-users, custom path,
registered uninstaller, profile/shortcuts and app restart. Exercise the update
dialog through a synthetic release response in loopback and verify that it
opens the release page for a manual setup. Verify the signed path separately.
If a supported external deployment or in-app updater depends on the helper,
the omission path is unsuitable; a vetted replacement remains necessary.
No release workflow, historical hash gate, production promotion flag or
signing check has been changed by this analysis.
