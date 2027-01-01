import { randomUUID } from 'node:crypto';
import { type ModelAdapter, type ModelRequest, sealedModelHistory } from '@kite-ai/ai';
import { openAutomaticTitleOperation } from '../business/session-title/operation';
import type { StandaloneScope } from '../execution';
import type { Permissions } from '../extensions';
import { canonicalJson, semanticDigest } from '../json';
import { semanticDigestBytes } from '../model-body/digest';
import { captureModelRequestMetadata, modelMetadataJson } from '../model-snapshot';
import { intersectPermissionPolicies } from '../permissions/inheritance';
import type { Store } from '../storage/port';
import { AgentError, type CommandRecord, type Json, type ModelInputPage } from '../storage/types';
import { ConfigurationPreparationCleanupError, freeze } from './contracts';
import type { AgentRuntime } from './core';

export function queryOutputFiles(
  this: AgentRuntime,
  input: Parameters<Store['queryOutputFiles']>[0],
) {
  return this.options.store.queryOutputFiles(input);
}

export function listOutputLibrary(
  this: AgentRuntime,
  input: Parameters<Store['listOutputLibrary']>[0],
) {
  return this.options.store.listOutputLibrary(input);
}

export function removeOutputLibraryFile(
  this: AgentRuntime,
  input: Parameters<Store['removeOutputLibraryFile']>[0],
) {
  return this.options.store.removeOutputLibraryFile(input);
}

export function resolveOutputFile(
  this: AgentRuntime,
  input: Parameters<Store['resolveOutputFile']>[0],
) {
  return this.options.store.resolveOutputFile(input);
}

export async function retryOutputCollection(
  this: AgentRuntime,
  input: Parameters<Store['retryOutputCollection']>[0],
) {
  const session = await this.options.store.getSession(input.sessionId);
  if (!session) throw new AgentError('session_not_found');
  const result = await this.options.store.retryOutputCollection(input);
  this.schedule(session.rootSessionId);
  this.controlObservation.markDirty();
  return result;
}

export async function prepareOutputCollection(
  this: AgentRuntime,
  context: import('../extensions').JobContext,
  identity: import('../output-files').OutputDirectoryIdentity,
) {
  if (!this.options.outputCollections) throw new AgentError('output_collection_unavailable');
  return this.options.outputCollections.prepare(context, identity);
}

export function shellOutputScope(this: AgentRuntime, executionId: string) {
  const live = this.activeExecutions.get(executionId);
  if (!live) throw new AgentError('output_execution_inactive');
  return {
    expectedStoreId: live.originStoreId,
    sessionId: live.sessionId,
    subjectId: live.subjectId,
    owner: live.owner,
  };
}

export async function allocateShellOutput(
  this: AgentRuntime,
  context: import('../extensions').JobContext,
  identity: import('../output-files').OutputDirectoryIdentity,
  outputIdentity: import('../output-files').OutputDirectoryIdentity,
) {
  const scope = this.shellOutputScope(context.executionId);
  const allocated = await this.options.store.allocateOutputCollection({
    ...scope,
    producerExecutionId: context.executionId,
    identity,
    outputIdentity,
  });
  return async () => {
    const execution = await this.options.store.getExecution(context.executionId);
    if (
      execution?.kind !== 'job' ||
      execution.definitionId !== 'shell.command' ||
      execution.sessionId !== scope.sessionId ||
      execution.originStoreId !== scope.expectedStoreId ||
      execution.ownerGeneration !== scope.owner.generation ||
      (execution.status !== 'cancelled' && execution.status !== 'failed')
    )
      return false;
    const [root, current] = await Promise.all([
      this.options.store.getSession(scope.owner.sessionId),
      this.options.store.getOutputCollection({
        expectedStoreId: scope.expectedStoreId,
        sessionId: scope.sessionId,
        subjectId: scope.subjectId,
        collectionId: allocated.id,
      }),
    ]);
    return (
      root?.ownerInstanceId === scope.owner.instanceId &&
      root.ownerGeneration === scope.owner.generation &&
      current?.state === 'failed' &&
      current.errorCode === 'producer_failed' &&
      current.source.storeId === scope.expectedStoreId &&
      current.source.sessionId === scope.sessionId &&
      current.source.subjectId === scope.subjectId &&
      current.source.producerExecutionId === context.executionId &&
      current.source.producerResultRevision === execution.resultRevision &&
      current.startCommandId === null &&
      current.collectorExecutionId === null &&
      current.expectedFiles === null &&
      current.publishedCount === 0 &&
      canonicalJson({ ...current.allocation.identity }) === canonicalJson({ ...identity })
    );
  };
}

export function mutateShellOutput(
  this: AgentRuntime,
  context: import('../extensions').JobContext,
  mutation: import('../output-files').OutputCollectionMutation,
) {
  return this.options.store.mutateOutputCollection({
    ...this.shellOutputScope(context.executionId),
    collectorExecutionId: context.executionId,
    mutation,
  });
}

export function getOutputCollectorAuthorization(
  this: AgentRuntime,
  request: import('../extensions').AuthorizationRequest,
) {
  if (
    request.kind !== 'job' ||
    request.definitionId !== 'builtin.files/collect' ||
    request.definitionVersion !== '1' ||
    request.runId !== null
  )
    return Promise.resolve(null);
  const live = this.activeExecutions.get(request.executionId);
  if (!live || live.sessionId !== request.sessionId) return Promise.resolve(null);
  return this.options.store.getOutputCollectorAuthorization({
    expectedStoreId: live.originStoreId,
    sessionId: live.sessionId,
    subjectId: live.subjectId,
    executionId: request.executionId,
    input: request.input,
  });
}

export async function verifyOutputCollectionAction(
  this: AgentRuntime,
  executionId: string,
  input: { collectionId: string; attempt: number },
) {
  const scope = this.shellOutputScope(executionId);
  const execution = await this.options.store.getExecution(executionId);
  const collection = await this.options.store.getOutputCollection({
    ...scope,
    collectionId: input.collectionId,
  });
  if (
    !execution ||
    !collection ||
    collection.state !== 'pending' ||
    collection.attempt !== input.attempt ||
    execution.originCommandId !== collection.startCommandId
  )
    throw new AgentError('output_collection_action_invalid');
}

export async function publishShellOutput(
  this: AgentRuntime,
  context: import('../extensions').JobContext,
  collection: import('../output-files').OutputCollection,
  refId: string,
  mediaType: string,
  content: AsyncIterable<Uint8Array>,
) {
  const scope = this.shellOutputScope(context.executionId);
  if (
    collection.collectorExecutionId !== context.executionId ||
    collection.source.storeId !== scope.expectedStoreId ||
    collection.source.sessionId !== scope.sessionId
  )
    throw new AgentError('output_collector_invalid');
  if (!this.options.artifacts?.publishStream) throw new AgentError('artifact_stream_unavailable');
  return this.options.artifacts.publishStream({
    expectedStoreId: scope.expectedStoreId,
    sessionId: scope.sessionId,
    subjectId: scope.subjectId,
    scope: { kind: 'session', id: scope.sessionId },
    refId,
    mediaType,
    content,
    signal: context.signal,
  });
}

export function claimAutomaticSessionTitle(this: AgentRuntime, input: Readonly<CommandRecord>) {
  return this.options.store.claimAutomaticSessionTitle({
    expectedStoreId: input.originStoreId,
    sessionId: input.sessionId,
    subjectId: input.subjectId,
    sourceCommandId: input.id,
  });
}

export async function openAutomaticSessionTitle(
  this: AgentRuntime,
  input: {
    jobExecutionId: string;
    sourceCommandId: string;
    signal: AbortSignal;
  },
) {
  const live = this.activeExecutions.get(input.jobExecutionId);
  if (!live) throw new AgentError('session_title_job_inactive');
  const signal = AbortSignal.any([input.signal, live.controller.signal]);
  const operation = await openAutomaticTitleOperation({
    store: this.options.store,
    ...input,
    owner: live.owner,
    signal,
    checkpoint: () => {
      if (this.activeExecutions.get(input.jobExecutionId) !== live)
        throw new AgentError('session_title_job_inactive');
    },
    wait: (cursor, signal) => {
      const waiting = this.changeWaits.wait(cursor, signal, 30000);
      this.watchControls();
      return waiting;
    },
  });
  if (this.activeExecutions.get(input.jobExecutionId) !== live)
    throw new AgentError('session_title_job_inactive');
  this.automaticTitleExecutions.add(input.jobExecutionId);
  return operation;
}

export function automaticSessionTitleResourcesStopped(
  this: AgentRuntime,
  jobExecutionId: string,
): boolean {
  return (
    !this.titleModelOwners.has(jobExecutionId) && !this.titleCleanupFailures.has(jobExecutionId)
  );
}

export function retainAutomaticSessionTitleCleanup(
  this: AgentRuntime,
  jobExecutionId: string,
  error: unknown,
): void {
  const live = this.activeExecutions.get(jobExecutionId);
  if (
    !live ||
    !this.automaticTitleExecutions.has(jobExecutionId) ||
    !(error instanceof ConfigurationPreparationCleanupError)
  )
    throw new AgentError('session_title_job_invalid');
  const failed = Promise.reject<void>(error);
  void failed.catch(() => {});
  this.titleCleanupFailures.set(jobExecutionId, {
    error,
    owner: live.owner,
    dispose: () => failed,
  });
}

export async function disposeAutomaticSessionTitleConfiguration(
  this: AgentRuntime,
  jobExecutionId: string,
  release: () => Promise<void>,
): Promise<void> {
  const live = this.activeExecutions.get(jobExecutionId);
  if (!live || !this.automaticTitleExecutions.has(jobExecutionId))
    throw new AgentError('session_title_job_invalid');
  const dispose = this.preparationDisposer({ dispose: release });
  try {
    await dispose();
  } catch (error) {
    this.titleCleanupFailures.set(jobExecutionId, { error, owner: live.owner, dispose });
    throw new AgentError('session_title_cleanup_unconfirmed');
  }
}

export async function runInternalModel(
  this: AgentRuntime,
  input: {
    parentExecutionId: string;
    model: ModelAdapter;
    request: ModelRequest;
    permissions?: Permissions;
    dispose?: () => Promise<void>;
    signal?: AbortSignal;
  },
): Promise<import('../execution').ModelResponse> {
  const dispose = this.preparationDisposer(input);
  let retained = false;
  // Provider cleanup may finish after the live Job has retired.
  const live = this.activeExecutions.get(input.parentExecutionId);
  const naming = this.automaticTitleExecutions.has(input.parentExecutionId);
  const cleanupFailed = (error: unknown) => {
    if (naming) {
      this.titleCleanupFailures.set(input.parentExecutionId, {
        error,
        dispose,
        owner: live?.owner,
      });
      throw new AgentError('session_title_cleanup_unconfirmed');
    }
    if (live) this.cleanupFailures.add(live.owner.sessionId);
    else this.sharedCleanupFailed = true;
  };
  try {
    const parent = await this.options.store.getExecution(input.parentExecutionId);
    if (
      !live ||
      !parent ||
      parent.definitionId !== 'builtin.session-title/generate' ||
      parent.definitionVersion !== '1' ||
      parent.childSessionId !== null ||
      !['running', 'dispatching'].includes(parent.status) ||
      input.request.tools.length
    )
      throw new AgentError('internal_model_scope_denied');
    const signal = input.signal
      ? AbortSignal.any([live.controller.signal, input.signal])
      : live.controller.signal;
    const origin = await this.options.store.getCommand(parent.originCommandId);
    if (!origin) throw new AgentError('command_not_found');
    const scope: StandaloneScope = {
      command: origin,
      owner: live.owner,
      workspaceId: live.scope.workspaceId,
      signal,
      parentExecutionId: parent.id,
      cancelWithParent: true,
      requirements: [],
      checkpoint: async () => {
        signal.throwIfAborted();
        const current = await this.options.store.getExecution(parent.id);
        if (
          !current ||
          !['running', 'dispatching'].includes(current.status) ||
          current.ownerGeneration !== live.owner.generation ||
          current.cancelRequestedAt !== null
        )
          throw new AgentError('internal_model_parent_inactive');
      },
    };
    signal.throwIfAborted();
    const actual = structuredClone({ ...input.request, requestId: randomUUID() });
    const raw = JSON.parse(JSON.stringify(actual)) as Json;
    const body =
      actual.messages.some(sealedModelHistory) || Buffer.byteLength(canonicalJson(raw)) > 64 * 1024
        ? await this.publishBody(scope, raw)
        : undefined;
    const sealed: Json = body
      ? {
          modelId: actual.modelId,
          requestId: actual.requestId,
          tools: [],
          body: body as unknown as Json,
        }
      : raw;
    const captured = modelMetadataJson(
      await captureModelRequestMetadata({}, input.model, structuredClone(actual)),
    );
    const metadata = await this.sealModelMetadata(scope, captured, actual, sealed);
    const fact = await this.options.store.ensureInternalModel({
      expectedStoreId: parent.originStoreId,
      owner: live.owner,
      parentExecutionId: parent.id,
      request: sealed,
      modelMetadata: metadata,
    });
    if (!fact.created) throw new AgentError('internal_model_already_recorded');
    const command = await this.options.store.getCommand(fact.execution.originCommandId);
    if (!command) throw new AgentError('command_not_found');
    const policy = intersectPermissionPolicies(
      live.scope.bindings?.permissions ?? this.options.permissions,
      input.permissions,
    );
    if (naming) this.titleModelOwners.set(parent.id, live.owner);
    const call = this.trackInternalModelTask(
      this.execution.internalModel(scope, {
        execution: fact.execution,
        workspaceId: scope.workspaceId,
        model: input.model,
        request: actual,
        input: sealed,
        modelMetadata: metadata,
        authorize: async () => {
          signal.throwIfAborted();
          const decision = structuredClone(
            await policy.authorize({
              kind: 'model',
              sessionId: parent.sessionId,
              runId: null,
              executionId: fact.execution.id,
              definitionId: fact.execution.definitionId,
              definitionVersion: fact.execution.definitionVersion,
              input: freeze(structuredClone(sealed)),
              signal,
            }),
          );
          signal.throwIfAborted();
          if (!decision.allowed) throw new AgentError('permission_denied', decision.reason);
          return {
            allowed: true,
            revision: decision.revision,
            definitionVersion: fact.execution.definitionVersion,
            inputDigest: await semanticDigest(sealed),
            ...(decision.controlReads ? { controlReads: decision.controlReads } : {}),
            ...(decision.snapshot ? { snapshot: decision.snapshot } : {}),
          };
        },
        publish: async (value, signal) => {
          if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
          const content = Buffer.from(canonicalJson(value));
          const digest = await semanticDigestBytes(content, signal);
          return this.options.artifacts.publish({
            expectedStoreId: command.originStoreId,
            sessionId: command.sessionId,
            subjectId: command.subjectId,
            scope: { kind: 'execution', id: fact.execution.id },
            refId: `model-output-${fact.execution.id}-${digest}`,
            mediaType: 'application/vnd.kite.model-output+json',
            content,
            signal,
          });
        },
      }),
      dispose,
      cleanupFailed,
    );
    if (naming) void call.finally(() => this.titleModelOwners.delete(parent.id)).catch(() => {});
    retained = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const unconfirmed = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        timer = setTimeout(() => {
          void (async () => {
            const saved = await this.options.store
              .getExecution(fact.execution.id)
              .catch(() => null);
            const partial =
              saved?.result && typeof saved.result === 'object' && !Array.isArray(saved.result)
                ? saved.result
                : {};
            await this.options.store
              .finishInternalModel({
                expectedStoreId: parent.originStoreId,
                owner: live.owner,
                executionId: fact.execution.id,
                status: 'outcome_unknown',
                result: { ...partial, code: 'internal_model_stop_unconfirmed', incomplete: true },
              })
              .catch(() => {});
          })().finally(() => reject(new AgentError('internal_model_stop_unconfirmed')));
        }, 1000);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
    try {
      return await Promise.race([call, unconfirmed]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  } finally {
    if (!retained)
      await dispose().catch((error) => {
        cleanupFailed(error);
        throw error;
      });
  }
}

export function createWorkspace(
  this: AgentRuntime,
  input: Parameters<Store['createWorkspace']>[0],
) {
  return this.options.store.createWorkspace(input);
}

export function getMetadata(this: AgentRuntime) {
  return this.options.store.getMetadata();
}

export function readLatestBusinessModelPreference(
  this: AgentRuntime,
  input: Parameters<Store['readLatestBusinessModelPreference']>[0],
) {
  return this.options.store.readLatestBusinessModelPreference(input);
}

export function readFirstSessionRun(
  this: AgentRuntime,
  input: Parameters<Store['readFirstSessionRun']>[0],
) {
  return this.options.store.readFirstSessionRun(input);
}

export function readSessionExportText(
  this: AgentRuntime,
  input: Parameters<Store['readSessionExportText']>[0],
) {
  return this.options.store.readSessionExportText(input);
}

export function beginSessionExport(
  this: AgentRuntime,
  input: Parameters<Store['beginSessionExport']>[0],
) {
  return this.options.store.beginSessionExport(input);
}

export function readSessionExportPage(
  this: AgentRuntime,
  input: Parameters<Store['readSessionExportPage']>[0],
) {
  return this.options.store.readSessionExportPage(input);
}

export function verifySessionExport(
  this: AgentRuntime,
  input: Parameters<Store['verifySessionExport']>[0],
) {
  return this.options.store.verifySessionExport(input);
}

export function listModelInputs(
  this: AgentRuntime,
  input: Parameters<Store['listModelInputs']>[0],
): Promise<ModelInputPage> {
  return this.options.store.listModelInputs(input);
}
