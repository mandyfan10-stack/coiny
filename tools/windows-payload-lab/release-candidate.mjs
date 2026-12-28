// Source-only alternative Windows packaging orchestration. The mock path runs
// end-to-end. The production path is deliberately closed pending native review.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { verifyGraph } from '../../scripts/qa/check-windows-root-graph.mjs';
import { verifyPreparedPayload } from './prepare-payload.mjs';
import { labManifest, labPackagerMetadata, viteEnvironment } from './manifest.mjs';
import { assemble, checkUnsignedEnvironment } from '../../scripts/qa/nsis/assemble.mjs';
import { addManualUpdateConfig, oldRelease, restoreLegacyUpdater } from '../../scripts/qa/nsis/legacy-updater.mjs';
import { inspectManualUpdateAsar } from './verify-manual-qa.mjs';
import { assertManualInventory } from '../../scripts/qa/nsis/verify-archive-readback.mjs';
import { publishPreparedOutput } from './output-transaction.mjs';
import { nativeSigning } from './native-signer.mjs';
import { productionEnvironment, requireProductionApproval, signingPlan } from './release-plan.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
async function treeDigest(dir) {
  const result = {};
  async function walk(base) {
    for (const e of await fs.readdir(path.join(dir,base),{withFileTypes:true})) {
      const rel = path.join(base,e.name);
      if (e.isDirectory()) await walk(rel);
      else {
        assert.ok(e.isFile(),'Unexpected payload member type');
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(path.join(dir,rel))) hash.update(chunk);
        result[rel.replaceAll('\\','/')] = hash.digest('hex');
      }
    }
  }
  await walk('');
  return result;
}
export async function buildCandidate({ mode, zipPath, compilerArchive, templatesArchive, oldResources, output }) {
  if (!['--mock-legacy-qa','--mock-manual-no-helper-qa','--production'].includes(mode)) throw new Error('Explicit candidate mode required');
  const manualNoHelper = mode === '--mock-manual-no-helper-qa';
  if (manualNoHelper && oldResources !== undefined) throw new Error('Manual QA never accepts a historical installer or helper');
  const isProd = mode === '--production';
  // Must run before reading environment configuration, signing material, or files.
  if (isProd) requireProductionApproval();
  else checkUnsignedEnvironment(process.env);
  await verifyGraph(root);
  const pkg = JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
  const environment = isProd ? productionEnvironment(process.env,pkg.version) : viteEnvironment(process.env);
  const signing = isProd ? nativeSigning(signingPlan(process.env)) : { mode:'unsigned-qa' };
  output = path.resolve(output);
  output = path.join(await fs.realpath(path.dirname(output)),path.basename(output));
  if (!isProd && /(^|[\\/])(?:release|dist-electron)(?:[\\/]|$)/i.test(output)) throw new Error('Mock candidate cannot stage into release output');
  const working = await fs.mkdtemp(path.join(tmpdir(),'coiny-installer-orchestration-'));
  try {
    const basename = (manualNoHelper ? 'Coiny-QA-Manual-NoHelper-' : 'CoinGram-Setup-') + pkg.version + '.exe';
    const files = [...(manualNoHelper ? ['QA-DETACHED-UNINSTALLER.json'] : []), ...(isProd ? [] : ['QA-ONLY-DO-NOT-PUBLISH.txt','QA-PAYLOAD-SHA256.json']),basename+'.sha256',basename];
    return await publishPreparedOutput(output, files, async staged => {
      // QA label precedes all candidate artifacts.
      if (!isProd) await fs.writeFile(path.join(staged,'QA-ONLY-DO-NOT-PUBLISH.txt'),
        manualNoHelper ? 'Unsigned experimental mock; manual update ONLY. No elevate.exe. Never publish or install on user systems. Does not verify upgrades or signing.\n' : 'Disposable mock Windows build with historical updater helper. Do not publish, install on real user PCs, or treat as release parity.\n',{flag:'wx'});
      // Isolate packager dependencies and Vite from the parent signing/QA env.
      const buildMode = isProd?'production':'mock';
      const prepareScript = fileURLToPath(new URL('./prepare-payload.mjs',import.meta.url));
      execFileSync(process.execPath,[prepareScript,path.resolve(zipPath),working,buildMode],
        {cwd:root,env:environment,stdio:'inherit'});
      const manifest = labManifest(pkg), metadata = labPackagerMetadata(manifest);
      const stage = path.join(working,'stage'), payload=path.join(working,'package','Coiny-win32-x64');
      if (isProd) throw new Error('Vetted production updater helper required; historical fixture is QA-only.');
      let beforeManual;
      if (manualNoHelper) {
        // Strict legacyConfig in assemble pins interactive scope selection and rejects
        // perMachine or unreviewed options. Do not copy/install/run the old helper.
        beforeManual = await treeDigest(payload);
        await inspectManualUpdateAsar(path.join(payload,'resources','app.asar'));
        await addManualUpdateConfig(payload);
      } else {
        await restoreLegacyUpdater({payload,extractedOld:path.resolve(oldResources)});
      }
      const signed = signing.mode === 'signed';
      if (signed) {
        // Sign only the already verified app image and pinned updater helper.
        // No modifications after signing. The assembler signs detached uninstaller
        // before embedding it and the final installation EXE after compilation.
        for (const file of ['Coiny.exe','resources/elevate.exe']) await signing.signAndInspect(path.join(payload,file));
      }
      await verifyPreparedPayload(payload,stage,manifest,metadata,signed);
      const verifiedBytes = await treeDigest(payload);
      if (manualNoHelper) {
        assertManualInventory(verifiedBytes);
        // Assert that adding the pinned config changed no existing file and
        // introduced no other name. Compare to the same *actual prepared* tree.
        assert.deepEqual(verifiedBytes, {...beforeManual, 'resources/app-update.yml':oldRelease.configSha256});
      }
      const result = await assemble({payload,compilerArchive,templatesArchive,output:staged,signing,legacyUpdater:!manualNoHelper,manualNoHelper,
        verifyPayload: async candidate => {
          await verifyPreparedPayload(candidate,stage,manifest,metadata,signed);
          assert.deepEqual(await treeDigest(candidate),verifiedBytes,'Payload changed between verification and assembly');
        }});
      if (manualNoHelper) {
        assert.match(result.detachedSha256,/^[a-f0-9]{64}$/);
        await fs.writeFile(path.join(staged,'QA-DETACHED-UNINSTALLER.json'),JSON.stringify({sha256:result.detachedSha256})+'\n',{flag:'wx'});
      }
      if (!isProd) await fs.writeFile(path.join(staged,'QA-PAYLOAD-SHA256.json'),
        JSON.stringify(Object.fromEntries(Object.entries(verifiedBytes).sort(([a],[b])=>a.localeCompare(b))),null,2)+'\n',{flag:'wx'});
      return {...result, target:path.join(output,basename), payloadFiles:Object.keys(verifiedBytes).length, historicalUpdaterFixture:!manualNoHelper,manualNoHelper, production:isProd};
    });
  } finally { await fs.rm(working,{recursive:true,force:true}); }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [mode,zipPath,compilerArchive,templatesArchive,...args] = process.argv.slice(2);
  const isManual = mode === '--mock-manual-no-helper-qa';
  const [oldResources, output, ...extra] = isManual ? [undefined, ...args] : args;
  if (mode === '--production' && !output) {
    requireProductionApproval();
    throw new Error('Production packaging requires a separately reviewed, explicitly configured entry point.');
  }
  if (!output || extra.length) throw new Error('Usage: release-candidate.mjs --mock-manual-no-helper-qa <runtime.zip> <compiler.tgz> <templates.tgz> <fresh-qa-output> OR --mock-legacy-qa <runtime.zip> <compiler.tgz> <templates.tgz> <extracted-old> <fresh-qa-output>');
  try { console.log(await buildCandidate({mode,zipPath,compilerArchive,templatesArchive,oldResources,output})); }
  catch (error) { console.error(error.message);process.exitCode=1; }
}
