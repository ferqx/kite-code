import type { CompressionAccounting } from '@kite-ai/trajectory';

export type WebFetchBatchPage =
  | { readonly index: number; readonly outcome: 'succeeded' }
  | {
      readonly index: number;
      readonly outcome: 'failed';
      readonly reason?: 'invalid_url' | 'denied' | 'timeout' | 'http' | 'unavailable';
      readonly httpStatus?: number;
    };

export interface WorktreeGitResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly running?: true;
}

export interface WorktreePreparation {
  readonly commandId: string;
  readonly branch: string;
  readonly status: 'creating' | 'cancelling' | 'created' | 'cancelled' | 'failed';
  readonly continuingInWorkspace?: boolean;
  readonly requestSubmitted?: boolean;
  readonly gitCommands?: {
    readonly add: readonly string[];
    readonly checkout: readonly string[];
    readonly verified: boolean;
    readonly results?: Partial<Record<'add' | 'checkout', WorktreeGitResult>>;
  };
  readonly reason?: string;
  readonly failureCode?: string;
}

export interface Message {
  /** Host-confirmed attachments keep an otherwise empty user message visible. */
  readonly hasAttachments?: boolean;
  /** A host reader supplies assistant prose even when its inline preview is empty. */
  readonly hasOutputBody?: boolean;
  readonly id: string;
  /** Host-only render identity for a transient row handed over to its persisted Message. */
  readonly presentationKey?: string;
  /** Verified first publication time, never the time this client read the message. */
  readonly createdAtMs?: number;
  /** Host-confirmed Runtime Turn or public Run ownership for presentation actions. */
  readonly turnId?: string;
  /** Verified historical grouping, without current execution or terminal state. */
  readonly sealedTurn?: true;
  /** Persisted user Turn that owns this original input or automatic summary. Null denotes conflicting facts. */
  readonly conversationTurnId?: string | null;
  /** Verified predecessor for a continuation presented within the same chain. */
  readonly turnContinuationOf?: string;
  /** An explicit empty-input continuation of a stopped Run shares its process disclosure. */
  readonly userRunContinuation?: true;
  /** This chain link represents automatic Agent result intake. */
  readonly agentReportContinuation?: true;
  /** Host-confirmed input in an existing Turn. */
  readonly inputKind?: 'input.steer' | 'interaction.answer';
  /** Presentation-only question and answer pairs from a saved ask_user reply. */
  readonly askReply?: readonly { readonly question: string; readonly answer: string }[];
  readonly role: 'user' | 'assistant' | 'tool' | 'subagent' | 'system' | 'thinking';
  readonly text: string;
  readonly settled: boolean;
  /** Host-observed text streaming from the exact current model execution. */
  readonly streaming?: boolean;
  /** Original assistant message whose public reasoning can be read on disclosure. */
  readonly reasoningSource?: string;
  /** Current observation of this exact model's public reasoning phase. */
  readonly reasoningActive?: boolean;
  /** Model/Tool handoff marker for the current reasoning phase, without a visible step. */
  readonly tracePending?: 'reasoning' | 'tool';
  /** Client-observed reasoning segment timing, in epoch milliseconds. */
  readonly thinkingStartedAt?: number;
  readonly thinkingEndedAt?: number;
  /** Source event times for one Turn; the timing marker is hidden from the transcript. */
  readonly turnStartedAtMs?: number;
  readonly turnFinishedAtMs?: number;
  /** A settled model response with no following tool calls is the Turn's final reply. */
  readonly finalReply?: boolean;
  /** The host verified a later reply from another Model attempt in this same Turn. */
  readonly interruptedReplyInActivity?: true;
  /** Original copy body. Null marks a preview and copies an empty string at the final reply control. */
  readonly copyText?: string | null;
  /** Client-local delivery state used before the runtime projection owns the message. */
  readonly delivery?: 'sending' | 'failed' | 'unknown';
  /** Local input echo that has not been replaced by its saved message yet. */
  readonly pendingSave?: boolean;
  readonly preparationWorktree?: WorktreePreparation;
  readonly systemKind?:
    | 'compaction'
    | 'ask'
    | 'approval'
    | 'agent_message'
    | 'agent_result'
    | 'child_batch_summary'
    | 'turn_timing'
    | 'turn_terminal'
    | 'model_connection'
    | 'turn_failure';
  /** Original local estimates for this published compression. */
  readonly compressionAccounting?: CompressionAccounting;
  readonly contextOptimized?: true;
  /** Core-confirmed ordinary Agent mail in its receiving parent's Turn. */
  readonly agentMessage?: {
    readonly messageId: string;
    readonly sourceSessionId: string;
    readonly sourceExecutionId: string;
    readonly name: string;
    readonly contentComplete: boolean;
  };
  /** An original creation row or group has verified queued or running child work. */
  readonly agentWorkPending?: boolean;
  /** The verified child result notification that opened this automatic summary Turn. */
  readonly agentResultOpening?: true;
  /** Core-confirmed child result source; independent of the parent's Model replies. */
  readonly agentResult?: {
    readonly sourceId: string;
    readonly executionId: string;
    readonly resultRevision: string;
    readonly childSessionId: string;
    readonly childRunId: string | null;
    readonly name: string;
    readonly outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
    readonly contentComplete: boolean;
    readonly identity?: string;
    /** Verified receipts accepted by the same continuation, in dispatch order. */
    readonly members?: readonly {
      readonly identity: string;
      readonly executionId: string;
      readonly childSessionId: string;
      readonly name: string;
      readonly outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
      readonly reason?: string;
    }[];
  };
  /** Display-only terminal facts, not a child Source or model continuation. */
  readonly childBatchSummary?: {
    readonly parentRunId: string;
    readonly counts: Readonly<
      Record<'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown', number>
    >;
    readonly members: readonly {
      readonly executionId: string;
      readonly childSessionId: string;
      readonly name: string;
      readonly outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
      readonly content?: string;
      readonly contentTruncated?: true;
      readonly reason?: string;
      readonly identity?: string;
    }[];
  };
  /** Safe terminal facts for a reply failure; never an executable retry instruction. */
  readonly failure?: {
    readonly summary: string;
    readonly reasonCode?: string;
    /** Shown only in the reading that observed the failure, never on cache replay. */
    readonly readingOnly?: true;
    readonly outcome?: {
      readonly status:
        | 'completed'
        | 'aborted'
        | 'blocked'
        | 'unknown'
        | 'budget_exhausted'
        | 'resource_saturated';
      readonly safeRetry: boolean;
      readonly recoveryEntry: 'none' | 'retry' | 'reconcile' | 'new_run' | 'operator_action';
    };
  };
  /** Run of the latest network retry. The row stays in the first retry's segment. */
  readonly modelReconnectTurnId?: string;
  /** Human-readable terminal transport facts; never raw Provider errors or logs. */
  readonly modelReconnectCause?: Message['modelConnectionFailure'];
  readonly modelConnectionFailure?: { readonly description: string; readonly suggestion?: string };
  /** Exact terminal fact for a hidden Turn marker; independent of message status. */
  readonly turnTerminalStatus?: 'completed' | 'failed' | 'cancelled' | 'aborted';
  readonly suppressStopNotice?: true;
  readonly suppressFailureNotice?: true;
  readonly approval?: {
    readonly state:
      | 'checking'
      /** Historical presentation only; current adapters emit checking. */
      | 'reviewing'
      | 'awaiting_user'
      | 'approved'
      | 'rejected'
      | 'submitted'
      | 'submission_unconfirmed'
      | 'unavailable'
      | 'cancelled';
    readonly source: 'auto' | 'user';
    readonly interactionId?: string;
    readonly optionId?: string;
    readonly optionKind?: 'once' | 'scope';
    readonly presentation?: { readonly label: string; readonly details: readonly string[] };
    readonly reason?: string;
  };
  /** Host-confirmed dispatch fact; approval alone does not prove execution. */
  readonly dispatchCommitted?: boolean;
  /** A current question or submission bound to this tool's original interaction. */
  readonly questionState?: 'pending' | 'submitted';
  /** Login state of this exact MCP invocation, independent of tool success. */
  readonly mcpLogin?:
    | 'required'
    | 'preparing'
    | 'approval'
    | 'authorizing'
    | 'authenticated'
    | 'later'
    | 'denied'
    | 'failed'
    | 'cancelled'
    | 'unknown';
  readonly mcpLoginFailure?: string;
  readonly mcpSearch?: {
    readonly missingSource?: true;
    readonly items: readonly {
      readonly name: string;
      readonly server: string;
      readonly description?: string;
    }[];
    readonly incomplete: boolean;
  };
  /** Host-verified Core freshness rejection before adapter dispatch; never inferred from text. */
  readonly decisionRefresh?: 'context_refresh_required' | 'capability_refresh_required';
  /** Store-confirmed success as a companion of one atomic file edit batch. */
  readonly fileEditBatchAppliedMember?: true;
  /** Store-confirmed non-execution as a companion of one rejected file edit batch. */
  readonly fileEditBatchRejectedMember?: true;
  /** Host-verified successful builtin Files read with exists:false; no file content. */
  readonly fileMissing?: true;
  readonly ask?: {
    /** Information cancellation is independent of the Tool or Run terminal state. */
    readonly cancelled?: boolean;
    readonly toolCallId?: string;
    readonly questions: readonly {
      readonly id: string;
      readonly question: string;
      readonly options?: readonly { readonly id: string; readonly label: string }[];
    }[];
    readonly answers?: Readonly<Record<string, string>>;
    readonly summary?: string;
  };
  readonly changedFile?: string;
  readonly changeConfirmed?: boolean;
  readonly agentWait?: true;
  readonly toolResult?: {
    readonly ok: boolean;
    readonly stdout?: string;
    readonly stderr?: string;
    readonly exitCode?: number;
    readonly status?: 'success' | 'error' | 'exhausted';
    readonly totalLines?: number;
    readonly terminationReason?: 'timed_out' | 'cancelled' | 'sandbox_denied';
  };
  /** Runtime-framed live output; it is not a terminal success/failure receipt. */
  readonly toolProgress?: {
    readonly stdout?: string;
    readonly stderr?: string;
    readonly stdoutLines?: number;
    readonly stderrLines?: number;
  };
  /** Host-verified Shell receipt facts; Tool acceptance is independent of Job completion. */
  readonly shell?: {
    readonly guiApplicationName?: string;
    readonly operation: 'execute' | 'launch' | 'read' | 'wait' | 'stop';
    readonly command?: string;
    /** Bounded display preview while the exact original command is being read. */
    readonly commandPreview?: string;
    readonly shellId?: string;
    readonly jobExecutionId?: string;
    readonly deniedBeforeStart?: true;
    readonly jobStatus?:
      | 'planned'
      | 'dispatching'
      | 'running'
      | 'succeeded'
      | 'failed'
      | 'cancelled'
      | 'outcome_unknown';
    /** The saved model output section for a completed Shell tool. */
    readonly output?: string;
    /** Verified failure text, independent of the command output. */
    readonly failureReason?: string;
    readonly stdout?: string;
    readonly stderr?: string;
    readonly exitCode?: number;
    readonly timedOut?: boolean;
    readonly truncated?: boolean;
    readonly outputComplete?: boolean;
    readonly accepted?: boolean;
    readonly cancelRequested?: boolean;
  };
  readonly toolName?: string;
  /** Verified built-in app identity for the local icon. */
  readonly mcpAppId?: string;
  /** Host-confirmed category for Trace icons and completed summaries. Never inferred from a title. */
  readonly toolSummaryCategory?: 'mcp' | 'skill';
  /** Host has a verified, dedicated results reader for this ordinary search tool. */
  readonly webSearchReceipt?: true;
  /** An original, settled Native turn has verified page use. Display only. */
  readonly browserPageReceipt?: true;
  /** Host confirmed no page was used. This step cannot anchor a later card. */
  readonly browserNoPage?: true;
  readonly browserWaitExpired?: true;
  readonly browserActionReceipt?: true;
  /** Host-verified presentation metadata, independent of translated titles. */
  readonly computerAction?: {
    kind: string;
    target: string;
    /** Opaque host binding. Sequence is the uncertain receipt or the later read request. */
    windowReceipt?: {
      identity: string;
      sequence: string;
      clock?: 'native';
      kind: 'unknown' | 'delivered' | 'read';
    };
  };
  /** Presentation only. The original action's status and receipt stay unchanged. */
  readonly computerRechecked?: true;
  readonly computerDescription?: string;
  readonly computerScript?: string;
  readonly browserOperation?: 'wait' | 'script' | 'structured';
  /** Verified script task and opaque original-page identities. Display only. */
  readonly browserTask?: {
    readonly id: string;
    readonly pages: readonly string[];
    readonly phase: 'active' | 'handoff' | 'finish' | 'ended';
    /** Exact task page needing attention, if unambiguous. Grants no access. */
    readonly handoffPage?: string;
  };
  /** Desktop tool-specific title, displayed only for a confirmed failure. */
  readonly failureTitle?: string;
  /** Host-verified batch page outcomes only, without addresses, bodies or action authority. */
  readonly webFetchBatch?: { readonly pages: readonly WebFetchBatchPage[] };
  /** A verified write receipt establishes creation of a new file. */
  readonly fileCreated?: true;
  readonly toolStopping?: boolean;
  /** Order in which this reading first observed the tools start executing. */
  readonly toolStartOrder?: number;
  /** Count from a verified successful original image Tool receipt, never model-authored text. */
  readonly toolImageCount?: number;
  /** Renderer-local monotonic time of the first observed image dispatch, for display only. */
  readonly imageGenerationObservedAt?: number;
  /** Host-confirmed display classification; tool aggregation does not require it. */
  readonly presentation?: 'exploration' | 'standalone' | 'hidden';
  /** Exact owner of a tool displayed in a child task or host tool group. */
  readonly presentationOwner?:
    | { readonly subagentId: string; readonly parentToolCallId: string }
    | { readonly toolGroupId: string };
  /** Opaque host identity for a contiguous tool activity, including its first item. */
  readonly presentationGroupId?: string;
  readonly title?: string;
  /** Host-confirmed display text; this does not grant a file or execution action. */
  readonly target?: string;
  readonly arguments?: Readonly<Record<string, unknown>>;
  readonly status?:
    | 'creating'
    | 'queued'
    | 'running'
    | 'waiting'
    | 'auto_checking'
    /** Historical presentation only. */
    | 'auto_reviewing'
    | 'completed'
    | 'interrupted'
    | 'failed'
    | 'rejected'
    | 'cancelled'
    | 'recovery_required'
    | 'unknown'
    | 'not_executed';
  /** Presentation only: the host cannot confirm this unfinished execution is still owned. */
  readonly executionUnconfirmed?: boolean;
  /** A prior settled receipt for this exact row may still be shown while metadata reloads. */
  readonly retainedVerifiedReceipt?: true;
  readonly parentToolCallId?: string;
  readonly steps?: readonly {
    readonly id: string;
    readonly toolCallId?: string;
    readonly toolName?: string;
    readonly text: string;
    readonly arguments?: Readonly<Record<string, unknown>>;
    readonly summary?: string;
    readonly status: 'started' | 'completed' | 'failed' | 'cancelled';
  }[];
}

/** Current Turn presentation, including local preparation before a Run exists. */
export interface TurnActivity {
  readonly turnId: string;
  /** Keep the Turn active without displaying its running timer. */
  readonly hideRunningStatus?: boolean;
  /** Latest instant a displayed live timer may advance to. */
  readonly timerUntilMs?: number;
  /** An actual Run that automatically received a child Agent report for summary. */
  readonly automaticAgentSummary?: true;
  /** The exact automatic summary is active while history is catching up to its opening. */
  readonly awaitingAgentResultOpening?: true;
  /** Exact pending child count, or true when only the active wait is confirmed. */
  readonly waitingForAgents?: number | true;
  /** The original active wait is already represented inside a child creation group. */
  readonly agentWaitInGroup?: boolean;
  /** Original submission identity, shared with the confirmed Turn's timing marker. */
  readonly presentationKey?: string;
  readonly responsePhase?: 'preparing' | 'thinking' | 'reconnecting' | 'resuming';
  readonly unavailable?: boolean;
  /** Suppresses live activity without changing the persisted Turn status. */
  readonly executionUnconfirmed?: boolean;
  readonly status:
    | 'creating_session'
    | 'preparing'
    | 'queued'
    | 'running'
    | 'waiting'
    | 'cancelling'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'recovery_required';
}

export interface SessionSummary {
  /** A Desktop first send whose Session is not yet in the durable directory. */
  readonly pendingFirstSend?: boolean;
  /** Fallback send time in milliseconds and earlier turns to keep below this first reply until it ends. */
  readonly localFirstSort?: {
    readonly sentAt: number;
    readonly earlierSessions: ReadonlySet<string>;
  };
  readonly worktreePreparation?: 'creating' | 'cancelling' | 'continuing';
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly active?: boolean;
  readonly sectionId?: string;
  /** Host-confirmed latest terminal turn has not been read in this client. */
  readonly hasUnreadTurn?: boolean;
  readonly sessionId: string;
  readonly displayName: string;
  readonly status: string;
  readonly updatedAt?: string;
  readonly pendingInteractions?: number;
}
export interface WorkspaceSummary {
  readonly projectless?: boolean;
  /** Registered location for distinguishing projects with the same display name. */
  readonly rootUri?: string;
  readonly muted?: boolean;
  readonly id: string;
  readonly label: string;
  readonly sessions: readonly SessionSummary[];
  readonly sessionCount: number;
  readonly hasMoreSessions?: boolean;
  readonly pagingWorkspaceIds?: readonly string[];
  readonly state: 'idle' | 'loading' | 'loaded' | 'unavailable';
}
