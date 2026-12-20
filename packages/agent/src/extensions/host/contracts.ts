import { createHash } from 'node:crypto';

import type { ArtifactContentStore } from '../../artifact-port';
import type { ContextSources } from '../../context';
import type { StandaloneScope, UnifiedExecution } from '../../execution';
import { semanticDigest } from '../../json';
import type { Store } from '../../storage/port';
import type {
  ChildConfiguration,
  CommandRecord,
  DispatchRecordListRead,
  DispatchRecordRead,
  ExecutionGroupGuard,
  ForkRecordSourceBinding,
  Json,
  OwnerRef,
} from '../../storage/types';
import type { TrustedForkSourceReaders } from '../fork-source-readers';
import type {
  Extension,
  JobDefinition,
  PublicExecution,
  PublicRun,
  ToolDefinition,
} from '../index';

export const semanticDigestBytes = async (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

export type ReadStamp = { read: () => Promise<unknown>; digest: string };
export const terminal = new Set(['succeeded', 'failed', 'cancelled', 'outcome_unknown']);
export function publicRun(run: Awaited<ReturnType<Store['getRun']>>): PublicRun | null {
  if (!run) return null;
  return {
    id: run.id,
    sessionId: run.sessionId,
    requirements: structuredClone(run.requirements),
    originStoreId: run.originStoreId,
    status: run.status,
    isActive: run.isActive,
    createdAt: run.createdAt,

    finishedAt: run.finishedAt,
  };
}
export async function publicExecution(
  execution: Awaited<ReturnType<Store['getExecution']>>,
  extensionId?: string,
): Promise<PublicExecution | null> {
  if (!execution) return null;
  const decision = execution.decisionSource;
  const sources =
    decision && typeof decision === 'object' && !Array.isArray(decision)
      ? decision.sources
      : undefined;
  return {
    ...(extensionId ? { extensionId } : {}),
    ...(execution.authorization
      ? {
          authorization: {
            dispatched: execution.authorization.dispatched,
            ...(execution.authorization.human
              ? {
                  human: {
                    state: execution.authorization.human.state,
                    decision: execution.authorization.human.decision,
                  },
                }
              : {}),
          },
        }
      : {}),
    id: execution.id,
    sessionId: execution.sessionId,
    runId: execution.runId,
    kind: execution.kind,
    status: execution.status,
    result: execution.result,
    resultRevision: execution.resultRevision,
    originStoreId: execution.originStoreId,
    originCommandId: execution.originCommandId,
    rootWorkCommandId: execution.rootWorkCommandId,
    rootWorkSeq: execution.rootWorkSeq,
    parentExecutionId: execution.parentExecutionId,
    definitionId: execution.definitionId,
    definitionVersion: execution.definitionVersion,
    attempt: execution.attempt,
    inputDigest: await semanticDigest(execution.input),
    sources: Array.isArray(sources)
      ? sources.flatMap((source) =>
          source &&
          typeof source === 'object' &&
          !Array.isArray(source) &&
          typeof source.id === 'string' &&
          typeof source.digest === 'string'
            ? [{ id: source.id, digest: source.digest }]
            : [],
        )
      : [],
    delivery: execution.delivery,
    resultAcceptance: execution.resultAcceptance,
    deliveryReason: execution.deliveryReason,
  };
}
export const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Json;
export interface DispatchCapture {
  open: boolean;
  commandId: string;
  records: Map<string, DispatchRecordRead>;
  lists: Map<string, DispatchRecordListRead>;
  forks: Map<string, ForkRecordSourceBinding>;
  sourceForks: Map<string, ForkRecordSourceBinding>;
  guard?: ExecutionGroupGuard;
  contextRevision?: string;
}

export interface ExtensionHostOptions {
  store: Store;
  execution: UnifiedExecution;
  extensions: readonly Extension[];
  tools: ReadonlyMap<string, ToolDefinition>;
  sources?: ContextSources;
  artifacts?: ArtifactContentStore;
  forkSourceReaders?: TrustedForkSourceReaders;
  actionBindings?: StandaloneScope['bindings'];
  reserveChildCapacity?: boolean;
  resolveAgent?(
    configurationId: string,
    scope: StandaloneScope,
    parentExecutionId: string,
    source: Json,
    continuation?: { executionId: string; afterRunId: string },
    originalExecutionId?: string,
  ): Promise<{
    configuration: ChildConfiguration;
    definition: JobDefinition;
    disposeUnused: () => Promise<void>;
    /** Reserve the original Runtime ChildSlots before durable creation; disposeUnused releases failures. */
    reserveForCreation?: () => Promise<void>;
  }>;
  authorizeAfterTurn?(
    scope: StandaloneScope,
    sourceExecutionId: string,
    configuration: ChildConfiguration,
  ): Promise<import('../../storage/types').AfterTurnAuthorization>;
  onJobSettled?(scope: StandaloneScope, executionId: string): Promise<void>;
  requirementRun?(
    execution: import('../../storage/types').ExecutionRecord,
  ): Promise<import('../../storage/types').RunRecord | null>;
  waitForChange?(
    cursor: string,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<import('../../storage/types').ChangeEvent[]>;
  live(command: CommandRecord, owner: OwnerRef, controller: AbortController): () => void;
  onActivity?(sessionId: string): void;
  assertAcceptingWork?(): void;
}
