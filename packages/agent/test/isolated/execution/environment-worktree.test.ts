import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { environmentSource } from '../../../src/runtime/environment-context';
import {
  coveredWorktreeActivity,
  rememberWorktreeActivity,
  type WorktreeActivityReceipt,
} from '../../../src/runtime/worktree-history';
import type { ExecutionRecord, RunRecord, SessionExecutionRoot } from '../../../src/storage/types';
import type { WorktreeActivity } from '../../../src/working-environment';

const source = resolve('default');
const linked = resolve('linked');
const created = resolve('created');
const stale = resolve('stale');
const root: SessionExecutionRoot = {
  sessionId: 'session',
  workspaceId: 'workspace',
  effectiveRootUri: pathToFileURL(source).href,
  epoch: '2',
  identity: null,
};
function receipt(
  fields: Pick<ExecutionRecord, 'id' | 'definitionId' | 'result'> & Partial<ExecutionRecord>,
): ExecutionRecord {
  return {
    kind: 'tool',
    definitionVersion: '1',
    status: 'succeeded',
    sessionId: 'session',
    originStoreId: 'store',
    runId: 'run',
    decisionSource: { executionRoot: root },
    authorization: { dispatched: true },
    ...fields,
  } as ExecutionRecord;
}
function shell(id: string, cwd: string) {
  return receipt({
    id,
    definitionId: 'shell.execute',
    result: {
      outcome: 'succeeded',
      details: {
        terminal: true,
        execution: {
          id: `${id}-job`,
          kind: 'job',
          definitionId: 'shell.command',
          status: 'succeeded',
          sessionId: 'session',
          parentExecutionId: id,
          originStoreId: 'store',
          result: {
            outcome: 'succeeded',
            worktreeObservation: cwd,
            details: { exitCode: 0, executionCwd: cwd },
          },
        },
      },
    },
  });
}

test('worktree activity is separate from default cwd, bounded to sealed receipts, and labels creation separately', async () => {
  const create = receipt({
    id: 'create-tool',
    definitionId: 'git.worktree',
    input: { action: 'create' },
    result: {
      outcome: 'succeeded',
      worktreeObservation: created,
      details: {
        action: 'create',
        mutation: 'completed',
        cwdChanged: false,
        path: created,
        operation: {
          ownerExecutionId: 'create-tool',
          ref: {
            executionId: 'create-job',
            extensionId: 'builtin.shell',
            originStoreId: 'store',
            sessionId: 'session',
          },
        },
      },
    },
  });
  const current = shell('source-shell', source);
  const ancient = {
    ...shell('stale-shell', stale),
    decisionSource: { executionRoot: { ...root, epoch: '1' } },
  };
  const foreign = { ...shell('foreign-shell', stale), sessionId: 'other-session' };
  const forged = { ...create, id: 'forged' };
  const observed: WorktreeActivity[] = [];
  const environment = await environmentSource(
    {
      async getExecution(id) {
        return id === 'create-job'
          ? receipt({
              id,
              kind: 'job',
              definitionId: 'shell.command',
              parentExecutionId: 'create-tool',
              result: null,
            })
          : null;
      },
      async getRun() {
        return {
          sessionId: 'session',
          originStoreId: 'store',
          configuration: {
            tools: [
              { id: 'git.worktree', version: '1', extensionId: 'builtin.shell' },
              { id: 'shell.execute', version: '1', extensionId: 'builtin.shell' },
            ],
            extensions: [{ id: 'builtin.shell' }],
          },
        } as unknown as RunRecord;
      },
    },
    {
      executionRoot: root,
      sources: {
        capture: async () => [],
        async modelEnvironment(activity, taskWorktrees) {
          expect(activity).toBe(source);
          observed.push(...(taskWorktrees ?? []));
          return {
            platform: 'darwin',
            projectRoot: source,
            cwd: source,
            checkout: { directory: source, branch: 'main' },
            taskWorktrees: observed.map((entry) => ({ ...entry, branch: null })),
          };
        },
      },
    },
    {
      workspaceActivity: current,
      taskWorktreeActivity: [
        create,
        shell('linked-shell', linked),
        current,
        ancient,
        foreign,
        forged,
      ].map((execution, index) => ({
        execution,
        checkout: execution.id,
        reference: { executionId: execution.id, messageId: `m${index}`, seq: String(index + 1) },
      })),
    },
  );
  expect(observed).toEqual([
    { directory: linked, checkoutIdentity: linked, status: 'used' },
    { directory: created, checkoutIdentity: created, status: 'created' },
  ]);
  expect(environment).toMatchObject({ role: 'user', placement: 'after_history', scope: source });
  expect(environment?.content).toContain(`<default_shell_cwd>${source}</default_shell_cwd>`);
  expect(environment?.content).toContain('<observed_action>used</observed_action>');
  expect(environment?.content).toContain('<observed_action>created</observed_action>');
  expect(environment?.content).not.toContain(stale);
});

test('distinct checkouts preserve prior covered anchors independently of a newer tail', () => {
  const entry = (seq: number, checkout: string, directory = checkout): WorktreeActivityReceipt => {
    const execution = shell(`tool-${seq}`, directory);
    return {
      execution,
      checkout,
      reference: { executionId: execution.id, messageId: `m${seq}`, seq: String(seq) },
    };
  };
  const earlier = [entry(1, created)];
  const live: WorktreeActivityReceipt[] = [];
  for (let seq = 2; seq <= 20; seq++)
    rememberWorktreeActivity(live, entry(seq, linked, resolve(linked, `alias-${seq}`)));
  expect(live.map(({ reference }) => reference.seq)).toEqual(['2', '20']);
  expect(coveredWorktreeActivity(earlier, live, '3').map(({ seq }) => seq)).toEqual(['1', '2']);
  for (let seq = 21; seq <= 32; seq++)
    rememberWorktreeActivity(live, entry(seq, resolve(`distinct-${seq}`)));
  expect(coveredWorktreeActivity(earlier, live, '3').map(({ seq }) => seq)).toEqual(['1', '2']);
  expect(live.length).toBeLessThanOrEqual(32);
});
