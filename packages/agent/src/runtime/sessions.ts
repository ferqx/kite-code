import { assertContextSource, type ContextSource } from '../context';
import { type PublicForkInput, prepareNamespaceFork } from '../extensions/fork-preparation';
import type { ExtensionHost } from '../extensions/host';
import type { Store } from '../storage/port';
import { AgentError } from '../storage/types';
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

export async function answerInteraction(
  this: AgentRuntime,
  input: Parameters<Store['answerInteraction']>[0],
) {
  const receipt = await this.options.store.answerInteraction(input);
  const detail = receipt.receipt as { deliveryCommandId?: string };
  if (detail?.deliveryCommandId) this.schedule(input.presentationSessionId);
  return receipt;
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

export function hasWorktreeCreation(
  this: AgentRuntime,
  input: Parameters<Store['hasWorktreeCreation']>[0],
) {
  return this.options.store.hasWorktreeCreation(input);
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
  const reads = this.options.conversationReads;
  if (input.executionId && input.rootSessionId && reads?.readChildExecution)
    return reads.readChildExecution(input);
  const store =
    input.executionId && input.rootSessionId && reads ? await reads.children() : this.options.store;
  const page = await store.listBackgroundExecutions(input);
  if (!input.executionId && page.items.some((item) => item.childSession)) {
    // Start both child readers before the user selects a row. Never delay the list.
    void this.options.conversationReads?.children().catch(() => {});
  }
  return page;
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

export {
  listMessageChanges,
  publicAgentMailMessage,
  publicHumanInputMessage,
  publicMessage,
  readConversationWindow,
} from './conversation-observation';

export async function conversationReader(this: AgentRuntime, sessionId: string) {
  return this.options.conversationReads?.forSession(sessionId) ?? this.options.store;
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
  if (
    this.options.conversationReads &&
    state.executions.some((execution) => execution.childSessionId)
  )
    void this.options.conversationReads.children().catch(() => {});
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
