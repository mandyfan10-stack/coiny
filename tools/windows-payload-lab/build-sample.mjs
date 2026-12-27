// Source-only experiment: mock web asset and genuine Electron Windows payload.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { preparePayload, verifyPreparedPayload } from './prepare-payload.mjs';
import { viteEnvironment } from './manifest.mjs';
const [zipPath, workParent = tmpdir(), ...extra] = process.argv.slice(2);
if (!zipPath || extra.length) throw new Error('Usage: build-sample.mjs <official Electron zip> [existing work parent]');
const work = await mkdtemp(path.join(path.resolve(workParent),'coiny-unsigned-lab-'));
const {payload, stage, manifest, metadata} = await preparePayload({zipPath,work,mode:'mock',environment:viteEnvironment(process.env)});
const count=await verifyPreparedPayload(payload,stage,manifest,metadata);
console.log(`Verified ${count} files in unsigned, mock-only Windows payload: ${payload}`);
