import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const release = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');

test('existing web check validates source and cannot hide either audit exit code', () => {
  const web = ci.split('\n  web:\n')[1].split(/\n  [\w-]+:\n/)[0];
  assert.match(web, /name: Lint, test and build/);
  assert.match(web, /id: install\n        run: npm ci/);
  const steps = web.split('      - name: ').slice(1);
  const audits = steps.filter(s => s.startsWith('Audit '));
  assert.equal(audits.length, 2);
  for (const name of ['Lint', 'Typecheck', 'Check Web Push Edge Function', 'Test', 'Build web client']) {
    const index = steps.findIndex(s => s.startsWith(name + '\n'));
    assert.ok(index >= 0 && index < steps.indexOf(audits[0]), name);
  }
  for (const [step, cmd] of [[audits[0], 'npm audit --audit-level=low'], [audits[1], 'npm audit --omit=dev --audit-level=low']]) {
    assert.equal(step.split('\n').slice(1).map(s => s.trim()).filter(Boolean).join('\n'),
      "if: ${{ !cancelled() && steps.install.outcome == 'success' }}\nrun: " + cmd);
  }
  assert.doesNotMatch(web, /continue-on-error|upload-artifact|contents: write/);
});

test('release keeps the fail-fast dependency gate ahead of building or publishing', () => {
  const validate = release.split('\n  validate:\n')[1].split(/\n  [\w-]+:\n/)[0];
  const audit = validate.indexOf('npm audit --audit-level=low\n');
  const runtime = validate.indexOf('npm audit --omit=dev --audit-level=low\n');
  const build = validate.indexOf('npm run build');
  assert.ok(audit >= 0 && audit < runtime && runtime < build);
  assert.doesNotMatch(validate.split('      - name: Dependency audit')[1].split('      - name: ')[0], /continue-on-error|\|\|/);
});
