import { createHash } from 'node:crypto';

import type { ArtifactContentStore } from '../artifact-port';
import { isBrowserObservationOrReleaseTool } from '../browser-tool-identity';
import {
  assertContextSource,
  type ContextSource,
  type ContextSources,
  type SourceRequest,
  skillKnowledgeModelContent,
} from '../context';
import {
  PendingUserCancellation,
  type StandaloneScope,
  type ToolScope,
  type UnifiedExecution,
} from '../execution';
import { readExecutionToolOwner } from '../execution/definition-owner';
import { browserContinuationSource } from '../execution/host-control';
import { canonicalJson, semanticDigest } from '../json';
import { imageArchiveSummaryText } from '../model-body/image-delivery';
import { InputSchemaCompiler } from '../schema-cache';
import {
  type AgentCommandReceipt,
  type AgentMailboxEvent,
  agentControlCommandId,
} from '../storage/agent-collaboration';
import type { Store } from '../storage/port';
import {
  AgentError,
  type ChildConfiguration,
  type CommandRecord,
  type DispatchRecordListRead,
  type DispatchRecordRead,
  type ExecutionGroupGuard,
  type ExecutionRecord,
  type ExtensionRecordWrite,
  type ForkRecordSourceBinding,
  type Json,
  type OperationRef,
  type OwnerRef,
  type RequirementRef,
} from '../storage/types';
import type { TrustedForkSourceReaders } from './fork-source-readers';
import type {
  ActionContext,
  ActionDefinition,
  ArtifactRef,
  ConditionReadContext,
  Extension,
  JobDefinition,
  PublicExecution,
  PublicRun,
  PublicView,
  ReadContext,
  RunInitializationContext,
  ToolDefinition,
} from './index';
import type { OperationOutputOptions, OutputOperations } from './output';
import { childPreparationFailure } from './task/preparation-failure';
import {
  isAgentCreationTaskTool,
  isAgentFollowUpTaskTool,
  isRootAgentObservationTaskTool,
} from './task/roles';
import { AgentStartCancelledAfterAdmission } from './task/start-cancellation';

const semanticDigestBytes = async (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

type ReadStamp = { read: () => Promise<unknown>; digest: string };
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'outcome_unknown']);
function publicRun(run: Awaited<ReturnType<Store['getRun']>>): PublicRun | null {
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
async function publicExecution(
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
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Json;
interface DispatchCapture {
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
  ): Promise<import('../storage/types').AfterTurnAuthorization>;
  onJobSettled?(scope: StandaloneScope, executionId: string): Promise<void>;
  requirementRun?(
    execution: import('../storage/types').ExecutionRecord,
  ): Promise<import('../storage/types').RunRecord | null>;
  waitForChange?(
    cursor: string,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<import('../storage/types').ChangeEvent[]>;
  live(command: CommandRecord, owner: OwnerRef, controller: AbortController): () => void;
  onActivity?(sessionId: string): void;
  assertAcceptingWork?(): void;
}
/** Trusted host facade: extension handlers receive only scoped data and finite operations. */
export class ExtensionHost {
  private readonly validator = new InputSchemaCompiler();
  private readonly extensions = new Map<string, Extension>();
  private readonly operations = new Map<string, Promise<void>>();
  private readonly operationSessions = new Map<string, string>();
  private cleanupFailed = false;
  private readonly forkReaderClosers = new WeakMap<ReadContext, () => void>();
  private readonly forkViewRefs = new WeakMap<ReadContext, Map<string, () => Promise<void>>>();
  private readonly jobs = new Map<string, JobDefinition>();
  private readonly options: ExtensionHostOptions;
  constructor(options: ExtensionHostOptions) {
    this.options = options;
    for (const extension of options.extensions) {
      for (const job of extension.jobs ?? []) {
        if (this.jobs.has(job.id)) throw new AgentError('job_definition_conflict');
        this.validator.compile(job.inputSchema);
        this.jobs.set(job.id, Object.freeze({ ...job }));
      }
      for (const definitions of [extension.actions ?? [], extension.queries ?? []]) {
        const names = new Set<string>();
        for (const definition of definitions) {
          if (!/^[A-Za-z0-9_.-]{1,128}$/.test(definition.id) || names.has(definition.id))
            throw new AgentError('extension_definition_conflict');
          names.add(definition.id);
          this.validator.compile(definition.inputSchema);
        }
      }
      for (const query of extension.queries ?? []) this.validator.compile(query.outputSchema);
      for (const definition of extension.records ?? []) this.validator.compile(definition.schema);
      this.extensions.set(extension.id, extension);
    }
  }
  catalogue() {
    return [...this.extensions.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((extension) => ({
        extensionId: extension.id,
        version: extension.version,
        actions: (extension.actions ?? []).map(({ id, version, description, inputSchema }) => ({
          id,
          version,
          description,
          inputSchema,
        })),
        queries: (extension.queries ?? []).map(({ id, version, description, inputSchema }) => ({
          id,
          version,
          description,
          inputSchema,
        })),
      }));
  }
  validateAction(request: {
    extensionId: string;
    actionId: string;
    definitionVersion: string;
    input: Json;
  }) {
    const definition = this.extensions
      .get(request.extensionId)
      ?.actions?.find(
        (action) => action.id === request.actionId && action.version === request.definitionVersion,
      );
    if (!definition) throw new AgentError('action_not_found');
    if (!this.validator.compile(definition.inputSchema)(request.input))
      throw new AgentError('invalid_action_arguments');
  }
  private async readContext(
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
            if (
              value.bodyHash !== observed.proof.models.find((m) => m.executionId === id)?.inputHash
            )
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
            if (
              (prior && prior.digest !== observed.digest) ||
              (!prior && dispatch.lists.size >= 64)
            )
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
  async conditionContext(
    scope: ToolScope,
    reference: RequirementRef,
    onRecord: (record: Awaited<ReturnType<ReadContext['records']['get']>>, key: string) => void,
    boundaryExecutionId?: string,
  ): Promise<ConditionReadContext> {
    const command =
      'run' in scope
        ? await this.options.store.getCommand(scope.run.originCommandId)
        : scope.command;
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
      ...(reference.extensionId === 'builtin.planning' &&
      reference.requirementId === 'plan.required'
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
  private async readCompactedDecisionEvidence(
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
      const expected = imageArchiveSummaryText(
        output.output.content,
        (summary.decisionSource as Record<string, Json> | null)?.imageArchiveDirectory === true,
      );
      if (
        summaries.some(
          (message) => message.sourceIds![0] === compressionId && message.content === expected,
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
        !!source &&
        typeof source === 'object' &&
        !Array.isArray(source) &&
        source.id === progressId,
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
      if (message.role !== 'tool' || message.sourceIds?.length !== 1 || !message.toolCallId)
        continue;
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
  async contextSources(input: {
    command: CommandRecord;
    extensions: readonly Extension[];
    request: SourceRequest;
  }): Promise<ContextSource[]> {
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
  async contextSourcesBatch(input: {
    command: CommandRecord;
    extensions: readonly Extension[];
    requests: readonly SourceRequest[];
  }): Promise<ContextSource[]> {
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
  async initializationContext(input: {
    command: CommandRecord;
    runId: string;
    owner: OwnerRef;
    extension: Extension;
    signal: AbortSignal;
  }): Promise<RunInitializationContext> {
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
  async query(input: {
    sessionId: string;
    extensionId: string;
    queryId: string;
    input: Json;
    subjectId?: string;
    expectedStoreId?: string;
  }): Promise<PublicView[]> {
    const extension = this.extensions.get(input.extensionId);
    const definition = extension?.queries?.find((query) => query.id === input.queryId);
    if (!definition) throw new AgentError('query_not_found');
    if (!this.validator.compile(definition.inputSchema)(input.input))
      throw new AgentError('invalid_query_arguments');
    const expectedStoreId =
      input.expectedStoreId ?? (await this.options.store.getMetadata()).storeId;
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
  private async checkFreshness(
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
  async run(
    command: CommandRecord,
    owner: OwnerRef,
    controller: AbortController,
    parent?: {
      executionId: string;
      resourcesHeld: boolean;
      bindings: NonNullable<StandaloneScope['bindings']>;
      assertFresh(): Promise<void>;
    },
    mode?: 'live-control',
    reviewer?: {
      readonly runId: string;
      readonly context: Json;
      readonly authorizationCheck: NonNullable<StandaloneScope['bindings']>['authorizationCheck'];
      retain(): () => Promise<void>;
      assertFresh(): Promise<void>;
      dispatched(): void;
    },
  ): Promise<void> {
    const request = command.request as {
      extensionId: string;
      actionId: string;
      definitionVersion: string;
      input: Json;
    };
    const extension = this.extensions.get(request.extensionId);
    const definition = extension?.actions?.find(
      (action) => action.id === request.actionId && action.version === request.definitionVersion,
    );
    if (!extension || !definition) throw new AgentError('action_not_found');
    if (
      (reviewer && mode !== 'live-control') ||
      (mode === 'live-control' && definition.runControl !== true) ||
      (definition.runControl === true &&
        (definition.resources?.slot || definition.resources?.serial))
    )
      throw new AgentError('control_action_invalid');
    if (!this.validator.compile(definition.inputSchema)(request.input))
      throw new AgentError('invalid_action_arguments');
    if (!reviewer && !parent && (await browserContinuationSource(definition, command)))
      throw new AgentError('browser_continuation_run_unavailable');
    const session = await this.options.store.getSession(command.sessionId);
    if (!session) throw new AgentError('session_not_found');
    const sourceRequest: SourceRequest = {
      sessionId: command.sessionId,
      workspaceId: session.workspaceId,
      definitionId: `${extension.id}/${definition.id}`,
      input: request.input,
    };
    let predecessorExecutionId: string | undefined;
    let attempt = 1;
    try {
      for (let preparation = 0; preparation < 2; preparation++) {
        controller.signal.throwIfAborted();
        const stamps: ReadStamp[] = [];
        const dispatch: DispatchCapture = {
          open: true,
          commandId: command.id,
          records: new Map(),
          lists: new Map(),
          forks: new Map(),
          sourceForks: new Map(),
        };
        const context = await this.readContext(
          command.sessionId,
          request.extensionId,
          stamps,
          command.subjectId,
          command.originStoreId,
          dispatch,
          reviewer?.runId,
        );
        const captured = (await this.options.sources?.capture(sourceRequest)) ?? [];
        let prepared: Json;
        try {
          prepared = await definition.prepare(request.input, context);
        } finally {
          dispatch.open = false;
          this.forkReaderClosers.get(context)?.();
        }
        try {
          await this.checkFreshness(stamps, sourceRequest, captured);
        } catch (error) {
          if (
            error instanceof AgentError &&
            error.code === 'context_refresh_required' &&
            preparation === 0
          )
            continue;
          throw error;
        }
        const executionId = crypto.randomUUID();
        const recordReads = structuredClone([...dispatch.records.values()]);
        const recordListReads = structuredClone([...dispatch.lists.values()]);
        const forkSourceBindings = structuredClone([...dispatch.sourceForks.values()]);
        const forkBindings = structuredClone([...dispatch.forks.values()]);
        const guard = dispatch.guard === undefined ? undefined : structuredClone(dispatch.guard);
        const contextRevision = dispatch.contextRevision;
        const confirmationOwner = (
          parent?.bindings?.toolBehaviors ??
          this.options.actionBindings?.toolBehaviors ??
          []
        ).find(
          (behavior) =>
            behavior.executionConfirmation &&
            behavior.capability.kind === 'job' &&
            behavior.capability.definitionId === `${extension.id}/${definition.id}` &&
            behavior.capability.definitionVersion === definition.version,
        );
        const source: Json = {
          ...(confirmationOwner
            ? {
                executionConfirmationOwner: {
                  capability: confirmationOwner.capability as unknown as Json,
                  contractRef: confirmationOwner.contractRef,
                  configurationDigest: confirmationOwner.configurationDigest,
                },
              }
            : {}),
          kind: 'action_decision',
          commandId: command.id,
          extensionId: extension.id,
          actionId: definition.id,
          definitionVersion: definition.version,
          preparedDigest: await semanticDigest(prepared),
          ...(parent
            ? {
                nestedAction: {
                  parentExecutionId: parent.executionId,
                  requestDigest: await semanticDigest(command.request),
                },
              }
            : {}),
          sources: json(captured),
          reads: stamps.map((stamp) => stamp.digest),
          ...(reviewer ? { continuation: structuredClone(reviewer.context) } : {}),
          recordReads: recordReads as unknown as Json,
          recordListReads: recordListReads as unknown as Json,
          ...(forkSourceBindings.length
            ? { forkSourceBindings: forkSourceBindings as unknown as Json }
            : {}),
          ...(forkBindings.length ? { forkBindings: forkBindings as unknown as Json } : {}),
          ...(guard === undefined ? {} : { guard: guard as unknown as Json }),
          ...(contextRevision === undefined ? {} : { contextRevision }),
        };
        const scope: StandaloneScope = {
          ...(parent?.resourcesHeld ? { resourcesHeldByAncestor: true } : {}),
          ...(definition.runControl === true ? { controlOnly: true as const } : {}),
          command,
          owner,
          workspaceId: session.workspaceId,
          signal: controller.signal,
          checkFreshness: async () => {
            await parent?.assertFresh();
            await reviewer?.assertFresh();
            await this.checkFreshness(stamps, sourceRequest, captured);
          },
          bindings:
            parent?.bindings ??
            (reviewer
              ? {
                  ...this.options.actionBindings!,
                  authorizationCheck: reviewer.authorizationCheck,
                  retain: reviewer.retain,
                }
              : this.options.actionBindings),
          ...(parent ? { parentExecutionId: parent.executionId, cancelWithParent: true } : {}),
          captureDispatchReadSet: async (actualExecutionId) => {
            if (actualExecutionId !== executionId)
              throw new AgentError('dispatch_read_set_invalid');
            const records = structuredClone(recordReads);
            const recordLists = structuredClone(recordListReads);
            if (!guard)
              return {
                records,
                recordLists,
                ...(forkBindings.length ? { forkBindings } : {}),
                ...(forkSourceBindings.length ? { forkSourceBindings } : {}),
              };
            const actual = await this.options.store.readExecutionGroupSafety({
              expectedStoreId: command.originStoreId,
              sessionId: command.sessionId,
              subjectId: command.subjectId,
              boundaryCommandId: command.id,
              excludeExecutionId: actualExecutionId,
            });
            if (actual.rootSessionId !== guard.rootSessionId || !actual.quiescent)
              throw new AgentError('execution_group_not_quiescent');
            return {
              records,
              recordLists,
              ...(forkBindings.length ? { forkBindings } : {}),
              ...(forkSourceBindings.length ? { forkSourceBindings } : {}),
              executionGroup: {
                rootSessionId: actual.rootSessionId,
                executionId: actualExecutionId,
                revision: actual.revision,
                ...(contextRevision === undefined ? {} : { contextRevision }),
                quiescent: true,
              },
            };
          },
        };
        const result = await this.options.execution.action(scope, {
          executionId,
          extensionId: extension.id,
          definition,
          prepared,
          decisionSource: source,
          reprepareOnFreshness: preparation === 0,
          ...(predecessorExecutionId ? { predecessorExecutionId, attempt } : {}),
          execute: async (signal) => {
            // The admitted Action now owns its original finite transition and
            // compensation; a receipt's own settlement must not cancel that cleanup.
            reviewer?.dispatched();
            const read = await this.readContext(
              command.sessionId,
              request.extensionId,
              undefined,
              command.subjectId,
              command.originStoreId,
            );
            try {
              const action = this.actionContext(
                read,
                {
                  ...scope,
                  signal,
                  // Dispatch consumed preparation record preconditions; child effects still authorize independently.
                  checkFreshness: async () => {
                    await parent?.assertFresh();
                    await reviewer?.assertFresh();
                    await this.checkFreshness([], sourceRequest, captured);
                  },
                },
                extension,
                definition,
                executionId,
                source,
              );
              if (scope.controlOnly) {
                const blocked = async () => {
                  throw new AgentError('control_action_new_work_denied');
                };
                const reads = new Set(['get', 'readOutput', 'wait', 'waitAny']);
                return await definition.execute(prepared, {
                  ...action,
                  operations: Object.freeze(
                    Object.fromEntries(
                      Object.entries(action.operations).map(([id, value]) => [
                        id,
                        reads.has(id) ? value : blocked,
                      ]),
                    ),
                  ) as unknown as ActionContext['operations'],
                  requestInput: blocked,
                  requestInteraction: blocked,
                  requestInteractionWithReceipt: blocked,
                });
              }
              return await definition.execute(prepared, action);
            } finally {
              this.forkReaderClosers.get(read)?.();
            }
          },
        });
        const details = result.details;
        if (
          preparation === 0 &&
          details &&
          typeof details === 'object' &&
          !Array.isArray(details) &&
          details.code === 'context_refresh_required' &&
          details.adapterAttempted === false
        ) {
          predecessorExecutionId = executionId;
          attempt++;
          continue;
        }
        return;
      }
    } catch (error) {
      if (predecessorExecutionId) {
        const current = await this.options.store.getCommand(command.id);
        const receipt = current?.receipt as {
          executionId?: string;
          preparingNextAttempt?: boolean;
        } | null;
        if (receipt?.executionId === predecessorExecutionId && receipt.preparingNextAttempt)
          await this.options.store.stopActionPreparation({
            expectedStoreId: command.originStoreId,
            owner,
            commandId: command.id,
            predecessorExecutionId,
            reason: error instanceof AgentError ? error.code : 'action_preparation_failed',
            cancelled: controller.signal.aborted,
          });
      }
      throw error;
    }
  }
  async toolContext(
    scope: ToolScope,
    definition: ToolDefinition,
    executionId: string,
    source: Json,
  ): Promise<ActionContext> {
    const extension = [...(scope.bindings?.extensions ?? this.extensions.values())].find(
      (candidate) =>
        candidate.tools?.some(
          (tool) => tool.id === definition.id && tool.version === definition.version,
        ),
    );
    if (!extension) throw new AgentError('tool_not_available');
    const command =
      'run' in scope
        ? await this.options.store.getCommand(scope.run.originCommandId)
        : scope.command;
    if (!command) throw new AgentError('command_not_found');
    const standalone: StandaloneScope = {
      ...('resourcesHeldByAncestor' in scope && scope.resourcesHeldByAncestor
        ? { resourcesHeldByAncestor: true }
        : {}),
      command,
      owner: scope.owner,
      workspaceId: scope.workspaceId,
      signal: scope.signal,
      checkFreshness: scope.checkFreshness,
      checkAcceptedChildFreshness: scope.checkAcceptedChildFreshness,
      onRequirementsRegistered: scope.onRequirementsRegistered,
      checkpoint: scope.checkpoint,
      requirements: 'run' in scope ? scope.run.requirements : scope.requirements,
      bindings: scope.bindings,
    };
    const read = await this.readContext(
      command.sessionId,
      extension.id,
      undefined,
      command.subjectId,
      command.originStoreId,
    );
    const context = this.actionContext(
      read,
      standalone,
      extension,
      definition,
      executionId,
      source,
    );
    if (
      !['builtin.files', 'builtin.skills', 'builtin.shell', 'builtin.planning'].includes(
        extension.id,
      ) ||
      !('run' in scope) ||
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      source.kind !== 'model_decision' ||
      typeof source.modelExecutionId !== 'string' ||
      !this.options.forkSourceReaders
    )
      return context;
    const modelExecutionId = source.modelExecutionId;
    const readers = this.options.forkSourceReaders;
    let decision: ReturnType<typeof readers.readModelInput> | undefined;
    const decisionInput = () =>
      (decision ??= (async () => {
        scope.signal.throwIfAborted();
        const snapshot = await readers.readModelInput({
          expectedStoreId: command.originStoreId,
          sessionId: command.sessionId,
          subjectId: command.subjectId,
          executionId: modelExecutionId,
        });
        if (snapshot.runId !== scope.run.id || snapshot.confirmation !== 'succeeded')
          throw new AgentError('model_input_scope_denied');
        return snapshot;
      })());
    let skillDispatch: Promise<boolean> | undefined;
    const verifiedSkillDispatch = () =>
      (skillDispatch ??= (async () => {
        const [model, tool] = await Promise.all([
          this.options.store.getExecution(modelExecutionId),
          this.options.store.getExecution(executionId),
        ]);
        return (
          model?.kind === 'model' &&
          model.status === 'succeeded' &&
          model.modelDispatched === true &&
          model.runId === scope.run.id &&
          model.sessionId === command.sessionId &&
          model.originStoreId === command.originStoreId &&
          tool?.kind === 'tool' &&
          tool.runId === model.runId &&
          tool.sessionId === model.sessionId &&
          tool.stepId === model.stepId &&
          tool.originStoreId === model.originStoreId &&
          (tool.decisionSource as Record<string, Json> | null)?.modelExecutionId === model.id
        );
      })());
    let visible: ReturnType<NonNullable<ActionContext['readDecisionToolResults']>> | undefined;
    const readVisible: NonNullable<ActionContext['readDecisionToolResults']> = async (
      stopAfter,
    ) => {
      if (extension.id === 'builtin.skills' && !(await verifiedSkillDispatch())) return [];
      const { request } = await decisionInput();
      const seen = new Set<string>();
      const results: Awaited<
        ReturnType<NonNullable<ActionContext['readDecisionToolResults']>>
      >[number][] = [];
      for (let index = request.messages.length - 1; index >= 0; index--) {
        scope.signal.throwIfAborted();
        const message = request.messages[index]!;
        if (message.role !== 'tool' || message.sourceIds?.length !== 1) continue;
        const id = message.sourceIds[0]!;
        if (seen.has(id)) continue;
        seen.add(id);
        const execution = await read.getExecution(id);
        if (
          execution?.kind !== 'tool' ||
          execution.extensionId !== extension.id ||
          execution.sessionId !== command.sessionId ||
          execution.originStoreId !== command.originStoreId ||
          execution.authorization?.dispatched !== true
        )
          continue;
        if (extension.id === 'builtin.skills') {
          if (execution.status !== 'succeeded') continue;
          const original = await this.options.store.getExecution(id);
          if (
            !original ||
            original.callId !== message.toolCallId ||
            canonicalJson(
              (original.decisionSource as Record<string, Json> | null)?.executionRoot ?? null,
            ) !== canonicalJson(source.executionRoot ?? null)
          )
            continue;
        }
        results.push({ execution, content: message.content });
        if (stopAfter?.(execution)) break;
      }
      return results;
    };
    return {
      ...context,
      ...(extension.id === 'builtin.skills'
        ? {
            async hasDecisionSkillSource(sourceId: string, content: string) {
              if (!(await verifiedSkillDispatch())) return false;
              const { request, metadata } = await decisionInput();
              const projected = skillKnowledgeModelContent(sourceId, content);
              const captured = metadata.context?.sources.some(
                (source) =>
                  source.id === sourceId &&
                  source.digest === createHash('sha256').update(content).digest('hex'),
              );
              return request.messages.some(
                (message) =>
                  captured &&
                  (message.role === 'system' || message.role === 'user') &&
                  message.sourceIds?.length === 1 &&
                  message.sourceIds[0] === sourceId &&
                  (message.content === projected ||
                    message.content === content ||
                    (captured &&
                      message.role === 'system' &&
                      message.content.endsWith(`\n${content}`))),
              );
            },
          }
        : {}),
      readDecisionToolResults(stopAfter) {
        if (stopAfter) return readVisible(stopAfter);
        visible ??= readVisible();
        return visible;
      },
    };
  }
  hasActiveOperations(sessionId: string): boolean {
    return [...this.operationSessions.values()].includes(sessionId);
  }
  private actionContext(
    read: ReadContext,
    scope: StandaloneScope,
    extension: Extension,
    definition: ActionDefinition | ToolDefinition,
    executionId: string,
    source: Json,
  ): ActionContext {
    const { artifacts: artifactReader, ...projection } = read;
    const binding = { extensionId: extension.id, id: definition.id, version: definition.version };
    // Tool callback lifetimes are owned by UnifiedExecution; this observer is only exposed
    // through Host-owned prepare/execute/query callbacks with an explicit close boundary.
    if (!('prepare' in definition)) {
      delete projection.readForkRecordSources;
      delete projection.openForkSourceProjection;
    }
    projection.readExecutionGroupSafety = () =>
      this.options.store.readExecutionGroupSafety({
        expectedStoreId: scope.command.originStoreId,
        subjectId: scope.command.subjectId,
        sessionId: scope.command.sessionId,
        boundaryCommandId: scope.command.id,
        ...((source as { guard?: Json }).guard ? { excludeExecutionId: executionId } : {}),
      });
    projection.requireExecutionGroupQuiescent = async () => {
      if (!(source as { guard?: Json }).guard)
        throw new AgentError('execution_group_guard_boundary_invalid');
      const fact = await projection.readExecutionGroupSafety!();
      if (!fact.quiescent) throw new AgentError('execution_group_not_quiescent');
      return fact;
    };
    projection.readRunExecutionSafety = (runId) =>
      this.options.store.readRunExecutionSafety({
        expectedStoreId: scope.command.originStoreId,
        subjectId: scope.command.subjectId,
        sessionId: scope.command.sessionId,
        runId,
        excludeExecutionId: executionId,
      });
    const write = async (value: ExtensionRecordWrite) => {
      scope.signal.throwIfAborted();
      const schema = extension.records?.find(
        (record) =>
          record.contentType === value.contentType &&
          record.contentVersion === value.contentVersion,
      );
      if (!schema || !this.validator.compile(schema.schema)(value.value))
        throw new AgentError('extension_record_format_unavailable');
      const prior = await read.records.get(value.key);
      if (
        prior &&
        (prior.contentType !== value.contentType || prior.contentVersion !== value.contentVersion)
      )
        throw new AgentError('extension_record_format_unavailable');
      return this.options.store.writeExtensionRecord({
        expectedStoreId: scope.command.originStoreId,
        owner: scope.owner,
        extensionId: extension.id,
        sessionId: scope.command.sessionId,
        originCommandId: scope.command.id,
        originExecutionId: executionId,
        write: value,
      });
    };
    const get = async (ref: OperationRef) => {
      if (ref.extensionId !== extension.id || ref.sessionId !== scope.command.sessionId)
        throw new AgentError('permission_denied');
      const original = await this.options.store.getOperation({
        extensionId: extension.id,
        sessionId: scope.command.sessionId,
        key: ref.key,
        originStoreId: ref.originStoreId,
        subjectId: scope.command.subjectId,
      });
      if (!original || original.commandId !== ref.commandId)
        throw new AgentError('operation_not_found');
      return original.executionId
        ? publicExecution(await this.options.store.getExecution(original.executionId))
        : null;
    };
    const readOutput = async (ref: OperationRef, options: OperationOutputOptions) => {
      if (
        ref.originStoreId !== scope.command.originStoreId ||
        (await this.options.store.getMetadata()).storeId !== scope.command.originStoreId
      )
        throw new AgentError('store_identity_mismatch');
      const execution = await get(ref);
      if (
        !execution ||
        execution.id !== ref.executionId ||
        execution.sessionId !== scope.command.sessionId
      )
        throw new AgentError('operation_not_found');
      if (
        Object.keys(options).some((key) => !['afterSeq', 'upperSeq', 'limit'].includes(key)) ||
        (options.limit !== undefined &&
          (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 200))
      )
        throw new AgentError('invalid_output_page');
      // Read state before the page so a terminal observation includes its persisted tail.
      const page = await this.options.store.listExecutionOutput({
        executionId: execution.id,
        ...options,
      });
      return { execution, page };
    };

    const readAgent = async (ref: OperationRef) => {
      if (
        ref.originStoreId !== scope.command.originStoreId ||
        (await this.options.store.getMetadata()).storeId !== scope.command.originStoreId
      )
        throw new AgentError('store_identity_mismatch');
      const projection = await get(ref);
      if (!projection || projection.id !== ref.executionId)
        throw new AgentError('operation_not_found');
      const carrier = await this.options.store.getExecution(projection.id);
      if (
        !carrier?.childSessionId ||
        carrier.kind !== 'job' ||
        (ref.childSessionId !== undefined && ref.childSessionId !== carrier.childSessionId)
      )
        throw new AgentError('invalid_child_execution');
      const session = await this.options.store.getSession(carrier.childSessionId);
      if (!session || session.parentSessionId !== scope.command.sessionId)
        throw new AgentError('invalid_child_execution');
      const handle = carrier.reference;
      const runId =
        handle &&
        typeof handle === 'object' &&
        !Array.isArray(handle) &&
        typeof handle.runId === 'string'
          ? handle.runId
          : null;
      const run = runId ? await this.options.store.getRun(runId) : null;
      if (run) {
        const command = await this.options.store.getCommand(run.originCommandId);
        const request = command?.request;
        if (
          run.sessionId !== carrier.childSessionId ||
          run.originStoreId !== carrier.originStoreId ||
          run.rootWorkCommandId !== carrier.rootWorkCommandId ||
          run.rootWorkSeq !== carrier.rootWorkSeq ||
          !request ||
          typeof request !== 'object' ||
          Array.isArray(request) ||
          run.originCommandId !== `child-start-${carrier.id}` ||
          !['child.start', 'input.follow_up'].includes(String(request.kind)) ||
          (request.kind === 'child.start' && request.parentExecutionId !== carrier.id)
        )
          throw new AgentError('operation_unverifiable');
      }
      return {
        execution: projection,
        childSessionId: session.id,
        contextSelectionId: session.contextSelectionId,
        run: run ? { ...publicRun(run)!, deadlineAt: run.deadlineAt } : null,
      };
    };
    const waitForAgent = async (
      ref: OperationRef,
      ready: (agent: Awaited<ReturnType<typeof readAgent>>) => boolean,
    ) => {
      let cursor = (await this.options.store.getMetadata()).lastChangeCursor;
      let supervisionEnded = false;
      for (;;) {
        scope.signal.throwIfAborted();
        const agent = await readAgent(ref);
        if (ready(agent) || terminal.has(agent.execution.status)) return agent;
        if (supervisionEnded) throw new AgentError('operation_unverifiable');
        if (!this.options.waitForChange) throw new AgentError('wait_unavailable');
        const task = this.operations.get(ref.commandId);
        const controller = new AbortController();
        try {
          const signal = AbortSignal.any([scope.signal, controller.signal]);
          const waiting = this.options.waitForChange(cursor, signal, 30000);
          const events = task
            ? await Promise.race([
                waiting,
                task.then(
                  () => [],
                  () => [],
                ),
              ])
            : await waiting;
          cursor =
            events.at(-1)?.cursor ?? (await this.options.store.getMetadata()).lastChangeCursor;
          supervisionEnded = !!task && !this.operations.has(ref.commandId);
        } finally {
          controller.abort();
        }
      }
    };
    const confirmAgentStart = async (ref: OperationRef) => {
      try {
        const { execution, run } = await waitForAgent(ref, (agent) => agent.run !== null);
        if (run) return ref;
        if (execution.status === 'outcome_unknown') throw new AgentError('operation_needs_review');
        if (execution.status === 'cancelled') throw new AgentError('command_cancelled');
        const result = execution.result as { details?: { code?: string } } | null;
        if (['permission_denied', 'approval_denied'].includes(result?.details?.code ?? ''))
          throw new AgentError('permission_denied');
        throw new AgentError('agent_start_failed');
      } catch (error) {
        if (
          isAgentCreationTaskTool(binding) &&
          error instanceof AgentError &&
          ['cancel_requested', 'command_cancelled'].includes(error.code)
        ) {
          // A local Abort can precede the Stop write, whose completion alone is not proof.
          const cancellation = scope.signal.reason;
          if (cancellation instanceof PendingUserCancellation) await cancellation.persisted;
          const stopped = await this.options.store
            .confirmCancelledAgentStart({
              expectedStoreId: scope.command.originStoreId,
              ref,
              subjectId: scope.command.subjectId,
              toolExecutionId: executionId,
            })
            .catch(() => false);
          if (stopped) throw new AgentStartCancelledAfterAdmission();
        }
        throw error;
      }
    };
    const recoverAgentAdmission = async <T>(
      error: unknown,
      readOriginal: () => Promise<T | null>,
    ) => {
      if (
        scope.signal.aborted ||
        (error instanceof AgentError &&
          [
            'cancel_requested',
            'command_cancelled',
            'input_cancelled',
            'configuration_cleanup_unconfirmed',
          ].includes(error.code))
      )
        throw error;
      // A concurrent request may have accepted the same identity during preparation.
      const original = await readOriginal();
      if (original) return original;
      scope.signal.throwIfAborted();
      throw childPreparationFailure(error);
    };
    const waitAny = async (
      refs: readonly OperationRef[],
      options: { signal?: AbortSignal; timeoutMs?: number } = {},
      observeUpdates = true,
    ) => {
      if (
        !Array.isArray(refs) ||
        !refs.length ||
        refs.length > 64 ||
        new Set(refs.map((ref) => ref.commandId)).size !== refs.length
      )
        throw new AgentError('invalid_wait_targets');
      const timeout = options.timeoutMs ?? 30000;
      if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 30000)
        throw new AgentError('invalid_wait_timeout');
      const originExecution = await this.options.store.getExecution(executionId);
      const run = originExecution?.runId
        ? await this.options.store.getRun(originExecution.runId)
        : null;
      const current = run;
      const deadline = Math.min(
        Date.now() + timeout,
        current?.deadlineAt ?? Number.MAX_SAFE_INTEGER,
      );
      const signal = options.signal
        ? AbortSignal.any([scope.signal, options.signal])
        : scope.signal;
      const terminalShellTargets =
        !observeUpdates && extension.id === 'builtin.shell'
          ? new Set([
              scope.command.sessionId,
              scope.owner.sessionId,
              ...refs.flatMap(({ commandId, executionId }) =>
                executionId === null ? [commandId] : [commandId, executionId],
              ),
            ])
          : undefined;
      let cursor = (await this.options.store.getMetadata()).lastChangeCursor;
      for (;;) {
        signal.throwIfAborted();
        const executions = await Promise.all(
          refs.map(async (ref) => {
            if (ref.originStoreId !== scope.command.originStoreId)
              throw new AgentError('store_identity_mismatch');
            const actual = await get(ref);
            if (!actual || (ref.executionId !== null && actual.id !== ref.executionId))
              throw new AgentError('operation_unverifiable');
            return actual;
          }),
        );
        if (executions.some((item) => terminal.has(item.status)))
          return { reason: 'terminal' as const, executions };
        for (const ref of observeUpdates ? refs : []) {
          if (ref.childSessionId) {
            const summary = await this.options.store.getAgentSummary({
              expectedStoreId: scope.command.originStoreId,
              ref,
              subjectId: scope.command.subjectId,
            });
            if (summary.waitingInteractionId) return { reason: 'interaction' as const, executions };
          }
        }
        if (observeUpdates && run) {
          // The public human-input bridge registers raw intent and later creates
          // its exact business input without emitting legacy command.accepted.
          // Snapshot after the change cursor so both existing and racing input
          // wake this accurate Run; ordinary terminal-only wait stays unchanged.
          const pending = await this.options.store.listPendingInputs({
            expectedStoreId: scope.command.originStoreId,
            sessionId: run.sessionId,
            targetRunId: run.id,
            kind: 'input.steer',
          });
          if (pending.commands.length) return { reason: 'input' as const, executions };
          const session = await this.options.store.getSession(run.sessionId);
          if (session?.parentSessionId === null) {
            const human = await this.options.store.readHumanWorkState({
              expectedStoreId: scope.command.originStoreId,
              sessionId: run.sessionId,
              subjectId: scope.command.subjectId,
            });
            for (const id of human.pendingInputIds) {
              const raw = await this.options.store.getCommand(id);
              const body = raw?.request as {
                observedRunId?: string;
                contextSelectionId?: string;
              } | null;
              const fact = raw?.receipt as { state?: string } | null;
              if (
                raw?.kind === 'human.input' &&
                raw.originStoreId === scope.command.originStoreId &&
                raw.sessionId === run.sessionId &&
                raw.subjectId === scope.command.subjectId &&
                raw.cancelRequestedAt === null &&
                body?.observedRunId === run.id &&
                body.contextSelectionId === run.contextSelectionId &&
                (fact?.state === 'pending' || fact?.state === 'unresolved')
              )
                return { reason: 'input' as const, executions };
            }
          }
        }
        if (Date.now() >= deadline) return { reason: 'timeout' as const, executions };
        if (!this.options.waitForChange) throw new AgentError('wait_unavailable');
        let events: Awaited<ReturnType<NonNullable<ExtensionHostOptions['waitForChange']>>>;
        do {
          events = await this.options.waitForChange(cursor, signal, deadline - Date.now());
          if (events.length) cursor = events.at(-1)!.cursor;
          else cursor = (await this.options.store.getMetadata()).lastChangeCursor;
          // A Shell yield waits for the original terminal receipt. Output-only or
          // unrelated writes cannot change that receipt. An empty wake still forces
          // a fresh Store read for the deadline or a trimmed notification range.
        } while (
          terminalShellTargets &&
          events.length &&
          Date.now() < deadline &&
          !events.some(
            ({ type, objectId, sessionId }) =>
              type !== 'execution.output' &&
              (terminalShellTargets.has(objectId) ||
                (type.startsWith('session.') &&
                  sessionId !== null &&
                  terminalShellTargets.has(sessionId))),
          )
        );
        for (const event of observeUpdates ? events : []) {
          if (
            event.type === 'command.accepted' &&
            event.sessionId === scope.command.sessionId &&
            run
          ) {
            const input = await this.options.store.getCommand(event.objectId);
            const body = input?.request;
            if (
              body &&
              typeof body === 'object' &&
              !Array.isArray(body) &&
              (body.kind === 'input.steer' || body.kind === 'result.include') &&
              body.targetRunId === run.id
            )
              return { reason: 'input' as const, executions };
          }
          if (event.type === 'interaction.created' || event.type === 'interaction.requested') {
            const interaction = await this.options.store.getInteraction({
              expectedStoreId: scope.command.originStoreId,
              sessionId: scope.command.sessionId,
              interactionId: event.objectId,
            });
            if (
              interaction &&
              refs.some(
                (ref) =>
                  ref.executionId === interaction.executionId ||
                  (ref.childSessionId !== undefined &&
                    interaction.ancestry.includes(ref.childSessionId)),
              )
            )
              return { reason: 'interaction' as const, executions };
          }
        }
      }
    };
    const requestInteractionWithReceipt = this.options.execution.interactionRequesterWithReceipt(
      scope,
      executionId,
      definition.resources,
    );
    const requestInteraction = async (input: {
      kind: 'question' | 'plan_review';
      request: Json;
    }) => {
      const { answer } = await requestInteractionWithReceipt(input);
      return answer.kind === 'question' ? answer.answers : (answer as unknown as Json);
    };
    return {
      ...projection,
      executionId,
      signal: scope.signal,
      requestInput: (request) => requestInteraction({ kind: 'question', request }),
      requestInteraction,
      requestInteractionWithReceipt,
      requirements: {
        register: async (references) => {
          scope.signal.throwIfAborted();
          const current = await this.options.store.getExecution(executionId);
          const actualRunId =
            current?.runId ?? (current && (await this.options.requirementRun?.(current)))?.id;
          if (!actualRunId) throw new AgentError('requirement_run_required');
          if (!Array.isArray(references)) throw new AgentError('invalid_requirement');
          await scope.checkFreshness?.();
          const before = await this.options.store.getRun(actualRunId);
          if (!before) throw new AgentError('run_not_found');
          const run = await this.options.store.registerRunRequirements({
            expectedStoreId: scope.command.originStoreId,
            owner: scope.owner,
            runId: actualRunId,
            requirements: references.map((reference) => {
              if (
                Object.keys(reference).some(
                  (key) =>
                    ![
                      'definitionVersion',
                      'requirementId',
                      'revision',
                      'phase',
                      'executionId',
                      'attempt',
                      'recordKey',
                    ].includes(key),
                )
              )
                throw new AgentError('invalid_requirement');
              return {
                ...reference,
                ...(extension.conditions ? { evaluationProvider: 'extension' as const } : {}),
                extensionId: extension.id,
                sessionId: scope.command.sessionId,
                runId: actualRunId,
              };
            }),
          });
          if (scope.onRequirementsRegistered) {
            if (!current) throw new AgentError('execution_not_found');
            await scope.onRequirementsRegistered({
              extensionId: extension.id,
              executionId,
              attempt: current.attempt,
              runId: actualRunId,
              before: before.requirements,
              after: run.requirements,
            });
          }
          return run.requirements.filter((reference) => reference.extensionId === extension.id);
        },
      },
      ...(this.options.artifacts
        ? {
            artifacts: {
              read:
                artifactReader?.read ??
                (async () => {
                  throw new AgentError('artifact_content_unavailable');
                }),
              publish: async (input: { key: string; content: Uint8Array; mediaType: string }) => {
                scope.signal.throwIfAborted();
                if (!/^[A-Za-z0-9_.-]{1,128}$/.test(input.key))
                  throw new AgentError('artifact_key_invalid');
                const ref = await this.options.artifacts!.publish({
                  expectedStoreId: scope.command.originStoreId,
                  sessionId: scope.command.sessionId,
                  subjectId: scope.command.subjectId,
                  refId: `artifact-${await semanticDigest({ storeId: scope.command.originStoreId, sessionId: scope.command.sessionId, executionId, extensionId: extension.id, key: input.key })}`,
                  scope: { kind: 'execution', id: executionId },
                  content: input.content,
                  mediaType: input.mediaType,
                });
                return { id: ref.id, mediaType: ref.mediaType, size: ref.size, scope: ref.scope };
              },
            },
          }
        : {}),
      mutationFacts: {
        list: async (requirementId, options) => {
          const execution = await this.options.store.getExecution(executionId);
          const run = execution?.runId ? await this.options.store.getRun(execution.runId) : null;
          const reference = run?.requirements.find(
            (ref) =>
              ref.extensionId === extension.id &&
              ref.requirementId === requirementId &&
              ref.runId === run.id,
          );
          if (!reference) throw new AgentError('requirement_scope_mismatch');
          return this.options.store.listMutationFacts({
            expectedStoreId: scope.command.originStoreId,
            requirement: reference,
            ...options,
          });
        },
        commit: async (input) => {
          const execution = await this.options.store.getExecution(executionId);
          const run = execution?.runId ? await this.options.store.getRun(execution.runId) : null;
          const reference = run?.requirements.find(
            (ref) =>
              ref.extensionId === extension.id &&
              ref.requirementId === input.requirementId &&
              ref.runId === run.id,
          );
          if (!reference) throw new AgentError('requirement_scope_mismatch');
          await this.options.store.commitMutationCheck({
            expectedStoreId: scope.command.originStoreId,
            owner: scope.owner,
            requirement: reference,
            executionId,
            mutationExecutionId: input.mutationExecutionId,
            headRevision: input.headRevision,
            outcome: input.outcome,
            evidence: input.evidence,
          });
        },
      },
      records: { ...read.records, write },
      operations: {
        ensure: async (options) => {
          if (scope.controlOnly) throw new AgentError('control_action_new_work_denied');
          this.options.assertAcceptingWork?.();
          scope.signal.throwIfAborted();
          if ('resultRequirement' in options) throw new AgentError('invalid_operation_options');
          if (
            options.continuation &&
            (options.continuation.kind !== 'agent_completion' || options.request.kind !== 'agent')
          )
            throw new AgentError('invalid_operation_continuation');
          const admission = (options as { admission?: unknown }).admission;
          const confirmStart =
            isAgentCreationTaskTool(binding) && options.request.kind === 'agent'
              ? confirmAgentStart
              : (ref: OperationRef) => ref;
          if (
            options.resultDelivery !== undefined &&
            (options.resultDelivery !== 'caller' ||
              options.request.kind !== 'agent' ||
              options.continuation !== undefined)
          )
            throw new AgentError('invalid_operation_result_delivery');
          if (
            admission !== undefined &&
            (admission !== 'fail_if_full' || options.request.kind !== 'agent')
          )
            throw new AgentError('invalid_operation_admission');
          if (definition.resources?.serial || definition.resources?.slot)
            throw new AgentError('nested_resource_unsupported');
          const readAgentOperation = async () => {
            if (options.request.kind !== 'agent') return null;
            const prior = await this.options.store.getOperation({
              extensionId: extension.id,
              sessionId: scope.command.sessionId,
              key: options.key,
              subjectId: scope.command.subjectId,
              originStoreId: scope.command.originStoreId,
            });
            if (prior) {
              const command = await this.options.store.getCommand(prior.commandId);
              const request = command?.request;
              if (
                !request ||
                typeof request !== 'object' ||
                Array.isArray(request) ||
                request.kind !== 'operation.agent' ||
                request.parentExecutionId !== executionId ||
                request.configurationId !== options.request.configurationId ||
                canonicalJson(request.input as Json) !== canonicalJson(options.request.input) ||
                request.cancellation !== (options.cancellation ?? 'attached') ||
                (request.resultDelivery ?? null) !== (options.resultDelivery ?? null)
              )
                throw new AgentError('operation_conflict');
            }
            return prior;
          };
          const prior = await readAgentOperation();
          if (prior) return confirmStart(prior);
          if (options.request.kind === 'agent') {
            const session = await this.options.store.getSession(scope.command.sessionId);
            if (!session) throw new AgentError('child_parent_binding_unavailable');
            if (session.parentSessionId !== null)
              throw childPreparationFailure(new AgentError('child_agent_creation_denied'));
          }
          let agent:
            | Awaited<ReturnType<NonNullable<ExtensionHostOptions['resolveAgent']>>>
            | undefined;
          if (options.request.kind === 'agent') {
            try {
              agent = await this.options.resolveAgent?.(
                options.request.configurationId,
                scope,
                executionId,
                source,
              );
            } catch (error) {
              return confirmStart(await recoverAgentAdmission(error, readAgentOperation));
            }
          }
          try {
            if (
              admission === 'fail_if_full' ||
              (this.options.reserveChildCapacity && options.request.kind === 'agent')
            ) {
              if (!agent?.reserveForCreation) throw new AgentError('agent_admission_unavailable');
              try {
                await agent.reserveForCreation();
              } catch (error) {
                const original = await readAgentOperation();
                if (original) {
                  await agent.disposeUnused();
                  return confirmStart(original);
                }
                throw error;
              }
            }
            const kind = options.request.kind === 'agent' ? 'job' : options.request.kind;
            const child =
              agent?.definition ??
              (options.request.kind === 'job'
                ? (scope.bindings?.jobs ?? this.jobs).get(options.request.definitionId)
                : options.request.kind === 'tool'
                  ? (scope.bindings?.tools ?? this.options.tools).get(options.request.definitionId)
                  : undefined);
            if (
              !child ||
              (options.request.kind !== 'agent' &&
                child.version !== options.request.definitionVersion) ||
              !this.validator.compile(child.inputSchema)(options.request.input)
            )
              throw new AgentError('operation_definition_unavailable');
            const afterTurnAuthorization = options.continuation
              ? await (async () => {
                  try {
                    return await this.options.authorizeAfterTurn?.(
                      scope,
                      executionId,
                      agent!.configuration,
                    );
                  } catch (error) {
                    if (
                      !(error instanceof AgentError) ||
                      !['after_turn_not_authorized', 'after_turn_scope_unsupported'].includes(
                        error.code,
                      )
                    )
                      throw error;
                    return undefined;
                  }
                })()
              : undefined;
            const ref = await this.options.store
              .ensureOperation({
                expectedStoreId: scope.command.originStoreId,
                owner: scope.owner,
                sessionId: scope.command.sessionId,
                extensionId: extension.id,
                originCommandId: scope.command.id,
                parentExecutionId: executionId,
                operationKey: options.key,
                request: options.request,
                ...(afterTurnAuthorization ? { afterTurnAuthorization } : {}),
                ...(options.continuation?.kind === 'agent_completion'
                  ? { collaborationCompletion: true }
                  : {}),

                cancellation: options.cancellation ?? 'attached',
                ...(options.resultDelivery ? { resultDelivery: options.resultDelivery } : {}),
                ...(agent ? { childConfiguration: agent.configuration } : {}),
                ...(options.planRecordKey ? { planRecordKey: options.planRecordKey } : {}),
              })
              .catch(async (error: unknown) => {
                if (options.continuation?.kind !== 'agent_completion') throw error;
                const original = await this.options.store
                  .getOperation({
                    extensionId: extension.id,
                    sessionId: scope.command.sessionId,
                    key: options.key,
                    subjectId: scope.command.subjectId,
                    originStoreId: scope.command.originStoreId,
                  })
                  .catch(() => null);
                const command = original
                  ? await this.options.store.getCommand(original.commandId).catch(() => null)
                  : null;
                const request = command?.request as Record<string, Json> | undefined;
                if (
                  !original ||
                  !request ||
                  request.parentExecutionId !== executionId ||
                  request.configurationId !==
                    (options.request as { configurationId: string }).configurationId ||
                  canonicalJson(request.input!) !== canonicalJson(options.request.input)
                )
                  throw error;
                return original;
              });
            const plannedJob =
              ref.executionId &&
              kind === 'job' &&
              (await this.options.store.getExecution(ref.executionId))?.status === 'planned';
            if ((!ref.executionId || plannedJob) && !this.operations.has(ref.commandId)) {
              const releaseBinding = scope.bindings?.retain();
              const task = this.performOperation(
                ref,
                scope,
                executionId,
                source,
                child,
                kind,
              ).finally(async () => {
                try {
                  await releaseBinding?.();
                  await agent?.disposeUnused();
                } catch (error) {
                  this.cleanupFailed = true;
                  throw error;
                }
              });
              this.operations.set(ref.commandId, task);
              this.operationSessions.set(ref.commandId, scope.owner.sessionId);
              void task
                .finally(() => {
                  this.operations.delete(ref.commandId);
                  this.operationSessions.delete(ref.commandId);
                  this.options.onActivity?.(scope.owner.sessionId);
                })
                .catch(() => {});
            } else await agent?.disposeUnused();
            return confirmStart(ref);
          } catch (error) {
            await agent?.disposeUnused();
            throw error;
          }
        },
        get,
        sendAgentInput: async (ref, input) => {
          this.options.assertAcceptingWork?.();
          scope.signal.throwIfAborted();
          if (input.mode === 'follow_up') {
            if (
              Object.keys(input).some(
                (key) =>
                  !['mode', 'key', 'afterRunId', 'contextSelectionId', 'content'].includes(key),
              ) ||
              !/^[A-Za-z0-9_.-]{1,128}$/.test(input.key) ||
              !input.content ||
              new TextEncoder().encode(input.content).length > 1024 * 1024
            )
              throw new AgentError('invalid_agent_input');
            const view = await readAgent(ref);
            if (
              !view.run ||
              view.run.id !== input.afterRunId ||
              view.contextSelectionId !== input.contextSelectionId
            )
              throw new AgentError('input_target_changed');
            const previous = await this.options.store.getExecution(view.execution.id);
            const configurationId = previous?.childConfiguration?.id;
            if (!configurationId) throw new AgentError('operation_unverifiable');
            const prepared: Json = {
              content: canonicalJson({
                kind: 'agent_message',
                sourceSessionId: scope.command.sessionId,
                sourceExecutionId: executionId,
                carrierExecutionId: view.execution.id,
                content: input.content,
              }),
            };
            const prior = await this.options.store.getOperation({
              extensionId: extension.id,
              sessionId: scope.command.sessionId,
              key: input.key,
              subjectId: scope.command.subjectId,
              originStoreId: scope.command.originStoreId,
            });
            if (prior) {
              const command = await this.options.store.getCommand(prior.commandId);
              const request = command?.request;
              if (
                !request ||
                typeof request !== 'object' ||
                Array.isArray(request) ||
                request.kind !== 'operation.agent' ||
                request.parentExecutionId !== executionId ||
                request.configurationId !== configurationId ||
                canonicalJson(request.input as Json) !== canonicalJson(prepared) ||
                canonicalJson(request.followUp as Json) !==
                  canonicalJson({
                    previousCommandId: ref.commandId,
                    previousExecutionId: view.execution.id,
                    childSessionId: view.childSessionId,
                    afterRunId: input.afterRunId,
                    contextSelectionId: input.contextSelectionId,
                  })
              )
                throw new AgentError('operation_conflict');
              return {
                commandId: prior.commandId,
                status: command!.status,
                receipt: { ref: prior } as unknown as Json,
              };
            }

            const agent = await this.options.resolveAgent?.(
              configurationId,
              scope,
              executionId,
              source,
              { executionId: view.execution.id, afterRunId: input.afterRunId },
            );
            if (!agent) throw new AgentError('child_configuration_unavailable');
            try {
              if (!this.validator.compile(agent.definition.inputSchema)(prepared))
                throw new AgentError('operation_definition_unavailable');
              if (this.options.reserveChildCapacity) {
                if (!agent.reserveForCreation) throw new AgentError('agent_admission_unavailable');
                await agent.reserveForCreation();
              }

              const next = await this.options.store.ensureAgentFollowUp({
                expectedStoreId: scope.command.originStoreId,
                owner: scope.owner,
                sessionId: scope.command.sessionId,
                extensionId: extension.id,
                originCommandId: scope.command.id,
                parentExecutionId: executionId,
                operationKey: input.key,
                request: { kind: 'agent', configurationId, input: prepared },
                cancellation: 'detached',
                childConfiguration: agent.configuration,

                previous: ref,
                afterRunId: input.afterRunId,
                contextSelectionId: input.contextSelectionId,
              });
              const planned =
                next.executionId &&
                (await this.options.store.getExecution(next.executionId))?.status === 'planned';
              if (planned && !this.operations.has(next.commandId)) {
                const release = scope.bindings?.retain();
                const task = this.performOperation(
                  next,
                  scope,
                  executionId,
                  source,
                  agent.definition,
                  'job',
                ).finally(async () => {
                  try {
                    await release?.();
                    await agent.disposeUnused();
                  } catch (error) {
                    this.cleanupFailed = true;
                    throw error;
                  }
                });
                this.operations.set(next.commandId, task);
                this.operationSessions.set(next.commandId, scope.owner.sessionId);
                void task
                  .finally(() => {
                    this.operations.delete(next.commandId);
                    this.operationSessions.delete(next.commandId);
                    this.options.onActivity?.(scope.owner.sessionId);
                  })
                  .catch(() => {});
              } else await agent.disposeUnused();
              return {
                commandId: next.commandId,
                status: 'applied',
                receipt: { ref: next } as unknown as Json,
              };
            } catch (error) {
              await agent.disposeUnused();
              throw error;
            }
          }
          if (
            input.mode !== 'steer' ||
            Object.keys(input).some(
              (key) =>
                !['mode', 'key', 'targetRunId', 'contextSelectionId', 'content'].includes(key),
            )
          )
            throw new AgentError('invalid_agent_input');
          await get(ref);
          const commandId = `agent-input-${await semanticDigest({ storeId: scope.command.originStoreId, sessionId: scope.command.sessionId, extensionId: extension.id, key: input.key })}`;
          const command = await this.options.store.acceptAgentInput({
            expectedStoreId: scope.command.originStoreId,
            owner: scope.owner,
            sessionId: scope.command.sessionId,
            extensionId: extension.id,
            originCommandId: scope.command.id,
            parentExecutionId: executionId,
            commandId,
            ref,
            key: input.key,
            targetRunId: input.targetRunId,
            contextSelectionId: input.contextSelectionId,
            content: input.content,
          });
          return { commandId: command.id, status: command.status, receipt: command.receipt };
        },
        readAgent,
        readAgentMessageTarget: (target) =>
          this.options.store.readAgentMessageTarget({
            expectedStoreId: scope.command.originStoreId,
            sourceExecutionId: executionId,
            extensionId: extension.id,
            subjectId: scope.command.subjectId,
            target,
          }),
        sendAgentMessage: async (target, input) => {
          this.options.assertAcceptingWork?.();
          scope.signal.throwIfAborted();
          if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
          if (
            !input ||
            Object.keys(input).some(
              (key) => !['key', 'content', 'contextSelectionId', 'targetRunId'].includes(key),
            ) ||
            !/^[A-Za-z0-9_.-]{1,128}$/.test(input.key) ||
            typeof input.content !== 'string' ||
            !input.content.trim() ||
            Buffer.byteLength(input.content) > 1048576
          )
            throw new AgentError('invalid_agent_message');
          let targetSessionId: string;
          let targetCarrierExecutionId: string | undefined;
          if (target === 'parent') {
            const current = await this.options.store.getSession(scope.command.sessionId);
            if (!current?.parentSessionId) throw new AgentError('agent_message_relation_invalid');
            targetSessionId = current.parentSessionId;
          } else {
            if (target.extensionId !== extension.id || target.sessionId !== scope.command.sessionId)
              throw new AgentError('permission_denied');
            const actual = await this.options.store.getAgentSummary({
              expectedStoreId: scope.command.originStoreId,
              subjectId: scope.command.subjectId,
              ref: target,
            });
            targetSessionId = actual.childSessionId;
            targetCarrierExecutionId = actual.executionId;
          }
          const commandId = `agent-mail-${await semanticDigest({ storeId: scope.command.originStoreId, sessionId: scope.command.sessionId, extensionId: extension.id, key: input.key })}`;
          const body = await this.options.artifacts.publish({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            subjectId: scope.command.subjectId,
            refId: commandId,
            scope: { kind: 'execution', id: executionId },
            mediaType: 'text/plain; charset=utf-8',
            content: new TextEncoder().encode(input.content),
          });
          const command = await this.options.store.queueAgentMessage({
            expectedStoreId: scope.command.originStoreId,
            owner: scope.owner,
            commandId,
            originCommandId: scope.command.id,
            sourceExecutionId: executionId,
            extensionId: extension.id,
            key: input.key,
            targetSessionId,
            ...(targetCarrierExecutionId === undefined ? {} : { targetCarrierExecutionId }),
            contextSelectionId: input.contextSelectionId,
            ...(input.targetRunId === undefined ? {} : { targetRunId: input.targetRunId }),
            body,
          });
          return { commandId: command.id, status: command.status, receipt: command.receipt };
        },
        sendStableAgentMessage: async (target, content) => {
          this.options.assertAcceptingWork?.();
          scope.signal.throwIfAborted();
          if (
            !this.options.artifacts ||
            typeof content !== 'string' ||
            !content.trim() ||
            Buffer.byteLength(content) > 1048576
          )
            throw new AgentError('invalid_agent_message');
          const commandId = `agent-mail-${await semanticDigest({
            storeId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            executionId,
            extensionId: extension.id,
          })}`;
          const prior = await this.options.store.getCommand(commandId);
          if (prior) {
            const body = prior.request as Record<string, Json>;
            const artifact = body.body as Record<string, Json>;
            if (
              body.stableTarget !== target ||
              artifact.hash !== createHash('sha256').update(content).digest('hex')
            )
              throw new AgentError('operation_conflict');
            return;
          }
          let ref: OperationRef | 'parent' = 'parent';
          let recipientSeq: string | undefined;
          if (target !== 'parent') {
            const page = await this.options.store.listStableAgents({
              expectedStoreId: scope.command.originStoreId,
              sessionId: scope.command.sessionId,
              extensionId: extension.id,
              subjectId: scope.command.subjectId,
              agentIds: [target],
            });
            const recipient = page.items[0];
            if (!recipient) throw new AgentError('agent_unavailable');
            ref = recipient.ref;
            recipientSeq = recipient.seq;
          }
          const selected = await this.options.store.readAgentMessageTarget({
            expectedStoreId: scope.command.originStoreId,
            sourceExecutionId: executionId,
            extensionId: extension.id,
            subjectId: scope.command.subjectId,
            target: ref,
            ...(recipientSeq && extension.id === 'builtin.task' ? { recipientDisplay: true } : {}),
          });
          const body = await this.options.artifacts.publish({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            subjectId: scope.command.subjectId,
            refId: commandId,
            scope: { kind: 'execution', id: executionId },
            mediaType: 'text/plain; charset=utf-8',
            content: new TextEncoder().encode(content),
          });
          await this.options.store
            .queueAgentMessage({
              expectedStoreId: scope.command.originStoreId,
              owner: scope.owner,
              commandId,
              originCommandId: scope.command.id,
              sourceExecutionId: executionId,
              extensionId: extension.id,
              key: commandId,
              targetSessionId: selected.sessionId,
              contextSelectionId: selected.contextSelectionId,
              ...(ref === 'parent' ? {} : { targetCarrierExecutionId: ref.executionId! }),
              ...(ref === 'parent' || selected.targetRunId === null
                ? {}
                : { targetRunId: selected.targetRunId }),
              stableTarget: target,
              body,
            })
            .catch(async (error: unknown) => {
              const original = await this.options.store.getCommand(commandId).catch(() => null);
              const request = original?.request as Record<string, Json> | undefined;
              if (
                !original ||
                !request ||
                request.stableTarget !== target ||
                request.sourceExecutionId !== executionId ||
                canonicalJson(request.body!) !== canonicalJson(body as unknown as Json)
              )
                throw error;
              return original;
            });
          return recipientSeq && selected.recipient
            ? { ...selected.recipient, seq: recipientSeq }
            : undefined;
        },
        listAgentMessages: async (options = {}) => {
          if (Object.keys(options).some((key) => !['afterSeq', 'upperSeq', 'limit'].includes(key)))
            throw new AgentError('invalid_mail_cursor');
          const page = await this.options.store.listAgentMessages({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            subjectId: scope.command.subjectId,
            ...options,
          });
          return { ...page, items: page.items.map(({ body: _body, ...item }) => item) };
        },
        waitAgentMessages: async (options = {}) => {
          if (!this.options.waitForChange) throw new AgentError('wait_unavailable');
          const timeout = options.timeoutMs ?? 30000;
          if (
            !Number.isInteger(timeout) ||
            timeout < 0 ||
            timeout > 30000 ||
            Object.keys(options).some((key) => !['afterSeq', 'timeoutMs', 'signal'].includes(key))
          )
            throw new AgentError('invalid_wait_timeout');
          const current = await this.options.store.getExecution(executionId);
          const run = current?.runId ? await this.options.store.getRun(current.runId) : null;
          const signal = options.signal
            ? AbortSignal.any([scope.signal, options.signal])
            : scope.signal;
          const deadline = Math.min(
            Date.now() + timeout,
            run?.deadlineAt ?? Number.MAX_SAFE_INTEGER,
          );
          let cursor = (await this.options.store.getMetadata()).lastChangeCursor;
          for (;;) {
            signal.throwIfAborted();
            const page = await this.options.store.listAgentMessages({
              expectedStoreId: scope.command.originStoreId,
              sessionId: scope.command.sessionId,
              subjectId: scope.command.subjectId,
              afterSeq: options.afterSeq ?? '0',
              confirmedOnly: true,
              limit: 100,
            });
            const ready = page.items.filter((mail) =>
              ['accepted', 'received'].includes(mail.state),
            );
            if (ready.length)
              return {
                reason: 'mail' as const,
                messageIds: ready.map((mail) => mail.id),
                highWaterSeq: page.highWaterSeq,
              };
            if (Date.now() >= deadline)
              return {
                reason: 'timeout' as const,
                messageIds: [],
                highWaterSeq: page.highWaterSeq,
              };
            const events = await this.options.waitForChange(cursor, signal, deadline - Date.now());
            if (events.length) cursor = events.at(-1)!.cursor;
            for (const event of events) {
              if (event.sessionId !== scope.command.sessionId) continue;
              if (event.type === 'agent.message_ready') {
                const mail = await this.options.store.getAgentMessage({
                  expectedStoreId: scope.command.originStoreId,
                  sessionId: scope.command.sessionId,
                  subjectId: scope.command.subjectId,
                  messageId: event.objectId,
                });
                if (
                  mail?.targetSessionId === scope.command.sessionId &&
                  ['accepted', 'received'].includes(mail.state)
                )
                  return {
                    reason: 'mail' as const,
                    messageIds: [mail.id],
                    highWaterSeq:
                      BigInt(mail.seq) > BigInt(page.highWaterSeq) ? mail.seq : page.highWaterSeq,
                  };
              }
              if (event.type === 'command.accepted' && run) {
                const input = await this.options.store.getCommand(event.objectId);
                const request = input?.request;
                if (
                  request &&
                  typeof request === 'object' &&
                  !Array.isArray(request) &&
                  (request.kind === 'input.steer' || request.kind === 'result.include') &&
                  request.targetRunId === run.id
                )
                  return {
                    reason: 'input' as const,
                    messageIds: [],
                    highWaterSeq: page.highWaterSeq,
                  };
              }
              if (event.type === 'interaction.requested' || event.type === 'interaction.created')
                return {
                  reason: 'interaction' as const,
                  messageIds: [],
                  highWaterSeq: page.highWaterSeq,
                };
            }
          }
        },
        getAgentRef: async (key) => {
          if (!/^[A-Za-z0-9_.-]{1,128}$/.test(key)) throw new AgentError('invalid_operation_key');
          const actual = await this.options.store.getOperation({
            extensionId: extension.id,
            sessionId: scope.command.sessionId,
            key,
            originStoreId: scope.command.originStoreId,
            subjectId: scope.command.subjectId,
          });
          if (actual)
            await this.options.store.getAgentSummary({
              expectedStoreId: scope.command.originStoreId,
              ref: actual,
              subjectId: scope.command.subjectId,
            });
          return actual;
        },
        readAgentTargets: (options) =>
          this.options.store.readAgentTargets({
            ...options,
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            extensionId: extension.id,
            subjectId: scope.command.subjectId,
          }),
        listStableAgents: async (options = {}) => {
          const page = await this.options.store.listStableAgents({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            extensionId: extension.id,
            subjectId: scope.command.subjectId,
            callerRootWorkCommandId: scope.command.rootWorkCommandId,
            callerRootWorkSeq: scope.command.rootWorkSeq,
            ...options,
          });
          // The builtin directory consumes persisted status and work identities.
          if (
            extension.id === 'builtin.task' &&
            definition.id === 'task.list' &&
            definition.version === '1'
          )
            return page;
          for (const item of page.items) {
            if (!item.lastResultSource) continue;
            const result = JSON.parse(item.lastResultSource.content) as {
              content?: string;
              modelContent?: { kind: string; encoding: string; reference: ArtifactRef };
            } | null;
            const body = result?.modelContent;
            if (body) {
              const reference = body.reference;
              const sourceExecution =
                reference?.scope?.kind === 'execution'
                  ? await this.options.store.getExecution(reference.scope.id)
                  : null;
              if (
                !this.options.artifacts ||
                body.kind !== 'artifact' ||
                body.encoding !== 'utf-8' ||
                !sourceExecution ||
                sourceExecution.originStoreId !== scope.command.originStoreId ||
                sourceExecution.sessionId !== scope.command.sessionId ||
                sourceExecution.childSessionId !== item.agentId ||
                !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(
                  sourceExecution.status,
                )
              )
                throw new AgentError('task_result_unverifiable');
              const bytes = await this.options.artifacts.read({
                expectedStoreId: scope.command.originStoreId,
                refId: reference.id,
                sessionId: scope.command.sessionId,
                subjectId: scope.command.subjectId,
                scope: reference.scope!,
                signal: scope.signal,
              });
              if (String(bytes.byteLength) !== reference.size)
                throw new AgentError('task_result_unverifiable');
              item.lastResultSource = {
                content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
              };
            } else if (typeof result?.content === 'string')
              item.lastResultSource = { content: result.content };
          }
          return page;
        },
        applyAgentCommand: async (input) => {
          this.options.assertAcceptingWork?.();
          scope.signal.throwIfAborted();
          const immediate = input.kind === 'follow_up' && isAgentFollowUpTaskTool(binding);
          const confirmReceipt = async (
            receipt: AgentCommandReceipt,
          ): Promise<AgentCommandReceipt> => {
            if (!immediate || receipt.mode !== 'new_turn') return receipt;
            await confirmAgentStart(receipt.ref);
            return { ...receipt, state: 'running' };
          };
          const commandId = await agentControlCommandId(
            scope.command.originStoreId,
            scope.command.sessionId,
            executionId,
            extension.id,
          );
          // Recovery reads the original immutable receipt before resolving any current target.
          const readAgentCommand = async () => {
            const prior = await this.options.store.getCommand(commandId);
            if (prior) {
              const body = prior.request as Record<string, Json>;
              if (
                body.action !== input.kind ||
                body.agentId !== input.agentId ||
                body.content !== (input.content ?? null) ||
                canonicalJson(body.expectedWork ?? null) !==
                  canonicalJson((input.expectedWork ?? null) as unknown as Json) ||
                body.sourceExecutionId !== executionId
              )
                throw new AgentError('operation_conflict');
            }
            return prior;
          };
          const prior = await readAgentCommand();
          if (prior) return confirmReceipt(prior.receipt as unknown as AgentCommandReceipt);
          const page = await this.options.store.listStableAgents({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            extensionId: extension.id,
            subjectId: scope.command.subjectId,
            agentIds: [input.agentId],
          });
          const observed = page.items[0];
          if (!observed) throw new AgentError('agent_unavailable');
          const sourceOperation = await this.options.store.getExecution(observed.ref.executionId!);
          if (!sourceOperation?.childConfiguration) throw new AgentError('operation_unverifiable');
          const observedWork = immediate
            ? { ref: observed.ref, runId: observed.runId, active: observed.state !== 'idle' }
            : undefined;
          let agent:
            | Awaited<ReturnType<NonNullable<ExtensionHostOptions['resolveAgent']>>>
            | undefined;
          let prepareTurn =
            input.kind === 'follow_up' &&
            (observed.state === 'idle' || (!immediate && observed.runId !== null));
          try {
            for (;;) {
              if (prepareTurn) {
                try {
                  agent = await this.options.resolveAgent?.(
                    observed.configurationId,
                    scope,
                    executionId,
                    source,
                    observed.runId
                      ? { executionId: observed.ref.executionId!, afterRunId: observed.runId }
                      : undefined,
                    sourceOperation.id,
                  );
                } catch (error) {
                  const original = await recoverAgentAdmission(error, readAgentCommand);
                  return confirmReceipt(original.receipt as unknown as AgentCommandReceipt);
                }
              }
              let afterTurnAuthorization:
                | import('../storage/types').AfterTurnAuthorization
                | undefined;
              if (agent && this.options.authorizeAfterTurn) {
                try {
                  afterTurnAuthorization = await this.options.authorizeAfterTurn(
                    scope,
                    executionId,
                    agent.configuration,
                  );
                } catch (error) {
                  if (
                    !(error instanceof AgentError) ||
                    !['after_turn_not_authorized', 'after_turn_scope_unsupported'].includes(
                      error.code,
                    )
                  )
                    throw error;
                }
              }
              if (agent && this.options.reserveChildCapacity) {
                if (!agent.reserveForCreation) throw new AgentError('agent_admission_unavailable');
                try {
                  await agent.reserveForCreation();
                } catch (error) {
                  const original = await readAgentCommand();
                  if (!original) throw error;
                  await agent.disposeUnused();
                  return confirmReceipt(original.receipt as unknown as AgentCommandReceipt);
                }
              }
              let command: Awaited<ReturnType<Store['applyAgentCommand']>>;
              try {
                command = await this.options.store.applyAgentCommand({
                  expectedStoreId: scope.command.originStoreId,
                  owner: scope.owner,
                  sessionId: scope.command.sessionId,
                  extensionId: extension.id,
                  originCommandId: scope.command.id,
                  parentExecutionId: executionId,
                  commandId,
                  operationKey: commandId,
                  agentId: input.agentId,
                  kind: input.kind,
                  ...(input.expectedWork ? { expectedWork: input.expectedWork } : {}),
                  ...(observedWork ? { observedWork } : {}),
                  newTurnPrepared: agent !== undefined,
                  ...(input.content === undefined ? {} : { content: input.content }),
                  request: {
                    kind: 'agent',
                    configurationId: observed.configurationId,
                    input: { content: input.content ?? '' },
                  },
                  childConfiguration: agent?.configuration ?? sourceOperation.childConfiguration,
                  cancellation: 'attached',
                  collaborationCompletion: true,
                  ...(afterTurnAuthorization ? { afterTurnAuthorization } : {}),
                });
              } catch (error) {
                const original = await readAgentCommand();
                if (original) {
                  const receipt = original.receipt as unknown as AgentCommandReceipt;
                  command = { receipt, start: receipt.mode === 'new_turn' };
                } else if (immediate && !prepareTurn && error instanceof AgentError) {
                  if (error.code === 'agent_target_settling') {
                    const predecessor = await waitForAgent(observed.ref, () => false);
                    if (predecessor.execution.status === 'outcome_unknown')
                      throw new AgentError('operation_needs_review');
                    if (predecessor.execution.status !== 'succeeded')
                      throw new AgentError('input_target_stopped');
                  } else if (error.code !== 'agent_target_needs_preparation') throw error;
                  prepareTurn = true;
                  continue;
                } else throw error;
              }
              if (command.start) {
                const ref = command.receipt.ref;
                const planned = await this.options.store.getExecution(ref.executionId!);
                if (planned?.status === 'planned' && !this.operations.has(ref.commandId)) {
                  if (!agent) throw new AgentError('child_configuration_unavailable');
                  const child = agent;
                  const release = scope.bindings?.retain();
                  const task = this.performOperation(
                    ref,
                    scope,
                    executionId,
                    source,
                    child.definition,
                    'job',
                  ).finally(async () => {
                    await release?.();
                    await child.disposeUnused();
                  });
                  agent = undefined;
                  this.operations.set(ref.commandId, task);
                  this.operationSessions.set(ref.commandId, scope.owner.sessionId);
                  void task
                    .finally(() => {
                      this.operations.delete(ref.commandId);
                      this.operationSessions.delete(ref.commandId);
                      this.options.onActivity?.(scope.owner.sessionId);
                    })
                    .catch(() => {});
                }
              }
              await agent?.disposeUnused();
              return confirmReceipt(command.receipt);
            }
          } catch (error) {
            await agent?.disposeUnused();
            throw error;
          }
        },
        waitAgentEvents: async (options = {}) => {
          const builtinWait = isRootAgentObservationTaskTool({
            extensionId: extension.id,
            id: definition.id,
            version: definition.version,
          });
          if (builtinWait) {
            const session = await this.options.store.getSession(scope.command.sessionId);
            if (!session || session.parentSessionId !== null)
              throw new AgentError('permission_denied');
          }
          if (!this.options.waitForChange) throw new AgentError('wait_unavailable');
          const duration = options.waitMs;
          if (
            duration !== undefined &&
            duration !== null &&
            (!Number.isSafeInteger(duration) || duration < 0)
          )
            throw new AgentError('invalid_wait_timeout');
          const current = await this.options.store.getExecution(executionId);
          const run = current?.runId ? await this.options.store.getRun(current.runId) : null;
          const waitForAll = options.waitForAll === true;
          if (
            waitForAll &&
            (!builtinWait ||
              !run ||
              options.workRefs?.length === 0 ||
              options.afterSeq !== undefined)
          )
            throw new AgentError('invalid_request');
          const targets =
            options.workRefs ??
            (waitForAll
              ? await this.options.store.listRunAgentWaitRefs({
                  expectedStoreId: scope.command.originStoreId,
                  sessionId: scope.command.sessionId,
                  subjectId: scope.command.subjectId,
                  executionId,
                })
              : undefined);
          let cursor = (await this.options.store.getMetadata()).lastChangeCursor;
          if (waitForAll && targets?.length === 0)
            return { reason: 'completed', events: [], dispatches: [], nextSeq: cursor };
          const observation =
            builtinWait && options.afterSeq === undefined && run
              ? {
                  contextSelectionId: run.contextSelectionId,
                  targets: targets?.map((ref) => {
                    if (!ref.executionId || !ref.childSessionId)
                      throw new AgentError('invalid_agent_work_reference');
                    return { executionId: ref.executionId, childSessionId: ref.childSessionId };
                  }),
                }
              : undefined;
          const observationEnd =
            duration === null ||
            duration === undefined ||
            duration > Number.MAX_SAFE_INTEGER - Date.now()
              ? Number.MAX_SAFE_INTEGER
              : Date.now() + duration;
          const deadline = Math.min(observationEnd, run?.deadlineAt ?? Number.MAX_SAFE_INTEGER);
          const callerSession = await this.options.store.getSession(scope.command.sessionId);
          const humanScope =
            !waitForAll && callerSession?.parentSessionId === null
              ? {
                  expectedStoreId: scope.command.originStoreId,
                  sessionId: scope.command.sessionId,
                  subjectId: scope.command.subjectId,
                }
              : null;
          const initialHuman = humanScope
            ? await this.options.store.readHumanWorkState(humanScope)
            : null;
          let afterSeq = options.afterSeq;
          let historyGap = false;
          let ready: 'completed' | 'events' | undefined;
          let dispatches: { ref: OperationRef; status: PublicExecution['status'] }[] | undefined;
          const completions: AgentMailboxEvent[] = [];
          for (;;) {
            scope.signal.throwIfAborted();
            const page = await this.options.store.listAgentEvents({
              expectedStoreId: scope.command.originStoreId,
              sessionId: scope.command.sessionId,
              extensionId: extension.id,
              subjectId: scope.command.subjectId,
              ...(afterSeq === undefined ? {} : { afterSeq }),
              ...(observation ? { observation } : {}),
            });
            afterSeq = page.nextSeq;
            historyGap ||= page.historyGap === true;
            const events =
              targets && !observation
                ? page.events.filter((event) =>
                    targets.some((ref) =>
                      event.kind === 'completed'
                        ? event.workRef?.executionId === ref.executionId
                        : event.agentId === ref.childSessionId,
                    ),
                  )
                : page.events;
            const finishObservation = (
              reason: 'events' | 'completed' | 'input' | 'timeout' | 'message',
            ) => ({
              reason,
              events: waitForAll ? completions : events,
              nextSeq: page.nextSeq,
              ...(dispatches ? { dispatches } : {}),
              ...(page.observation ? { observation: page.observation } : {}),
              ...(historyGap ? { historyGap: true as const } : {}),
            });
            if (waitForAll) {
              completions.push(...events.filter((event) => event.kind === 'completed'));
              if (ready) {
                if (page.events.length) continue;
                return finishObservation(ready);
              }
            } else {
              if (events.length) return finishObservation('events');
              if (ready) return finishObservation(ready);
            }
            if (targets) {
              const selected = await Promise.all(
                targets.map(async (ref) => ({
                  ref,
                  status: (await readAgent(ref)).execution.status,
                })),
              );
              if (waitForAll) dispatches = selected;
              if (
                waitForAll &&
                selected.some(({ status }) => status !== 'succeeded' && terminal.has(status))
              )
                ready = 'events';
              else if (selected.every(({ status }) => terminal.has(status))) ready = 'completed';
            } else if (duration !== 0) {
              let directoryAfter: string | undefined;
              let directoryUpper: string | undefined;
              let active = false;
              do {
                scope.signal.throwIfAborted();
                const directory = await this.options.store.listStableAgents({
                  expectedStoreId: scope.command.originStoreId,
                  sessionId: scope.command.sessionId,
                  extensionId: extension.id,
                  subjectId: scope.command.subjectId,
                  ...(directoryAfter === undefined ? {} : { afterSeq: directoryAfter }),
                  ...(directoryUpper === undefined ? {} : { upperSeq: directoryUpper }),
                });
                directoryUpper = directory.upperSeq;
                active = directory.items.some((item) => item.state !== 'idle');
                directoryAfter = directory.nextAfterSeq ?? undefined;
              } while (!active && directoryAfter !== undefined);
              if (!active) ready = 'completed';
            }
            if (ready) {
              if (!observation) return finishObservation(ready);
              // A completion can commit between the event read and the status check.
              continue;
            }
            if (run) {
              const [inputs, human] = await Promise.all([
                this.options.store.listPendingInputs({
                  expectedStoreId: scope.command.originStoreId,
                  sessionId: scope.command.sessionId,
                  kind: 'input.steer',
                  targetRunId: run.id,
                  limit: 1,
                }),
                humanScope
                  ? this.options.store.readHumanWorkState(humanScope)
                  : Promise.resolve(null),
              ]);
              const latest = human?.latestInputCommandId
                ? await this.options.store.getCommand(human.latestInputCommandId)
                : null;
              const receipt = latest?.receipt as Record<string, Json> | null;
              if (
                inputs.commands.length ||
                human?.pendingInputIds.length ||
                receipt?.applicationState === 'queued' ||
                (human &&
                  initialHuman &&
                  (human.latestInputCommandId !== initialHuman.latestInputCommandId ||
                    human.controlRevision !== initialHuman.controlRevision))
              )
                return finishObservation('input');
              if (waitForAll) {
                // Use the receiver's pending-mail scope. Completion mail belongs to the
                // original dispatch and must not wake the model on a partial success.
                let mailAfter: string | undefined;
                let mailUpper: string | undefined;
                do {
                  scope.signal.throwIfAborted();
                  const mail = await this.options.store.listAgentMessages({
                    expectedStoreId: scope.command.originStoreId,
                    sessionId: scope.command.sessionId,
                    subjectId: scope.command.subjectId,
                    runId: run.id,
                    pendingOnly: true,
                    ...(mailAfter === undefined ? {} : { afterSeq: mailAfter }),
                    ...(mailUpper === undefined ? {} : { upperSeq: mailUpper }),
                  });
                  if (
                    mail.items.some((item) => item.kind === 'message' && item.state === 'accepted')
                  )
                    return finishObservation('message');
                  mailAfter = mail.nextAfterSeq ?? undefined;
                  mailUpper = mail.upperSeq;
                } while (mailAfter !== undefined);
              }
            }
            if (Date.now() >= deadline) return finishObservation('timeout');
            if (page.events.length) continue;
            const updates = await this.options.waitForChange(
              cursor,
              scope.signal,
              Math.min(30000, deadline - Date.now()),
            );
            if (updates.length) cursor = updates.at(-1)!.cursor;
            for (const event of updates) {
              if (event.sessionId !== scope.command.sessionId) continue;
              if (!waitForAll && event.type === 'human.input_registered')
                return finishObservation('input');
              if (event.type !== 'command.accepted') continue;
              const command = await this.options.store.getCommand(event.objectId);
              const body = command?.request as Record<string, Json> | undefined;
              if (
                body &&
                (body.kind === 'input.steer' || body.kind === 'result.include') &&
                body.targetRunId === run?.id
              )
                return finishObservation('input');
            }
          }
        },
        listAgents: async (options = {}) => {
          if (Object.keys(options).some((key) => !['afterSeq', 'upperSeq', 'limit'].includes(key)))
            throw new AgentError('invalid_agent_page');
          return this.options.store.listAgentSummaries({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            extensionId: extension.id,
            subjectId: scope.command.subjectId,
            ...options,
          });
        },
        interruptAgent: async (ref, input) => {
          scope.signal.throwIfAborted();
          if (
            Object.keys(input).some((key) => !['commandId', 'targetRunId'].includes(key)) ||
            !/^[A-Za-z0-9_.-]{1,128}$/.test(input.commandId) ||
            !input.targetRunId
          )
            throw new AgentError('invalid_agent_interrupt');
          if (ref.extensionId !== extension.id || ref.sessionId !== scope.command.sessionId)
            throw new AgentError('permission_denied');
          const view = await this.options.store.getAgentSummary({
            expectedStoreId: scope.command.originStoreId,
            ref,
            subjectId: scope.command.subjectId,
          });
          if (!view.run || view.run.id !== input.targetRunId)
            throw new AgentError('input_target_changed');
          const command = await this.options.store.interruptAgent({
            expectedStoreId: scope.command.originStoreId,
            owner: scope.owner,
            sessionId: scope.command.sessionId,
            extensionId: extension.id,
            originCommandId: scope.command.id,
            parentExecutionId: executionId,
            ref,
            commandId: input.commandId,
            targetRunId: input.targetRunId,
          });
          return { commandId: command.id, status: command.status, receipt: command.receipt };
        },
        readOutput: async (ref, options = {}) => (await readOutput(ref, options)).page,
        waitForOutput: async (ref, { timeoutMs, ...options }) => {
          if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 30000)
            throw new AgentError('invalid_wait_timeout');
          const signal = scope.signal;
          signal.throwIfAborted();
          if (timeoutMs === 0) return readOutput(ref, options);
          const startedAt = Date.now();
          const origin = await this.options.store.getExecution(executionId);
          const run = origin?.runId ? await this.options.store.getRun(origin.runId) : null;
          const deadline = Math.min(startedAt + timeoutMs, run?.deadlineAt ?? Infinity);
          // Snapshot after the change cursor to include writes between the read and wait.
          let cursor = (await this.options.store.getMetadata()).lastChangeCursor;
          for (;;) {
            signal.throwIfAborted();
            const snapshot = await readOutput(ref, options);
            signal.throwIfAborted();
            if (
              snapshot.page.items.length ||
              terminal.has(snapshot.execution.status) ||
              Date.now() >= deadline
            )
              return snapshot;
            if (!this.options.waitForChange) throw new AgentError('wait_unavailable');
            while (Date.now() < deadline) {
              const events = await this.options.waitForChange(
                cursor,
                signal,
                Math.max(0, deadline - Date.now()),
              );
              const latest = events.at(-1);
              if (!latest) {
                cursor = (await this.options.store.getMetadata()).lastChangeCursor;
                break;
              }
              cursor = latest.cursor;
              if (
                events.some(
                  ({ sessionId, objectId }) =>
                    sessionId === ref.sessionId && objectId === ref.executionId,
                )
              )
                break;
            }
          }
        },
        cancel: async (ref, options = {}) => {
          await get(ref);
          await this.options.store.cancelCommand({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            commandId: options.commandId ?? crypto.randomUUID(),
            targetCommandId: ref.commandId,
            subjectId: scope.command.subjectId,
          });
        },
        waitAny,
        wait: async (ref, options = {}) => {
          const timeout = options.timeoutMs ?? 10000;
          if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 30000)
            throw new AgentError('invalid_wait_timeout');
          const deadline = Date.now() + timeout;
          for (;;) {
            const result = await waitAny(
              [ref],
              {
                ...options,
                timeoutMs: Math.max(0, Math.min(30000, deadline - Date.now())),
              },
              false,
            );
            if (result.reason === 'terminal') return result.executions[0]!;
            if (result.reason === 'timeout' || Date.now() >= deadline)
              throw new AgentError('wait_timeout');
            // Single-target wait keeps its terminal contract. Accepted input stays in the
            // ledger for the calling Tool's next safe boundary; it does not imply that
            // this already-dispatched Tool or its child has stopped. The absolute
            // deadline is retained across input and human-interaction wake-ups.
          }
        },
      } as OutputOperations,
    };
  }
  private async performOperation(
    ref: OperationRef,
    parent: StandaloneScope,
    parentExecutionId: string,
    source: Json,
    definition: ToolDefinition | JobDefinition,
    kind: 'tool' | 'job',
    resumedChild?: import('./index').JobHandle | 'activation',
  ) {
    const command = await this.options.store.getCommand(ref.commandId);
    if (!command) throw new AgentError('command_not_found');
    if (kind === 'tool' && command.status !== 'accepted') return;
    const request = command.request as { input: Json; cancellation?: string };
    const input = request.input;
    const controller = new AbortController();
    const abort = () => controller.abort(parent.signal.reason);
    const attached = request.cancellation !== 'detached';
    if (attached) parent.signal.addEventListener('abort', abort, { once: true });
    if (attached && parent.signal.aborted) abort();
    const release = this.options.live(command, parent.owner, controller);
    try {
      const scope = {
        ...parent,
        // A child operation does not inherit the original Action's prepare collector.
        captureDispatchReadSet: undefined,
        command,
        // The admitted operation retains its source checks, even if the parent accepts guidance.
        ...(command.kind === 'operation.agent' &&
        command.status === 'applied' &&
        parent.checkAcceptedChildFreshness
          ? { checkFreshness: parent.checkAcceptedChildFreshness }
          : {}),
        parentExecutionId,
        cancelWithParent: attached,
        signal: controller.signal,
      };
      if (kind === 'job') {
        if (!ref.executionId) throw new AgentError('execution_not_found');
        await this.options.execution.job(scope, {
          executionId: ref.executionId,
          definition: definition as JobDefinition,
          request: input,
          source,
          cancelWithParent: attached,
          ...(resumedChild ? { resumedChild } : {}),
        });
        await this.options.onJobSettled?.(scope, ref.executionId);
      } else
        await this.options.execution.tool(
          scope,
          definition as ToolDefinition,
          { id: ref.commandId, name: definition.id, arguments: JSON.stringify(input) },
          `action:${parentExecutionId}`,
          parentExecutionId,
          source,
        );
    } catch (error) {
      const current = await this.options.store.getCommand(command.id);
      if (current?.status === 'accepted')
        await this.options.store.rejectCommand({
          expectedStoreId: command.originStoreId,
          owner: parent.owner,
          commandId: command.id,
          reason: error instanceof AgentError ? error.code : 'operation_preparation_failed',
          needsReview: true,
        });
      throw error;
    } finally {
      release();
      parent.signal.removeEventListener('abort', abort);
    }
  }
  get operationCount(): number {
    return this.operations.size + Number(this.cleanupFailed);
  }
  get hasUnconfirmedCleanup(): boolean {
    return this.cleanupFailed;
  }
  /** Trusted recovery coordinator only: register the original operation before Loop re-entry. */
  resumeChildOperation(
    ref: OperationRef,
    parent: StandaloneScope,
    parentExecutionId: string,
    source: Json,
    definition: JobDefinition,
    resumedChild?: import('./index').JobHandle | 'activation',
    ready: Promise<void> = Promise.resolve(),
    disposeUnused?: () => Promise<void>,
  ): Promise<void> {
    if (this.operations.has(ref.commandId)) throw new AgentError('operation_already_supervised');
    const release = parent.bindings?.retain();
    const task = ready
      .then(() =>
        this.performOperation(
          ref,
          parent,
          parentExecutionId,
          source,
          definition,
          'job',
          resumedChild,
        ),
      )
      .finally(async () => {
        try {
          await release?.();
          await disposeUnused?.();
        } catch (error) {
          this.cleanupFailed = true;
          throw error;
        }
      });
    this.operations.set(ref.commandId, task);
    this.operationSessions.set(ref.commandId, parent.owner.sessionId);
    void task
      .finally(() => {
        this.operations.delete(ref.commandId);
        this.operationSessions.delete(ref.commandId);
        this.options.onActivity?.(parent.owner.sessionId);
      })
      .catch(() => {});
    return task;
  }
  async drain() {
    for (;;) {
      const tasks = [...this.operations.values()];
      if (!tasks.length) break;
      await Promise.allSettled(tasks);
    }
    if (this.cleanupFailed) throw new AgentError('shutdown_cleanup_unconfirmed');
  }
}
