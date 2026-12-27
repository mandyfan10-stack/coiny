import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const stages = new Set([
  'recipient-setup', 'sender-setup', 'open-chat', 'composer-ready', 'seed',
  'position-row', 'open-toolbar', 'open-drawer', 'measure', 'scroll',
  'reopen', 'verify', 'complete',
]);

// Persist before every potentially blocking operation, including the first
// login. Do not retain any caller-supplied data other than these fixed labels.
export function reactionProgress(directory, retry) {
  if (!Number.isSafeInteger(retry) || retry < 0) throw new Error('Invalid reaction attempt');
  const file = join(directory, `progress-${retry}.json`);
  const history = [];
  return async stage => {
    if (!stages.has(stage)) throw new Error('Invalid reaction stage');
    history.push(stage);
    await mkdir(directory, { recursive: true });
    await writeFile(file + '.tmp', JSON.stringify({ stages: history }));
    await rename(file + '.tmp', file);
  };
}
