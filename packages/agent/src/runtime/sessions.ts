import { assertContextSource, type ContextSource } from '../context';
import { type PublicForkInput, prepareNamespaceFork } from '../extensions/fork-preparation';
import type { ExtensionHost } from '../extensions/host';
import { canonicalJson } from '../json';
import type { Store } from '../storage/port';
import {
  AgentError,
  type CommandRecord,
  type ExecutionRecord,
  type Json,
  type MessageRecord,
} from '../storage/types';
import { freeze, type SessionShell, writeWithSessionShell } from './contracts';
import type { AgentRuntime } from './core';

export async function deleteSession(
  this: AgentRuntime,
  input: Parameters<Store['deleteSession']>[0],
) {
  const result = await this.options.store.deleteSession(input);
  await this.observeOwnedCancellation();
  return result;
}

export async function removeWorkspace(
  this: AgentRuntime,
  input: Parameters<Store['removeWorkspace']>[0],
) {
  const receipt = await this.options.store.removeWorkspace(input);
  await this.observeOwnedCancellation();
  return receipt;
}

export function getWorkspaceRemoval(
  this: AgentRuntime,
  input: Parameters<Store['getWorkspaceRemoval']>[0],
) {
  return this.options.store.getWorkspaceRemoval(input);
}

export function getMessageOrigin(
  this: AgentRuntime,
  input: Parameters<Store['getMessageOrigin']>[0],
) {
  return this.options.store.getMessageOrigin(input);
}

export async function forkSession(
  this: AgentRuntime,
  input: PublicForkInput,
  desktopShell?: SessionShell,
) {
  if (
    Object.keys(input).some(
      (key) =>
        ![
          'expectedStoreId',
          'commandId',
          'subjectId',
          'sourceSessionId',
          'expectedContextSelectionId',
          'boundary',
          'desktop',
          'newSessionId',
          'title',
        ].includes(key),
    )
  )
    throw new AgentError('invalid_fork');
  if (await this.options.store.getCommand(input.commandId))
    return writeWithSessionShell(desktopShell, (shell) =>
      this.options.store.forkSession(input, shell),
    );
  const namespacePlan = await prepareNamespaceFork(this.options.store, this.extensions, input, {
    readModelInput: (scope) => this.readModelInput(scope),
    readModelOutput: (scope) => this.readModelOutput(scope),
    readArtifact: (scope) => this.readArtifact(scope),
  });
  const prepared = { ...input, ...(namespacePlan ? { namespacePlan } : {}) };
  return writeWithSessionShell(desktopShell, (shell) =>
    this.options.store.forkSession(prepared, shell),
  );
}

export async function includeResult(
  this: AgentRuntime,
  input: Parameters<Store['includeResult']>[0],
) {
  const result = await this.options.store.includeResult(input);
  if (result.command.status === 'accepted') this.schedule(input.sessionId);
  return result;
}

export function answerInteraction(
  this: AgentRuntime,
  input: Parameters<Store['answerInteraction']>[0],
) {
  return this.options.store.answerInteraction(input);
}

export function getWorkspace(this: AgentRuntime, id: string) {
  return this.options.store.getWorkspace(id);
}

export function listSessionExecutionRoots(
  this: AgentRuntime,
  input: Parameters<Store['listSessionExecutionRoots']>[0],
) {
  return this.options.store.listSessionExecutionRoots(input);
}

export function getSessionExecutionRoot(
  this: AgentRuntime,
  input: Parameters<Store['getSessionExecutionRoot']>[0],
) {
  return this.options.store.getSessionExecutionRoot(input);
}

export function getSessionExecutionRootPreparation(
  this: AgentRuntime,
  input: Parameters<Store['getSessionExecutionRootPreparation']>[0],
) {
  return this.options.store.getSessionExecutionRootPreparation(input);
}

export function prepareSessionExecutionRoot(
  this: AgentRuntime,
  input: Parameters<Store['prepareSessionExecutionRoot']>[0],
) {
  return this.options.store.prepareSessionExecutionRoot(input);
}

export function listWorkspaces(
  this: AgentRuntime,
  options?: Parameters<Store['listWorkspaces']>[0],
) {
  return this.options.store.listWorkspaces(options);
}

export function createSession(
  this: AgentRuntime,
  input: Parameters<Store['createSession']>[0],
  desktopShell?: SessionShell,
) {
  return writeWithSessionShell(desktopShell, (shell) =>
    this.options.store.createSession(input, shell),
  );
}

export async function sessionProjectInstructions(
  this: AgentRuntime,
  input: Omit<Parameters<Store['sessionProjectInstructions']>[0], 'initialize'>,
  capture: () => Promise<ContextSource[]>,
): Promise<ContextSource[]> {
  const saved = await this.options.store.sessionProjectInstructions(input);
  if (saved) return saved;
  const initialize = await capture();
  for (const source of initialize) {
    assertContextSource(source);
    if (
      source.kind !== 'project_instruction' ||
      source.role !== 'system' ||
      source.placement !== undefined ||
      !['AGENTS.md', 'CLAUDE.md'].some(
        (name) => source.id === `project:${input.workspaceId}:${name}`,
      )
    )
      throw new AgentError('context_source_invalid');
  }
  const initialized = await this.options.store.sessionProjectInstructions({
    ...input,
    initialize,
  });
  if (!initialized) throw new AgentError('context_source_unavailable');
  return initialized;
}

export function reserveStartupWorktree(
  this: AgentRuntime,
  input: Parameters<Store['reserveStartupWorktree']>[0],
  desktopShell?: SessionShell,
) {
  return writeWithSessionShell(desktopShell, (shell) =>
    this.options.store.reserveStartupWorktree(input, shell),
  );
}

export function getStartupWorktree(
  this: AgentRuntime,
  input: Parameters<Store['getStartupWorktree']>[0],
) {
  return this.options.store.getStartupWorktree(input);
}

export function listStartupWorktrees(
  this: AgentRuntime,
  input: Parameters<Store['listStartupWorktrees']>[0],
) {
  return this.options.store.listStartupWorktrees(input);
}

export function isAcceptedStartupWorktreeRoot(
  this: AgentRuntime,
  input: Parameters<Store['isAcceptedStartupWorktreeRoot']>[0],
) {
  return this.options.store.isAcceptedStartupWorktreeRoot(input);
}

export function admitStartupWorktree(
  this: AgentRuntime,
  input: Parameters<Store['admitStartupWorktree']>[0],
) {
  return this.options.store.admitStartupWorktree(input);
}

export function advanceStartupWorktree(
  this: AgentRuntime,
  input: Parameters<Store['advanceStartupWorktree']>[0],
) {
  return this.options.store.advanceStartupWorktree(input);
}

export async function commitStartupWorktree(
  this: AgentRuntime,
  input: Parameters<Store['commitStartupWorktree']>[0],
) {
  if (this.closing) throw new AgentError('runtime_draining');
  const attempt = await this.options.store.commitStartupWorktree(input);
  if ('local' in input && !input.local.input) return attempt;
  const command = await this.options.store.getCommand(
    'local' in input ? input.local.commandId : attempt.commandId,
  );
  if (command) await this.scheduleAcceptedCommand(command);
  return attempt;
}

export async function cancelStartupWorktree(
  this: AgentRuntime,
  input: Parameters<Store['cancelStartupWorktree']>[0],
) {
  const attempt = await this.options.store.cancelStartupWorktree(input);
  if (attempt.state === 'accepted') await this.observeOwnedCancellation();
  return attempt;
}

export async function cleanupStartupWorktreeWorkingInputs(
  this: AgentRuntime,
  input: Parameters<Store['getStartupWorktreeWorkingInputs']>[0],
) {
  const inputs = await this.options.store.getStartupWorktreeWorkingInputs(input);
  if (!inputs.length) return;
  const attempt = await this.options.store.getStartupWorktree(input);
  const io = this.options.workingInputFiles;
  if (
    attempt?.state !== 'cleaning' ||
    attempt.ownerId !== input.ownerId ||
    !attempt.identity ||
    !attempt.targetUri ||
    !io?.cleanupStartup
  )
    throw new AgentError('input_preparation_scope_denied');
  await io.cleanupStartup({
    rootUri: attempt.targetUri,
    rootIdentity: { device: attempt.identity.dev, inode: attempt.identity.ino },
    inputs,
  });
}

export async function listBackgroundExecutions(
  this: AgentRuntime,
  input: Parameters<Store['listBackgroundExecutions']>[0],
) {
  const store =
    input.executionId && input.rootSessionId && this.options.conversationReads
      ? await this.options.conversationReads.children()
      : this.options.store;
  return store.listBackgroundExecutions(input);
}

export function listSessionDirectory(
  this: AgentRuntime,
  input: Parameters<Store['listSessionDirectory']>[0],
) {
  return this.options.store.listSessionDirectory(input);
}

export function listWorkspaceDirectory(
  this: AgentRuntime,
  input: Parameters<Store['listWorkspaceDirectory']>[0],
) {
  return this.options.store.listWorkspaceDirectory(input);
}

export function listSessions(this: AgentRuntime, options?: Parameters<Store['listSessions']>[0]) {
  return this.options.store.listSessions(options);
}

export async function getCommand(this: AgentRuntime, id: string, mode?: 'wait') {
  const command = await this.options.store.getCommand(id, mode);
  const dispatchFailure =
    command?.status === 'accepted' ? this.dispatchFailures.get(command.sessionId) : undefined;
  return command && dispatchFailure ? { ...command, dispatchFailure } : command;
}

export async function getRun(this: AgentRuntime, id: string) {
  return this.options.store.getRun(id);
}

export async function readRunExtensionRecord(
  this: AgentRuntime,
  input: {
    sessionId: string;
    runId: string;
    extensionId: string;
    key: string;
  },
): Promise<import('../storage/types').ExtensionRecord | null> {
  const run = await this.options.store.getRun(input.runId);
  const metadata = await this.options.store.getMetadata();
  const configuration = run?.configuration as { extensions?: { id: string }[] } | undefined;
  if (
    !run ||
    run.sessionId !== input.sessionId ||
    run.originStoreId !== metadata.storeId ||
    !configuration?.extensions?.some((extension) => extension.id === input.extensionId) ||
    !input.key ||
    input.key.length > 256
  )
    throw new AgentError('run_extension_read_scope_denied');
  const record = await this.options.store.getExtensionRecord(input);
  if (record && (record.originStoreId !== metadata.storeId || record.forkProvenance))
    throw new AgentError('run_extension_read_scope_denied');
  return freeze(structuredClone(record));
}

export function getExecution(this: AgentRuntime, id: string) {
  return this.options.store.getExecution(id);
}

export function listExecutionOutput(
  this: AgentRuntime,
  input: Parameters<Store['listExecutionOutput']>[0],
) {
  return this.options.store.listExecutionOutput(input);
}

export async function listMessages(
  this: AgentRuntime,
  id: string,
  options?: Parameters<Store['listMessages']>[1],
) {
  const store = await this.conversationReader(id);
  return Promise.all(
    (await store.listMessages(id, options)).map((message) => this.publicMessage(message)),
  );
}

export async function listMessageChanges(
  this: AgentRuntime,
  input: Parameters<Store['listMessageChanges']>[0],
  signal?: AbortSignal,
) {
  const store = await this.conversationReader(input.sessionId);
  const page = await store.listMessageChanges(input, signal);
  signal?.throwIfAborted();
  return {
    ...page,
    messages: await Promise.all(page.messages.map((message) => this.publicMessage(message))),
  };
}

export async function readConversationWindow(
  this: AgentRuntime,
  input: Parameters<Store['readConversationWindow']>[0],
  signal?: AbortSignal,
) {
  const { humanInputModels, ...window } = await (
    this.options.conversationReads ?? this.options.store
  ).readConversationWindow(input, signal);
  signal?.throwIfAborted();
  const sources = new Map(humanInputModels.map((execution) => [execution.id, execution]));
  return {
    ...window,
    messages: await Promise.all(
      window.messages.map((message) =>
        this.publicMessage(message, sources.get(message.sourceIds?.[0] ?? '') ?? null),
      ),
    ),
  };
}

export async function conversationReader(this: AgentRuntime, sessionId: string) {
  return this.options.conversationReads?.forSession(sessionId) ?? this.options.store;
}

export async function publicMessage(
  this: AgentRuntime,
  message: MessageRecord,
  known?: ExecutionRecord | null,
) {
  return this.publicAgentMailMessage(await this.publicHumanInputMessage(message, known));
}

/** Resolve presentation from the original mailbox receipt, without publishing another input. */
export async function publicAgentMailMessage(
  this: AgentRuntime,
  message: MessageRecord,
): Promise<MessageRecord> {
  if (message.role !== 'user') return message;
  const candidates = new Set(message.sourceIds ?? []);
  // This only locates a candidate. Its real Command and receipt establish identity below.
  if (message.id.startsWith('agent-mail-')) candidates.add(message.id.slice('agent-mail-'.length));
  for (const id of candidates) {
    const internalReceipt =
      message.id === `agent-mail-${id}` &&
      message.sourceIds?.length === 1 &&
      message.sourceIds[0] === id &&
      message.contextSelectionId !== undefined;
    const unavailable: MessageRecord = {
      ...message,
      role: 'system',
      content: 'Agent 消息暂不可读，无法核实原始接收记录。',
    };
    let command: CommandRecord | null;
    try {
      command = await this.options.store.getCommand(id);
    } catch {
      if (internalReceipt) return unavailable;
      continue;
    }
    if (command?.kind !== 'agent.message') {
      if (internalReceipt) return unavailable;
      continue;
    }
    if (!message.runId) return unavailable;
    try {
      const storeId = (await this.options.store.getMetadata()).storeId;
      const mail = await this.options.store.getAgentMessage({
        expectedStoreId: storeId,
        sessionId: message.sessionId,
        subjectId: command.subjectId,
        messageId: command.id,
      });
      if (
        mail?.kind !== 'message' ||
        mail.state !== 'received' ||
        mail.originStoreId !== storeId ||
        command.originStoreId !== storeId ||
        mail.receivedMessageId !== message.id ||
        mail.targetSessionId !== message.sessionId ||
        mail.receivedRunId !== message.runId ||
        mail.receivedContextSelectionId !== message.contextSelectionId ||
        message.sourceIds?.length !== 1 ||
        message.sourceIds[0] !== mail.id ||
        command.sessionId !== mail.sourceSessionId
      )
        return unavailable;
      const sender = await this.options.store.getExecution(mail.sourceExecutionId);
      const source = await this.options.store.getSession(mail.sourceSessionId);
      const target = await this.options.store.getSession(mail.targetSessionId);
      const run = await this.options.store.getRun(message.runId);
      const origin = sender && (await this.options.store.getCommand(sender.originCommandId));
      if (
        sender?.kind !== 'tool' ||
        sender.status !== 'succeeded' ||
        sender.sessionId !== mail.sourceSessionId ||
        sender.originStoreId !== storeId ||
        !source ||
        !target ||
        source.rootSessionId !== target.rootSessionId ||
        source.workspaceId !== target.workspaceId ||
        (source.parentSessionId !== target.id && target.parentSessionId !== source.id) ||
        !run ||
        run.sessionId !== target.id ||
        run.originStoreId !== storeId ||
        run.contextSelectionId !== mail.receivedContextSelectionId ||
        !origin ||
        origin.originStoreId !== storeId ||
        origin.subjectId !== command.subjectId ||
        origin.sessionId !== source.id ||
        command.rootWorkCommandId !== sender.rootWorkCommandId ||
        command.rootWorkSeq !== sender.rootWorkSeq ||
        (command.request as { sourceExecutionId?: string }).sourceExecutionId !== sender.id
      )
        return unavailable;
      const projected: MessageRecord = {
        ...message,
        role: 'system',
        content: 'Agent 消息正文暂不可读。',
        agentMessage: {
          messageId: mail.id,
          sourceSessionId: source.id,
          sourceExecutionId: sender.id,
          name: source.title,
          contentComplete: false,
        },
      };
      try {
        if (
          !this.options.artifacts ||
          mail.body.storeId !== storeId ||
          mail.body.sessionId !== source.id ||
          mail.body.subjectId !== command.subjectId ||
          mail.body.scope.kind !== 'execution' ||
          mail.body.scope.id !== sender.id
        )
          return projected;
        const original = await this.options.store.getArtifactReference({
          expectedStoreId: storeId,
          refId: mail.body.id,
          sessionId: source.id,
          subjectId: command.subjectId,
          scope: mail.body.scope,
        });
        if (
          !original ||
          canonicalJson(original as unknown as Json) !== canonicalJson(mail.body as unknown as Json)
        )
          return projected;
        const bytes = await this.options.artifacts.read({
          expectedStoreId: storeId,
          refId: original.id,
          sessionId: original.sessionId,
          subjectId: original.subjectId,
          scope: original.scope,
        });
        return {
          ...projected,
          content: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
          agentMessage: { ...projected.agentMessage!, contentComplete: true },
        };
      } catch {
        return projected;
      }
    } catch {
      return unavailable;
    }
  }
  return message;
}

export async function publicHumanInputMessage(
  this: AgentRuntime,
  message: import('../storage/types').MessageRecord,
  known?: ExecutionRecord | null,
) {
  if (message.role !== 'assistant' || message.sourceIds?.length !== 1) return message;
  const execution =
    known === undefined ? await this.options.store.getExecution(message.sourceIds[0]!) : known;
  const marker = (
    execution?.decisionSource as {
      humanInputInterpretation?: { inputCommandId?: string; inputDigest?: string };
    } | null
  )?.humanInputInterpretation;
  if (
    !marker?.inputCommandId ||
    !marker.inputDigest ||
    execution?.sessionId !== message.sessionId ||
    execution.runId !== message.runId
  )
    return message;
  const raw = await this.options.store.getCommand(marker.inputCommandId);
  if (
    raw?.kind !== 'human.input' ||
    raw.requestDigest !== marker.inputDigest ||
    raw.sessionId !== message.sessionId ||
    raw.originStoreId !== execution.originStoreId
  )
    return message;
  const observation = (
    raw.receipt as {
      observation?: {
        executionId?: string;
        messageId?: string;
        answer?: string | null;
        clarification?: string | null;
      };
    }
  ).observation;
  const exact = observation?.executionId === execution.id && observation.messageId === message.id;
  // The original Model response remains available in its exact inspector and
  // stored history. Ordinary conversation displays the bounded human answer.
  const content = exact
    ? observation.clarification || observation.answer || '输入关联已记录。'
    : message.status === 'incomplete'
      ? '正在核实这条输入与原工作的关联…'
      : '输入解释已保存，等待核实原输入的关联。';
  return { ...message, content, modelOutput: undefined };
}

export async function getChanges(this: AgentRuntime, input: Parameters<Store['getChanges']>[0]) {
  const events = await this.options.conversationReads?.events();
  return (events ?? this.options.store).getChanges(input);
}

export async function getEventWatermark(this: AgentRuntime) {
  const events = await this.options.conversationReads?.events();
  return (events ?? this.options.store).getMetadata();
}

export async function getView(
  this: AgentRuntime,
  id: string,
  options?: { includeMessages?: false },
): Promise<
  Awaited<ReturnType<Store['getView']>> & {
    compressionProgress?: {
      runId: string;
      originStoreId: string;
      executionId?: string;
      phase: 'preparing' | 'summarizing' | 'validating';
    };
  }
> {
  // The Store snapshot and public projection cross awaits. Preserve the hot
  // observation at entry so publication cannot leave an older snapshot with
  // neither its in-flight row nor the just-committed compression Message.
  const enteringProgress = this.compressionProgress.get(id);
  const observedProgress = enteringProgress && { ...enteringProgress };
  const original = await (await this.conversationReader(id)).getView(id, options);
  if (options?.includeMessages === false)
    return this.withCompressionProgress(
      original,
      observedProgress ?? this.compressionProgress.get(id),
    );
  const executions = new Map(original.executions.map((execution) => [execution.id, execution]));
  const view = {
    ...original,
    messages: await Promise.all(
      original.messages.map((message) => {
        const execution =
          message.sourceIds?.length === 1 ? executions.get(message.sourceIds[0]!) : undefined;
        return this.publicMessage(message, execution);
      }),
    ),
  };
  return this.withCompressionProgress(view, observedProgress ?? this.compressionProgress.get(id));
}

export async function getSessionState(this: AgentRuntime, id: string) {
  const entering = this.compressionProgress.get(id);
  const progress = entering && { ...entering };
  const state = await (await this.conversationReader(id)).getSessionState(id);
  return this.withCompressionProgress(state, progress ?? this.compressionProgress.get(id));
}

export async function listSessionHistoryEntries(
  this: AgentRuntime,
  id: string,
  upperSeq: string,
  afterSeq: string,
) {
  return (await this.conversationReader(id)).listSessionHistoryEntries(id, upperSeq, afterSeq);
}

export function getSession(this: AgentRuntime, id: string) {
  return this.options.store.getSession(id);
}

export function readWorkEligibility(
  this: AgentRuntime,
  input: Parameters<Store['readHumanWorkEligibility']>[0],
) {
  return this.options.store.readHumanWorkEligibility(input);
}

export function getExtensionCatalogue(this: AgentRuntime) {
  return this.extensionHost.catalogue();
}

export function queryExtension(this: AgentRuntime, input: Parameters<ExtensionHost['query']>[0]) {
  return this.extensionHost.query(input);
}

export function startDesktopRecovery(this: AgentRuntime, subjectId: string): void {
  if (this.closing || this.startupRecovery) return;
  this.schedulePendingTurnContexts();
  this.startupRecovery = this.recoverDesktopWork(subjectId).finally(() => {
    this.startupRecovery = undefined;
  });
  void this.startupRecovery.catch(() => {});
}
