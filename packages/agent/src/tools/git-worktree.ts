import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type {
  ExtensionRecord,
  Json,
  OperationRef,
  RecordDefinition,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../extensions';
import { canonicalJson } from '../json';
import { modelIdentifier, readModelIdentifier } from '../model-identifier';
import {
  captureTemporaryWorktreeRoots,
  inspectTemporaryWorktreeTarget,
} from '../permissions/worktree-path-policy';
import { AgentError } from '../storage/types';
import { failureGuidance } from './git-worktree/errors';
import { parseWorktreeRootRequest, type WorktreeRootRequest } from './git-worktree/execution-root';
import { notifyWorktreeCreated } from './git-worktree/notification';
import { removalScope } from './git-worktree/paths';
import {
  buildWorkerCommand,
  decodeWorkerRequest,
  digest,
  type GitWorktreeConfiguration,
  type GitWorktreeInput,
  gitWorktreeInputSchema,
  gitWorktreeModelSchema,
  gitWorktreePublicModelSchema,
  jsonObject,
  limits,
  type Mutation,
  parseGitWorktreeInput,
  parseGitWorktreeRequest,
  type ResolvedWorktreeTarget,
  resolveToolWorktreeTarget,
  validateFrame,
  validatePlan,
  validateResolvedWorktreeTarget,
  type WorktreeFrame,
  type WorktreePhase,
  type WorktreePlan,
  type WorktreeRequest,
  worktreeIntentKey,
} from './git-worktree/protocol';
import { assertOriginalWorktreeJob, readWorktreeOutput } from './git-worktree/read-output';

export interface GitWorktreeHost {
  ownsCheckout?(
    sessionId: string,
    path: string,
    identity: { dev: string; ino: string; birthtimeNs?: string },
    managedOnly: boolean,
  ): Promise<boolean>;
  priorCreate?(
    executionId: string,
    context: { sessionId: string; runId: string | null },
    cwd: string,
  ): Promise<Json | undefined>;
  createOwner?(job: {
    sessionId: string;
    executionId: string;
  }): Promise<{ id: string; input: Json } | undefined>;
  describeExecutionRoot?(
    request: WorktreeRootRequest,
    scope: { sessionId: string; executionId: string },
    sourceCwd: string,
  ): Promise<Json>;
  /** Private host preparation. Store atomically applies it with this Tool's successful result. */
  prepareExecutionRoot?(
    request: WorktreeRootRequest,
    context: ToolContext,
    sourceCwd: string,
  ): Promise<Json>;
  previousWorktreePath?(context: ToolContext, sourceCwd: string): Promise<string | undefined>;
  verifyCreateAutoEnter?(context: ToolContext): Promise<boolean>;
  legacyWorktreeModel?(context: ToolContext): Promise<boolean>;
  prepareCreatedExecutionRoot?(
    result: ToolResult,
    context: ToolContext,
    sourceCwd: string,
  ): Promise<Json>;
  readRegisteredWorkspaceRoots(target: string): Promise<{
    originStoreId: string;
    complete: true;
    roots: string[];
    snapshotCursor?: string;
  }>;
}
export interface GitWorktreeToolOptions {
  readonly configuration: GitWorktreeConfiguration;
  readonly worktreeHost?: GitWorktreeHost;
}
const contentType = 'application/vnd.kite.git-worktree-operation+json';
interface FrozenJobStep {
  operationKey: string;
  input: {
    command: string;
    permissions: { filesystem: 'workspace_write' | 'full_access'; network: 'none' };
  };
  inputDigest: string;
  timeoutMs: number;
  request: WorktreeRequest;
  ref?: OperationRef;
}
interface OperationRecord {
  schemaVersion: 1;
  ownerExecutionId: string;
  requestDigest: string;
  request: GitWorktreeInput;
  resolvedTarget?: ResolvedWorktreeTarget;
  autoEnter?: true;
  configurationIdentity: string;
  acceptedAt: string;
  deadlineAt: string;
  phase:
    | 'accepted'
    | 'querying'
    | 'preparing'
    | 'prepared'
    | 'mutation_dispatching'
    | 'mutation_observing'
    | 'completed'
    | 'unresolved';
  plan?: WorktreePlan;
  planDigest?: string;
  steps: { query?: FrozenJobStep; prepare?: FrozenJobStep; mutation?: FrozenJobStep };
  stableResult?: ToolResult;
  lastObservation?: ToolResult;
  occupancy?: Json;
}
const asJson = (value: unknown) => value as Json;
export const gitWorktreeRecordDefinition: RecordDefinition = {
  contentType,
  contentVersion: 1,
  fork: { mode: 'omit' },
  schema: {
    type: 'object',
    additionalProperties: false,
    required: [
      'schemaVersion',
      'ownerExecutionId',
      'requestDigest',
      'request',
      'configurationIdentity',
      'acceptedAt',
      'deadlineAt',
      'phase',
      'steps',
    ],
    properties: {
      schemaVersion: { const: 1 },
      ownerExecutionId: { type: 'string' },
      requestDigest: { type: 'string' },
      request: gitWorktreeInputSchema,
      autoEnter: { const: true },
      resolvedTarget: { type: 'object' },
      configurationIdentity: { type: 'string' },
      acceptedAt: { type: 'string' },
      deadlineAt: { type: 'string' },
      phase: {
        enum: [
          'accepted',
          'querying',
          'preparing',
          'prepared',
          'mutation_dispatching',
          'mutation_observing',
          'completed',
          'unresolved',
        ],
      },
      plan: { type: 'object' },
      planDigest: { type: 'string' },
      steps: { type: 'object' },
      stableResult: { type: 'object' },
      lastObservation: { type: 'object' },
      occupancy: { type: 'object' },
    },
  },
};
function errorCode(error: unknown): string {
  return error instanceof AgentError ? error.code : 'worktree_operation_unverifiable';
}
function resultContent(outcome: ToolResult['outcome'], details: Record<string, Json>): string {
  const content = canonicalJson(details);
  if (
    outcome === 'failed' ||
    outcome === 'outcome_unknown' ||
    (outcome === 'cancelled' && details.mutation === 'unknown')
  )
    return `${content}\n${failureGuidance(outcome, details)}`;
  return content;
}
function makeResult(
  input: GitWorktreeInput,
  outcome: ToolResult['outcome'],
  details: Record<string, Json>,
  owner?: string,
  ref?: OperationRef,
): ToolResult {
  const full = {
    action: input.action,
    ...(input.action === 'list'
      ? {}
      : { key: input.key, ...(input.path ? { path: input.path } : {}) }),
    cwdChanged: false,
    observedAt: new Date().toISOString(),
    ...details,
    ...(owner
      ? { operation: { ownerExecutionId: owner, ...(ref ? { ref: asJson(ref) } : {}) } }
      : {}),
  };
  return {
    outcome,
    content: resultContent(outcome, full),
    details: full,
  };
}
function replay(result: ToolResult): ToolResult {
  const details: Record<string, Json> = {
    ...(jsonObject(result.details) ? result.details : {}),
    replayed: true,
  };
  return {
    ...structuredClone(result),
    details,
    content: resultContent(result.outcome, details),
  };
}
function recordValue(
  record: ExtensionRecord,
  sessionId: string,
  sourceCwd: string,
): OperationRecord {
  if (
    record.extensionId !== 'builtin.shell' ||
    record.sessionId !== sessionId ||
    record.contentType !== contentType ||
    record.contentVersion !== 1 ||
    !record.originStoreId ||
    record.forkProvenance ||
    !jsonObject(record.value)
  )
    throw new AgentError('worktree_operation_unverifiable');
  if (
    Object.keys(record.value).some(
      (key) =>
        ![
          'schemaVersion',
          'ownerExecutionId',
          'requestDigest',
          'request',
          'resolvedTarget',
          'autoEnter',
          'configurationIdentity',
          'acceptedAt',
          'deadlineAt',
          'phase',
          'plan',
          'planDigest',
          'steps',
          'stableResult',
          'lastObservation',
          'occupancy',
        ].includes(key),
    )
  )
    throw new AgentError('worktree_operation_unverifiable');
  const value = record.value as unknown as OperationRecord;
  const parsedRequest = parseGitWorktreeInput(value.request);
  if (
    value.schemaVersion !== 1 ||
    typeof value.ownerExecutionId !== 'string' ||
    !value.ownerExecutionId ||
    typeof value.requestDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.requestDigest) ||
    typeof value.configurationIdentity !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.configurationIdentity) ||
    !parsedRequest ||
    (value.autoEnter !== undefined &&
      (value.autoEnter !== true || parsedRequest.action !== 'create')) ||
    canonicalJson(asJson(parsedRequest)) !== canonicalJson(asJson(value.request)) ||
    digest({ input: parsedRequest, sourceCwd }) !== value.requestDigest ||
    ![
      'accepted',
      'querying',
      'preparing',
      'prepared',
      'mutation_dispatching',
      'mutation_observing',
      'completed',
      'unresolved',
    ].includes(value.phase) ||
    !Number.isFinite(Date.parse(value.acceptedAt)) ||
    !Number.isFinite(Date.parse(value.deadlineAt)) ||
    Date.parse(value.deadlineAt) < Date.parse(value.acceptedAt) ||
    !jsonObject(value.steps) ||
    Object.keys(value.steps).some((key) => !['query', 'prepare', 'mutation'].includes(key))
  )
    throw new AgentError('worktree_operation_unverifiable');
  if (
    value.request.action === 'create' && value.request.path === undefined
      ? !validateResolvedWorktreeTarget(value.resolvedTarget) ||
        value.resolvedTarget.path !==
          resolveToolWorktreeTarget({
            defaultRoot: value.resolvedTarget.defaultRoot,
            sourceCwd,
            sessionId,
            key: value.request.key,
          })
      : value.resolvedTarget !== undefined
  )
    throw new AgentError('worktree_operation_unverifiable');
  if (
    (value.plan === undefined) !== (value.planDigest === undefined) ||
    (value.phase === 'prepared' && !value.plan)
  )
    throw new AgentError('worktree_operation_unverifiable');
  if (
    value.plan &&
    (!validatePlan(value.plan) ||
      value.plan.action !== value.request.action ||
      value.plan.sourceCwd !== sourceCwd ||
      digest(value.plan) !== value.planDigest)
  )
    throw new AgentError('worktree_operation_unverifiable');
  if (
    value.plan &&
    value.resolvedTarget &&
    (value.plan.targetPath !== value.resolvedTarget.path ||
      !jsonObject(value.plan.evidence) ||
      !jsonObject(value.plan.evidence.parent) ||
      value.plan.evidence.parent.defaultRoot !== value.resolvedTarget.defaultRoot)
  )
    throw new AgentError('worktree_operation_unverifiable');
  const token = digest({
    sessionId,
    executionId: value.ownerExecutionId,
    key: record.key,
    requestDigest: value.requestDigest,
  });
  for (const [kind, step] of Object.entries(value.steps as OperationRecord['steps'])) {
    if (
      !step ||
      !jsonObject(step as unknown) ||
      Object.keys(step).some(
        (field) =>
          !['operationKey', 'input', 'inputDigest', 'timeoutMs', 'request', 'ref'].includes(field),
      ) ||
      typeof step.operationKey !== 'string' ||
      digest(step.input) !== step.inputDigest ||
      !Number.isInteger(step.timeoutMs) ||
      step.timeoutMs < 1
    )
      throw new AgentError('worktree_operation_unverifiable');
    const expectedPhase =
      kind === 'query'
        ? 'list'
        : kind === 'prepare'
          ? `prepare_${value.request.action}`
          : value.request.action;
    if (
      step.request.phase !== expectedPhase ||
      step.request.operationToken !== token ||
      step.request.sourceCwd !== sourceCwd ||
      step.operationKey !== `git-worktree-${digest({ token, kind })}` ||
      (kind === 'query') !== (value.request.action === 'list') ||
      (kind === 'mutation' && (!value.plan || digest(step.request.plan) !== value.planDigest)) ||
      (kind !== 'mutation' &&
        (canonicalJson(asJson(step.request.input)) !== canonicalJson(asJson(value.request)) ||
          (value.resolvedTarget
            ? canonicalJson(asJson(step.request.resolvedTarget)) !==
              canonicalJson(asJson(value.resolvedTarget))
            : step.request.resolvedTarget !== undefined)))
    )
      throw new AgentError('worktree_operation_unverifiable');
    if (
      !jsonObject(step.input) ||
      Object.keys(step.input).some((key) => !['command', 'permissions'].includes(key)) ||
      !jsonObject(step.input.permissions) ||
      Object.keys(step.input.permissions).some((key) => !['filesystem', 'network'].includes(key)) ||
      step.input.permissions.network !== 'none' ||
      !['workspace_write', 'full_access'].includes(step.input.permissions.filesystem)
    )
      throw new AgentError('worktree_operation_unverifiable');
    // Bind the frozen request to its exact command without consulting today's host assets.
    const encoded = step.input.command.match(/ '([A-Za-z0-9_-]+)'$/)?.[1];
    if (
      !encoded ||
      canonicalJson(asJson(decodeWorkerRequest(encoded))) !== canonicalJson(asJson(step.request))
    )
      throw new AgentError('worktree_operation_unverifiable');
    if (
      step.ref &&
      (!jsonObject(step.ref as unknown) ||
        Object.keys(step.ref).some(
          (key) =>
            ![
              'childSessionId',
              'commandId',
              'sessionId',
              'originStoreId',
              'extensionId',
              'key',
              'executionId',
            ].includes(key),
        ) ||
        typeof step.ref.commandId !== 'string' ||
        typeof step.ref.executionId !== 'string' ||
        !step.ref.executionId ||
        step.ref.originStoreId !== record.originStoreId ||
        step.ref.sessionId !== sessionId ||
        step.ref.extensionId !== 'builtin.shell' ||
        step.ref.key !== step.operationKey)
    )
      throw new AgentError('worktree_operation_unverifiable');
  }
  if (value.stableResult) {
    const stable = value.stableResult;
    if (
      !jsonObject(stable as unknown) ||
      Object.keys(stable).some(
        (key) =>
          ![
            'outcome',
            'content',
            'details',
            'artifactRefs',
            'modelContent',
            'modelImages',
          ].includes(key),
      ) ||
      typeof stable.content !== 'string' ||
      stable.outcome === 'outcome_unknown' ||
      !['succeeded', 'failed', 'cancelled'].includes(stable.outcome) ||
      !jsonObject(stable.details) ||
      stable.details.mutation === 'unknown'
    )
      throw new AgentError('worktree_operation_unverifiable');
    if (stable.outcome !== 'cancelled') {
      const details = { ...stable.details };
      delete details.key;
      delete details.operation;
      delete details.replayed;
      if (
        !validateFrame(
          {
            protocolVersion: 1,
            operationToken: token,
            phase: value.request.action,
            businessOutcome: stable.outcome,
            details,
          },
          { operationToken: token, phase: value.request.action },
        )
      )
        throw new AgentError('worktree_operation_unverifiable');
    }
  }
  if (value.phase === 'completed' && !value.stableResult)
    throw new AgentError('worktree_operation_unverifiable');
  return structuredClone(value);
}
function contains(parent: string, child: string): boolean {
  const diff = relative(parent, child);
  return diff === '' || (!diff.startsWith(`..${sep}`) && diff !== '..' && !isAbsolute(diff));
}
// Compare only receipts already delivered to this decision, in the same Run and checkout.
// A new target does not repair a known scope denial. A valid managed default remains usable.
async function repeatedCreate(
  context: ToolContext,
  host: GitWorktreeHost,
  input: Extract<GitWorktreeInput, { action: 'create' }>,
  cwd: string,
) {
  if (!context.runId || !host.priorCreate || !context.readDecisionToolResults) return false;
  const receipts = await context.readDecisionToolResults();
  for (const { execution } of receipts) {
    if (
      execution.runId !== context.runId ||
      execution.definitionId !== 'git.worktree' ||
      !jsonObject(execution.result) ||
      !jsonObject(execution.result.details)
    )
      continue;
    const details = execution.result.details;
    if (details.action !== 'create') continue;
    const previous = parseGitWorktreeRequest(
      await host.priorCreate(execution.id, context, cwd),
      execution.id,
    );
    if (
      previous?.action !== 'create' ||
      previous.newBranch !== input.newBranch ||
      previous.baseRef !== input.baseRef
    )
      continue;
    if (execution.status === 'succeeded') return false;
    if (details.mutation !== 'not_started') return false;
    if (
      [
        'temporary_worktree_target',
        'worktree_permission_denied',
        'git_permission_denied',
        'worktree_create_blocked',
      ].includes(String(details.code))
    )
      return true;
  }
  return false;
}
function listWorktreeRecordKey(executionId: string): string {
  return `git-worktree/list/${executionId}`;
}
function worktreeRecordKey(input: GitWorktreeInput, executionId: string): string {
  return input.action === 'list' ? listWorktreeRecordKey(executionId) : `git-worktree/${input.key}`;
}
/** One Tool; process ownership, authorization, output and cancellation stay in shell.command. */
export function createGitWorktreeTool(options: GitWorktreeToolOptions): ToolDefinition {
  const configuration = Object.freeze(structuredClone(options.configuration));
  const configurationIdentity = digest(configuration);
  async function invoke(raw: Json, context: ToolContext, resuming: boolean): Promise<ToolResult> {
    const parsedInput = parseGitWorktreeRequest(raw, context.executionId);
    if (!parsedInput)
      return {
        outcome: 'failed',
        content:
          'invalid_worktree_arguments: Supply only fields for list, create or remove. No Git operation was started.',
        details: { code: 'invalid_worktree_arguments', mutation: 'not_started', cwdChanged: false },
      };
    const input: GitWorktreeInput = parsedInput;
    const key = worktreeRecordKey(input, context.executionId);
    const requestDigest = digest({ input, sourceCwd: configuration.sourceCwd });
    let saved: ExtensionRecord | null = null;
    let value: OperationRecord | undefined;
    let created = false;
    async function persist(next: OperationRecord): Promise<void> {
      saved = await context.records.write({
        key,
        expectedRevision: saved?.revision ?? null,
        executable: true,
        contentType,
        contentVersion: 1,
        value: asJson(next),
      });
      value = structuredClone(next);
    }
    function withParentNotification(
      result: ToolResult,
      notification: Awaited<ReturnType<typeof notifyWorktreeCreated>>,
    ): ToolResult {
      if (notification.status === 'not_applicable') return result;
      const details = {
        ...(jsonObject(result.details) ? result.details : {}),
        parentNotification: asJson(notification),
      };
      return {
        ...result,
        details,
        content:
          canonicalJson(details) +
          (notification.status === 'queued'
            ? ''
            : ' Worktree creation is complete. Parent notification was not confirmed. Use the existing agent message flow to report the saved result; do not repeat Git creation.'),
      };
    }
    async function notifyCreated(result: ToolResult, original = result): Promise<ToolResult> {
      return withParentNotification(result, await notifyWorktreeCreated(context, original));
    }
    function unconfirmedActivation(result: ToolResult): ToolResult {
      if (!value?.autoEnter || result.outcome !== 'succeeded' || !jsonObject(result.details))
        return result;
      const details = { ...result.details, activationStatus: 'unconfirmed' };
      return { ...result, details, content: canonicalJson(details) };
    }
    async function activateCreated(result: ToolResult): Promise<ToolResult> {
      if (!value?.autoEnter || result.outcome !== 'succeeded' || !jsonObject(result.details))
        return result;
      try {
        const executionRoot = await options.worktreeHost?.prepareCreatedExecutionRoot?.(
          result,
          context,
          configuration.sourceCwd,
        );
        if (!executionRoot) return unconfirmedActivation(result);
        const details = {
          ...result.details,
          cwdChanged: true,
          activationStatus: 'activated',
          executionRoot,
        };
        return { ...result, details, content: canonicalJson(details) };
      } catch {
        // The original Git success is already saved. Do not retry or remove anything.
        return unconfirmedActivation(result);
      }
    }
    async function finish(result: ToolResult, stable: boolean): Promise<ToolResult> {
      // A different Execution may observe original Job evidence, but must not race the
      // owner's frozen-step CAS or take over its stable receipt and notification identity.
      if (value!.ownerExecutionId !== context.executionId) return unconfirmedActivation(result);
      const next = {
        ...value!,
        phase: stable ? ('completed' as const) : ('unresolved' as const),
        ...(stable ? { stableResult: result } : { lastObservation: result }),
      };
      try {
        await persist(next);
      } catch {
        /* Original immutable Job evidence remains authoritative. */
        if (stable && input.action === 'create' && result.outcome === 'succeeded')
          return withParentNotification(unconfirmedActivation(result), {
            status: 'failed',
            accepted: false,
            code: 'worktree_notification_unavailable',
          });
        return result;
      }
      return stable ? notifyCreated(await activateCreated(result), result) : result;
    }
    function unknown(code: string, ref?: OperationRef): ToolResult {
      return makeResult(
        input!,
        'outcome_unknown',
        {
          code,
          mutation: value?.steps.mutation ? 'unknown' : 'not_started',
          ...(value?.resolvedTarget ? { path: value.resolvedTarget.path } : {}),
        },
        value?.ownerExecutionId,
        ref,
      );
    }
    try {
      saved = await context.records.get(key);
      if (!saved) {
        if (configuration.unavailable)
          return makeResult(input, 'failed', {
            code: configuration.unavailable,
            mutation: 'not_started',
          });
        context.signal.throwIfAborted();
        const autoEnter =
          input.action === 'create' &&
          !!options.worktreeHost?.prepareCreatedExecutionRoot &&
          (await options.worktreeHost.verifyCreateAutoEnter?.(context));
        let resolvedTarget: ResolvedWorktreeTarget | undefined;
        if (input.action === 'create') {
          if (input.path === undefined) {
            if (!configuration.defaultRoot || !isAbsolute(configuration.defaultRoot))
              throw new AgentError('worktree_default_root_unavailable');
            resolvedTarget = {
              defaultRoot: resolve(configuration.defaultRoot),
              path: resolveToolWorktreeTarget({
                defaultRoot: configuration.defaultRoot,
                sourceCwd: configuration.sourceCwd,
                sessionId: context.sessionId,
                key: input.key,
              }),
            };
          }
          const temporaryRoots = await captureTemporaryWorktreeRoots({
            platform: process.platform,
            temporaryDirectory: tmpdir(),
            environment: process.env,
          });
          const temporary = await inspectTemporaryWorktreeTarget(
            input.path ?? resolvedTarget!.path,
            temporaryRoots,
          );
          const outside =
            input.path !== undefined &&
            !contains(configuration.sourceCwd, input.path) &&
            input.permissions.filesystem === 'workspace_write';
          if (
            (temporary || outside) &&
            options.worktreeHost?.priorCreate &&
            (await repeatedCreate(context, options.worktreeHost, input, configuration.sourceCwd))
          )
            throw new AgentError('worktree_create_blocked');
          if (temporary) throw new AgentError('temporary_worktree_target');
          if (outside && options.worktreeHost?.createOwner)
            throw new AgentError('worktree_permission_denied');
          context.signal.throwIfAborted();
        }
        const acceptedAt = new Date().toISOString();
        const initial: OperationRecord = {
          schemaVersion: 1,
          ownerExecutionId: context.executionId,
          requestDigest,
          request: input,
          ...(autoEnter ? { autoEnter: true } : {}),
          ...(resolvedTarget ? { resolvedTarget } : {}),
          configurationIdentity,
          acceptedAt,
          deadlineAt: new Date(
            Date.parse(acceptedAt) + (input.action === 'list' ? 15000 : input.timeoutMs),
          ).toISOString(),
          phase: 'accepted',
          steps: {},
        };
        try {
          await persist(initial);
          created = true;
        } catch (error) {
          if (errorCode(error) !== 'record_revision_conflict') throw error;
          saved = await context.records.get(key);
          if (!saved) throw new AgentError('worktree_operation_unverifiable');
        }
      }
      value = recordValue(saved!, context.sessionId, configuration.sourceCwd);
      if (value.requestDigest !== requestDigest)
        return makeResult(
          input,
          'failed',
          { code: 'worktree_intent_conflict', mutation: 'not_started' },
          value.ownerExecutionId,
        );
      const ownExecution = await context.getExecution(context.executionId);
      if (!ownExecution || ownExecution.originStoreId !== saved!.originStoreId)
        return unknown('worktree_operation_unverifiable');
      if (value.stableResult)
        return notifyCreated(unconfirmedActivation(replay(value.stableResult)), value.stableResult);
      const mayDispatch =
        value.ownerExecutionId === context.executionId &&
        (created || resuming) &&
        value.configurationIdentity === configurationIdentity &&
        !configuration.unavailable;
      const token = digest({
        sessionId: context.sessionId,
        executionId: value.ownerExecutionId,
        key,
        requestDigest,
      });
      async function freezeStep(
        kind: 'query' | 'prepare' | 'mutation',
        phase: WorktreePhase,
      ): Promise<FrozenJobStep | null> {
        const existing = value!.steps[kind];
        if (existing) return existing;
        if (!mayDispatch) return null;
        context.signal.throwIfAborted();
        const remaining = Date.parse(value!.deadlineAt) - Date.now();
        if (remaining <= 0) throw new AgentError('worktree_timeout');
        const request: WorktreeRequest = {
          schemaVersion: 1,
          configurationId: configuration.configurationId,
          operationToken: token,
          phase,
          sourceCwd: configuration.sourceCwd,
          git: configuration.git,
          hooksPath: configuration.hooksPath,
          ...(kind === 'mutation'
            ? { plan: value!.plan!, planDigest: value!.planDigest! }
            : {
                input,
                ...(value!.resolvedTarget ? { resolvedTarget: value!.resolvedTarget } : {}),
              }),
        };
        const command = buildWorkerCommand(configuration, request);
        const jobInput = {
          command,
          permissions:
            input.action === 'list'
              ? { filesystem: 'workspace_write' as const, network: 'none' as const }
              : input.permissions,
        };
        const step: FrozenJobStep = {
          operationKey: `git-worktree-${digest({ token, kind })}`,
          input: jobInput,
          inputDigest: digest(jobInput),
          timeoutMs: Math.max(1, Math.floor(remaining)),
          request,
        };
        await persist({
          ...value!,
          phase:
            kind === 'query'
              ? 'querying'
              : kind === 'prepare'
                ? 'preparing'
                : 'mutation_dispatching',
          steps: { ...value!.steps, [kind]: step },
        });
        return step;
      }
      async function observe(
        kind: 'query' | 'prepare' | 'mutation',
        phase: WorktreePhase,
      ): Promise<{ frame: WorktreeFrame | null; result?: ToolResult } | null> {
        let step = await freezeStep(kind, phase);
        if (!step) return null;
        if (!step.ref) {
          if (!mayDispatch) return null;
          if (Date.now() >= Date.parse(value!.deadlineAt))
            return { frame: null, result: unknown('worktree_timeout') };
          context.signal.throwIfAborted();
          const ref = await context.operations.ensure({
            key: step.operationKey,
            request: {
              kind: 'job',
              definitionId: 'shell.command',
              definitionVersion: '1',
              input: step.input,
            },
            planRecordKey: key,
            cancellation: 'attached',
          });
          step = { ...step, ref };
          await persist({
            ...value!,
            phase: kind === 'mutation' ? 'mutation_observing' : value!.phase,
            steps: { ...value!.steps, [kind]: step },
          });
        }
        const ref = step.ref!;
        let cancelledAt: number | undefined;
        for (;;) {
          const execution = await context.operations.get(ref);
          assertOriginalWorktreeJob(ref, context, execution);
          if (execution.parentExecutionId !== value!.ownerExecutionId)
            throw new AgentError('worktree_operation_unverifiable');
          if (['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status))
            break;
          if (Date.now() >= Date.parse(value!.deadlineAt) && cancelledAt === undefined) {
            if (!context.operations.cancel)
              return { frame: null, result: unknown('worktree_cancellation_unconfirmed', ref) };
            await context.operations.cancel(ref, {
              commandId: `git_worktree_timeout_${digest(ref)}`,
            });
            cancelledAt = Date.now();
          }
          if (context.signal.aborted || cancelledAt !== undefined) {
            cancelledAt ??= Date.now();
            if (Date.now() - cancelledAt > 30000)
              return { frame: null, result: unknown('worktree_cancellation_unconfirmed', ref) };
            // Attached cancellation belongs to Runtime. Continue only pure original-ref observation.
            await new Promise((resolve) => setTimeout(resolve, 25));
            continue;
          }
          try {
            await context.operations.wait(ref, {
              signal: context.signal,
              timeoutMs: Math.min(1000, Math.max(1, Date.parse(value!.deadlineAt) - Date.now())),
            });
          } catch (error) {
            if (!context.signal.aborted && errorCode(error) !== 'wait_timeout') throw error;
          }
        }
        const observed = await readWorktreeOutput(ref, context, step.request);
        if (observed.frame) return { frame: observed.frame };
        const status = observed.execution.status;
        const notStarted =
          kind !== 'mutation' || observed.execution.authorization?.dispatched === false;
        const outcome =
          status === 'cancelled'
            ? 'cancelled'
            : notStarted && status === 'failed'
              ? 'failed'
              : 'outcome_unknown';
        const mutation: Mutation = notStarted ? 'not_started' : 'unknown';
        return {
          frame: null,
          result: makeResult(
            input,
            outcome,
            {
              code:
                status === 'cancelled' ? 'worktree_cancelled' : 'worktree_operation_unverifiable',
              mutation,
            },
            value!.ownerExecutionId,
            ref,
          ),
        };
      }
      function frameResult(
        frame: WorktreeFrame,
        kind: 'query' | 'prepare' | 'mutation',
      ): ToolResult {
        const outcome = frame.businessOutcome === 'failed' ? 'failed' : 'succeeded';
        return makeResult(
          input!,
          outcome,
          frame.details,
          value!.ownerExecutionId,
          value!.steps[kind]?.ref,
        );
      }
      if (input.action === 'list') {
        const observation = await observe('query', 'list');
        if (!observation) return finish(unknown('worktree_operation_unverifiable'), false);
        const result = observation.result ?? frameResult(observation.frame!, 'query');
        return finish(result, result.outcome !== 'outcome_unknown');
      }
      // A mutation ref always takes precedence over preparation, deadlines, and new occupancy facts.
      if (!value.steps.mutation) {
        const preparation = await observe(
          'prepare',
          input.action === 'create' ? 'prepare_create' : 'prepare_remove',
        );
        if (!preparation) return finish(unknown('worktree_operation_unverifiable'), false);
        if (preparation.result)
          return finish(preparation.result, preparation.result.outcome === 'failed');
        const frame = preparation.frame!;
        if (frame.businessOutcome === 'failed') return finish(frameResult(frame, 'prepare'), true);
        if (frame.businessOutcome !== 'prepared' || !frame.plan || !frame.planDigest)
          throw new AgentError('worktree_protocol_error');
        if (
          value.resolvedTarget &&
          (frame.plan.targetPath !== value.resolvedTarget.path ||
            !jsonObject(frame.plan.evidence) ||
            !jsonObject(frame.plan.evidence.parent) ||
            frame.plan.evidence.parent.defaultRoot !== value.resolvedTarget.defaultRoot)
        )
          throw new AgentError('worktree_protocol_error');
        if (!mayDispatch) return finish(unknown('worktree_operation_unverifiable'), false);
        await persist({
          ...value,
          plan: frame.plan,
          planDigest: frame.planDigest,
          phase: 'prepared',
        });
        context.signal.throwIfAborted();
        if (input.action === 'remove') {
          if (!context.runId || !context.readRunExecutionSafety || !options.worktreeHost)
            return finish(
              makeResult(
                input,
                'failed',
                { code: 'worktree_occupancy_unavailable', mutation: 'not_started' },
                value!.ownerExecutionId,
              ),
              true,
            );
          let occupancy: Awaited<ReturnType<GitWorktreeHost['readRegisteredWorkspaceRoots']>>;
          try {
            const safety = await context.readRunExecutionSafety(context.runId);
            if (
              safety.originStoreId !== saved!.originStoreId ||
              safety.sessionId !== context.sessionId ||
              safety.runId !== context.runId ||
              safety.excludedExecutionId !== context.executionId
            )
              throw new AgentError('worktree_occupancy_unavailable');
            if (safety.unconfirmed !== false)
              return finish(
                makeResult(
                  input,
                  'failed',
                  { code: 'worktree_busy', mutation: 'not_started' },
                  value!.ownerExecutionId,
                ),
                true,
              );
            occupancy = await options.worktreeHost.readRegisteredWorkspaceRoots(
              value!.plan!.targetPath,
            );
            if (
              occupancy.originStoreId !== saved!.originStoreId ||
              occupancy.complete !== true ||
              !Array.isArray(occupancy.roots) ||
              !occupancy.roots.every(
                (root) => typeof root === 'string' && isAbsolute(root) && resolve(root) === root,
              )
            )
              throw new AgentError('worktree_occupancy_unavailable');
            await persist({ ...value!, occupancy: asJson({ ...occupancy, safety }) });
          } catch {
            return finish(
              makeResult(
                input,
                'failed',
                { code: 'worktree_occupancy_unavailable', mutation: 'not_started' },
                value!.ownerExecutionId,
              ),
              true,
            );
          }
          if (occupancy.roots.some((root) => contains(value!.plan!.targetPath, root)))
            return finish(
              makeResult(
                input,
                'failed',
                { code: 'worktree_registered_workspace', mutation: 'not_started' },
                value!.ownerExecutionId,
              ),
              true,
            );
          // Git can remove its registration even when the sandbox denies unlinking the checkout.
          if (
            input.permissions.filesystem === 'workspace_write' &&
            (await removalScope(
              options.worktreeHost,
              context.sessionId,
              configuration.sourceCwd,
              frame.plan,
              process.platform,
            )) === 'denied'
          )
            return finish(
              makeResult(
                input,
                'failed',
                {
                  code: 'worktree_permission_denied',
                  message: 'The target checkout and its Git metadata both require write access.',
                  mutation: 'not_started',
                },
                value!.ownerExecutionId,
              ),
              true,
            );
        }
      }
      const mutation = await observe('mutation', input.action);
      if (!mutation) return finish(unknown('worktree_operation_unverifiable'), false);
      const result = mutation.result ?? frameResult(mutation.frame!, 'mutation');
      const details = jsonObject(result.details) ? result.details : {};
      return finish(result, result.outcome !== 'outcome_unknown' && details.mutation !== 'unknown');
    } catch (error) {
      const code = errorCode(error);
      const ref =
        value?.steps.mutation?.ref ?? value?.steps.prepare?.ref ?? value?.steps.query?.ref;
      if (value) {
        const possibleEffect = !!value.steps.mutation;
        // A storage/ensure boundary failure cannot certify the original operation was never accepted.
        // Keep the owner record resumable even when the only accepted phase was preparation.
        const preparationCompleted =
          value.phase === 'prepared' &&
          value.plan !== undefined &&
          value.planDigest !== undefined &&
          value.steps.prepare?.ref !== undefined &&
          value.steps.mutation === undefined;
        const knownTimeout =
          code === 'worktree_timeout' &&
          (Object.keys(value.steps).length === 0 || preparationCompleted);
        const result = makeResult(
          input,
          knownTimeout ? 'failed' : 'outcome_unknown',
          {
            code,
            mutation: possibleEffect ? 'unknown' : 'not_started',
          },
          value.ownerExecutionId,
          ref,
        );
        return finish(result, knownTimeout);
      }
      return makeResult(input, 'failed', { code, mutation: 'not_started' });
    }
  }
  async function run(input: Json, context: ToolContext, resuming: boolean): Promise<ToolResult> {
    if (jsonObject(input) && (input.action === 'use' || input.action === 'exit')) {
      try {
        const request = parseWorktreeRootRequest(input);
        if (!request) throw new AgentError('invalid_worktree_arguments');
        if (!options.worktreeHost?.prepareExecutionRoot)
          throw new AgentError('worktree_execution_root_unavailable');
        const executionRoot = await options.worktreeHost.prepareExecutionRoot(
          request,
          context,
          configuration.sourceCwd,
        );
        let previousWorktreePath: string | undefined;
        if (request.action === 'exit') {
          try {
            const path = await options.worktreeHost.previousWorktreePath?.(
              context,
              configuration.sourceCwd,
            );
            if (
              path &&
              isAbsolute(path) &&
              Buffer.byteLength(path) <= limits.pathBytes &&
              !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)
            )
              previousWorktreePath = path;
          } catch {
            // Keep exit available if optional filesystem evidence became stale.
          }
        }
        return {
          outcome: 'succeeded',
          content:
            request.action === 'use'
              ? 'This session now uses the selected worktree. Existing Jobs and other sessions keep their original directories.'
              : 'This session is back in its original workspace. No worktree, branch or files were removed.' +
                (previousWorktreePath
                  ? ' Previous checkout reference (not permission or a root switch): ' +
                    canonicalJson({ previousWorktreePath })
                  : ''),
          details: {
            action: request.action,
            cwdChanged: true,
            executionRoot,
            ...(previousWorktreePath ? { previousWorktreePath } : {}),
          },
        };
      } catch (error) {
        const code = errorCode(error);
        return {
          outcome: context.signal.aborted ? 'cancelled' : 'failed',
          content: `${code}: This call did not switch the session execution root.`,
          details: { code, cwdChanged: false },
        };
      }
    }
    if (jsonObject(input) && input.action === 'observe') {
      try {
        if (typeof input.operationRef !== 'string' || !input.operationRef.startsWith('gw_'))
          throw new AgentError('worktree_operation_unverifiable');
        const ownerId = readModelIdentifier(input.operationRef.slice(3));
        const [own, original] = await Promise.all([
          context.getExecution(context.executionId),
          context.getExecution(ownerId),
        ]);
        if (
          !own?.originStoreId ||
          !original ||
          original.kind !== 'tool' ||
          original.sessionId !== context.sessionId ||
          original.originStoreId !== own.originStoreId ||
          original.extensionId !== 'builtin.shell' ||
          original.definitionId !== 'git.worktree' ||
          original.definitionVersion !== '1' ||
          original.authorization?.dispatched !== true
        )
          throw new AgentError('worktree_operation_unverifiable');
        // List has a read-only query journal keyed by its Tool execution, while
        // create/remove use the host-derived intent key. The ref names the owner, not the action.
        const [queryRecord, intentRecord] = await Promise.all([
          context.records.get(listWorktreeRecordKey(original.id)),
          context.records.get(`git-worktree/${worktreeIntentKey(original.id)}`),
        ]);
        const saved = queryRecord ?? intentRecord;
        if (!saved || (queryRecord && intentRecord))
          throw new AgentError('worktree_operation_unverifiable');
        const value = recordValue(saved, context.sessionId, configuration.sourceCwd);
        if (
          value.ownerExecutionId !== original.id ||
          saved.originStoreId !== own.originStoreId ||
          saved.key !== worktreeRecordKey(value.request, original.id)
        )
          throw new AgentError('worktree_operation_unverifiable');
        const jobs = await Promise.all(
          Object.entries(value.steps).map(async ([phase, step]) => ({
            phase,
            execution: step?.ref ? await context.operations.get(step.ref) : null,
          })),
        );
        const observation = {
          action: 'observe',
          operation_ref: input.operationRef!,
          phase: value.phase,
          original_execution_id: value.ownerExecutionId,
          original_result: asJson(value.stableResult ?? value.lastObservation ?? null),
          jobs: asJson(jobs),
          cwdChanged: false,
        };
        return { outcome: 'succeeded', content: canonicalJson(observation), details: observation };
      } catch (error) {
        const code = errorCode(error);
        return {
          outcome: context.signal.aborted ? 'cancelled' : 'failed',
          content: `${code}: Check the exact operation_ref and its original receipt. This observation did not start a Job.`,
          details: { code, mutation: 'not_started' },
        };
      }
    }
    const result = await invoke(input, context, resuming);
    const operation =
      jsonObject(result.details) && jsonObject(result.details.operation)
        ? result.details.operation
        : null;
    if (!operation || typeof operation.ownerExecutionId !== 'string') return result;
    const ref = `gw_${modelIdentifier(operation.ownerExecutionId)}`;
    const originalDetails = (result.details ?? {}) as Record<string, Json>;
    const details = { ...originalDetails, operation_ref: ref };
    // list/remove cannot originate from the public model catalogue. For create
    // consult the exact frozen Model request, not the current installed schema.
    let legacy = jsonObject(input) && (input.action === 'list' || input.action === 'remove');
    if (!legacy && options.worktreeHost?.legacyWorktreeModel) {
      try {
        legacy = await options.worktreeHost.legacyWorktreeModel(context);
      } catch {
        // Missing historical evidence cannot make an internal handle public.
      }
    }
    // The public catalogue has no observe action. Keep exact operation identity
    // for internal recovery and Desktop details without inviting model retries.
    const {
      operation: _operation,
      key: _key,
      checkoutIdentity: _identity,
      executionRoot: _root,
      ...visible
    } = originalDetails;
    const originalContent = canonicalJson(originalDetails);
    const content = result.content.startsWith(originalContent)
      ? canonicalJson(visible) + result.content.slice(originalContent.length)
      : result.content;
    return { ...result, details, content: legacy ? `${content}\noperation_ref: ${ref}` : content };
  }
  return {
    id: 'git.worktree',
    version: '1',
    model: {
      name: 'git_worktree',
      snakeCase: true,
      inputSchema: gitWorktreePublicModelSchema as ToolDefinition['inputSchema'],
    },
    description:
      'Create and enter a Git worktree, or exit to the original workspace without deleting anything. create defaults to detached HEAD; base_ref selects the starting branch or commit, and new_branch names a new branch. Omit path to use the persistent host directory. Explicit targets cannot be inside operating-system temporary directories. exit takes only action. Each action must be the only tool call in its model response. After confirmed entry, subsequent Files, Shell, and project instructions use the worktree; existing Jobs and other sessions keep their directories. Filesystem scope is requested, not granted; network is off. To inspect or resume work in an existing checkout, do not create a replacement. Treat an earlier receipt path only as a candidate, not permission. Confirm its exact current Git registration with authorized read-only tools before inspecting it. For authorized work there without switching, use absolute file paths and set workdir on each Shell command. Keep inspection requests read-only. If access is denied, report that; if there are multiple plausible checkouts, ask which one. If creation or entry is uncertain, report it and do not repeat creation.',
    inputSchema: gitWorktreeModelSchema as ToolDefinition['inputSchema'],
    recovery: { version: '1' },
    execute: (input, context) => run(input, context, false),
    resume: (input, context) => run(input, context, true),
  };
}
