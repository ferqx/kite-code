import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createArtifactStore } from '../../../src/artifacts';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import type { Store } from '../../../src/storage/port';
import { binding, compressionNextWindowMode } from './run-resume-fixture';
import { detachedChildStartupMode, groupOptions } from './run-resume-group-fixture';

const [directory, mode, recoveryPhase] = process.argv.slice(2) as [
  string,
  string,
  string | undefined,
];
if (!recoveryPhase) writeFileSync(join(directory, 'ledger'), '');
if (!recoveryPhase && mode === 'planned_context_change')
  writeFileSync(join(directory, 'AGENTS.md'), 'Original project instruction.');
const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
const store = await openSqliteStore(profile);
const expectedStoreId = (await store.getMetadata()).storeId;
async function stop(executionId: string, terminalRootRunId?: string) {
  const runId =
    terminalRootRunId ?? (await store.getView('s')).runs.find((run) => run.isActive)!.id;
  const session = (await store.getSession('s'))!;
  writeFileSync(
    join(directory, 'ready.tmp'),
    JSON.stringify({
      expectedStoreId,
      runId,
      expectedOwnerGeneration: session.ownerGeneration,
      executionId,
    }),
  );
  renameSync(
    join(directory, 'ready.tmp'),
    join(directory, recoveryPhase ? `ready-${recoveryPhase}.json` : 'ready.json'),
  );
  await new Promise<void>(() => {});
}
let settledTools = 0;
let dispatchedModels = 0;
const groupPartials = new Set<string>();
let groupActivations = 0;
const groupApprovals = new Set<string>();
const wrapped = new Proxy(store, {
  get(target, key) {
    if (key === 'retireUnsentModelForContextRefresh' && recoveryPhase === 'retirement')
      return async (input: Parameters<Store['retireUnsentModelForContextRefresh']>[0]) => {
        await store.retireUnsentModelForContextRefresh(input);
        await stop(input.executionId);
      };
    if (key === 'planExecution' && recoveryPhase === 'before-business')
      return async (input: Parameters<Store['planExecution']>[0]) => {
        if (input.kind === 'model') {
          if ((input.decisionSource as { compressionId?: string })?.compressionId)
            throw Error('automatic summary was planned again');
          const original = JSON.parse(readFileSync(join(directory, 'ready.json'), 'utf8'));
          await stop(original.executionId);
        }
        return store.planExecution(input);
      };
    if (key === 'planExecution' && recoveryPhase === 'replacement')
      return async (input: Parameters<Store['planExecution']>[0]) => {
        const execution = await store.planExecution(input);
        if ((execution.decisionSource as { contextRefreshOf?: string } | null)?.contextRefreshOf)
          await stop(execution.id);
        return execution;
      };
    if (key === 'requestInteraction' && mode === 'group_approval')
      return async (input: Parameters<Store['requestInteraction']>[0]) => {
        const result = await store.requestInteraction(input);
        groupApprovals.add(result.id);
        if (groupApprovals.size === 3) {
          for (;;) {
            const root = await store.getView('s');
            if (root.runs.some((run) => run.isActive))
              await stop(
                root.executions.filter((execution) => execution.kind === 'model').at(-1)!.id,
              );
            await Bun.sleep(5);
          }
        }
        return result;
      };
    if (key === 'activateChildRun' && mode === 'group_activation')
      return async () => {
        if (++groupActivations === 3) {
          for (;;) {
            const root = await store.getView('s');
            if (root.runs.some((run) => run.isActive)) {
              await stop(
                root.executions.filter((execution) => execution.kind === 'model').at(-1)!.id,
              );
            }
            await Bun.sleep(5);
          }
        }
        await new Promise<void>(() => {});
      };

    if (key === 'persistModelPartial')
      return async (input: Parameters<Store['persistModelPartial']>[0]) => {
        const result = await store.persistModelPartial(input);
        const ex = await store.getExecution(input.executionId);
        if (mode === detachedChildStartupMode && ex && ex.sessionId !== 's') {
          for (;;) {
            const root = (await store.getView('s')).runs.find((run) => run.status === 'completed');
            if (root) await stop(ex.id, root.id);
            await Bun.sleep(5);
          }
        }
        if (mode === 'group_background_job' && ex?.sessionId !== 's') {
          for (;;) {
            const root = await store.getView('s');
            if (root.runs.some((run) => run.isActive))
              await stop(
                root.executions.filter((execution) => execution.kind === 'model').at(-1)!.id,
              );
            await Bun.sleep(5);
          }
        }

        if (
          mode.startsWith('group_') &&
          ex?.sessionId !== 's' &&
          ![
            'group_terminal',
            'group_background_job',
            'group_approval',
            'group_activation',
          ].includes(mode)
        ) {
          groupPartials.add(input.executionId);
          if (groupPartials.size === (mode === 'group_queued' ? 2 : 3)) {
            for (;;) {
              const root = await store.getView('s');
              if (
                root.executions.filter((item) => item.childSessionId).length ===
                (mode === 'group_queued' ? 4 : 3)
              )
                await stop(root.executions.filter((item) => item.kind === 'model').at(-1)!.id);
              await Bun.sleep(5);
            }
          }
        }
        if (
          mode.startsWith('running_') ||
          (mode === 'continuation_running' && dispatchedModels === 2) ||
          mode === 'retry_lineage' ||
          (mode === 'compression_running' &&
            (ex?.decisionSource as Record<string, unknown>)?.compressionId)
        )
          await stop(input.executionId);
        return result;
      };
    if (key === 'commitCompression' && mode === 'compression_published')
      return async (input: Parameters<Store['commitCompression']>[0]) => {
        const result = await store.commitCompression(input);
        await stop(result.modelExecutionId);
        return result;
      };
    if (key === 'markDispatching')
      return async (input: Parameters<Store['markDispatching']>[0]) => {
        const ex = await store.getExecution(input.executionId);
        if (ex?.kind === 'model') {
          if (mode === 'steer_applied') {
            const run = (await store.getView('s')).runs.find((candidate) => candidate.isActive)!;
            await store.acceptCommand({
              expectedStoreId,
              sessionId: 's',
              subjectId: 'owner',
              commandId: 'applied-steer',
              request: {
                kind: 'input.steer',
                targetRunId: run.id,
                contextSelectionId: run.contextSelectionId,
                content: 'Keep the original task; correction: Blue 雪, never Red.',
              },
            });
            await store.applyInput({
              expectedStoreId,
              owner: input.owner,
              commandId: 'applied-steer',
              kind: 'steer',
              runId: run.id,
            });
            await stop(ex.id);
          }
          dispatchedModels++;
          if (
            (mode.startsWith('planned_') &&
              (!recoveryPhase || mode !== 'planned_context_change')) ||
            (['length_planned', 'retry_planned', 'continuation_planned'].includes(mode) &&
              dispatchedModels === 2) ||
            (mode === 'length_history' && dispatchedModels === 3) ||
            ([
              'compression_planned',
              'compression_overflow_planned',
              compressionNextWindowMode,
            ].includes(mode) &&
              (ex.decisionSource as { compressionId?: string })?.compressionId)
          )
            await stop(ex.id);
        } else if (ex?.kind === 'tool' && mode === 'retry_tool_planned') await stop(ex.id);
        return store.markDispatching(input);
      };
    if (key === 'finishExecution')
      return async (input: Parameters<Store['finishExecution']>[0]) => {
        if (
          mode === 'group_terminal' &&
          (await store.getExecution(input.executionId))?.kind === 'job'
        ) {
          for (;;) {
            const root = await store.getView('s');
            if (root.runs.some((run) => run.isActive))
              await stop(
                root.executions.filter((execution) => execution.kind === 'model').at(-1)!.id,
              );
            await Bun.sleep(5);
          }
        }
        if (mode === 'dispatched' && (await store.getExecution(input.executionId))?.kind === 'tool')
          await stop(input.executionId);
        const result = await store.finishExecution(input);
        const ex = await store.getExecution(input.executionId);
        if (
          (mode === 'completion' && ex?.kind === 'model') ||
          (mode === 'length_response' && ex?.kind === 'model') ||
          (mode === 'retry_failed' && ex?.kind === 'model') ||
          (mode === 'continuation_failed' && ex?.kind === 'model' && ex.status === 'failed') ||
          (mode === 'compression_pending' &&
            ex?.kind === 'model' &&
            (ex.decisionSource as Record<string, unknown>)?.compressionId) ||
          (['tool_result', 'large'].includes(mode) && ex?.kind === 'tool') ||
          (mode === 'repeat_failure' && ex?.kind === 'tool' && ++settledTools === 7)
        )
          await stop(input.executionId);
        return result;
      };
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
const runtime = createRuntime({
  permissions: binding(directory, mode).permissions!,
  store: wrapped,
  artifacts: createArtifactStore({ profile, store: wrapped }),
  resolveRunConfiguration: async () => binding(directory, mode),
  ...(mode === 'planned_model' ? { readMaxConcurrentSubagents: () => 2 } : {}),
  ...(recoveryPhase
    ? { resolveRecoveryRunConfiguration: async () => binding(directory, mode) }
    : {}),
  ...(mode === 'initializer'
    ? {
        initializeRunRequirements: async () => {
          await stop('');
          return [];
        },
      }
    : {}),
  ...(mode.startsWith('group_') ? groupOptions(directory, mode) : {}),
});
if (recoveryPhase) {
  const original = JSON.parse(
    readFileSync(
      join(directory, recoveryPhase === 'replacement' ? 'ready-retirement.json' : 'ready.json'),
      'utf8',
    ),
  );
  await runtime.resumeRun({
    ...original,
    commandId: `resume-child-${recoveryPhase}`,
    sessionId: 's',
    subjectId: 'owner',
  });
  await new Promise<void>(() => {});
}
await runtime.createWorkspace({
  expectedStoreId,
  id: 'w',
  name: 'owned',
  rootUri: pathToFileURL(directory).href,
});
await runtime.createSession({
  expectedStoreId,
  subjectId: 'owner',
  commandId: 'create',
  sessionId: 's',
  workspaceId: 'w',
  title: 'Original',
});
await runtime.submitCommand({
  expectedStoreId,
  subjectId: 'owner',
  commandId: 'work',
  sessionId: 's',
  request: { kind: 'run.start', content: 'original' },
});
await new Promise<void>(() => {});
