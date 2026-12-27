// Branch-only Windows compatibility experiment. No deployment, package installation or signing discovery.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkLegacyUpdater } from './legacy-updater.mjs';
import { verifyWindowsSignature } from '../../verify-windows-signature.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
export const legacyGuid = 'a4e8c80e-80f2-571c-8caf-7e6f8201fead';
export const sources = Object.freeze({
  compiler: {
    url: 'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis%401.2.1/nsis-bundle-3.12.tar.gz',
    algorithm: 'sha256', hex: '56997fdefe25e7928a1a68b4583d08b240b66cf660234053b20131a74cc082f4',
  },
  templates: {
    url: 'https://registry.npmjs.org/app-builder-lib/-/app-builder-lib-26.18.0.tgz',
    algorithm: 'sha512', hex: '971f8a92e09264771b1027f8477200702f55385934f9c314c258ceeb7b39cbccaa4b52f0d2c4469a33da5ac3f03f7cefde885961b32152f8d77a24175d98495c',
  },
});

async function hashFile(file, algorithm) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function extract(file, source, work, names) {
  // Snapshot before hashing so the extracted file cannot be swapped out after validation.
  const snapshot = path.join(work, source.algorithm + '.tgz');
  await copyFile(file, snapshot, constants.COPYFILE_EXCL);
  if (await hashFile(snapshot, source.algorithm) !== source.hex) throw new Error('Rejected unpinned ' + source.algorithm + ' archive');
  execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xf', snapshot, ...names], { cwd: work, stdio: 'pipe', env: compilerEnvironment(process.env, '') });
}
const required = new Set(('Coiny.exe LICENSE LICENSES.chromium.html chrome_100_percent.pak chrome_200_percent.pak d3dcompiler_47.dll ' +
  'dxcompiler.dll dxil.dll ffmpeg.dll icudtl.dat libEGL.dll libGLESv2.dll locales resources resources.pak snapshot_blob.bin ' +
  'v8_context_snapshot.bin version vk_swiftshader.dll vk_swiftshader_icd.json vulkan-1.dll').split(' '));
export async function inspectPayload(payload, electronVersion, { legacyUpdater = false, signed = false } = {}) {
  const allowedResources = legacyUpdater ? new Set(['app.asar','app-update.yml','elevate.exe']) : new Set(['app.asar']);
  // Only prepared Electron x64 payloads, never the source tree, caches, links, or arbitrary siblings.
  const entries = await readdir(payload, { withFileTypes: true });
  if (entries.length !== required.size || entries.some(e => !required.has(e.name))) throw new Error('Unexpected packaged Electron runtime layout');
  let size = 0;
  for (const entry of entries) {
    const file = path.join(payload, entry.name);
    if (['locales', 'resources'].includes(entry.name)) {
      if (!entry.isDirectory()) throw new Error('Not a payload directory');
      const children = await readdir(file, { withFileTypes: true });
      if (!children.length || (entry.name === 'resources' && children.length !== allowedResources.size)) throw new Error('Unexpected resource count');
      for (const child of children) {
        if (!child.isFile() || !(entry.name === 'resources' ? allowedResources.has(child.name) : /^[a-zA-Z0-9-]+\.pak$/.test(child.name))) throw new Error('Unexpected payload resource');
        size += (await stat(path.join(file, child.name))).size;
      }
    } else {
      if (!entry.isFile()) throw new Error('Not a regular payload file');
      size += (await stat(file)).size;
    }
  }
  if ((await readFile(path.join(payload, 'version'), 'utf8')).trim() !== electronVersion) throw new Error('Electron runtime version differs from the project pin');
  await assertPe(path.join(payload, 'Coiny.exe'), 0x8664);
  if (legacyUpdater) {
    await checkLegacyUpdater(payload, signed);
    await assertPe(path.join(payload,'resources','elevate.exe'), 0x14c);
  }
  return Math.ceil(size / 1024);
}
async function assertPe(file, machine) {
  const f = await open(file, 'r');
  try {
    const b = Buffer.alloc(64), sig = Buffer.alloc(6);
    if ((await f.read(b, 0, 64, 0)).bytesRead !== 64 || b.readUInt16LE(0) !== 0x5a4d ||
        (await f.read(sig, 0, 6, b.readUInt32LE(60))).bytesRead !== 6 || sig.readUInt32LE(0) !== 0x4550 ||
        sig.readUInt16LE(4) !== machine) throw new Error('Expected native Windows PE image');
  } finally { await f.close(); }
}
export function legacyConfig(pkg) {
  const n = pkg.build?.nsis, b = pkg.build;
  if (pkg.name !== 'coingram-chat' || b?.appId !== 'com.coingram.chat' || b?.productName !== 'Coiny' ||
      n?.oneClick !== false || n?.allowToChangeInstallationDirectory !== true || n?.createDesktopShortcut !== 'always' ||
      n?.createStartMenuShortcut !== true || n?.shortcutName !== 'Coiny' ||
      Object.keys(n).some(key => !['oneClick','allowToChangeInstallationDirectory','createDesktopShortcut','createStartMenuShortcut','shortcutName'].includes(key))) {
    throw new Error('Installer identity/options have changed; re-audit the legacy contract');
  }
  if (!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(pkg.version) || pkg.version.split('.').some(v => Number(v) > 65535)) throw new Error('Version cannot be represented in a Windows resource');
  return pkg.version;
}
function nsisString(value) {
  // Includes and File paths are preprocessor input, not shell arguments.
  if (/["$`\r\n]/.test(value)) throw new Error('Unsupported character in NSIS build path');
  return '"' + value.replaceAll('\\', '/') + '"';
}
const flags = { updated: 'isUpdated', 'force-run': 'isForceRun', 'keep-shortcuts': 'isKeepShortcuts', 'no-desktop-shortcut': 'isNoDesktopShortcut',
  'delete-app-data': 'isDeleteAppData', allusers: 'isForAllUsers', currentuser: 'isForCurrentUser' };
function flagMacros() {
  return Object.entries(flags).map(([flag, name]) =>
    '!macro _' + name + ' _a _b _t _f\n  ${StdUtils.TestParameter} $R9 "' + flag + '"\n  StrCmp "$R9" "true" `${_t}` `${_f}`\n!macroend\n!define ' + name + ' `"" ' + name + ' ""`').join('\n');
}
function sourceText({ templates, payload, version, kib, uninstall }) {
  // Compiler-side capture of a full standalone uninstaller, not a byte-pattern heuristic.
  const capture = process.platform === 'win32' ? 'cmd.exe /D /C copy /B "%1" detached.exe' : 'cp "%1" detached.exe';
  return [
    'Unicode true', 'OutFile ' + (uninstall ? 'intermediate.exe' : 'candidate.exe'), 'SetCompressor zlib',
    'VIProductVersion ' + version + '.0', 'VIAddVersionKey "ProductName" "Coiny"', 'VIAddVersionKey "FileDescription" "Coiny"',
    'VIAddVersionKey "ProductVersion" "' + version + '"', 'VIAddVersionKey "FileVersion" "' + version + '"',
    'VIAddVersionKey "LegalCopyright" "Coiny"',
    '!define APP_ID "com.coingram.chat"', '!define APP_GUID "' + legacyGuid + '"', '!define UNINSTALL_APP_KEY "' + legacyGuid + '"',
    '!define APP_FILENAME Coiny', '!define PRODUCT_FILENAME Coiny', '!define PRODUCT_NAME Coiny', '!define APP_DESCRIPTION Coiny',
    '!define APP_PACKAGE_NAME coingram-chat', '!define APP_INSTALLER_STORE_FILE "coingram-chat-updater\\installer.exe"',
    '!define VERSION "' + version + '"', '!define UNINSTALL_DISPLAY_NAME "Coiny ' + version + '"',
    '!define SHORTCUT_NAME Coiny', '!define MULTIUSER_INSTALLMODE_ALLOW_ELEVATION', '!define INSTALL_MODE_PER_ALL_USERS_REQUIRED',
    '!define allowToChangeInstallationDirectory', '!define RECREATE_DESKTOP_SHORTCUT',
    '!define APP_64', '!define APP_64_UNPACKED_SIZE ' + kib, '!define ESTIMATED_SIZE ' + kib,
    '!define APP_BUILD_DIR ' + nsisString(payload), '!define UNINSTALLER_OUT_FILE "detached.exe"',
    '!define MUI_ICON ' + nsisString(path.join(root, 'build/icon.ico')), '!define MUI_UNICON ' + nsisString(path.join(root, 'build/icon.ico')),
    '!addincludedir ' + nsisString(templates), '!addincludedir ' + nsisString(path.join(templates, 'include')),
    '!include ' + nsisString(path.join(templates, 'include/StdUtils.nsh')), flagMacros(),
    '!include ' + nsisString(path.join(here, 'messages.nsh')),
    // APP_BUILD_DIR uses native File /r and does not populate the normal updater cache; preserve that behavior explicitly.
    '!macro customInstall', '${If} $installMode == "all"', 'SetShellVarContext current', '${EndIf}',
    '!insertmacro copyFile "$EXEPATH" "$LOCALAPPDATA\\${APP_INSTALLER_STORE_FILE}"', '${If} $installMode == "all"', 'SetShellVarContext all', '${EndIf}', '!macroend',
    ...(uninstall ? ['!define BUILD_UNINSTALLER', "!uninstfinalize '" + capture + "' = 0"] : []),
    '!include ' + nsisString(path.join(templates, 'installer.nsi')), '',
  ].join('\n');
}
export function compilerEnvironment(env, resources) {
  // Native tools never need inherited PFX, GitHub token, QA or application credentials.
  const allowed = /^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|TMPDIR|LANG|LC_ALL)$/i;
  return { ...Object.fromEntries(Object.entries(env).filter(([key]) => allowed.test(key))), NSISDIR: resources };
}
export function checkUnsignedEnvironment(env) {
  const credentialKeys = ['WIN_CSC_LINK','CSC_LINK','WIN_CSC_KEY_PASSWORD','CSC_KEY_PASSWORD',
    'WINDOWS_CERTIFICATE_BASE64','WINDOWS_CERTIFICATE_PASSWORD','CERT_B64','CERT_PASS'];
  const discovery = ['CSC_IDENTITY_AUTO_DISCOVERY','WIN_CSC_IDENTITY_AUTO_DISCOVERY','EXPECT_SIGNED'];
  if (credentialKeys.some(k => env[k]) || discovery.some(k => env[k] && !/^(?:false|0)$/i.test(env[k]))) {
    throw new Error('Will not downgrade configured signing to unsigned QA');
  }
}
function inspectNativeUnsigned(file) {
  const command = '$ErrorActionPreference="Stop";$s=Get-AuthenticodeSignature -LiteralPath $env:COINY_PENDING_PE;' +
    '[pscustomobject]@{status=[string]$s.Status;signerThumbprint=[string]$s.SignerCertificate.Thumbprint}|ConvertTo-Json -Compress';
  const env = compilerEnvironment(process.env, '');
  const result = JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
    { env: { ...env, COINY_PENDING_PE: file }, encoding: 'utf8' }).trim().replace(/^\uFEFF/, ''));
  verifyWindowsSignature({ ...result, expectedSigned: 'false' });
}
export async function assemble({ payload, compilerArchive, templatesArchive, output, signing, verifyPayload, legacyUpdater = false }) {
  if (!signing || !['unsigned-qa', 'signed'].includes(signing.mode)) throw new Error('Explicit signing mode required');
  if (signing.mode === 'signed' && (process.platform !== 'win32' || typeof signing.signAndInspect !== 'function' ||
    typeof signing.inspect !== 'function' || !/^[0-9a-f]{40}$/i.test(signing.thumbprint))) throw new Error('Signed build requires native signer and certificate pin');
  if (signing.mode === 'unsigned-qa') checkUnsignedEnvironment(process.env);
  payload = path.resolve(payload);
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const version = legacyConfig(pkg);
  if (!(await lstat(payload)).isDirectory()) throw new Error('Not a regular payload directory');
  const payloadOptions = { legacyUpdater, signed: signing.mode === 'signed' };
  await inspectPayload(payload, pkg.devDependencies.electron, payloadOptions);
  // A signed build also requires the independent ASAR/PE/fuses/content verifier.
  if ((signing.mode === 'signed' || legacyUpdater) && typeof verifyPayload !== 'function') throw new Error('Signed build requires an independent payload gate');
  const stage = await mkdtemp(path.join(tmpdir(), 'coiny-nsis-'));
  const verify = async (target, sign) => {
    if (signing.mode !== 'signed') { if (process.platform === 'win32') inspectNativeUnsigned(target); return; }
    const evidence = await (sign ? signing.signAndInspect : signing.inspect)(target);
    verifyWindowsSignature({ ...evidence, expectedSigned: 'true', expectedThumbprint: signing.thumbprint });
  };
  try {
    const snapshot = path.join(stage, 'payload');
    await cp(payload, snapshot, { recursive: true, dereference: false, errorOnExist: true, force: false });
    const kib = await inspectPayload(snapshot, pkg.devDependencies.electron, payloadOptions);
    if (verifyPayload) await verifyPayload(snapshot);
    await verify(path.join(snapshot, 'Coiny.exe'), false);
    if (legacyUpdater) await verify(path.join(snapshot, 'resources','elevate.exe'), false); // already signed AFTER the fuses/ASAR-resource edits
    await extract(compilerArchive, sources.compiler, stage, ['nsis-bundle']);
    await extract(templatesArchive, sources.templates, stage, ['package/templates/nsis']);
    const bundle = path.join(stage, 'nsis-bundle'), resources = path.join(bundle, 'windows'), win = process.platform === 'win32';
    if (!win && !['linux','darwin'].includes(process.platform)) throw new Error('Unsupported NSIS host');
    const compiler = win ? path.join(resources, 'Bin/makensis.exe') :
      path.join(bundle, process.platform === 'darwin' ? 'mac' : 'linux', process.arch, 'makensis');
    const templates = path.join(stage, 'package/templates/nsis');
    for (const uninstall of [true, false]) {
      await writeFile(path.join(templates, 'candidate.nsi'), sourceText({ templates, payload: snapshot, version, kib, uninstall }));
      execFileSync(compiler, [win ? '/NOCONFIG' : '-NOCONFIG', win ? '/V2' : '-V2', 'candidate.nsi'], {
        cwd: templates, env: compilerEnvironment(process.env, resources), stdio: 'inherit',
      });
      const image = path.join(templates, uninstall ? 'detached.exe' : 'candidate.exe');
      await assertPe(image, 0x14c);
      await verify(image, true);
    }
    await mkdir(output, { recursive: true });
    const target = path.join(output, 'CoinGram-Setup-' + version + '.exe');
    await copyFile(path.join(templates, 'candidate.exe'), target, constants.COPYFILE_EXCL);
    await verify(target, false);
    const digest = await hashFile(target, 'sha256');
    await writeFile(target + '.sha256', digest + '  ' + path.basename(target) + '\n', { flag: 'wx' });
    return { target, sha256: digest, bytes: (await stat(target)).size, mode: signing.mode };
  } finally { await rm(stage, { recursive: true, force: true }); }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [mode, payload, compilerArchive, templatesArchive, output] = process.argv.slice(2);
  if (mode !== '--unsigned-qa' || !output || process.argv.length !== 7) throw new Error('Usage: assemble.mjs --unsigned-qa PAYLOAD COMPILER.tgz TEMPLATES.tgz NEW-QA-OUTPUT');
  console.log(await assemble({ payload, compilerArchive, templatesArchive, output, signing: { mode: 'unsigned-qa' } }));
}
