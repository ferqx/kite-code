import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  nativeServiceExecutable,
  verifyNativeRuntimeBundle,
} from '@kite-ai/service/native-runtime-assets';
import { readCollaborationCodexEvidence } from './collaboration-codex-native-model-evidence.fixture';
import { prepareCollaborationCodexHome } from './collaboration-codex-native-setup.fixture';
import { createCollaborationCodexNativeWorkspace } from './collaboration-codex-native-workspace.fixture';

const scenarios = new Set([
  'brief',
  'narrow',
  'review',
  'handoff',
  'capacity',
  'alert',
  'progress',
  'directory-progress',
  'interruption',
  'interruption-idle',
  'stop',
  'stop-active',
  'root-stop',
  'root-stop-batch',
  'queue-stop',
  'queue-stop-idle',
  'stop-idle',
  'guide',
  'guide-active-work',
  'guide-queued',
  'mail-blocker',
  'mail-blocker-active',
  'mail-idle',
  'mail-idle-action-in-message',
  'mail-idle-auto',
  'mail-idle-auto-relay',
  'finance-handoff',
  'finance-review',
  'finance-workspace-handoff',
  'follow',
  'missing',
]);
const [scenario, candidateRoot, delegation] = Bun.argv.slice(2);
if (
  process.env.KITE_RUN_LIVE_CODEX_COLLABORATION !== '1' ||
  !scenario ||
  !scenarios.has(scenario) ||
  !candidateRoot ||
  !isAbsolute(candidateRoot) ||
  (delegation !== undefined && delegation !== '--delegate')
)
  throw Error(
    'Use KITE_RUN_LIVE_CODEX_COLLABORATION=1 with an explicit scenario and absolute native candidate directory.',
  );
const repository = resolve(import.meta.dir, '../../../..');
const absoluteCandidateRoot = realpathSync(candidateRoot);
const candidate = JSON.parse(readFileSync(join(absoluteCandidateRoot, 'candidate.json'), 'utf8'));
const native = verifyNativeRuntimeBundle(join(absoluteCandidateRoot, 'candidate'));
if (
  native.digest !== candidate.digest ||
  candidate.moved !== native.root ||
  candidate.electron !== join(native.root, native.manifest.entries.electron) ||
  candidate.serviceEntry !== join(native.terminal.root, native.terminal.manifest.entries.service)
)
  throw Error('Configured candidate paths or digest differ from the verified Native bundle.');
const acceptance = join(repository, 'dist/acceptance');
mkdirSync(acceptance, { recursive: true, mode: 0o700 });
const evidence = mkdtempSync(join(acceptance, `codex-native-${scenario}-`));
console.log(`ACCEPTANCE_EVIDENCE ${evidence}`);
const home = join(evidence, 'home');
const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex');
const materials = createCollaborationCodexNativeWorkspace(join(evidence, 'materials'));
const workspaceStatements =
  scenario === 'finance-review' || scenario === 'finance-workspace-handoff';
const financeScenario = scenario === 'finance-handoff' || workspaceStatements;
const idleMail = scenario.startsWith('mail-idle');
const permissionMode =
  workspaceStatements ||
  (idleMail && !scenario.startsWith('mail-idle-auto')) ||
  scenario === 'mail-blocker-active'
    ? 'accept_edits'
    : 'auto';
const reconciliation = scenario.startsWith('mail-blocker') || idleMail || financeScenario;
const workspace =
  scenario === 'interruption' || scenario === 'interruption-idle'
    ? materials.combinedWorkspace
    : reconciliation
      ? materials.reconciliationWorkspace
      : materials.refundWorkspace;
const rootTitle = idleMail ? '南山店跨月核对' : reconciliation ? '月底两店对账' : '退款上线评审';
const { database, storeId } = await prepareCollaborationCodexHome({
  home,
  workspace,
  codexHome,
  mode: permissionMode,
  sessions: [
    { id: 'root', title: rootTitle },
    { id: 'aside', title: '随手记' },
  ],
});
let newClientEvidence: { path: string; content: string } | undefined;
if (scenario === 'follow' || scenario === 'guide-active-work') {
  const path = materials.addClient38Evidence();
  const held = join(evidence, 'incoming-tablet-log.json');
  renameSync(path, held);
  newClientEvidence = { path, content: readFileSync(held, 'utf8') };
}
if (scenario === 'missing')
  renameSync(
    join(workspace, 'support', 'refund-replies.md'),
    join(evidence, 'pending-customer-replies.md'),
  );
const configuration = join(evidence, 'window-config.json');
const finance = financeScenario
  ? {
      statements: (workspaceStatements
        ? [join(workspace, 'stores/guangzhou'), join(workspace, 'stores/shenzhen')]
        : materials.externalStatementDirectories
      ).map((path) => join(path, 'statement.csv')),
      output: join(workspace, 'exports/month-end-differences.csv'),
      originalHashes: materials.sourceHashes,
    }
  : undefined;
writeFileSync(
  configuration,
  JSON.stringify({
    candidate: { ...candidate, serviceExecutable: nativeServiceExecutable(native).executable },
    repository,
    home,
    evidence,
    database,
    storeId,
    workspace,
    scenario,
    permissionMode,
    codexHome,
    rootTitle,
    requestDelegation: delegation === '--delegate',
    newClientEvidence,
    finance,
  }),
  { mode: 0o600 },
);
const built = await Bun.build({
  entrypoints: [
    join(
      import.meta.dir,
      idleMail
        ? 'collaboration-codex-native-mail.fixture.ts'
        : 'collaboration-codex-native-driver.fixture.ts',
    ),
  ],
  outdir: evidence,
  naming: 'window-driver.mjs',
  target: 'node',
  format: 'esm',
  packages: 'external',
});
if (!built.success) throw Error(built.logs.map(String).join('\n'));
const driver = Bun.spawn(
  [realpathSync(Bun.which('node')!), built.outputs[0]!.path, configuration],
  {
    cwd: dirname(configuration),
    stdin: 'ignore',
    stdout: 'inherit',
    stderr: 'inherit',
  },
);
const exitCode = await driver.exited;
const blockerReport =
  scenario === 'mail-blocker-active' && !exitCode
    ? JSON.parse(readFileSync(join(evidence, 'report.json'), 'utf8'))
    : undefined;
const blockingMail = blockerReport?.blockingMail[0];
const guidance =
  scenario === 'guide-active-work' && !exitCode
    ? JSON.parse(readFileSync(join(evidence, 'report.json'), 'utf8')).guidance
    : undefined;
const mail =
  idleMail && !exitCode
    ? JSON.parse(readFileSync(join(evidence, 'mail-interaction.json'), 'utf8')).mail
    : blockingMail && { ...blockingMail, senderRelation: 'child' };
const facts = await readCollaborationCodexEvidence(home, evidence, mail, guidance);
const verifyParentResults =
  scenario === 'capacity' ||
  scenario === 'directory-progress' ||
  scenario === 'guide-active-work' ||
  idleMail;
console.log(
  JSON.stringify({
    scenario,
    modelConfigurationVerified: facts.exactConfiguration,
    dispatched: facts.models.length,
    ...(verifyParentResults ? { parentResultsVerified: facts.parentResultsVerified } : {}),
    ...(guidance ? { sameRunGuidanceVerified: facts.sameRunGuidanceVerified } : {}),
    ...(mail
      ? {
          exactMailDeliveryVerified: facts.exactMailDelivery,
          workVersusMailGuidanceVerified: facts.workVersusMailGuidanceVerified,
        }
      : {}),
  }),
);
process.exitCode =
  exitCode ||
  Number(
    !facts.exactConfiguration ||
      (verifyParentResults && !facts.parentResultsVerified) ||
      (scenario === 'guide-active-work' && !facts.sameRunGuidanceVerified) ||
      (blockerReport && (!blockerReport.steps.openedBlockingMail || !facts.exactMailDelivery)) ||
      (idleMail && (!facts.exactMailDelivery || !facts.workVersusMailGuidanceVerified)),
  );
