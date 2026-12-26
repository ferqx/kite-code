import { type JobHandle, JobStartError, type ToolResult } from '../extensions';
import type { Json } from '../storage/types';
import {
  DenialEvidence,
  type RecoveryHost,
  type RecoveryProposal,
  takeShellRecovery,
} from './diagnosis';
import type { RecoveryDecision } from './policy';

type Lifecycle = {
  observe(evidence?: DenialEvidence): Promise<ToolResult>;
  retire(): Promise<void>;
  attach(next: JobHandle | undefined): void;
  cancelled(): boolean;
  review(
    host: RecoveryHost,
    proposal: RecoveryProposal,
    result: ToolResult,
  ): Promise<RecoveryDecision>;
};

// The durable execution belongs to the caller. This coordinator only owns
// transitions between live process attempts. No persisted plan is replayable.
export class ExecutionCoordinator {
  private summary?: Record<string, Json>;
  async supervise(first: JobHandle, lifecycle: Lifecycle) {
    const host = takeShellRecovery(first);
    const evidence = host ? new DenialEvidence(first) : undefined;
    const result = await lifecycle.observe(evidence);
    if (!host || lifecycle.cancelled()) return;
    const proposal = await evidence?.diagnose(host, result);
    if (!proposal || lifecycle.cancelled()) return;
    const { summary, launch, record } = await lifecycle.review(host, proposal, result);
    if (!launch || !record) {
      this.summary = summary;
      return;
    }
    this.summary = { ...summary, state: 'not_repeated', reason: 'shell_recovery_interrupted' };
    if (lifecycle.cancelled()) return;
    await lifecycle.retire();
    if (lifecycle.cancelled()) return;
    let next: JobHandle;
    try {
      next = await launch();
    } catch (error) {
      if (error instanceof JobStartError && !error.handle) {
        this.summary = { ...summary, state: 'not_repeated', reason: error.message };
        return;
      }
      this.summary = { ...summary, state: 'launch_unconfirmed' };
      lifecycle.attach(error instanceof JobStartError ? error.handle : undefined);
      throw error;
    }
    lifecycle.attach(next);
    this.summary = { ...summary, state: 'repeated' };
    await record(next);
    await lifecycle.observe();
  }
  finish(result: ToolResult): ToolResult {
    return this.summary
      ? {
          ...result,
          details: { ...(result.details as Record<string, Json>), sandboxRecovery: this.summary },
        }
      : result;
  }
}
