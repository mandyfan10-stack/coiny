# Experimental Windows packaging dependency graph — 2026-12-27

## Integrated candidate (28 December 2026) — QA only

This experimental branch combines `c56bde0` (application main), `b770a7a` (clean root graph), and `bb7e510` (full QA-only NSIS orchestration). **The graph-only observations below are historical**, not instructions to install a second dependency tree. No GitHub Release, signing, installer execution or production promotion is part of this candidate.

One `npm ci --ignore-scripts` at repository root supplies the web app, Electron payload and QA tooling. Run full `npm audit --audit-level=low`, runtime `npm audit --omit=dev --audit-level=low`, and `node scripts/qa/check-windows-root-graph.mjs`. The graph check pins all 16 runtime records and root dependency declarations to main `c56bde0`, checks packaging versions, requires root resolution and rejects a shadowing installer dependency directory. The old Squirrel callback implementation, its postinstall patch and nested lab lock are not active. The candidate's default `npm run electron:build` explicitly fails before production inputs are read; it is **not a drop-in replacement** for main's release path.

The first root-only full compile (without lab node_modules) was independently read back using 7-Zip, verifying all 77 archived payload hashes and exactly 8 installer-only metadata entries, pinned historical updater fixtures, 9 fuses and both file-preflight scope values. The retired callback-only assertions now exercise cancellation of a real staged build, preservation of unrelated files, Windows separator refusal, literal Unicode/brackets and exclusive output publication. Actual Windows install, upgrade, uninstall, native signing and updater redistribution are **not established**. See [reproduction instructions](../tools/windows-payload-lab/RELEASE-CANDIDATE.md). The root npm audit does not cover the separately pinned public binary inputs.

## Historical isolated graph experiment


**Not a release-ready change. Do not merge this dependency-only candidate on its own.**

The production `electron:build` command, NSIS options and release workflow are deliberately unchanged here. They still invoke `electron-builder`, which this candidate removes; the default desktop build therefore cannot work until a compatible replacement adapter is integrated. The main branch/release retains the old graph and the strict audit failure until that integration and its real compatibility checks can be completed. This candidate neither suppresses the audit nor introduces a separate untracked copy of the vulnerable JavaScript toolchain.

## Initial experiment at ca14b0f (historical)

- Source base: `1a49823b02a1afb1d71826fdab9896a5d98f50f0`; local dependency-route discovery: `744f460`.
- Direct development tools: `@electron/packager@20.3.1`, `@electron/asar@4.3.4`, `resedit@2.0.3`, existing `@electron/fuses@2.1.3` and `electron@43.8.3` are exact pins for the candidate adapter. No new runtime module is needed; there is no change to application runtime dependency declarations. Note that the clean resolution does update `lottie-web` within its existing range (`5.12.2` → `5.13.0`) and the root `tslib` placement (`2.8.1` → `2.9.1`); the five Supabase submodules retain their exact nested `tslib@2.8.1`. Other production resolved names/versions are unchanged.
- Removed `electron-builder@26.18.0` and all overrides. The lockfile uses the previously reproduced full-project override-free resolution; comparing each `packages` entry shows only the root record differs from it (because ASAR and resedit are now explicit dependencies). Lockfile v3 remains unchanged in format: 467 → 283 entries including root (20 new paths, 204 removed, 66 changed entries including 47 version changes). `tar` resolves only to `8.2.2`. The full graph no longer contains `electron-builder`, `app-builder-lib`, `app-builder-bin`, or `node-gyp`.
- Reproduced on Node `24.24.0` / npm `11.21.3` with `npm ci --no-fund --no-audit` (**lifecycle scripts enabled**, including the retained postinstall hook); 225 packages installed. Electron's npm package uses explicit/lazy binary installation; this is not a native Windows installer execution. Run `npm audit --audit-level=low` separately; the full strict unfiltered audit returned exit 0, no advisories at this check, 282 packages including dev dependencies. `npm audit --omit=dev --audit-level=low` also passed. Npm security advisories and counts may change with time. The audit is an npm graph check, not a native compiler/plugin or signing attestation.
- `npm run lint`, `npm run typecheck`, `npm run build -- --mode mock`: success. Mock build emits existing lottie-web direct-eval warning. The six mock E2E specs from the CI step (bubble geometry, lazy loading, message send, mobile recording, profile/rewards, settings redesign) passed: 14/14 in 23.1s, real Chromium 158, only loopback, with explicit synthetic `VITE_ALLOW_MOCK=true` and `VITE_MOCK=true` at build time. An earlier attempt without the build-time mock opt-in correctly reached the app's fail-closed missing-configuration page, so it was stopped and rerun with the required synthetic configuration; no source or test assertions changed. `npm run test:unit`: **784 passed, 2 failed of 786**. Both failures are expected on this incomplete dependency-only branch: `tests/buildToolCompatibility.test.mjs` directly requires `electron-winstaller` to exercise retired Squirrel/temp/rimraf callback and Windows wildcard traversal contracts. The same file's ASAR archive/unpack and Pages publication tests still pass. No tests were removed, skipped or modified. Keep existing coverage for as long as old implementation is active. When the replacement actually retires that implementation, replace legacy-only assertions with real corresponding new-path regression checks (isolation/cleanup of temporary payloads on success and failure, correct Windows paths, Unicode/spaces, cancellation/no deletion outside owned staging directory, and continued modern glob behavior). Remove the obsolete postinstall patch and old builder command only as part of the complete verified transition.

## Runtime-preserving refinement on the experimental branch

The initial clean graph unintentionally updated two runtime packages. This revision keeps the existing app dependencies: all 16 non-development lockfile records, including their paths, versions, tarball URLs, integrity hashes and dependency metadata, now match production source `b8782b4` exactly. The root `lottie-web` remains 5.12.2 and `tslib` remains 2.8.1. The five Supabase modules again use the same compatible root copy of `tslib` rather than five redundant nested copies. No overrides were added; no dependency was hidden, omitted from the full audit, or moved out of the root graph. The rest of the initial experiment's dependency substitution remains unchanged.

For a reproducible check, run this from the candidate checkout with source commit `b8782b4` available:

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const runtime = text => Object.fromEntries(
  Object.entries(JSON.parse(text).packages).filter(([path, p]) => path && !p.dev)
);
const expected = runtime(execFileSync('git', ['show', 'b8782b4:package-lock.json']));
const actual = runtime(readFileSync('package-lock.json'));
assert.deepEqual(actual, expected);
console.log(Object.keys(actual).length, 'matching runtime records');
JS
```

With Node 24.24.0 and npm 11.21.3, `npm install --package-lock-only --ignore-scripts --no-audit --no-fund` retained the lockfile byte for byte (SHA-256 `f9cd93a6081dc1e34f88032096ff342d94d4c3481e01b45e1b4541b6820e5835`). A fresh scripts-enabled `npm ci` installed 220 packages on Linux x64; full and runtime-only npm audits at the low threshold both reported zero advisories (277 total packages in the audit metadata). Lint, typecheck, 75 focused Node regressions and all 14 mock Chromium E2E cases across six CI suites passed. A broader run of 625 selected Node tests passed 623, with only the two expected missing legacy tool checks failing (zero skipped). Comparing the complete Linux Vite output against a clean app checkout at `b8782b4` with that commit's dependencies gave **34/34 byte-identical files** in mock mode and separately **34/34** in production mode using an inert loopback backend URL and dummy public key. These matches concern these two tested configurations; they do not prove that native packaging, signing, or upgrades work.

The two legacy assertions above still fail honestly on missing `electron-winstaller`; do not remove them from the active release path. The default `electron:build` and postinstall commands have not been redefined. When the adapter actually replaces the default path, preserve modern glob cancellation and ASAR/Pages checks. Replace the retired callback-specific tests with real adapter success/failure checks for owned temporary staging, cleanup with spaces and Unicode, refusal to overwrite existing output and preservation of unrelated sibling files. A clean dependency graph does not attest those behaviors.

## Mandatory integration gates

The candidate is not compatible merely because it has a clean npm audit. The replacement must actually package the application and provide equivalent NSIS installer behavior: allowlisted payload, Electron fuses and ASAR integrity, preserved identity, GUID, scopes/registry/shortcut behavior, custom existing install path, existing user data, fresh installation and upgrade from the previous public installer, uninstall preserving the existing profile, signing checks for every required PE, matching publisher, and release workflow/version/artifact contract. Any pinned non-npm inputs (native NSIS compiler, plugins, and any archived static templates) require independent, explicit integrity and supply-chain review; npm audit does not cover them. The old vulnerable JavaScript packages must not be reintroduced through a separate installer subprocess or unaudited graph. Do not substitute a different installer format without proving the migration path.

Both full audit and runtime audit remain mandatory. No change to actions, installer command, CI scripts, release or source flags occurs in this graph-only experiment. A real Windows test cannot be substituted with Linux extraction alone; a full clean graph cannot be published with a broken desktop path or red tests.
