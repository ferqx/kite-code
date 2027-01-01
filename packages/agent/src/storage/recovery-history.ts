import { canonicalJson } from '../json';
import type { ModelOutputReference } from '../model-output';
import type { Json, ToolCall } from './types';

export interface RecoveryHistory {
  histories: RecoveryToolHistory[];
  stoppedBatches: StoppedModelHistory[];
}

export function matchesReconciledResult(status: 'cancelled' | 'outcome_unknown', code: unknown) {
  return status === 'cancelled'
    ? code === 'owner_lost_before_dispatch' || code === 'recovery_switch_not_activated'
    : code === 'recovery_outcome_unknown';
}

export function reconciledToolHistoryText(
  status: 'cancelled' | 'outcome_unknown',
  result: Record<string, Json>,
): string {
  return canonicalJson(
    status === 'outcome_unknown'
      ? {
          ...result,
          outcome: 'outcome_unknown',
          content:
            typeof result.content === 'string'
              ? result.content
              : 'The original tool outcome could not be confirmed after interruption. Verify the original effect before repeating the operation.',
        }
      : result,
  );
}

/** Private Core observation; neither a recovery decision nor permission to dispatch. */
export interface RecoveryToolHistory {
  executionId: string;
  sessionId: string;
  runId: string;
  modelExecutionId: string;
  callId: string;
  definitionId: string;
  inputDigest: string;
  bindingDigest: string;
  modelOutput: ModelOutputReference | null;
}

/** Produced only after the trusted Runtime reads the complete original Model output. */
export interface RecoveryToolHistoryProof {
  executionId: string;
  bindingDigest: string;
}

/** The last committed assistant batch in an exact, durably stopped Run. */
export interface StoppedModelHistory {
  executionId: string;
  sessionId: string;
  runId: string;
  bindingDigest: string;
}

export interface StoppedModelProof extends StoppedModelHistory {
  calls: Pick<ToolCall, 'id' | 'name'>[];
}
