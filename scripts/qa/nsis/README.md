# Experimental Windows installer assembly (QA only)

This lab compiles a full NSIS installer and standalone uninstaller around a verified
`@electron/packager` x64 Windows payload. It is not the release command, does not
publish, and does not change or satisfy the existing root dependency audit.

1. Produce the unsigned, mock-only Windows payload using `tools/windows-payload-lab`.
   Use only the output of its content, PE integrity, and nine-fuse checks.
2. Download the [native compiler bundle](https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis%401.2.1/nsis-bundle-3.12.tar.gz)
   and the [pinned templates archive](https://registry.npmjs.org/app-builder-lib/-/app-builder-lib-26.18.0.tgz)
   to temporary files. Leave both compressed. The script checks the exact hashes
   before any extraction. Compiler SHA-256 is the official builder-binaries 1.2.1
   toolset pin; templates SHA-512 is the 26.18.0 npm integrity pin.
3. From the repository root, with Node 24, native tar and a new scratch output directory:

   ```
   node --test tests/nsisCandidateAdapter.test.mjs
   node scripts/qa/nsis/assemble.mjs --unsigned-qa <payload-dir> <compiler.tgz> <templates.tgz> <new-qa-output>
   ```

The output is `CoinGram-Setup-<version>.exe` and its SHA-256 sidecar. Scratch
outputs are not release assets. Run the independent native Windows old→new
upgrade contract on fresh x64 VMs for both installation scopes. Never install a
QA build over an actual user's installation. A successful cross-compile or
archive extraction is **not** a Windows test. On non-Windows hosts unsigned QA
means that no signing was performed; native signature trust is not asserted.

## What is reused

The native compiler is NSIS 3.12 (electron-builder-binaries bundle, not npm code).
Only `package/templates/nsis` is extracted from the approved app-builder-lib archive.
The builder's Node scripts, dependency tree and lifecycle hooks are never installed
or invoked by this adapter. Its genuine assisted, multi-user installation,
elevation and uninstallation logic is compiled directly. Native headers, stubs and
plugins come from the hash-checked toolchain, not the host's PATH. No binary or
archive is committed. The install copies its own exe to
`%LOCALAPPDATA%/coingram-chat-updater/installer.exe` as before.

The upstream shell-context registry identity is
`a4e8c80e-80f2-571c-8caf-7e6f8201fead`; AppUserModelId is `com.coingram.chat`.
The template restores the registered scoped install path, handles /D and its legacy
flags, creates the familiar links, and does not request deletion of profile data on
ordinary uninstall. The payload is snapshotted privately and the same tree is
compiled. The executable, ASAR and fuses are not rewritten during assembly.
`messages.nsh` contains the 26 bundled languages from the pinned upstream
`messages.yml` and `assistedMessages.yml`, with English fallback. The upstream
template translations and macro conventions are MIT (notice in
`LICENSE.electron-builder`). Compiler/plug-in license notices remain in the
original licensed bundle and original template headers; e.g. StdUtils is LGPL.
Before actual redistribution, package the relevant runtime notices and preserve
the appropriate corresponding-source/notice obligations.

## Promotion gates still open

* Both native disposable Windows upgrade scenarios including application launch,
  real shortcuts, profile and normal uninstall. Never substitute extraction for
  registry, execution, or signature verification.
* The published 1.20.97 payload carried `resources/app-update.yml` (public
  GitHub update metadata) and `resources/elevate.exe` (updater elevation helper).
  The packager lab currently intentionally **does not carry either**; this adapter
  refuses arbitrary extra resources. Installer elevation uses NSIS/UAC independently.
  No current application call to electron-updater is known. Do **not** claim old
  updater parity. Restore verified metadata/helper and test the applicable flow, or
  explicitly approve their retirement before using this route for releases.
* Signed-path preparation is programmatic only. Supply a native Windows signer
  with independently inspected OS signature status and configured leaf pin,
  first for the pre-signed app, then for the detached uninstaller before embedding,
  the final installer and staged copy; also supply an independent payload verifier.
  A configured signer must not fall back to unsigned. The unsigned CLI cannot
  sign and will reject configured signing variables. No signing secrets were used
  or need to be provided for the experiment.
* Review release legal notices, pinned OS compatibility, release packaging,
  full root dependencies and all existing CI/release gates. Never change root
  lockfile or default release commands simply to make this QA lab pass.

## Full candidate orchestration, with legacy updater resources (additional lab)

The standalone adapter CLI above remains intact. For a full *mock-only* image,
with byte-verified updater fixtures and a matching output basename, see
`tools/windows-payload-lab/RELEASE-CANDIDATE.md`. This is a separate verified
layout; it does not make the older unsigned helper supported for production or
establish actual updater/elevation behavior. The production route remains
intentionally source-gated.
