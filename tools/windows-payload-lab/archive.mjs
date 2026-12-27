import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { extractFile, listPackage, statFile } from '@electron/asar';
import { sha256 } from './manifest.mjs';

// ASAR listPackage uses path.join and the pinned getFile/statFile implementation
// splits on the host's path.sep. Keep a portable inventory key but pass a native
// relative member path to every ASAR API; on Windows '/' lookups fail.
export function archiveMemberPath(raw, hostPath = path) {
  assert.ok(typeof raw === 'string' && raw.startsWith(hostPath.sep), 'Invalid ASAR member root');
  const components = raw.slice(1).split(hostPath.sep);
  assert.ok(components.every(name => name && name !== '.' && name !== '..' && !/[:/\\\0]/.test(name)),
    'Invalid ASAR member path');
  return { key: components.join('/'), native: hostPath.join(...components) };
}

async function inventory(dir, base = '', result = new Map()) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const rel = base + e.name;
    if (e.isDirectory()) {
      result.set(rel, 'directory');
      await inventory(path.join(dir, e.name), rel + '/', result);
    } else {
      assert.ok(e.isFile(), 'Unexpected non-file in staging directory');
      result.set(rel, 'file');
    }
  }
  return result;
}

// Require all staged files and directories exactly once, reject all loose
// members and links (even links that happen to point to valid archived files).
export async function verifyArchiveInventory(stage, asar, manifest) {
  const expected = await inventory(stage);
  assert.equal(expected.get('package.json'), 'file', 'Missing staged application manifest');
  const count = [...expected.values()].filter(kind => kind === 'file').length;
  for (const raw of listPackage(asar)) {
    const { key, native } = archiveMemberPath(raw);
    const st = statFile(asar, native, false);
    assert.ok(!('link' in st) && !st.unpacked, 'Unexpected ASAR link or unpacked entry: ' + key);
    const directory = 'files' in st;
    assert.equal(expected.get(key), directory ? 'directory' : 'file', 'Unexpected ASAR entry: ' + key);
    assert.ok(expected.delete(key), 'Repeated ASAR entry: ' + key);
    if (directory) continue;
    const extracted = extractFile(asar, native, false);
    const staged = await fs.readFile(path.join(stage, native));
    if (key === 'package.json') {
      // Packager reformats this file. Check exact parsed identity on both sides.
      assert.deepEqual(JSON.parse(extracted.toString('utf8')), manifest);
      assert.deepEqual(JSON.parse(staged.toString('utf8')), manifest);
    } else {
      assert.equal(sha256(extracted), sha256(staged), 'ASAR byte mismatch: ' + key);
    }
  }
  assert.equal(expected.size, 0, 'Missing ASAR entries');
  return count;
}
