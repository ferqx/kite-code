import { isBrowserObservationOrReleaseTool } from '../../browser-tool-identity';
import { assertContextSource, type ContextSource, type SourceRequest } from '../../context';
import type { ToolScope } from '../../execution';
import { readExecutionToolOwner } from '../../execution/definition-owner';
import { canonicalJson, semanticDigest } from '../../json';
import { imageArchiveSummaryText } from '../../model-body/image-delivery';
import { renderedToolProgress } from '../../runtime/run-tool-progress';
import {
  AgentError,
  type CommandRecord,
  type ExecutionRecord,
  type Json,
  type OwnerRef,
  type RequirementRef,
} from '../../storage/types';
import type {
  ArtifactRef,
  ConditionReadContext,
  Extension,
  PublicExecution,
  PublicView,
  ReadContext,
  RunInitializationContext,
} from '../index';
import {
  type DispatchCapture,
  json,
  publicExecution,
  publicRun,
  type ReadStamp,
  semanticDigestBytes,
} from './contracts';
import type { ExtensionHost } from './core';

export async function readContext(
  this: ExtensionHost,
  sessionId: string,
  extensionId: string,
  stamps?: ReadStamp[],
  subjectId?: string,
  expectedStoreId?: string,
  dispatch?: DispatchCapture,
  continuationRunId?: string,
): Promise<ReadContext> {
  const session = await this.options.store.getSession(sessionId);
  if (!session || session.deletedAt !== null) throw new AgentError('session_not_found');
  const read = async <T>(
    load: () => Promise<T>,
    observation?: (value: T) => unknown,
  ): Promise<T> => {
    const value = await load();
    if (stamps)
      stamps.push({
        read: observation ? async () => observation(await load()) : load,
        digest: await semanticDigest(json(observation ? observation(value) : value)),
      });
    return value;
  };
  let forkReaderOpen = true;
  const viewRefs = new Map<string, () => Promise<void>>();
  const checkOpen = () => {
    if (!forkReaderOpen || (dispatch && !dispatch.open))
      throw new AgentError('dispatch_read_context_closed');
  };
  const context: ReadContext = {
    sessionId,
    ...(extensionId === 'builtin.visualize' && subjectId && expectedStoreId
      ? { visualHistoryScope: Object.freeze({ storeId: expectedStoreId, subjectId }) }
      : {}),
    readExecutionGroupSafety: async () => {
      if (!subjectId || !expectedStoreId) throw new AgentError('execution_group_scope_denied');
      return this.options.store.readExecutionGroupSafety({
        expectedStoreId,
        subjectId,
        sessionId,
        ...(dispatch ? { boundaryCommandId: dispatch.commandId } : {}),
      });
    },
    requireExecutionGroupQuiescent: async () => {
      if (!dispatch?.open || !subjectId || !expectedStoreId)
        throw new AgentError('execution_group_guard_boundary_invalid');
      const fact = await this.options.store.readExecutionGroupSafety({
        expectedStoreId,
        subjectId,
        sessionId,
        boundaryCommandId: dispatch.commandId,
      });
      if (!fact.quiescent) throw new AgentError('execution_group_not_quiescent');
      if (
        dispatch.contextRevision !== undefined &&
        dispatch.contextRevision !== fact.contextRevision
      )
        throw new AgentError('context_refresh_required');
      dispatch.contextRevision = fact.contextRevision;
      dispatch.guard = {
        kind: 'execution_group_quiescence',
        version: 1,
        rootSessionId: fact.rootSessionId,
        originCommandId: dispatch.commandId,
      };
      return fact;
    },
    readRunExecutionSafety: (runId) =>
      read(async () => {
        if (!subjectId || !expectedStoreId) throw new AgentError('execution_safety_scope_denied');
        return this.options.store.readRunExecutionSafety({
          expectedStoreId,
          subjectId,
          sessionId,
          runId,
        });
      }),
    openForkSourceProjection: async (localKey) => {
      checkOpen();
      if (!subjectId || !expectedStoreId) throw new AgentError('fork_source_unverifiable');
      const input = { expectedStoreId, subjectId, sessionId, extensionId, localKey };
      const observed = await read(() => this.options.store.readForkSourceProjection(input));
      checkOpen();
      const recheck = async () => {
        checkOpen();
        const current = await this.options.store.readForkSourceProjection(input);
        checkOpen();
        if (canonicalJson(json(current.binding)) !== canonicalJson(json(observed.binding)))
          throw new AgentError('dispatch_read_set_changed');
        return current;
      };
      if (dispatch) {
        const prior = dispatch.sourceForks.get(localKey);
        if (prior && canonicalJson(json(prior)) !== canonicalJson(json(observed.binding)))
          throw new AgentError('dispatch_read_set_invalid');
        dispatch.sourceForks.set(localKey, observed.binding);
        if (
          dispatch.sourceForks.size + dispatch.forks.size > 64 ||
          Buffer.byteLength(
            canonicalJson(
              json([
                ...dispatch.records.values(),
                ...dispatch.forks.values(),
                ...dispatch.sourceForks.values(),
              ]),
            ),
          ) >
            32 * 1024
        )
          throw new AgentError('dispatch_read_set_invalid');
      }
      const source = (id: string) => {
        checkOpen();
        const result = observed.proof.sources.find((s) => s.executionId === id);
        if (!result) throw new AgentError('fork_source_scope_denied');
        return result;
      };
      const model = (id: string) => {
        const s = source(id);
        if (s.kind !== 'model') throw new AgentError('fork_source_scope_denied');
        return s;
      };
      for (const ref of observed.proof.sources.flatMap((s) => s.artifactRefs))
        viewRefs.set(
          canonicalJson(
            json({ id: ref.id, mediaType: ref.mediaType, size: ref.size, scope: ref.scope }),
          ),
          async () => {
            const fresh = await this.options.store.readForkSourceProjection(input);
            if (canonicalJson(json(fresh.binding)) !== canonicalJson(json(observed.binding)))
              throw new AgentError('artifact_reference_invalid');
          },
        );
      return {
        storeId: expectedStoreId,
        sessionId,
        aliases: structuredClone(observed.aliases),
        sources: structuredClone(observed.proof.sources),
        getMessage: async (messageId, modelExecutionId) => {
          await recheck();
          const message = await this.options.store.readForkSourceMessage({
            ...input,
            messageId,
            modelExecutionId,
          });
          await recheck();
          return message;
        },
        getExecution: async (id) => {
          source(id);
          await recheck();
          const value = publicExecution(await this.options.store.getExecution(id));
          await recheck();
          return value;
        },
        getRun: async (id) => {
          checkOpen();
          if (!observed.proof.sources.some((s) => s.runId === id))
            throw new AgentError('fork_source_scope_denied');
          await recheck();
          const value = publicRun(await this.options.store.getRun(id));
          await recheck();
          return value;
        },
        readModelInput: async (id) => {
          const s = model(id);
          await recheck();
          if (!this.options.forkSourceReaders)
            throw new AgentError('fork_source_reader_unavailable');
          const value = await this.options.forkSourceReaders.readModelInput({
            expectedStoreId,
            subjectId,
            sessionId: s.sessionId,
            executionId: id,
          });
          await recheck();
          if (value.bodyHash !== observed.proof.models.find((m) => m.executionId === id)?.inputHash)
            throw new AgentError('fork_source_body_changed');
          return value;
        },
        readModelOutput: async (id) => {
          const s = model(id);
          await recheck();
          if (!this.options.forkSourceReaders)
            throw new AgentError('fork_source_reader_unavailable');
          const value = await this.options.forkSourceReaders.readModelOutput({
            expectedStoreId,
            subjectId,
            sessionId: s.sessionId,
            executionId: id,
          });
          await recheck();
          if (
            !value.output.complete ||
            value.bodyHash !== observed.proof.models.find((m) => m.executionId === id)?.outputHash
          )
            throw new AgentError('fork_source_body_changed');
          return value;
        },
        artifacts: {
          read: async (ref) => {
            checkOpen();
            const original = observed.proof.sources
              .flatMap((s) => s.artifactRefs)
              .find((r) => r.id === ref.id);
            if (
              !original ||
              original.mediaType !== ref.mediaType ||
              original.size !== ref.size ||
              canonicalJson(json(original.scope)) !== canonicalJson(json(ref.scope))
            )
              throw new AgentError('fork_source_scope_denied');
            await recheck();
            if (!this.options.forkSourceReaders)
              throw new AgentError('fork_source_reader_unavailable');
            const value = await this.options.forkSourceReaders.readArtifact({
              expectedStoreId,
              subjectId,
              sessionId: original.sessionId,
              refId: original.id,
              scope: original.scope,
            });
            await recheck();
            if (
              String(value.content.byteLength) !== original.size ||
              (await semanticDigestBytes(value.content)) !== original.hash
            )
              throw new AgentError('fork_source_media_invalid');
            return value.content;
          },
        },
      };
    },
    readForkRecordSources: async (localKey) => {
      if (!forkReaderOpen || (dispatch && !dispatch.open))
        throw new AgentError('dispatch_read_context_closed');
      if (!subjectId || !expectedStoreId) throw new AgentError('fork_record_source_unverifiable');
      const result = await read(() =>
        this.options.store.readForkRecordSources({
          expectedStoreId,
          subjectId,
          sessionId,
          extensionId,
          localKey,
        }),
      );
      if (!forkReaderOpen) throw new AgentError('dispatch_read_context_closed');
      if (dispatch) {
        if (!dispatch.open) throw new AgentError('dispatch_read_context_closed');
        const prior = dispatch.forks.get(localKey);
        if (prior && canonicalJson(json(prior)) !== canonicalJson(json(result.binding)))
          throw new AgentError('dispatch_read_set_invalid');
        for (const record of result.records) {
          const observed = {
            extensionId: record.extensionId,
            sessionId: record.sessionId,
            key: record.key,
            revision: record.revision,
            originStoreId: record.originStoreId,
            digest: await semanticDigest(json(record)),
          };
          const identity = canonicalJson([record.extensionId, record.sessionId, record.key]);
          const before = dispatch.records.get(identity);
          if (
            (before && canonicalJson(json(before)) !== canonicalJson(json(observed))) ||
            (!before && dispatch.records.size >= 64)
          )
            throw new AgentError('dispatch_read_set_invalid');
          dispatch.records.set(identity, observed);
        }
        dispatch.forks.set(localKey, result.binding);
        if (
          Buffer.byteLength(canonicalJson(json([...dispatch.records.values()]))) +
            Buffer.byteLength(canonicalJson(json([...dispatch.forks.values()]))) >
          32 * 1024
        )
          throw new AgentError('dispatch_read_set_invalid');
      }
      return result;
    },
    getRun: (id) =>
      read(
        async () => {
          const run = await this.options.store.getRun(id);
          if (run && run.sessionId !== sessionId) throw new AgentError('permission_denied');
          return publicRun(run);
        },
        id === continuationRunId
          ? (run) =>
              run && {
                // This exact builtin reads active identity, not Loop/result-wait progress.
                // Core separately rechecks cancellation, work, selection and original Job.
                id: run.id,
                sessionId: run.sessionId,
                originStoreId: run.originStoreId,
                isActive: run.isActive,
              }
          : undefined,
      ),
    getExecution: (id) =>
      read(async () => {
        const execution = await this.options.store.getExecution(id);
        if (execution && execution.sessionId !== sessionId)
          throw new AgentError('permission_denied');
        const owner = execution
          ? await readExecutionToolOwner(this.options.store, execution)
          : undefined;
        const view = await publicExecution(execution, owner);
        if (!execution?.childSessionId || !view) return view;
        const command = await this.options.store.getCommand(execution.originCommandId);
        const request = command?.request;
        if (
          !command ||
          !request ||
          typeof request !== 'object' ||
          Array.isArray(request) ||
          request.kind !== 'operation.agent' ||
          typeof request.extensionId !== 'string' ||
          typeof request.operationKey !== 'string' ||
          request.parentExecutionId !== execution.parentExecutionId ||
          command.sessionId !== execution.sessionId ||
          command.originStoreId !== execution.originStoreId ||
          (subjectId !== undefined && command.subjectId !== subjectId)
        )
          return view;
        const operationRef = await this.options.store.getOperation({
          extensionId: request.extensionId,
          sessionId,
          key: request.operationKey,
          subjectId: command.subjectId,
          originStoreId: execution.originStoreId,
        });
        return operationRef?.executionId === execution.id &&
          operationRef.commandId === command.id &&
          operationRef.childSessionId === execution.childSessionId
          ? { ...view, operationRef }
          : view;
      }),
    getInteraction: (id) =>
      read(async () => {
        const interaction = await this.options.store.getInteraction({
          expectedStoreId: expectedStoreId ?? (await this.options.store.getMetadata()).storeId,
          sessionId,
          interactionId: id,
        });
        if (!interaction) return null;
        if (interaction.sessionId !== sessionId) throw new AgentError('permission_denied');
        return {
          id: interaction.id,
          originStoreId: interaction.originStoreId,
          sessionId: interaction.sessionId,
          runId: interaction.runId,
          executionId: interaction.executionId,
          attempt: interaction.attempt,
          kind: interaction.kind,
          definitionId: interaction.definitionId,
          definitionVersion: interaction.definitionVersion,
          inputDigest: interaction.inputDigest,
          request: structuredClone(interaction.request),
          answer: structuredClone(interaction.answer),
          revision: interaction.revision,
          acceptedDecisionRevision: interaction.acceptedDecisionRevision,
          state: interaction.state,
        };
      }),
    ...(this.options.artifacts && subjectId
      ? {
          artifacts: {
            read: async (ref: ArtifactRef) => {
              if (!ref.scope) throw new AgentError('artifact_scope_required');
              const input = {
                expectedStoreId:
                  expectedStoreId ?? (await this.options.store.getMetadata()).storeId,
                sessionId,
                subjectId,
                refId: ref.id,
                scope: ref.scope,
              };
              const original = await read(() => this.options.store.getArtifactReference(input));
              if (!original || original.mediaType !== ref.mediaType || original.size !== ref.size)
                throw new AgentError('artifact_reference_invalid');
              return this.options.artifacts!.read(input);
            },
          },
        }
      : {}),
    records: {
      get: async (key) => {
        if (dispatch && !dispatch.open) throw new AgentError('dispatch_read_context_closed');
        const record = await read(() =>
          this.options.store.getExtensionRecord({ sessionId, extensionId, key }),
        );
        if (dispatch) {
          if (!dispatch.open) throw new AgentError('dispatch_read_context_closed');
          const observed = {
            extensionId,
            sessionId,
            key,
            revision: record?.revision ?? null,
            originStoreId: record?.originStoreId ?? null,
            digest: await semanticDigest(json(record)),
          };
          const identity = canonicalJson([extensionId, sessionId, key]);
          const prior = dispatch.records.get(identity);
          if (
            (prior &&
              canonicalJson(prior as unknown as Json) !==
                canonicalJson(observed as unknown as Json)) ||
            (!prior && dispatch.records.size >= 64)
          )
            throw new AgentError('dispatch_read_set_invalid');
          dispatch.records.set(identity, observed);
        }
        return record;
      },
      list: async (options) => {
        if (dispatch && !dispatch.open) throw new AgentError('dispatch_read_context_closed');
        const records = await read(() =>
          this.options.store.listExtensionRecords({ sessionId, extensionId, ...options }),
        );
        if (dispatch) {
          if (!dispatch.open) throw new AgentError('dispatch_read_context_closed');
          const query = {
            extensionId,
            sessionId,
            afterKey: options?.afterKey ?? '',
            limit: Math.max(1, Math.min(200, options?.limit ?? 100)),
            contentType: options?.contentType || null,
          };
          const key = canonicalJson(query);
          const observed = { ...query, digest: await semanticDigest(json(records)) };
          const prior = dispatch.lists.get(key);
          if ((prior && prior.digest !== observed.digest) || (!prior && dispatch.lists.size >= 64))
            throw new AgentError('dispatch_read_set_invalid');
          dispatch.lists.set(key, observed);
        }
        return records;
      },
    },
  };
  this.forkViewRefs.set(context, viewRefs);
  this.forkReaderClosers.set(context, () => {
    forkReaderOpen = false;
  });
  return context;
}

export async function conditionContext(
  this: ExtensionHost,
  scope: ToolScope,
  reference: RequirementRef,
  onRecord: (record: Awaited<ReturnType<ReadContext['records']['get']>>, key: string) => void,
  boundaryExecutionId?: string,
): Promise<ConditionReadContext> {
  const command =
    'run' in scope ? await this.options.store.getCommand(scope.run.originCommandId) : scope.command;
  if (!command) throw new AgentError('command_not_found');
  const context = await this.readContext(
    reference.sessionId,
    reference.extensionId,
    undefined,
    command.subjectId,
    command.originStoreId,
  );
  return {
    sessionId: context.sessionId,
    ...(reference.extensionId === 'builtin.planning' && reference.requirementId === 'plan.required'
      ? {
          readCompactedDecisionEvidence: () =>
            this.readCompactedDecisionEvidence(scope, reference, command, boundaryExecutionId),
        }
      : {}),
    readRunExecutionSafety: async (runId) => {
      if (runId !== reference.runId) throw new AgentError('execution_safety_scope_denied');
      const boundary = boundaryExecutionId
        ? await this.options.store.getExecution(boundaryExecutionId)
        : null;
      return this.options.store.readRunExecutionSafety({
        expectedStoreId: command.originStoreId,
        subjectId: command.subjectId,
        sessionId: reference.sessionId,
        runId,
        ...(boundary?.kind === 'tool' && boundary.runId === runId
          ? { excludeExecutionId: boundary.id }
          : {}),
      });
    },
    getRun: context.getRun,
    getExecution: context.getExecution,
    getInteraction: context.getInteraction,
    readMutationFacts: (options) =>
      this.options.store.listMutationFacts({
        expectedStoreId: command.originStoreId,
        requirement: reference,
        ...options,
      }),
    records: {
      get: async (key) => {
        const record = await context.records.get(key);
        onRecord(record, key);
        return record;
      },
    },
  };
}

export async function readCompactedDecisionEvidence(
  this: ExtensionHost,
  scope: ToolScope,
  reference: RequirementRef,
  command: CommandRecord,
  executionId: string | undefined,
): ReturnType<NonNullable<ConditionReadContext['readCompactedDecisionEvidence']>> {
  const { store, forkSourceReaders: readers } = this.options;
  if (!readers || !executionId || !('run' in scope)) return null;
  const { run, signal } = scope;
  if (
    reference.sessionId !== run.sessionId ||
    reference.runId !== run.id ||
    reference.originStoreId !== run.originStoreId ||
    command.originStoreId !== run.originStoreId
  )
    return null;
  const readScope = {
    expectedStoreId: run.originStoreId,
    sessionId: run.sessionId,
    subjectId: command.subjectId,
  };
  const inRun = (execution: ExecutionRecord | null): execution is ExecutionRecord =>
    execution?.runId === run.id &&
    execution.sessionId === run.sessionId &&
    execution.originStoreId === run.originStoreId &&
    execution.rootWorkCommandId === run.rootWorkCommandId &&
    execution.rootWorkSeq === run.rootWorkSeq;
  signal.throwIfAborted();
  const tool = await store.getExecution(executionId);
  if (!inRun(tool) || tool.kind !== 'tool') return null;
  const source = tool.decisionSource;
  if (
    !source ||
    typeof source !== 'object' ||
    Array.isArray(source) ||
    source.kind !== 'model_decision' ||
    typeof source.modelExecutionId !== 'string'
  )
    return null;
  const model = await store.getExecution(source.modelExecutionId);
  if (
    !inRun(model) ||
    model.kind !== 'model' ||
    model.status !== 'succeeded' ||
    model.modelDispatched !== true ||
    tool.stepId !== model.stepId
  )
    return null;
  const modelSource = model.decisionSource;
  if (
    !modelSource ||
    typeof modelSource !== 'object' ||
    Array.isArray(modelSource) ||
    modelSource.kind !== 'model_request' ||
    !Array.isArray(modelSource.sourceIds)
  )
    return null;
  const candidates = new Set(
    modelSource.sourceIds.filter(
      (id): id is string => typeof id === 'string' && id.startsWith('compression-'),
    ),
  );
  if (!candidates.size) return null;
  if (
    isBrowserObservationOrReleaseTool(tool.definitionId, tool.definitionVersion, tool.input) &&
    (await readExecutionToolOwner(store, tool)) === 'builtin.browser'
  )
    return null;
  const snapshot = await readers.readModelInput({ ...readScope, executionId: model.id });
  if (
    snapshot.storeId !== run.originStoreId ||
    snapshot.sessionId !== run.sessionId ||
    snapshot.runId !== run.id ||
    snapshot.executionId !== model.id ||
    snapshot.attempt !== model.attempt ||
    snapshot.confirmation !== 'succeeded'
  )
    return null;
  const summaries = snapshot.request.messages.filter(
    (message) =>
      message.role === 'user' &&
      message.sourceIds?.length === 1 &&
      candidates.has(message.sourceIds[0]!),
  );
  let compacted = false;
  for (const compressionId of new Set(summaries.map((message) => message.sourceIds![0]!))) {
    signal.throwIfAborted();
    const checkpoint = await store
      .getCompressionOrigin({ ...readScope, compressionId })
      .catch((error: unknown) => {
        // Ordinary user input can have a colliding source ID without selecting a checkpoint.
        if (error instanceof AgentError && error.code === 'compression_scope_denied') return null;
        throw error;
      });
    if (
      !checkpoint ||
      checkpoint.id !== compressionId ||
      checkpoint.originSessionId !== run.sessionId ||
      checkpoint.originStoreId !== run.originStoreId ||
      checkpoint.runId !== run.id ||
      checkpoint.contextSelectionId !== run.contextSelectionId ||
      checkpoint.compression?.adopted !== true
    )
      continue;
    const summary = await store.getExecution(checkpoint.modelExecutionId);
    if (!inRun(summary) || summary.kind !== 'model' || summary.modelDispatched !== true) continue;
    const output = await readers.readModelOutput({ ...readScope, executionId: summary.id });
    if (!output.output.complete || output.output.toolCalls.length) continue;
    const archiveDirectory =
      (summary.decisionSource as Record<string, Json> | null)?.imageArchiveDirectory === true;
    // Read old sealed requests without changing their exact source text.
    const rendered =
      output.output.content +
      (await renderedToolProgress(checkpoint, summary, output.output.content, (id) =>
        store.getExecution(id),
      ));
    const expected = new Set([
      imageArchiveSummaryText(rendered, archiveDirectory),
      imageArchiveSummaryText(rendered, archiveDirectory, false),
    ]);
    if (
      summaries.some(
        (message) => message.sourceIds![0] === compressionId && expected.has(message.content),
      )
    ) {
      compacted = true;
      break;
    }
  }
  if (!compacted) return null;
  const progressId = `builtin.planning:restored_progress:${run.id}`;
  const progress = (Array.isArray(modelSource.sources) ? modelSource.sources : []).find(
    (source): source is Record<string, Json> =>
      !!source && typeof source === 'object' && !Array.isArray(source) && source.id === progressId,
  );
  const restoredProgress =
    progress?.kind === 'planning_progress' &&
    progress.scope === run.sessionId &&
    progress.role === 'user' &&
    typeof progress.digest === 'string' &&
    snapshot.request.messages.some(
      (message) =>
        message.role === 'user' &&
        message.sourceIds?.length === 1 &&
        message.sourceIds[0] === progressId &&
        message.content === progress.content,
    )
      ? { id: progressId, digest: progress.digest }
      : undefined;
  const receipts = new Map<string, PublicExecution>();
  for (const message of snapshot.request.messages) {
    signal.throwIfAborted();
    if (message.role !== 'tool' || message.sourceIds?.length !== 1 || !message.toolCallId) continue;
    const id = message.sourceIds[0]!;
    if (receipts.has(id)) continue;
    const receipt = await store.getExecution(id);
    if (
      !inRun(receipt) ||
      receipt.kind !== 'tool' ||
      receipt.status !== 'succeeded' ||
      receipt.authorization?.dispatched !== true ||
      receipt.callId !== message.toolCallId
    )
      continue;
    const owner = await readExecutionToolOwner(store, receipt);
    if (
      owner === 'builtin.planning' &&
      ['planning.read', 'planning.update'].includes(receipt.definitionId) &&
      (receipt.result as Record<string, Json> | null)?.content !== message.content
    )
      continue;
    const view = await publicExecution(receipt, owner);
    if (view) receipts.set(receipt.id, view);
  }
  return { toolResults: [...receipts.values()], restoredProgress };
}

export async function contextSources(
  this: ExtensionHost,
  input: {
    command: CommandRecord;
    extensions: readonly Extension[];
    request: SourceRequest;
  },
): Promise<ContextSource[]> {
  if (input.request.sessionId !== input.command.sessionId)
    throw new AgentError('invalid_extension_scope');
  const result: ContextSource[] = [];
  for (const extension of input.extensions) {
    if (!extension.context) continue;
    const context = await this.readContext(
      input.command.sessionId,
      extension.id,
      undefined,
      input.command.subjectId,
      input.command.originStoreId,
    );
    let sources: ContextSource[];
    try {
      sources = await extension.context.capture(structuredClone(input.request), context);
    } finally {
      this.forkReaderClosers.get(context)?.();
    }
    if (!Array.isArray(sources)) throw new AgentError('context_source_invalid');
    for (const source of sources) {
      assertContextSource(source);
      if (!source.id.startsWith(`${extension.id}:`))
        throw new AgentError('extension_source_namespace_mismatch');
      result.push({ ...structuredClone(source), role: 'user' });
    }
  }
  return result;
}

export async function contextSourcesBatch(
  this: ExtensionHost,
  input: {
    command: CommandRecord;
    extensions: readonly Extension[];
    requests: readonly SourceRequest[];
  },
): Promise<ContextSource[]> {
  for (const request of input.requests)
    if (request.sessionId !== input.command.sessionId)
      throw new AgentError('invalid_extension_scope');
  if (!input.requests.length) return [];
  const result: ContextSource[] = [];
  for (const extension of input.extensions) {
    if (!extension.context) continue;
    if (!extension.context.captureBatch) {
      for (const request of input.requests)
        result.push(
          ...(await this.contextSources({
            command: input.command,
            extensions: [extension],
            request,
          })),
        );
      continue;
    }
    const context = await this.readContext(
      input.command.sessionId,
      extension.id,
      undefined,
      input.command.subjectId,
      input.command.originStoreId,
    );
    let sources: ContextSource[];
    try {
      sources = await extension.context.captureBatch(structuredClone(input.requests), context);
    } finally {
      this.forkReaderClosers.get(context)?.();
    }
    if (!Array.isArray(sources)) throw new AgentError('context_source_invalid');
    for (const source of sources) {
      assertContextSource(source);
      if (!source.id.startsWith(`${extension.id}:`))
        throw new AgentError('extension_source_namespace_mismatch');
      result.push({ ...structuredClone(source), role: 'user' });
    }
  }
  return result;
}

export async function initializationContext(
  this: ExtensionHost,
  input: {
    command: CommandRecord;
    runId: string;
    owner: OwnerRef;
    extension: Extension;
    signal: AbortSignal;
  },
): Promise<RunInitializationContext> {
  const read = await this.readContext(
    input.command.sessionId,
    input.extension.id,
    undefined,
    input.command.subjectId,
    input.command.originStoreId,
  );
  return {
    sessionId: read.sessionId,
    getRun: read.getRun,
    getExecution: read.getExecution,
    getInteraction: read.getInteraction,
    records: {
      get: read.records.get,
      create: async (value) => {
        input.signal.throwIfAborted();
        const schema = input.extension.records?.find(
          (record) =>
            record.contentType === value.contentType &&
            record.contentVersion === value.contentVersion,
        );
        if (!schema || !this.validator.compile(schema.schema)(value.value))
          throw new AgentError('extension_record_format_unavailable');
        return this.options.store.initializeRunRecord({
          expectedStoreId: input.command.originStoreId,
          owner: input.owner,
          runId: input.runId,
          extensionId: input.extension.id,
          write: value,
        });
      },
    },
  };
}

export async function query(
  this: ExtensionHost,
  input: {
    sessionId: string;
    extensionId: string;
    queryId: string;
    input: Json;
    subjectId?: string;
    expectedStoreId?: string;
  },
): Promise<PublicView[]> {
  const extension = this.extensions.get(input.extensionId);
  const definition = extension?.queries?.find((query) => query.id === input.queryId);
  if (!definition) throw new AgentError('query_not_found');
  if (!this.validator.compile(definition.inputSchema)(input.input))
    throw new AgentError('invalid_query_arguments');
  const expectedStoreId = input.expectedStoreId ?? (await this.options.store.getMetadata()).storeId;
  const context = await this.readContext(
    input.sessionId,
    input.extensionId,
    undefined,
    input.subjectId,
    expectedStoreId,
  );
  let views: PublicView[];
  try {
    views = await definition.execute(input.input, context);
  } finally {
    this.forkReaderClosers.get(context)?.();
  }
  if (
    !this.validator.compile(definition.outputSchema)(views) ||
    views.length > 200 ||
    JSON.stringify(views).length > 1024 * 1024 ||
    views.some((view) => view.extensionId !== input.extensionId)
  )
    throw new AgentError('invalid_public_view');
  for (const view of views)
    for (const ref of view.artifactRefs) {
      if (!input.subjectId || !ref.scope) throw new AgentError('artifact_scope_required');
      const delegated = this.forkViewRefs.get(context)?.get(canonicalJson(json(ref)));
      if (delegated) {
        await delegated();
        continue;
      }
      const original = await this.options.store.getArtifactReference({
        expectedStoreId,
        sessionId: input.sessionId,
        subjectId: input.subjectId,
        refId: ref.id,
        scope: ref.scope,
      });
      if (!original || original.mediaType !== ref.mediaType || original.size !== ref.size)
        throw new AgentError('artifact_reference_invalid');
    }
  return views;
}

export async function checkFreshness(
  this: ExtensionHost,
  stamps: ReadStamp[],
  sourceRequest: SourceRequest,
  captured: ContextSource[],
) {
  for (const stamp of stamps)
    if ((await semanticDigest(json(await stamp.read()))) !== stamp.digest)
      throw new AgentError('context_refresh_required');
  const current = (await this.options.sources?.capture(sourceRequest)) ?? [];
  if ((await semanticDigest(json(current))) !== (await semanticDigest(json(captured))))
    throw new AgentError('context_refresh_required');
}
