import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import {
  nativeServiceExecutable,
  verifyNativeRuntimeBundle,
} from '@kite-ai/service/native-runtime-assets';
import { readCollaborationCodexEvidence } from './collaboration-codex-native-model-evidence.fixture';
import { prepareCollaborationCodexHome } from './collaboration-codex-native-setup.fixture';

const candidatePath = Bun.argv[2];
if (
  process.env.KITE_RUN_LIVE_CODEX_GUIDANCE !== '1' ||
  !candidatePath ||
  !isAbsolute(candidatePath)
)
  throw Error('Use KITE_RUN_LIVE_CODEX_GUIDANCE=1 and an absolute current Native candidate path.');
const repository = resolve(import.meta.dir, '../../../..');
const native = verifyNativeRuntimeBundle(candidatePath);
const evidence = mkdtempSync(join(repository, 'dist/acceptance/codex-native-guidance-'));
console.log('ACCEPTANCE_EVIDENCE', evidence);
const home = join(evidence, 'home');
const workspace = join(evidence, 'workspace');
const incoming = join(evidence, 'supplier-counts.txt');
mkdirSync(workspace, { mode: 0o700 });
writeFileSync(join(workspace, 'warehouse.txt'), '订货箱数\nBX-11: 18\nBX-24: 30\n', { flag: 'wx' });
writeFileSync(incoming, '到货箱数\nBX-11: 17\nBX-24: 25\n', { flag: 'wx' });
const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex');
const seed = await prepareCollaborationCodexHome({
  home,
  workspace,
  codexHome,
  mode: 'accept_edits',
  sessions: [
    { id: 'root', title: '备货复核' },
    { id: 'aside', title: '待办草稿' },
  ],
});
const config = join(evidence, 'configuration.json');
writeFileSync(
  config,
  JSON.stringify({
    ...seed,
    repository,
    workspace,
    home,
    codexHome,
    incoming,
    evidence,
    candidate: {
      moved: native.root,
      electron: join(native.root, native.manifest.entries.electron),
      serviceEntry: join(native.terminal.root, native.terminal.manifest.entries.service),
      serviceExecutable: nativeServiceExecutable(native).executable,
      digest: native.digest,
    },
  }),
  { mode: 0o600 },
);
const built = await Bun.build({
  entrypoints: [join(import.meta.dir, 'foreground-guidance-native-driver.fixture.ts')],
  outdir: evidence,
  naming: 'window.mjs',
  target: 'node',
  packages: 'external',
});
assert(built.success, built.logs.map(String).join('\n'));
const driver = Bun.spawn([realpathSync(Bun.which('node')!), built.outputs[0]!.path, config], {
  stdout: 'inherit',
  stderr: 'inherit',
  signal: AbortSignal.timeout(360_000),
});
const exit = await driver.exited;
if (exit !== 0) process.exit(exit);
const facts = JSON.parse(readFileSync(join(evidence, 'window.json'), 'utf8')) as {
  guideId: string;
  guideRun: string;
  followUpId: string;
  followUpRun: string;
  toolId: string;
  requestsAfterPendingReload: number;
  requestsAfterCold: number;
};
const model = await readCollaborationCodexEvidence(home, evidence);
assert.equal(model.exactConfiguration, true);
assert.equal(model.models.length, facts.requestsAfterCold);
assert.ok(model.models.every(({ state }) => state === 'succeeded'));
const firstGuide = model.models.find(({ sources }) => sources.includes(facts.guideId));
assert(firstGuide && firstGuide.run_id === facts.guideRun);
assert.equal(model.models.indexOf(firstGuide), facts.requestsAfterPendingReload);
assert.ok(firstGuide.sources.includes(facts.toolId));
const firstFollowUp = model.models.find(({ sources }) => sources.includes(facts.followUpId));
assert(firstFollowUp && firstFollowUp.run_id === facts.followUpRun);
assert.notEqual(facts.guideRun, facts.followUpRun);
writeFileSync(
  join(evidence, 'guidance-model-verification.json'),
  JSON.stringify(
    {
      provider: firstGuide.provider,
      model: firstGuide.model,
      protocol: firstGuide.protocol,
      reasoningEffort: firstGuide.effort,
      requests: model.models.map(({ id, run_id, state, sources }) => ({
        id,
        runId: run_id,
        state,
        sources,
      })),
      guidance: { commandId: facts.guideId, firstModelId: firstGuide.id, toolId: facts.toolId },
      followUp: { commandId: facts.followUpId, firstModelId: firstFollowUp.id },
    },
    null,
    2,
  ),
  { mode: 0o600 },
);
console.log(
  JSON.stringify({
    exactBinding: model.exactConfiguration,
    nativeRequests: model.models.length,
    evidence,
  }),
);
