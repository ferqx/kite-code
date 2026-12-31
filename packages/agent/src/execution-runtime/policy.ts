import { type ReviewDetails, reviewContextFacts } from '../execution/review-context-facts';
import { recoveryInstructions } from '../execution/shell-assessment';
import { assessShellProposal } from '../execution/shell-review';
import { selectionInstructions } from '../execution/shell-review-context';

import type {
  AuthorizationRequest,
  JobContext,
  JobHandle,
  Permissions,
  ToolResult,
} from '../extensions';
import { semanticDigest } from '../json';
import type { ShellReviewInput, Store } from '../storage/port';
import { AgentError, type ExecutionRecord, type Json } from '../storage/types';
import type { RecoveryHost, RecoveryProposal } from './diagnosis';

import { recoveryApproval } from './recovery-approval';

interface PolicyContext {
  confirmRecovery(binding: string, request: Json, verify: () => Promise<void>): Promise<boolean>;
  store: Pick<Store, 'shellReview'>;
  permissions: Permissions;
  signal: AbortSignal;
  owner: ShellReviewInput['owner'];
  rootWorkCommandId: AuthorizationRequest['rootWorkCommandId'];
  resourcesHeldByAncestor?: boolean;
  checkFreshness?: () => Promise<void>;
  reviewDetails?: (request: AuthorizationRequest) => Promise<ReviewDetails>;
  admit: () => Promise<void>;
}

export type RecoveryDecision = {
  summary: Record<string, Json>;
  launch?: () => Promise<JobHandle>;
  record?: (handle: JobHandle) => Promise<void>;
};
export async function reviewRecovery(
  scope: PolicyContext,
  job: ExecutionRecord,
  dispatch: NonNullable<JobContext['dispatchAuthorization']>,
  host: RecoveryHost,
  proposal: RecoveryProposal,
  original: ToolResult,
): Promise<RecoveryDecision> {
  const { store, permissions } = scope;
  const reviewer = permissions.shellReviewer;
  const summary = { firstExitCode: proposal.exitCode, requested: proposal.grant };
  const stopped = (reason: string, recommendation?: string): RecoveryDecision => ({
    summary: {
      ...summary,
      state: 'not_repeated',
      reason,
      ...(recommendation ? { recommendation } : {}),
    },
  });
  if (!reviewer || scope.resourcesHeldByAncestor) return stopped('shell_recovery_unavailable');
  const signal = scope.signal;
  const request: AuthorizationRequest = {
    kind: 'job',
    rootWorkCommandId: scope.rootWorkCommandId,
    sessionId: job.sessionId,
    runId: null,
    executionId: job.id,
    definitionId: job.definitionId,
    definitionVersion: job.definitionVersion,
    input: job.input,
    signal,
  };
  const grant = proposal.grant;
  // Recheck both the exact original authorization and the host's ceiling
  // for the proposed execution. Neither is a replacement for the new review.
  const check = async () => {
    signal.throwIfAborted();
    await host.verify(grant);
    await scope.checkFreshness?.();
    const current = await permissions.authorize(request);
    if (current.revision !== dispatch.revision || (!current.allowed && !current.shellRisk))
      throw new AgentError('shell_review_target_changed');
    const wider =
      grant.network === 'none'
        ? current
        : await permissions.authorize({
            ...request,
            input: {
              ...(job.input as Record<string, Json>),
              permissions: { filesystem: grant.filesystem, network: 'internet' },
            },
          });
    if (!wider.allowed && !wider.shellRisk) throw new AgentError('shell_recovery_unavailable');
    return { wider, reads: wider.controlReads };
  };
  try {
    const { wider, reads } = await check();
    const contextFacts = reviewContextFacts(request, wider, await scope.reviewDetails?.(request));
    const risk = wider.shellRisk ??
      host.risk ?? {
        cwd: host.cwd,
        shell: 'sh',
        reasons: ['scope_change'] as ['scope_change'],
        fingerprint: wider.revision,
        evidence: '[]',
        incomplete: false,
      };
    if (risk.incomplete) return stopped('shell_review_incomplete_target');
    const binding = await semanticDigest({
      execution: job.id,
      attempt: job.attempt,
      reviewer: reviewer.binding,
      model: reviewer.modelId,
      contextFacts,
      instructions: recoveryInstructions,
      selectionInstructions,
      proposal,
      originalPolicy: dispatch.revision,
      policy: wider.revision,
      fingerprint: risk.fingerprint,
    });
    const recovery = { proposal, original: original as unknown as Json };
    const base: ShellReviewInput = {
      expectedStoreId: job.originStoreId,
      owner: scope.owner,
      executionId: job.id,
      attempt: job.attempt,
      revision: dispatch.revision,
      inputDigest: await semanticDigest(job.input),
      binding,
      controlReads: reads,
      recovery,
    };
    const evidence = await store.shellReview(base);
    if (evidence.state !== 'reserved') return stopped('shell_recovery_unavailable');
    const decision = await assessShellProposal(
      reviewer,
      request,
      { ...base, contextFacts },
      risk,
      evidence,
      signal,
      async () => {
        await store.shellReview({ ...base, lookupOnly: true });
      },
      proposal,
    );
    signal.throwIfAborted();
    if (decision.decision !== 'approve_once') {
      await store.shellReview({ ...base, result: decision });
      return stopped(decision.reason, decision.assessment?.recommendation);
    }
    const approval = recoveryApproval(proposal, job.input);
    if (approval) {
      const verify = async () => {
        signal.throwIfAborted();
        await store.shellReview({ ...base, lookupOnly: true });
      };
      await verify();
      const pending = await check();
      if (pending.wider.revision !== wider.revision)
        throw new AgentError('shell_review_target_changed');
      const confirmed = await scope.confirmRecovery(binding, approval, verify);
      if (!confirmed) {
        await store.shellReview({
          ...base,
          result: { decision: 'reject', reason: 'approval_denied' },
        });
        return stopped('approval_denied');
      }
    }
    const launch = await host.prepare(grant);
    const fresh = await check();
    if (fresh.wider.revision !== wider.revision)
      throw new AgentError('shell_review_target_changed');
    await scope.admit();
    signal.throwIfAborted();
    const accepted = await store.shellReview({ ...base, result: decision });
    if (accepted.state !== 'approve_once') return stopped('shell_recovery_unavailable');
    return {
      summary,
      launch,
      record: async (handle) => {
        await store.shellReview({
          ...base,
          recovery: { ...recovery, startedReference: handle.reference },
        });
      },
    };
  } catch (error) {
    return stopped(error instanceof AgentError ? error.code : 'shell_recovery_unavailable');
  }
}
