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
    console.error('Live QA incomplete: each mandatory case must actually pass.');
    return { status: result.status === 'passed' ? 'failed' : result.status };
  }
}
