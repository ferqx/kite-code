import type { ContextEstimate, Execution, Message, Run } from '@kite-ai/client';
import {
  nativeComputerDescription,
  nativeComputerScript,
  nativeToolDisplayTarget,
  nativeToolRequestTarget,
} from './tool-request-target';

/** Budget for added command fragments; existing metadata retains the original IPC response cap. */
export const nativeToolMessagePageBytes = 524288;
/** Shell bodies are budgeted separately from commands and other tool facts. */
export const nativeShellOutputPageBytes = 2 * 1024 * 1024;
export const nativeShellCommandChunkBytes = 8192;
// A verified request sequence or native start/settlement order within the
// same process-bound identity excludes parallel reads. Never mix clocks.
export function computerWindowReceipt(
  action: Record<string, unknown>,
  status: Execution['status'],
  receipt: string,
  request: string | undefined,
  identity: string,
): NonNullable<NativeToolMessageFact['computerAction']>['windowReceipt'] {
  const hostOrder =
    typeof action.hostOrder === 'string' && /^[1-9]\d{0,24}$/.test(action.hostOrder)
      ? action.hostOrder
      : undefined;
  const order = hostOrder ? { clock: 'native' as const, sequence: hostOrder } : undefined;
  if (
    status === 'succeeded' &&
    action.kind === 'snapshot' &&
    action.readOnly === true &&
    (request || order) &&
    action.delivery === undefined &&
    action.applicationEffect === undefined
  )
    return { kind: 'read', identity, ...(order ?? { sequence: request! }) };
  if (
    action.kind === 'click' &&
    action.readOnly === undefined &&
    action.applicationEffect === 'unverified'
  ) {
    const delivered =
      action.delivery === 'delivered_unverified' &&
      (action.verification === 'same_window_changed' ||
        action.verification === 'same_window_unchanged' ||
        action.verification === 'readback_unavailable');
    if (status === 'succeeded' && delivered)
      return { kind: 'delivered', identity, ...(order ?? { sequence: receipt }) };
    if (
      status === 'outcome_unknown' &&
      (delivered || (action.delivery === 'outcome_unknown' && action.verification === undefined))
    )
      return { kind: 'unknown', identity, ...(order ?? { sequence: receipt }) };
  }
  return undefined;
}
export const nativeAgentWaitErrors = [
  'invalid_cursor',
  'cursor_expired',
  'invalid_request',
  'invalid_work_reference',
  'agent_unavailable',
  'permission_denied',
  'operation_cancelled',
  'receipt_unverifiable',
] as const;

export function nativeAgentDispatchIds(value: unknown): readonly string[] | undefined {
  if (
    Array.isArray(value) &&
    value.length <= 200 &&
    [...value].every(
      (id) => typeof id === 'string' && id.length >= 1 && id.length <= 256 && !id.includes('\0'),
    ) &&
    new Set(value).size === value.length
  )
    return value;
  return undefined;
}

/** Bounded, exact dispatch identities in an explicit managed wait request. */
export function nativeAgentWaitDispatchIds(input: unknown): readonly string[] | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  if (!('dispatchIds' in input) || Object.keys(input).length !== 1) return undefined;
  const ids = nativeAgentDispatchIds(input.dispatchIds);
  return ids?.length ? ids : undefined;
}

export function nativeAgentWaitHasEmptyInput(input: unknown): boolean {
  return (
    !!input && typeof input === 'object' && !Array.isArray(input) && !Object.keys(input).length
  );
}

/** Display-only failure facts from the exact registered Git worktree receipt. */
export type NativeWorktreeFailure = {
  category:
    | 'process_start'
    | 'permission_denied'
    | 'git_command'
    | 'verification'
    | 'authorization_denied'
    | 'unclassified';
  mutation: 'not_started' | 'completed' | 'partial' | 'unknown';
  errno?: string;
  exitCode?: number;
  cleanupUnconfirmed?: true;
};
export type NativeShellInput = {
  operation: 'execute' | 'launch' | 'read' | 'wait' | 'stop';
  shellId?: string;
  sessionId?: number;
  guiApplicationName?: string;
  guiPurpose?: string;
  /** Original command fragment; offsets count UTF-16 units without splitting a code point. */
  command?: string;
  commandOffset?: number;
  commandNextOffset?: number | null;
};

export function nativeShellApplicationName(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length > 256 ||
    [...value].length > 128 ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
  )
    return;
  return value.trim() || undefined;
}

export type NativeToolMessageScope = {
  generation: number;
  viewSelection: number;
  historyEpoch: number;
  storeId: string;
  sessionId: string;
  workspaceId: string;
};
export type NativeShellOutputPosition = { afterSeq: string; offset: number };

export type NativeShellSessionReceipt = {
  sessionId: number;
  jobExecutionId: string;
  starterExecutionId: string;
  terminal: boolean;
  start?: NativeShellOutputPosition;
  end: NativeShellOutputPosition;
};

type NativeAgentControlTarget = {
  childSessionId: string;
  dispatchId: string;
  target?: string;
  name?: string;
};

export type NativeToolMessageFact = Pick<
  Execution,
  'definitionId' | 'definitionVersion' | 'status' | 'resultRevision'
> & {
  messageId: string;
  executionId: string;
  /** Exact placement and tool kind are readable. The full receipt is read on demand. */
  deferredReceipt?: true;
  /** The saved browser execution used a page. No URL, preview or handle. */
  browserPageReceipt?: true;
  browserActionReceipt?: true;
  /** Settled script with an empty host operation log and no acquired page. */
  browserNoPage?: true;
  browserWaitExpired?: true;
  browserTask?: NonNullable<import('@kite-ai/ui/desktop').Message['browserTask']>;
  /** Allowlisted action or timeout from the original execution, for the failure title. */
  failureOperation?: string;
  worktreeAction?: 'list' | 'create' | 'remove' | 'observe' | 'use' | 'exit';
  /** Derived from a native Shell Job or settled file mutation. No renderer path grants. */
  /** Durable root generation at dispatch, not the generation when the result was read. */
  executionRootEpoch?: string;
  shellExecutionEnvironment?: {
    cwd: string;
    /** Main-only execution evidence. Never sent in a renderer page. */
    checkoutIdentity?: string;
    branch?: string | null;
    checkout?: import('./workspace-changes-bridge').ActivityCheckout;
    rootUri?: string;
  };
  /** A settled native Shell supersedes older observations, but its path is not displayable. */
  shellExecutionEnvironmentReset?: true;
  /** Display-only fields projected from a verified successful worktree receipt. */
  worktreeSummary?: {
    action: 'list' | 'create' | 'remove' | 'observe' | 'use' | 'exit';
    entered?: true;
    entryUnconfirmed?: true;
    path?: string;
    head?: string;
    branch?: string | null;
    count?: number;
    paths?: readonly string[];
    originalAction?: 'list' | 'create' | 'remove';
    originalOutcome?: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
  };
  planReadFile?: true;
  planWriteFile?: true;
  planReviewSkipped?: true;
  /** Host-confirmed terminal login outcome for the original remote Tool. */
  mcpLogin?: 'authenticated' | 'later' | 'denied' | 'failed' | 'cancelled' | 'unknown';
  mcpLoginFailure?: string;
  searchLimit?: 20 | 100;
  mcpSearch?: NonNullable<import('@kite-ai/ui/desktop').Message['mcpSearch']>;
  /** Store-settled member covered by a successful atomic file edit. */
  fileEditBatchAppliedMember?: true;
  /** Store-settled member covered by a rejected batch, not its own approval. */
  fileEditBatchRejectedMember?: true;
  /** Core-confirmed pre-dispatch freshness rejection; the original Execution remains failed. */
  decisionRefresh?: 'context_refresh_required' | 'capability_refresh_required';
  /** Exact successful builtin Files read receipt: the requested file is absent. */
  fileMissing?: true;
  /** An exact builtin Files receipt proves the write created the file. */
  fileCreated?: true;
  /** Exact builtin Task queue acknowledgment; display only, never proof of receipt or execution. */
  agentMessageAccepted?: true;
  /** From the original Tool receipt, or a scoped request target if no name was saved. */
  agentMessageRecipient?: string;
  agentMessageBody?: { text: string; truncated: boolean };
  /** Complete original public Tool text, returned only for a single expanded receipt. */
  agentMessageFullBody?: string;
  mcpSavedText?: true;
  mcpFullBody?: string;
  agentWait?:
    | {
        reason: 'events' | 'completed' | 'input' | 'timeout' | 'message';
        events: number;
        historyGap?: true;
      }
    | { reason: 'failed'; code: (typeof nativeAgentWaitErrors)[number] };
  /** Original managed wait targets, from the exact request or a verified receipt. */
  agentWaitDispatchIds?: readonly string[];
  /** Original terminal observations in durable Store order. */
  agentWaitCompletions?: readonly {
    executionId: string;
    status: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
    seq: string;
  }[];
  /** Inline original delegated text when available from the exact builtin Tool receipt. */
  agentAssignment?: string;
  /** Exact original carrier from a verified successful builtin creation receipt. */
  agentSpawnDispatchId?: string;
  agentSpawnIcon?: { identity: string; slot: number };
  /** Lifecycle state at the time of the verified creation receipt. */
  agentSpawnState?: 'queued' | 'running';
  /** Original child title from the verified creation request. */
  agentSpawnName?: string;
  /** Original builtin creation request rejected by argument validation before dispatch. */
  agentSpawnInputRejected?: { reason: 'nested_message'; name?: string };
  /** Exact original receipt confirms that an accepted assignment was stopped before startup. */
  agentSpawnCancelledBeforeStart?: { name?: string };
  /** Saved collaboration action at acknowledgment time. The current work state is independent. */
  agentControl?:
    | ({
        kind: 'follow_up';
        mode: 'steer' | 'new_turn';
        state: 'queued' | 'running' | 'waiting';
      } & NativeAgentControlTarget)
    | ({
        kind: 'interrupt';
        outcome: 'cancel_requested' | 'idle';
        state: 'queued' | 'running' | 'waiting' | 'idle';
      } & NativeAgentControlTarget);
  /** Exact Task receipt left the original dispatch acceptance unresolved. */
  agentDispatchAcceptanceUnknown?: true;
  /** Safe page accounting from the original saved builtin Web Fetch receipt. */
  webFetchBatch?: NonNullable<import('@kite-ai/ui/desktop').Message['webFetchBatch']>;
  /** Display only: verified request fields, a known directory default or the saved plan read location. */
  target?: string;
  /** From the host's stored ToolResult details, never the sandbox return value. */
  computerAction?: import('@kite-ai/ui/desktop').Message['computerAction'];
  computerDescription?: string;
  computerScript?: string;
  /** Original request presentation is still being verified; never publish a partial tool row. */
  inputPending?: boolean;
  /** Display-only proof from the original completed connection. */
  mcpAppId?: string;
  mcpConnection?: { connected: true; name?: string };
  /** Name verified against original saved MCP metadata; display only. */
  label?: string;
  shellInput?: NativeShellInput;
  /** Exact request owner for a scoped live input; never a result or control capability. */
  inputSource?: { storeId: string; sessionId: string; runId: string; toolCallId: string };
  /** Exact known Shell result content equals its saved structured details. */
  shellResultVerified?: boolean;
  /** Exact numeric Shell session page, bound to the original Job and starter Tool. */
  shellSession?: NativeShellSessionReceipt;
  /** Verified stop request bound to the exact Job and original starter. */
  shellStop?: Pick<
    NativeShellSessionReceipt,
    'sessionId' | 'jobExecutionId' | 'starterExecutionId' | 'terminal'
  >;
  /** Original Job identity and, when observed, a proved background command exit. */
  shellJobExecutionId?: string;
  shellJobSettlement?: {
    jobStatus: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
    exitCode?: number;
  };
  /** Host-verified status for a receipt whose message body is already the model output. */
  shellOutputReceipt?: Pick<
    NonNullable<import('@kite-ai/ui/desktop').Message['shell']>,
    'jobStatus' | 'exitCode' | 'timedOut' | 'outputComplete' | 'failureReason' | 'deniedBeforeStart'
  >;
  /** Deferred receipts carry only the verified output projection, never the raw receipt. */
  shellDisplay?: Pick<
    NonNullable<import('@kite-ai/ui/desktop').Message['shell']>,
    | 'output'
    | 'failureReason'
    | 'jobStatus'
    | 'exitCode'
    | 'timedOut'
    | 'outputComplete'
    | 'accepted'
    | 'cancelRequested'
  >;
  shellOutputError?: true;
  worktreeFailure?: NativeWorktreeFailure;
  /** Original image/PDF metadata, loaded through the same bounded image reader. */
  images?: {
    name: string;
    dimensions?: { width: number; height: number };
    reference: { mediaType: string; size: string };
  }[];
  /** Verified history image observation, without granting an image reader. */
  /** Read-only original Execution authorization; never a grant or answer capability. */
  authorization?: Execution['authorization'];
  /** Known ask_user v1 request and successful result; no Interaction authority. */
  ask?: {
    questions: { id: string; question: string }[];
    answers?: Record<string, string>;
    summary?: string;
    cancelled?: boolean;
  };
};
export type NativeToolMessagePage = {
  kind: 'toolMessages.page';
  readId: string;
  scope: NativeToolMessageScope;
  entries: NativeToolMessageFact[];
};
export const nativeExecutionWindowLimit = 200;

export type NativeToolRunPage = {
  kind: 'toolMessages.runs';
  readId: string;
  scope: NativeToolMessageScope;
  runs: NativeRunFact[];
};
export type NativeContextUsage = {
  modelId: string;
  contextSelectionId: string;
  /** Absent when the sealed request cannot account for the current selected history. */
  totalInputTokens?: number;
  reportedBaseline?: true;
  forecastUnavailable?: true;
  lastActualInput?: ContextEstimate['lastActualInput'];
  modelBindingDigest?: string;
  contextWindowTokens?: number;
  usableInputTokens?: number;
  breakdown?: ContextEstimate['breakdown'];
};
export type NativeContextUsagePage = {
  kind: 'toolMessages.contextUsage';
  readId: string;
  scope: NativeToolMessageScope;
  context?: NativeContextUsage;
  historicalEstimateUnavailable?: true;
  revision?: { upperSeq: string; snapshotCursor: string };
  latest?: { messageKey: string; upperSeq: string; snapshotCursor: string };
};
export type NativeModelUsageFact = {
  messageId: string;
  executionId: string;
  originStoreId: string;
  cacheHitTokens: number;
  cacheMissTokens: number;
};
export type NativeModelUsagePage = {
  kind: 'toolMessages.usage';
  readId: string;
  scope: NativeToolMessageScope;
  entries: NativeModelUsageFact[];
};
export function contextUsageCandidate(
  message: Message,
  allowFork = false,
): message is Message & { sourceIds: [string] } {
  return (
    message.role === 'assistant' &&
    message.status === 'complete' &&
    (message.originMessage
      ? allowFork && message.originMessage.completedReply === true && !!message.originMessage.runId
      : !!message.runId) &&
    !message.compression &&
    message.contentFormat !== 'unsupported' &&
    message.sourceIds?.length === 1
  );
}

export function activeContextModel(scope: {
  sessionId: string;
  storeId: string;
  runs: readonly Run[];
  executions: readonly NativeToolExecution[];
}): NativeToolExecution | undefined {
  const active = scope.runs.find(
    (run) =>
      run.isActive && run.sessionId === scope.sessionId && run.originStoreId === scope.storeId,
  );
  if (!active) return undefined;
  for (let i = scope.executions.length - 1; i >= 0; i--) {
    const row = scope.executions[i]!;
    if (
      row.kind === 'model' &&
      row.sessionId === scope.sessionId &&
      row.originStoreId === scope.storeId &&
      row.runId === active.id &&
      !row.parentExecutionId &&
      (row.status === 'running' || row.status === 'dispatching' || row.status === 'succeeded')
    )
      return row;
  }
  return undefined;
}
export function modelUsageMessageKey(message: Message): string {
  return JSON.stringify([
    message.id,
    message.sessionId,
    message.seq,
    message.runId,
    message.role,
    message.status,
    message.contentFormat,
    message.sourceIds,
    message.originMessage,
    message.outputBody,
  ]);
}
export type NativeRunFact = Pick<
  Run,
  | 'id'
  | 'originStoreId'
  | 'sessionId'
  | 'status'
  | 'isActive'
  | 'createdAt'
  | 'finishedAt'
  | 'reason'
> &
  Partial<
    Pick<
      Run,
      | 'originCommandId'
      | 'carrierExecutionId'
      | 'rootWorkCommandId'
      | 'rootWorkSeq'
      | 'agentContinuationOf'
      | 'continuedFromRunId'
      | 'conversationTurnId'
      | 'compressionReset'
      | 'transcriptExcluded'
    >
  >;

/** Display facts only; no result body, request payload, or control capability. */
export function mcpSnapshotLabel(
  execution: Pick<Execution, 'kind' | 'definitionId' | 'mcpDisplay'>,
) {
  const display = execution.mcpDisplay;
  if (
    !display ||
    execution.kind !== 'tool' ||
    !/^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(execution.definitionId)
  )
    return;
  return { label: `MCP · ${display.server} · ${display.tool}`, mcpAppId: display.appId };
}

export type NativeToolExecution = Pick<
  Execution,
  | 'id'
  | 'originStoreId'
  | 'sessionId'
  | 'runId'
  | 'kind'
  | 'definitionId'
  | 'definitionVersion'
  | 'status'
  | 'resultRevision'
  | 'authorization'
  | 'cancelRequestedAt'
  | 'parentExecutionId'
  | 'rootWorkCommandId'
  | 'rootWorkSeq'
> & {
  mcpDisplay?: Execution['mcpDisplay'];
  inputReady?: boolean;
  computerDescription?: string;
  computerScript?: string;
  target?: string;
  planReviewSkipped?: boolean;
  modelRetry?: Omit<NonNullable<Execution['modelRetry']>, 'reason'> &
    Partial<Pick<NonNullable<Execution['modelRetry']>, 'reason'>>;
  result?: Execution['result'];
  shellExitCode?: number;
};

export function nativeShellExitCode(execution: NativeToolExecution): number | undefined {
  if (
    execution.kind !== 'job' ||
    execution.definitionId !== 'shell.command' ||
    execution.definitionVersion !== '1' ||
    execution.status !== 'failed'
  )
    return;
  const result = execution.result;
  const details =
    result && typeof result === 'object' && !Array.isArray(result) && result.outcome === 'failed'
      ? result.details
      : undefined;
  const code =
    details && typeof details === 'object' && !Array.isArray(details)
      ? details.exitCode
      : undefined;
  return typeof code === 'number' && Number.isSafeInteger(code) && code !== 0 ? code : undefined;
}

type ShellLaunchIdentity = Pick<NativeToolExecution, 'originStoreId' | 'sessionId' | 'runId'> & {
  executionId: string;
  jobExecutionId: string;
};

export function nativeShellJobMatches(
  job: NativeToolExecution | undefined,
  tool: ShellLaunchIdentity,
): job is NativeToolExecution {
  return (
    job?.id === tool.jobExecutionId &&
    job.kind === 'job' &&
    job.definitionId === 'shell.command' &&
    job.definitionVersion === '1' &&
    job.parentExecutionId === tool.executionId &&
    !!tool.originStoreId &&
    job.originStoreId === tool.originStoreId &&
    job.sessionId === tool.sessionId &&
    // Runtime Jobs keep their parent Execution but are not attached directly to a Run.
    (job.runId === null || job.runId === tool.runId)
  );
}

/** Child Models inherit their Run's carrier. A nested approval Model has a different parent. */
export function isRunCarrier(run: NativeRunFact | undefined, parent: string) {
  return (
    !!parent &&
    run?.originCommandId === `child-start-${parent}` &&
    (run.carrierExecutionId === undefined || run.carrierExecutionId === parent)
  );
}

export function isRunModel(
  execution: Pick<
    NativeToolExecution,
    | 'kind'
    | 'runId'
    | 'sessionId'
    | 'originStoreId'
    | 'parentExecutionId'
    | 'rootWorkCommandId'
    | 'rootWorkSeq'
  >,
  run?: NativeRunFact,
) {
  if (execution.kind !== 'model') return false;
  const parent = execution.parentExecutionId;
  return (
    parent == null ||
    (!!run &&
      isRunCarrier(run, parent) &&
      run.id === execution.runId &&
      run.sessionId === execution.sessionId &&
      run.originStoreId === execution.originStoreId &&
      !!run.rootWorkCommandId &&
      run.rootWorkCommandId === execution.rootWorkCommandId &&
      run.rootWorkSeq !== undefined &&
      run.rootWorkSeq === execution.rootWorkSeq)
  );
}

export function childPresentationExecutions(
  rows: readonly Execution[],
  storeId: string,
  sessionId: string,
  runs: ReadonlyMap<string, NativeRunFact>,
) {
  const scoped = rows.filter(
    (e) =>
      e.sessionId === sessionId &&
      e.originStoreId === storeId &&
      e.runId !== null &&
      runs.has(e.runId) &&
      (e.kind === 'tool' || isRunModel(e, runs.get(e.runId))),
  );
  const parents = new Map(scoped.map((e) => [e.id, e]));
  return [
    ...scoped,
    ...rows.filter(
      (e) => e.kind === 'job' && childShellJobMatches(e, parents.get(e.parentExecutionId ?? '')),
    ),
  ];
}

/** A Shell Job belongs to its Tool even when the Job has no direct Run id. */
export function childShellJobMatches(job: NativeToolExecution, parent?: NativeToolExecution) {
  return (
    !!parent &&
    parent.kind === 'tool' &&
    parent.definitionVersion === '1' &&
    (parent.definitionId === 'shell.execute' || parent.definitionId === 'shell.launch') &&
    job.parentExecutionId === parent.id &&
    nativeShellJobMatches(job, {
      executionId: parent.id,
      jobExecutionId: job.id,
      sessionId: parent.sessionId,
      originStoreId: parent.originStoreId,
      runId: parent.runId,
    })
  );
}

export function nativeShellJobProgress(
  jobs: readonly NativeToolExecution[],
  launch: ShellLaunchIdentity,
) {
  let dispatched = false;
  for (const job of jobs) {
    if (!nativeShellJobMatches(job, launch) || job.authorization?.dispatched === false) continue;
    if (job.status === 'running') return { jobStatus: 'running' as const };
    if (job.status === 'dispatching') dispatched = true;
  }
  return dispatched ? { jobStatus: 'dispatching' as const } : undefined;
}

export function nativeShellJobSettlement(
  job: NativeToolExecution | undefined,
  tool: ShellLaunchIdentity,
  continued = false,
): NativeToolMessageFact['shellJobSettlement'] {
  if (!nativeShellJobMatches(job, tool)) return;
  if (job.status === 'succeeded') return { jobStatus: 'succeeded' };
  const exitCode = job.shellExitCode ?? nativeShellExitCode(job);
  if (job.status === 'failed' && (exitCode !== undefined || continued))
    return { jobStatus: 'failed', ...(exitCode === undefined ? {} : { exitCode }) };
  if (continued && (job.status === 'cancelled' || job.status === 'outcome_unknown'))
    return { jobStatus: job.status };
  return undefined;
}

export function nativeRunFact(run: NativeRunFact): NativeRunFact {
  const {
    id,
    originStoreId,
    originCommandId,
    agentContinuationOf,
    continuedFromRunId,
    conversationTurnId,
    compressionReset,
    transcriptExcluded,
    sessionId,
    status,
    isActive,
    createdAt,
    finishedAt,
    reason,
  } = run;
  return {
    id,
    originStoreId,
    originCommandId,
    ...(originCommandId?.startsWith('child-start-') && {
      carrierExecutionId: run.carrierExecutionId,
      rootWorkCommandId: run.rootWorkCommandId,
      rootWorkSeq: run.rootWorkSeq,
    }),
    ...(agentContinuationOf ? { agentContinuationOf } : {}),
    ...(continuedFromRunId ? { continuedFromRunId } : {}),
    ...(conversationTurnId ? { conversationTurnId } : {}),
    ...(compressionReset ? { compressionReset } : {}),
    ...(transcriptExcluded ? { transcriptExcluded } : {}),
    sessionId,
    status,
    isActive,
    createdAt,
    finishedAt,
    reason,
  };
}

export function nativeToolExecution(
  execution: NativeToolExecution & Partial<Pick<Execution, 'toolInput'>>,
  run?: Run,
): NativeToolExecution {
  const {
    id,
    originStoreId,
    sessionId,
    runId,
    kind,
    definitionId,
    definitionVersion,
    status,
    resultRevision,
    authorization,
    cancelRequestedAt,
    parentExecutionId,
  } = execution;
  return {
    id,
    originStoreId,
    sessionId,
    runId,
    kind,
    definitionId,
    definitionVersion,
    status,
    resultRevision,
    authorization,
    cancelRequestedAt,
    parentExecutionId,
    ...(execution.mcpDisplay ? { mcpDisplay: execution.mcpDisplay } : {}),
    shellExitCode: nativeShellExitCode(execution),
    target: definitionId.startsWith('shell.')
      ? undefined
      : nativeToolDisplayTarget(
          nativeToolRequestTarget(execution.toolInput, definitionId, definitionVersion),
          execution,
          run,
        ),
    ...(definitionId === 'computer.execute'
      ? {
          computerDescription: nativeComputerDescription(
            execution.toolInput,
            definitionId,
            definitionVersion,
          ),
          computerScript: nativeComputerScript(
            execution.toolInput,
            definitionId,
            definitionVersion,
          ),
        }
      : {}),
    inputReady: execution.toolInput !== undefined,
  };
}

// A dispatched Shell can survive a crash as an execution without a Tool message.
// Main and Renderer must select the same original request for its read-only card.
export function needsToolInput(
  run: Pick<NativeRunFact, 'status' | 'isActive'> | undefined,
  execution: NativeToolExecution,
) {
  return (
    run?.isActive ||
    (run?.status === 'interrupted' &&
      execution.definitionId === 'shell.execute' &&
      execution.definitionVersion === '1' &&
      execution.status === 'outcome_unknown' &&
      execution.authorization?.dispatched === true)
  );
}

/** Restored terminal facts retain their original Store; they grant no active authority. */
export function presentableRun(run: NativeRunFact, storeId: string, sessionId: string): boolean {
  return (
    run.sessionId === sessionId &&
    (run.originStoreId === storeId ||
      (!run.isActive && ['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status)))
  );
}

export type NativeToolMessageRequest =
  | {
      method: 'toolMessages.contextUsage';
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      readId: string;
      messageIds: string[];
      activeExecutionId?: string;
    }
  | {
      method: 'toolMessages.usage';
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      readId: string;
      messageIds: string[];
    }
  | {
      method: 'toolMessages.list';
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      readId: string;
      messageIds: string[];
      commandOffsets?: Record<string, number>;
      includeAgentMessageBody?: true;
      includeMcpBody?: true;
      /** Current-scope observed live Tools; messageIds must be empty for this mode. */
      executionIds?: string[];
    }
  | {
      method: 'toolMessages.runs';
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      readId: string;
      messageIds: string[];
    }
  | { method: 'toolMessages.close'; generation: number; readId: string };
