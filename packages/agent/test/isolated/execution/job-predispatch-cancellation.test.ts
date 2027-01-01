import { expect, test } from 'bun:test';
import type { StandaloneScope } from '../../../src/execution/dispatch/contracts';
import type { UnifiedExecution } from '../../../src/execution/dispatch/core';
import { performJob } from '../../../src/execution/dispatch/job';
import { type JobDefinition, JobStartError, type ToolResult } from '../../../src/extensions';
import { AgentError, type ExecutionRecord } from '../../../src/storage/types';

// Control the two independent notifications deterministically: the original
// Job's durable cancellation is already stored, but its local AbortSignal
// has not yet observed it. The authorization/resource checkpoint throws first.
for (const mode of [
  'cancelled',
  'unrelated',
  'wrong-scope',
  'wrong-owner',
  'different-error',
  'dispatched',
  'attempted',
  'activation-rejected',
  'activation-unconfirmed',
] as const)
  test(`pre-dispatch cancellation settlement uses exact original evidence: ${mode}`, async () => {
    const signal = new AbortController().signal;
    const activation = mode === 'activation-rejected' || mode === 'activation-unconfirmed';
    const started = mode === 'attempted' || activation;
    const unknown = mode === 'attempted' || mode === 'activation-unconfirmed';
    const original = {
      id: 'job',
      kind: 'job',
      status: 'planned',
      originStoreId: 'store',
      sessionId: 'session',
      originCommandId: 'command',
      ownerGeneration: '1',
      runId: 'run',
      requirements: [],
      cancelRequestedAt: null,
      authorization: { dispatched: false },
    } as unknown as ExecutionRecord;
    let row = original;
    let starts = 0;
    let settled: ToolResult | undefined;
    const store = {
      async getExecution(id: string) {
        expect(id).toBe(original.id);
        return row;
      },
    };
    const scope = {
      command: { id: 'command', originStoreId: 'store', sessionId: 'session' },
      owner: { generation: '1' },
      workspaceId: 'workspace',
      signal,
    } as unknown as StandaloneScope;
    const host = {
      options: { store },
      async prepare() {},
      async acquireDispatch() {
        row = {
          ...row,
          cancelRequestedAt: mode === 'unrelated' ? null : 1,
          ...(mode === 'wrong-scope' ? { originStoreId: 'other' } : {}),
          ...(mode === 'wrong-owner' ? { ownerGeneration: '2' } : {}),
          ...(mode === 'dispatched' || started
            ? { status: 'dispatching', authorization: { dispatched: true } }
            : {}),
        } as ExecutionRecord;
        if (started) return { release: () => {}, authorization: undefined };
        expect(signal.aborted).toBe(false);
        throw new AgentError(
          mode === 'different-error' ? 'permission_control_changed' : 'cancel_requested',
        );
      },
      async finishJobResult(
        _scope: StandaloneScope,
        execution: ExecutionRecord,
        result: ToolResult,
      ) {
        expect(execution.id).toBe(original.id);
        settled = result;
      },
      async disposeJob() {},
      unconfirmedJobs: new Map(),
    } as unknown as UnifiedExecution;
    const definition: JobDefinition = {
      id: 'fixture.job',
      version: '1',
      description: 'Synthetic Job',
      inputSchema: { type: 'object' },
      async start() {
        starts++;
        if (mode === 'activation-rejected')
          throw new JobStartError(undefined, 'cancelled_before_dispatch');
        if (mode === 'activation-unconfirmed') throw new AgentError('cancelled_before_dispatch');
        throw new AgentError('cancel_requested');
      },
      async cancel() {
        return { status: 'unknown' };
      },
      async *observe() {},
      async dispose() {},
    };
    await performJob.call(host, scope, {
      executionId: original.id,
      definition,
      request: {},
      source: {},
      cancelWithParent: true,
    });
    expect(signal.aborted).toBe(false);
    expect(starts).toBe(started ? 1 : 0);
    expect(host.unconfirmedJobs.has(original.id)).toBe(unknown);
    expect(settled?.outcome).toBe(
      mode === 'cancelled' || mode === 'activation-rejected'
        ? 'cancelled'
        : unknown
          ? 'outcome_unknown'
          : 'failed',
    );
    expect(settled?.content).toBe(
      activation
        ? 'cancelled_before_dispatch'
        : mode === 'different-error'
          ? 'permission_control_changed'
          : 'cancel_requested',
    );
    expect(settled?.details).toMatchObject({
      adapterAttempted: unknown,
    });
  });
