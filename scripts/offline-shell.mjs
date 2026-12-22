import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const digest = value => createHash('sha256').update(value).digest();
export function offlineShell() {
  return {
    name: 'coiny-offline-shell',
    apply: 'build',
    enforce: 'post',
    writeBundle({ dir }, bundle) {
      // Use this release's outputs, never a deployment directory containing previous builds.
      const html = readFileSync(join(dir, 'index.html'));
      const document = 'coiny-shell-' + digest(html).toString('hex') + '.html';
      writeFileSync(join(dir, document), html);
      const publicAsset = /^assets\/[\w.-]+-[\w-]{8,}\.(?:js|css)$/;
      const publicLogo = /^assets\/logo-[\w-]{8,}\.png$/;
      const files = [document, ...Object.keys(bundle).filter(path => publicAsset.test(path) || publicLogo.test(path))]
        .sort().map(path => [path, 'sha256-' + digest(readFileSync(join(dir, path))).toString('base64')]);
      if (!files.some(([path]) => path.endsWith('.js'))) throw new Error('Empty offline application shell');
      const revision = digest(JSON.stringify(files)).toString('hex');
      const marker = '/* COINY_OFFLINE_SHELL */ null';
      const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
      if (!source.includes(marker)) throw new Error('Missing offline shell placeholder');
      writeFileSync(join(dir, 'sw.js'), source.replace(marker, JSON.stringify({ document, files, revision })));
    }
  };
}
