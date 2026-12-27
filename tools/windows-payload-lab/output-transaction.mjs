// Final artifacts are linked only after the private build completes. Never
// recursively delete a caller-named directory or replace existing output.
import * as fs from 'node:fs/promises';
import path from 'node:path';

export async function publishPreparedOutput(output, filenames, prepare, link = fs.link) {
  if (!filenames.length || new Set(filenames).size !== filenames.length ||
      filenames.some(name => typeof name !== 'string' || /[\\/:]/.test(name) || !name || name === '.' || name === '..')) {
    throw Error('Expected distinct output basenames');
  }
  try {
    await fs.lstat(output);
    throw Error('Output already exists');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  // Sibling staging keeps hard links on one filesystem. Unsupported storage
  // fails closed rather than falling back to an overwriting move or copy.
  const staging = await fs.mkdtemp(path.join(path.dirname(output), '.coiny-candidate-'));
  const published = [];
  let identity;
  try {
    const result = await prepare(staging);
    const entries = await fs.readdir(staging, { withFileTypes: true });
    if (entries.length !== filenames.length || entries.some(e => !e.isFile() || !filenames.includes(e.name))) {
      throw Error('Incomplete or unexpected candidate output');
    }
    await fs.mkdir(output); // exclusive; includes an empty racing directory
    identity = await fs.lstat(output, { bigint: true });
    for (const name of filenames) {
      const file = path.join(staging, name);
      const stat = await fs.lstat(file, { bigint: true });
      await link(file, path.join(output, name)); // exclusive, including on NTFS
      published.push({ name, stat });
    }
    return result;
  } catch (error) {
    if (identity) {
      const entry = await fs.lstat(output, { bigint: true }).catch(() => null);
      if (entry && entry.dev === identity.dev && entry.ino === identity.ino) {
        for (const { name, stat } of published.reverse()) {
          const target = path.join(output, name);
          const current = await fs.lstat(target, { bigint: true }).catch(() => null);
          if (current && current.dev === stat.dev && current.ino === stat.ino) await fs.unlink(target);
        }
        try { await fs.rmdir(output); } catch (e) { if (!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code)) throw e; }
      }
    }
    throw error;
  } finally { await fs.rm(staging, { recursive: true, force: true }); }
}
