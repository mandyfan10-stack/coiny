# Unsigned Windows payload compatibility lab

This is an isolated experiment, not the release packager. It never signs, installs, uploads, changes a tag, or publishes. Its own strict audit is **additional** to the root audit, not a way to pass the release check. Do not copy its mock artifacts to a release. Source and package locks only belong in Git.

Use a clean checkout, Node 24, and normal root dependencies installed with `npm ci`. No local `.env*` files other than `.env.example`. From this directory:

1. Run `npm ci --ignore-scripts` and `npm test`.
2. Download [electron-v43.8.3-win32-x64.zip from Electron's official release](https://github.com/electron/electron/releases/download/v43.8.3/electron-v43.8.3-win32-x64.zip). Do not unzip it. The lab checks both its bytes and the npm-distributed Electron checksum against the checked-in SHA-256 pin.
3. Run `npm run build:sample -- /absolute/path/to/electron-v43.8.3-win32-x64.zip`. Optionally pass an existing scratch directory as the second argument. Allow about 2 GB of free space. A strict audit of this lab's separate lock precedes packaging. Nothing overwrites the project's dist or release directories.
4. The last line names a fresh `coiny-unsigned-lab-*/package/Coiny-win32-x64` payload for **disposable upgrade tests only**. Clean up the generated scratch directory when finished.

The script builds mock web assets with Vite without carrying through Vite/backend or signing environment variables. It packages only those files, the desktop entry point, and the original runtime identity (`coingram-chat`). It checks all nine project fuses, the Windows executable's embedded integrity record against the actual ASAR header, the full file inventory and file bytes, and the absence of loose application resources. The package uses Electron's public Windows runtime and the project's .ico.

This proves a payload can be constructed and checked without invoking electron-builder. It does **not** prove Windows launch, legacy upgrade behavior, install scope, user-data migration, uninstallation, signature trust, Android/web readiness, or publishability. The project still requires a verified NSIS upgrade path, full root audit and all regular release gates.
