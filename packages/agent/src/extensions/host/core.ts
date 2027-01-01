import { createHash } from 'node:crypto';
import { type SourceRequest, skillKnowledgeModelContent } from '../../context';
import { coveredShellReceipts } from '../../covered-shell-receipts';
import type { StandaloneScope, ToolScope } from '../../execution';
import { browserContinuationSource, isBrowserRevocation } from '../../execution/host-control';
import { canonicalJson, semanticDigest } from '../../json';
import { InputSchemaCompiler } from '../../schema-cache';
import {
  AgentError,
  type CommandRecord,
  type Json,
  type OperationRef,
  type OwnerRef,
} from '../../storage/types';
import type {
  ActionContext,
  Extension,
  JobDefinition,
  ReadContext,
  ToolDefinition,
} from '../index';
import * as actionOps from './action';
import { type DispatchCapture, type ExtensionHostOptions, json, type ReadStamp } from './contracts';
import * as readOps from './read';

/** Trusted host facade: extension handlers receive only scoped data and finite operations. */
export class ExtensionHost {
  readonly validator = new InputSchemaCompiler();
  readonly extensions = new Map<string, Extension>();
  readonly operations = new Map<string, Promise<void>>();
  readonly operationSessions = new Map<string, string>();
  readonly cleanupFailures = new Set<string>();
  readonly forkReaderClosers = new WeakMap<ReadContext, () => void>();
  readonly forkViewRefs = new WeakMap<ReadContext, Map<string, () => Promise<void>>>();
  readonly jobs = new Map<string, JobDefinition>();
  readonly options: ExtensionHostOptions;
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
  readContext(...args: Parameters<typeof readOps.readContext>) {
    return readOps.readContext.call(this, ...args);
  }

  conditionContext(...args: Parameters<typeof readOps.conditionContext>) {
    return readOps.conditionContext.call(this, ...args);
  }

  readCompactedDecisionEvidence(...args: Parameters<typeof readOps.readCompactedDecisionEvidence>) {
    return readOps.readCompactedDecisionEvidence.call(this, ...args);
  }

  contextSources(...args: Parameters<typeof readOps.contextSources>) {
    return readOps.contextSources.call(this, ...args);
  }

  contextSourcesBatch(...args: Parameters<typeof readOps.contextSourcesBatch>) {
    return readOps.contextSourcesBatch.call(this, ...args);
  }

  initializationContext(...args: Parameters<typeof readOps.initializationContext>) {
    return readOps.initializationContext.call(this, ...args);
  }

  query(...args: Parameters<typeof readOps.query>) {
    return readOps.query.call(this, ...args);
  }

  checkFreshness(...args: Parameters<typeof readOps.checkFreshness>) {
    return readOps.checkFreshness.call(this, ...args);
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
    mode?:
      | 'live-control'
      | { hook: 'beforeRun' | 'beforeRunComplete'; originCommandId: string; runId: string | null },
    reviewer?: {
      readonly runId: string;
      readonly context: Json;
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
      (definition.runControl === true && definition.resources?.slot)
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
          ...(typeof mode === 'object' && { lifecycle: mode }),
          ...(isBrowserRevocation(definition, request.input) && { hostRevocation: true }),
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
      ![
        'builtin.files',
        'builtin.skills',
        'builtin.shell',
        'builtin.planning',
        'builtin.visualize',
      ].includes(extension.id) ||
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
        // A visual retry guard only concerns decisions in this Run. A Fork
        // includes older Tool messages whose executions belong to its source.
        // Never pass their IDs to the current Session's receipt reader.
        if (extension.id === 'builtin.visualize') {
          const original = await this.options.store.getExecution(id);
          if (original?.sessionId !== command.sessionId || original.runId !== scope.run.id)
            continue;
        }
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
                  // A verified prior turn can remain in the frozen request after its
                  // live source has left this Run. Require the exact host projection.
                  (captured || (message.role === 'user' && message.content === projected)) &&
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
      ...(extension.id === 'builtin.shell' && definition.id === 'shell.read'
        ? {
            readCoveredShellPosition: async (operationId: string) => {
              const { request } = await decisionInput();
              const compressionId = request.messages.find(
                (m) =>
                  m.role === 'user' &&
                  m.sourceIds?.length === 1 &&
                  m.sourceIds[0]?.startsWith('compression-'),
              )?.sourceIds?.[0];
              if (!compressionId) return;
              const covered = await coveredShellReceipts(this.options.store, {
                expectedStoreId: command.originStoreId,
                sessionId: command.sessionId,
                subjectId: command.subjectId,
                selectionId: scope.run.contextSelectionId,
                compressionId,
                operationId,
              });
              return covered?.position;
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
  actionContext(...args: Parameters<typeof actionOps.actionContext>) {
    return actionOps.actionContext.call(this, ...args);
  }

  async performOperation(
    ref: OperationRef,
    parent: StandaloneScope,
    parentExecutionId: string,
    source: Json,
    definition: ToolDefinition | JobDefinition,
    kind: 'tool' | 'job',
    resumedChild?: import('../index').JobHandle | 'activation',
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
    return this.operations.size + this.cleanupFailures.size;
  }
  hasUnconfirmedCleanup(rootSessionId?: string): boolean {
    return rootSessionId === undefined
      ? this.cleanupFailures.size > 0
      : this.cleanupFailures.has(rootSessionId);
  }
  /** Trusted recovery coordinator only: register the original operation before Loop re-entry. */
  resumeChildOperation(
    ref: OperationRef,
    parent: StandaloneScope,
    parentExecutionId: string,
    source: Json,
    definition: JobDefinition,
    resumedChild?: import('../index').JobHandle | 'activation',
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
          this.cleanupFailures.add(parent.owner.sessionId);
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
    if (this.cleanupFailures.size) throw new AgentError('shutdown_cleanup_unconfirmed');
  }
}
