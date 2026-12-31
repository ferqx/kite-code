import { semanticDigest } from '../json';
import type { EnsureOperationInput, RecordScope, WriteContext } from './port';
import type { Json, OperationRef } from './types';

export const agentMailPlaceholder = 'Agent message (untrusted data; no additional authorization)';

/** Stable Tool sends and delivery recovery address the same original envelope. */
export async function agentMailCommandId(
  storeId: string,
  sessionId: string,
  executionId: string,
  extensionId: string,
): Promise<string> {
  return `agent-mail-${await semanticDigest({ storeId, sessionId, executionId, extensionId })}`;
}

/** The original Tool's verified grant also covers delivery of this exact report. */
export function reportAuthorizedAtDispatch(binding: Json | undefined): boolean {
  if (
    !binding ||
    typeof binding !== 'object' ||
    Array.isArray(binding) ||
    binding.kind !== 'agent_completion'
  )
    return false;
  const grant = binding.authorization;
  return (
    !!grant &&
    typeof grant === 'object' &&
    !Array.isArray(grant) &&
    typeof grant.revision === 'string' &&
    grant.revision.length > 0 &&
    grant.revision.length <= 4096 &&
    grant.reuseForDelivery === true
  );
}

/** Both admission and observation of its receipt address the original control command. */
export async function agentControlCommandId(
  storeId: string,
  sessionId: string,
  executionId: string,
  extensionId: string,
): Promise<string> {
  return `agent-control-${await semanticDigest({ storeId, sessionId, executionId, extensionId })}`;
}

export type AgentState = 'queued' | 'running' | 'waiting' | 'idle';
export interface CollaborationSource {
  /** Full original text is carried by the Tool's verified Artifact body, not an executable ref. */
  content: string;
}
export interface StableAgentSummary {
  agentId: string;
  seq: string;
  taskName: string | null;
  assignmentSummary: string;
  assignmentSource: CollaborationSource;
  currentWorkSummary: string;
  currentWorkSource: CollaborationSource;
  workRelation: 'same_work' | 'other_work' | 'unknown';
  state: AgentState;
  lastOutcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown' | null;
  lastResultSource: CollaborationSource | null;
  lastResultRef: OperationRef | null;
  /** Trusted host metadata; never copied into the Model directory. */
  ref: OperationRef;
  runId: string | null;
  contextSelectionId: string;
  configurationId: string;
}
export interface StableAgentPage {
  items: StableAgentSummary[];
  upperSeq: string;
  nextAfterSeq: string | null;
}
export type ListStableAgentsInput = WriteContext &
  RecordScope & {
    subjectId: string;
    callerRootWorkCommandId?: string;
    callerRootWorkSeq?: string;
    agentIds?: string[];
    afterSeq?: string;
    upperSeq?: string;
    limit?: number;
  };
export type ReadAgentTargetsInput = Pick<
  ListStableAgentsInput,
  'expectedStoreId' | 'sessionId' | 'subjectId' | 'extensionId'
> &
  ({ agentIds: string[] } | { anchor: string });
export interface ApplyAgentCommandInput extends EnsureOperationInput {
  commandId: string;
  agentId: string;
  kind: 'follow_up' | 'interrupt';
  content?: string;
  expectedWork?: OperationRef;
  /** Host observation pins the same work while resolving steering or preparing a new turn. */
  observedWork?: { ref: OperationRef; runId: string | null; active: boolean };
  /** Host preparation only: false forbids admitting a turn without its executable binding. */
  newTurnPrepared?: boolean;
}
export interface AgentCommandReceipt {
  accepted: true;
  agentId: string;
  state: AgentState;
  mode?: 'steer' | 'new_turn';
  outcome?: 'cancel_requested' | 'idle';
  ref: OperationRef;
  /** Store-only provenance for grouping still-unreceived completion reports. */
  reportLink?: { previousParentRunId: string; previousCarrierId: string; laterParentRunId: string };
}
export interface AgentMailboxEvent {
  seq: string;
  agentId: string;
  kind: 'message' | 'completed';
  outcome?: string;
  summary: string;
  workRef?: OperationRef;
}
export type ListAgentEventsInput = WriteContext &
  RecordScope & {
    subjectId: string;
    afterSeq?: string;
    limit?: number;
    observation?: {
      contextSelectionId: string;
      targets?: { executionId: string; childSessionId: string }[];
    };
  };
export interface AgentEventObservation {
  scope: string;
  nextSeq: string;
}
export interface AgentEventPage {
  events: AgentMailboxEvent[];
  nextSeq: string;
  highWaterSeq: string;
  observation?: AgentEventObservation;
  historyGap?: true;
}
export type CollaborationCommandResult = { receipt: AgentCommandReceipt; start: boolean };
