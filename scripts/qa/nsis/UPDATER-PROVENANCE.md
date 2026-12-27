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
