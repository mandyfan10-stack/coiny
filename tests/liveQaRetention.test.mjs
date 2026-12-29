import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { failureSummary, requiredCases, verifyLiveSuite } from '../scripts/live-qa-reporter.mjs';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
test('live reporter rejects missing, skipped, expected-failed and interrupted cases', () => {
  const cases = requiredCases.map(([file, title]) => ({ location: { file }, title, expectedStatus: 'passed', results:[{status:'passed'}] }));
  assert.equal(verifyLiveSuite(cases), true);
  assert.equal(verifyLiveSuite([]), false);
  assert.equal(verifyLiveSuite(cases.slice(1)), false);
  assert.equal(verifyLiveSuite([cases[1], ...cases.slice(1)]), false);
  for (const diff of [{results:[]}, {results:[{status:'skipped'}]}, {results:[{status:'interrupted'}]}, {expectedStatus:'failed'}, {results:[{status:'timedOut'}]}]) {
    assert.equal(verifyLiveSuite([{...cases[0],...diff}, ...cases.slice(1)]), false);
  }
  assert.equal(verifyLiveSuite([{...cases[0],results:[{status:'failed'},{status:'passed'}]}, ...cases.slice(1)]), true);
});
test('live Actions jobs retain only explicitly sanitized diagnostics; mock reports remain separate', () => {
  for (const [workflow,job,next] of [['ci','live-e2e','mock-ui-e2e'],['release','validate','production-web']]) {
    const s = read('.github/workflows/'+workflow+'.yml').split('\n  '+job+':\n')[1].split('\n  '+next+':\n')[0];
    assert.match(s, /COINY_MANDATORY_LIVE_E2E: 'true'\s+E2E_USER_A:/);
    assert.deepEqual([...s.matchAll(/uses: actions\/upload-artifact@[\s\S]*?\n +path: ([^\n]*)/g)].map(m=>m[1]),
      [...(workflow === 'ci' ? ['test-results/live-qa-summary/outcomes.json'] : []), 'test-results/call-diagnostics/*.json', 'test-results/reaction-drawer/*.json']);
    assert.doesNotMatch(s, /playwright-report/);
  }
});

test('failure summary is bounded and retains only fixed case IDs, discovery and outcome enums', () => {
  const marker = 'NOT_FOR_REPORT';
  const cases = requiredCases.map(([file, title]) => ({
    title, location: { file: '/'+marker+'/'+file }, expectedStatus: 'passed',
    results: [{ status:'failed', error: { message: marker }, stdout: [marker] }, {status:'passed'}],
  }));
  const extra = {...cases[0], title: marker};
  cases[1].results = Array(8).fill({ status: marker, attachments: [marker] });
  cases[1].expectedStatus = marker;
  const report = failureSummary([cases[0], cases[1], cases[3], cases[3], extra], marker);
  assert.deepEqual(report, {version:1, run:'unknown', cases:[
    { id:'call', discovery:'found', expected:'passed', attempts:['failed', 'passed'] },
    { id:'call-delayed-subscription', discovery:'found', expected:'unknown', attempts:['unknown','unknown','unknown','unknown'] },
    { id:'read-receipt', discovery:'missing', expected:null, attempts:[] },
    { id:'reaction-layout', discovery:'duplicate', expected:null, attempts:[] },
  ]});
  assert.equal(JSON.stringify(report).includes(marker), false);
});
