import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

// A successful release must attest the named live cases, not simply discover
// files. Do not retain potentially sensitive auth call arguments, console
// output, error snapshots, HTTP traces, or real-time frames in Actions logs.
export const requiredCases = [
  ['two-user-call.spec.mjs', 'two users establish and finish a WebRTC audio call with remote media'],
  ['two-user-call.spec.mjs', 'two users establish and finish a WebRTC audio call with remote media after delayed recipient subscription'],
  ['two-user-read-receipt.spec.mjs', 'read receipt survives reload for both users'],
  ['reaction-drawer-layout.spec.mjs', 'reaction drawer stays wide and fully visible at chat top'],
];
const matches = (entry, file, title) => basename(entry.location.file) === file && entry.title === title;

export function verifyLiveSuite(cases) {
  return requiredCases.every(([file, title]) => cases.filter(t => matches(t, file, title)).length === 1)
    && cases.every(t => t.expectedStatus === 'passed' && t.results.at(-1)?.status === 'passed');
}

// A bounded, fixed-schema failure artifact allows inspection without opening
// job logs. Never serialize TestCase/TestResult objects, error strings or paths.
const safeStatuses = new Set(['passed', 'failed', 'timedOut', 'skipped', 'interrupted']);
const safeStatus = value => safeStatuses.has(value) ? value : 'unknown';
const caseIds = ['call', 'call-delayed-subscription', 'read-receipt', 'reaction-layout'];
export function failureSummary(cases, runStatus) {
  return {
    version: 1,
    run: safeStatus(runStatus),
    cases: requiredCases.map(([file, title], index) => {
      const entries = cases.filter(entry => matches(entry, file, title));
      const entry = entries.length === 1 ? entries[0] : null;
      return {
        id: caseIds[index],
        discovery: entry ? 'found' : entries.length ? 'duplicate' : 'missing',
        expected: entry ? safeStatus(entry.expectedStatus) : null,
        // The workflow currently runs at most twice. Preserve the final result
        // even if the retry policy changes, without serializing arbitrary data.
        attempts: entry ? entry.results.slice(-4).map(r => safeStatus(r.status)) : [],
      };
    }),
  };
}

export default class LiveQaReporter {
  printsToStdio() { return true; }
  onBegin(_config, suite) { this.suite = suite; }
  onTestEnd(entry, result) {
    const n = requiredCases.findIndex(([file, title]) => matches(entry, file, title));
    console.log(`Live QA ${n < 0 ? 'additional case' : requiredCases[n][1]}: ${result.status} (${result.duration} ms)`);
  }
  onError() { console.error('Live QA runner error; raw diagnostics suppressed.'); }
  onEnd(result) {
    const cases = this.suite?.allTests() ?? [];
    if (result.status === 'passed' && verifyLiveSuite(cases)) return;
    if (process.env.COINY_SAFE_QA_SUMMARY === 'true') {
      // Only enabled for the isolated CI job. The fixed destination is the
      // sole additional artifact path, not a glob of the test output folder.
      const dir = 'test-results/live-qa-summary';
      const path = dir + '/outcomes.json';
      mkdirSync(dir, { recursive: true });
      writeFileSync(path + '.tmp', JSON.stringify(failureSummary(cases, result.status)), { mode: 0o600 });
      renameSync(path + '.tmp', path);
    }
    console.error('Live QA incomplete: each mandatory case must actually pass.');
    return { status: result.status === 'passed' ? 'failed' : result.status };
  }
}
