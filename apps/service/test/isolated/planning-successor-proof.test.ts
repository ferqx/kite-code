import { expect, test } from 'bun:test';
import type { AgentRuntime } from '@kite-ai/agent';
import type { CommandRecord, RunRecord } from '@kite-ai/agent/storage';
import {
  readBoundPlanningSuccessor,
  readBusinessRunInputs,
} from '../../src/planning-configuration';

test('planning refuses old human continuations and report qualifications before resolving any predecessor', async () => {
  const scope = {
    originStoreId: 'store',
    sessionId: 's',
    rootWorkCommandId: 'A',
    rootWorkSeq: '2',
  };
  const successor = {
    ...scope,
    id: 'continued',
    originCommandId: 'business',
    status: 'running',
    isActive: true,
  } as RunRecord;
  for (const kind of ['run.start', 'input.follow_up', 'job.report.continue']) {
    const command = {
      ...scope,
      id: 'business',
      kind,
      status: 'applied',
      subjectId: 'owner',
      cancelRequestedAt: null,
      request: { kind, parentRunId: 'prior' },
      receipt: {
        humanInputCommandId: 'raw',
        decisionCommandId: 'decision',
        continuationRunId: 'prior',
        runId: successor.id,
      },
    } as unknown as CommandRecord;
    const reads: string[] = [];
    const runtime = {
      async getCommand(id: string) {
        reads.push(id);
        return id === command.id ? command : null;
      },
    } as unknown as AgentRuntime;
    const failure = await readBoundPlanningSuccessor(
      runtime,
      scope.originStoreId,
      { runId: 'prior', sessionId: scope.sessionId },
      successor,
      command,
    ).catch((error) => error);
    expect(failure).toMatchObject({ code: 'planning_run_scope_unavailable' });
    expect(reads).toEqual([command.id]);
  }
});

test('old human and report input envelopes are rejected before planning admission', () => {
  for (const kind of [
    'human.input',
    'human.input.decision',
    'job.report.continue',
    'job.report.qualification',
  ])
    expect(() => readBusinessRunInputs({ kind })).toThrow('business_run_input_unavailable');
});
