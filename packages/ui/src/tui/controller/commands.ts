import {
  ClientError,
  type Command,
  type FollowUpCommandRequest,
  type Interaction,
  interactionAttachment,
  type Message,
  requiresInteractionAttachment,
  type StartCommandRequest,
  type SteerCommandRequest,
} from '@kite-ai/client';
import { interactionKey } from '../cards';
import { parseTuiCommand } from '../commands';
import {
  jobStopReceipt,
  originalJob,
  readChildLog,
  readJobOutput,
  type TuiJobStop,
  type TuiJobTarget,
} from '../executions';
import type { TuiLoadedTextExport } from '../export';
import {
  currentActivityVerified,
  freezeIntent,
  interactionAnswer,
  record,
  tuiModelOutputReadKey,
} from './contracts';
import type { TuiController } from './core';

export async function routeCommand(this: TuiController, text: string) {
  const commandSession = this.value.sessionId;
  const commandDraftVersion = commandSession ? (this.draftVersions.get(commandSession) ?? 0) : 0;
  const commandScope = this.draftScope();
  let storedCommandVersion: number | undefined;
  try {
    if (commandScope) storedCommandVersion = this.port.drafts?.version(commandScope);
  } catch {
    this.draftUnavailable('tui_draft_storage_unavailable');
  }
  const consumeCommand = () => {
    if (
      !commandSession ||
      this.drafts.get(commandSession) !== text ||
      (this.draftVersions.get(commandSession) ?? 0) !== commandDraftVersion
    )
      return;
    if (this.port.drafts) {
      try {
        if (
          !commandScope ||
          storedCommandVersion === undefined ||
          !this.port.drafts.accepted(commandScope, storedCommandVersion)
        )
          return;
      } catch {
        this.draftUnavailable('tui_draft_storage_unavailable');
        return;
      }
    }
    this.drafts.set(commandSession, '');
    this.draftVersions.set(commandSession, commandDraftVersion + 1);
    if (this.value.sessionId === commandSession) this.publish({ draft: '' });
  };
  const promptToken = /^\/(mcp__[^\s]+)$/.exec(text.trim());
  if (promptToken && this.port.mcp?.readDirectory) {
    if (this.selectingMcpPrompt || this.busy || this.value.stale) return;
    this.selectingMcpPrompt = true;
    try {
      const registry = await this.refreshMcpPromptCommands(),
        candidate = registry?.get(promptToken[1]!);
      if (
        this.value.sessionId !== commandSession ||
        !commandSession ||
        (this.draftVersions.get(commandSession) ?? 0) !== commandDraftVersion
      )
        return;
      if (!candidate) {
        this.publish({ error: 'mcp_prompt_unavailable' });
        return;
      }
      const previous = this.value.mcpPromptSelections ?? [];
      this.publish({
        mcpPromptSelections: [
          ...previous,
          { id: (previous.at(-1)?.id ?? 0) + 1, command: candidate.command },
        ],
      });
      consumeCommand();
    } finally {
      this.selectingMcpPrompt = false;
    }
    return;
  }
  let command: ReturnType<typeof parseTuiCommand>;
  try {
    command = parseTuiCommand(text);
  } catch (error) {
    this.publish({ error: error instanceof Error ? error.message : 'invalid_tui_command' });
    return;
  }
  if (command.kind === 'plan') {
    if (command.task) await this.sendTask(command.task, true);
    else {
      this.togglePlanning();
      consumeCommand();
    }
    return;
  }
  if (command.kind === 'background') {
    consumeCommand();
    this.openExecutions(command.id);
    if (!this.port.executions) return;
    if (command.action === 'stop') await this.stopJob(command.id!);
    else if (command.action === 'output') await this.readExecution(command.id!, false);
    else if (command.action === 'child') await this.readExecution(command.id!, true);
    return;
  }
  if (command.kind === 'drafts' || command.kind === 'draft') {
    if (!this.port.drafts) {
      this.draftUnavailable('tui_draft_storage_unavailable');
      return;
    }
    try {
      const saved = this.port.drafts.flush();
      const fragments: { text: string; label?: boolean }[] = [];
      const label = (text: string) => fragments.push({ text, label: true });
      const raw = (text: string) => fragments.push({ text });
      if (!saved) {
        label('Local draft save failed; showing durable disk versions only');
        raw('\n');
      }
      if (command.kind === 'drafts') {
        const rows = this.port.drafts.list();
        if (!rows.length) label('No saved drafts');
        for (const [index, row] of rows.entries()) {
          if (index) raw('\n');
          raw(row.id);
          label(' · Store ');
          raw(row.storeId);
          label(' · Workspace ');
          raw(row.workspaceId);
          label(' · Session ');
          raw(row.sessionId);
          label(' · revision ');
          raw(String(row.revision));
        }
      } else {
        const row = await this.port.drafts.original(command.id);
        label('Original draft ');
        raw(row.id);
        label(' · association ');
        raw(row.association);
        raw('\n' + row.text);
      }
      this.publish({
        notice: fragments.map((part) => part.text).join(''),
        noticeFragments: fragments,
      });
    } catch {
      this.draftUnavailable('tui_draft_storage_unavailable');
    }
    return;
  }
  let snapshot = this.value.snapshot;
  const management = this.port.management;
  if (command.kind === 'clear') {
    this.clearDisplay();
    consumeCommand();
    return;
  }
  if (command.kind === 'recovery') {
    await this.openRecovery();
    consumeCommand();
    return;
  }
  if (command.kind === 'management_requests') {
    this.openManagementRequests();
    consumeCommand();
    return;
  }
  if (command.kind === 'theme' || command.kind === 'language') {
    this.openPreferences(command.kind);
    consumeCommand();
    return;
  }
  if (command.kind === 'permissions') {
    await this.openPermissions();
    consumeCommand();
    return;
  }
  if (command.kind === 'help') {
    this.publish({
      panel: 'help',
      notice:
        '/plan [task] /background [stop|output|child <Job ID>] /theme /language /model /effort /new /resume /drafts /draft <id> /permissions /status /skills /mcp /clear /export /context /context requests /rewind /compact [focus] /compact reset /session rename <title> /session delete confirm /session fork <title> /exit',
    });
    consumeCommand();
    return;
  }
  if (command.kind === 'effort') {
    await this.openModels('effort');
    consumeCommand();
    return;
  }
  if (command.kind === 'model') {
    await this.openModels();
    consumeCommand();
    return;
  }
  if (command.kind === 'mcp') {
    await this.openMcp();
    consumeCommand();
    return;
  }
  if (command.kind === 'resume') {
    this.publish({ chooserRequested: true });
    consumeCommand();
    return;
  }
  if (command.kind === 'export') {
    await this.exportLoadedText();
    return;
  }
  if (command.kind === 'export_image') {
    const writer = this.port.exportImage;
    if (
      !commandSession ||
      !writer ||
      this.disposed ||
      this.value.snapshot?.view.session.id !== commandSession ||
      this.value.stale
    ) {
      this.publish({ error: 'Image export unavailable' });
      return;
    }
    const generation = this.generation;
    const read = this.reading();
    const current = () =>
      !read.signal.aborted &&
      generation === this.generation &&
      this.value.sessionId === commandSession;
    this.publish({ notice: undefined, error: undefined });
    try {
      const { path } = await writer(commandSession, command.name, read.signal);
      if (current()) {
        this.publish({
          notice: `Exported image: ${path}`,
          noticeFragments: [{ text: 'Exported image:', label: true }, { text: ` ${path}` }],
          error: undefined,
        });
        consumeCommand();
      }
    } catch {
      if (current())
        this.publish({
          error: 'Image export failed. Check the filename and available disk space.',
        });
    } finally {
      this.reads.delete(read);
    }
    return;
  }
  if (command.kind === 'status') {
    await this.openStatus();
    consumeCommand();
    return;
  }
  if (command.kind === 'skills') {
    await this.openSkills();
    consumeCommand();
    return;
  }
  if (command.kind === 'exit' && management) {
    const isTypedCommand =
      !!commandSession &&
      this.drafts.get(commandSession) === text &&
      (this.draftVersions.get(commandSession) ?? 0) === commandDraftVersion;
    // Consume this exact control command before the host flushes unsent text.
    // Otherwise '/exit' itself competes with another UI's saved empty draft.
    consumeCommand();
    const consumed =
      isTypedCommand &&
      this.drafts.get(commandSession!) === '' &&
      this.draftVersions.get(commandSession!) === commandDraftVersion + 1;
    if (isTypedCommand && !consumed) {
      this.draftUnavailable('tui_draft_save_failed_exit_blocked');
      return;
    }
    let exited = false;
    try {
      exited = management.quit() !== false;
    } finally {
      // A blocked exit retains its control command only if no newer edit or
      // scope switch occurred. Independent user text was never consumed.
      if (
        !exited &&
        consumed &&
        this.value.sessionId === commandSession &&
        this.drafts.get(commandSession!) === '' &&
        this.draftVersions.get(commandSession!) === commandDraftVersion + 1 &&
        JSON.stringify(this.draftScope()) === JSON.stringify(commandScope)
      )
        this.setDraft(text);
    }
    return;
  }
  if (command.kind === 'rewind') {
    consumeCommand();
    await this.openFileRecovery();
    return;
  }
  if (
    (command.kind === 'new' || command.kind === 'compact' || command.kind === 'compact_reset') &&
    management &&
    snapshot &&
    this.value.snapshotStale &&
    !this.value.observationError &&
    snapshot.view.session.parentSessionId === null &&
    snapshot.view.session.rootSessionId === snapshot.view.session.id
  ) {
    // A finished reply can render before its execution and admission reads
    // catch up. Recheck this selection before creating a management request.
    const generation = this.generation;
    const previousManagement = this.value.management;
    await this.refresh(['execution', 'admission']);
    if (
      this.disposed ||
      generation !== this.generation ||
      this.value.management !== previousManagement ||
      this.value.sessionId !== commandSession ||
      (commandSession && (this.draftVersions.get(commandSession) ?? 0) !== commandDraftVersion)
    )
      return;
    snapshot = this.value.snapshot;
  }
  if (
    !management ||
    !snapshot ||
    this.value.stale ||
    snapshot.view.session.parentSessionId !== null ||
    snapshot.view.session.rootSessionId !== snapshot.view.session.id
  ) {
    this.publish({ error: 'management_unavailable' });
    return;
  }
  if (command.kind === 'new') {
    if (this.value.creatingSession) return;
    consumeCommand();
    if (snapshot.messages.some((m) => m.role === 'user')) {
      try {
        await this.createSession(async () => {
          const id = await management.newSession();
          if (!this.disposed && id !== this.value.sessionId) await this.selectCreatedSession(id);
          return id;
        });
      } catch {
        this.publish({ error: 'session_creation_unknown' });
      }
    }
    return;
  }
  if (command.kind === 'context') {
    consumeCommand();
    await this.readContext('context');
    return;
  }
  const session = snapshot.view.session,
    base = { expectedStoreId: this.port.storeId, commandId: this.port.nextCommandId() };
  if (command.kind === 'rename')
    await this.manage({
      kind: 'session.rename',
      sessionId: session.id,
      request: { ...base, ifRevision: session.controlRevision, title: command.title },
    });
  if (command.kind === 'delete')
    await this.manage({
      kind: 'session.delete',
      sessionId: session.id,
      request: { ...base, ifRevision: session.controlRevision },
    });
  if (command.kind === 'fork')
    await this.manage({
      kind: 'session.fork',
      sessionId: session.id,
      request: {
        ...base,
        expectedContextSelectionId: session.contextSelectionId,
        newSessionId: this.port.nextCommandId(),
        title: command.title,
      },
    });
  if (command.kind === 'compact') {
    const modelId = this.value.sessionModelId ?? this.value.snapshot?.environment?.modelId;
    await this.manage({
      kind: 'context.compress',
      sessionId: session.id,
      request: {
        ...base,
        expectedContextSelectionId: session.contextSelectionId,
        ...(command.focus ? { focus: command.focus } : {}),
        ...(modelId ? { modelId } : {}),
      },
    });
  }
  if (command.kind === 'compact_reset') {
    await this.readContext();
    if (
      this.value.sessionId !== session.id ||
      this.value.context?.selection.id !== session.contextSelectionId
    )
      return;
    await this.manage({
      kind: 'context.compression.reset',
      sessionId: session.id,
      request: {
        ...base,
        expectedContextSelectionId: session.contextSelectionId,
        expectedCompressionId: this.value.context.compression?.id ?? null,
      },
    });
  }
  if (
    this.value.management?.intent.request.commandId === base.commandId &&
    ['accepted', 'applied', 'delete_requested'].includes(this.value.management.status)
  )
    consumeCommand();
}

export async function loadOutput(this: TuiController, message: Message) {
  const snapshot = this.value.snapshot,
    reader = this.port.readModelOutput;
  const original = snapshot?.messages.find((m) => m.id === message.id && m.seq === message.seq);
  if (original) message = original;
  else return;
  if (!snapshot || !reader || !message.outputBody || message.sessionId !== this.value.sessionId)
    return;
  if (
    message.outputBody.readAvailability === 'unsupported' ||
    message.contentFormat === 'unsupported'
  )
    return;
  const readKey = tuiModelOutputReadKey(message);
  const failures = new Set(this.value.outputReadFailures);
  if (failures.delete(readKey)) this.publish({ outputReadFailures: failures });
  const originalSession = message.originMessage?.sessionId ?? message.sessionId;
  const originalRun = message.originMessage ? message.originMessage.runId : message.runId;
  if (!originalRun) {
    this.publish({
      outputReadFailures: new Set(this.value.outputReadFailures).add(readKey),
      errorSource: 'output',
      error: 'tui_output_identity_mismatch',
    });
    return;
  }
  const generation = this.generation,
    read = this.reading();
  try {
    const output = await reader(originalSession, message.outputBody.executionId, read.signal);
    if (read.signal.aborted || generation !== this.generation) return;
    if (
      // The current Store admits this read; the host/Core reader proves the saved origin.
      output.storeId !== this.port.storeId ||
      output.sessionId !== originalSession ||
      output.executionId !== message.outputBody.executionId ||
      output.runId !== originalRun ||
      output.output.complete !== message.outputBody.complete ||
      output.output.complete !== (output.status === 'succeeded') ||
      output.contentBytes !== message.outputBody.contentBytes ||
      output.reasoningBytes !== message.outputBody.reasoningBytes ||
      String(new TextEncoder().encode(output.output.content).byteLength) !==
        message.outputBody.contentBytes ||
      String(new TextEncoder().encode(output.output.reasoning).byteLength) !==
        message.outputBody.reasoningBytes ||
      (message.outputBody.complete
        ? output.output.toolCalls.length !== message.outputBody.toolCallCount
        : output.output.toolCalls.length !== 0)
    )
      throw new Error('tui_output_identity_mismatch');
    this.publish({
      fullOutputs: new Map(this.value.fullOutputs).set(message.id, output.output.content),
      loadedOutputBodies: new Map(this.value.loadedOutputBodies).set(message.id, output.output),
      ...(this.value.errorSource === 'output' ? { error: undefined } : {}),
    });
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({
        outputReadFailures: new Set(this.value.outputReadFailures).add(readKey),
        errorSource: 'output',
        error: error instanceof Error ? error.message : 'output_failed',
      });
  } finally {
    this.reads.delete(read);
  }
}

export async function exportLoadedText(this: TuiController) {
  const snapshot = this.value.snapshot,
    writer = this.port.exportLoadedText;
  if (!snapshot || !writer || this.disposed) {
    this.publish({ error: 'Export failed: loaded conversation unavailable' });
    return;
  }
  const generation = this.generation,
    sessionId = snapshot.view.session.id;
  const saved: TuiLoadedTextExport = freezeIntent({
    storeId: this.port.storeId,
    sessionId,
    generation,
    messages: this.transcript(snapshot.messages, true).flatMap<
      TuiLoadedTextExport['messages'][number]
    >((message) => {
      if (message.role !== 'user' && message.role !== 'assistant') return [];
      if ('afterMessageId' in message)
        return [
          {
            id: message.id,
            seq: 'local',
            role: message.role,
            content: message.content,
            complete: true,
          },
        ];
      const loaded = this.value.loadedOutputBodies.get(message.id);
      return [
        {
          id: message.id,
          seq: message.seq,
          role: message.role,
          content: loaded?.content ?? message.content,
          ...(loaded?.reasoning ? { reasoning: loaded.reasoning } : {}),
          previewOnly: Boolean(message.outputBody && !loaded),
          complete: loaded?.complete ?? message.status === 'complete',
        },
      ];
    }),
  });
  const read = this.reading();
  this.publish({ notice: undefined, error: undefined });
  try {
    const result = await writer.write(saved, read.signal);
    if (read.signal.aborted || generation !== this.generation || this.value.sessionId !== sessionId)
      return;
    this.publish({ notice: `Exported loaded conversation: ${result.path}`, error: undefined });
    this.setDraft('');
  } catch {
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      this.value.sessionId === sessionId
    )
      this.publish({ error: 'Export failed' });
  } finally {
    this.reads.delete(read);
  }
}

export async function loadAttachment(this: TuiController, card: Interaction) {
  const original = this.value.snapshot?.interactions.find(
    (i) => i.id === card.id && i.revision === card.revision,
  );
  if (!original) return;
  card = original;
  if (
    !this.port.readAttachment ||
    card.state !== 'pending' ||
    card.originStoreId !== this.port.storeId ||
    card.presentationSessionId !== this.value.sessionId
  )
    return;
  let proof: string;
  try {
    const attachment = interactionAttachment(card);
    if (!attachment) return;
    proof = attachment.key;
  } catch {
    return;
  }
  const generation = this.generation,
    read = this.reading();
  try {
    const content = await this.port.readAttachment(card, read.signal);
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      this.value.snapshot?.interactions.some(
        (item) => item.state === 'pending' && interactionKey(item) === interactionKey(card),
      )
    ) {
      const current = this.value.snapshot!.interactions.find(
        (item) => interactionKey(item) === interactionKey(card),
      )!;
      try {
        if (interactionAttachment(current)?.key !== proof) return;
      } catch {
        return;
      }
      const attachments = new Map(this.value.attachments);
      attachments.set(interactionKey(card), content);
      this.attachmentProofs.set(interactionKey(card), proof);
      this.publish({
        attachments,
        attachment: { interactionId: card.id, revision: card.revision, content },
      });
    }
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({ error: error instanceof Error ? error.message : 'attachment_failed' });
  } finally {
    this.reads.delete(read);
  }
}

export function recordRejectedInput(this: TuiController, command: Command) {
  if (command.status !== 'rejected') return;
  const receipt = record(command.receipt) ? command.receipt : {};
  const reason =
    typeof receipt.reason === 'string'
      ? receipt.reason
      : typeof receipt.code === 'string'
        ? receipt.code
        : command.dispatchFailure?.code;
  this.recordInputRejection(command.id, command.sessionId, reason);
}

export function recordInputRejection(
  this: TuiController,
  commandId: string,
  sessionId: string,
  reason?: string,
) {
  const original = this.submittedDrafts.get(commandId);
  const start = this.currentStartSubmission;
  if (start?.commandId === commandId && this.hasRecordedStart(start)) return;
  const content =
    original?.scope.sessionId === sessionId
      ? original.request?.content
      : start?.commandId === commandId && start.scope.sessionId === sessionId
        ? start.content
        : undefined;
  if (content === undefined || this.value.sessionId !== sessionId) return;
  const id = `rejected-input:${commandId}`;
  if (this.value.localMessages.some((message) => message.id === id)) return;
  this.publish({
    localMessages: [
      ...this.value.localMessages,
      {
        id,
        sessionId,
        afterMessageId: this.visibleMessages.at(-1)?.id ?? null,
        role: 'user',
        content,
        submissionFailure: { commandId, ...(reason ? { reason } : {}) },
      },
    ],
  });
}

export async function write(
  this: TuiController,
  sessionId: string,
  commandId: string,
  kind: string,
  submit: () => Promise<Command>,
  concurrent = false,
) {
  if ((!concurrent && this.busy) || this.disposed) return;
  if (!concurrent) this.busy = true;
  this.publish({ intent: { sessionId, commandId, kind, phase: 'submitting' } });
  const start =
    this.value.startSubmission?.commandId === commandId ? this.value.startSubmission : undefined;
  const startedUnknown = this.unknownIntents.has(commandId);
  const updatedDisposition = () =>
    start &&
    (this.value.startSubmission !== start ||
      (!startedUnknown && this.unknownIntents.has(commandId)));
  try {
    const command = await submit();
    if (
      command.id !== commandId ||
      command.originStoreId !== this.port.storeId ||
      command.sessionId !== sessionId ||
      ((this.port.callers ||
        this.submittedDrafts.get(commandId)?.request ||
        kind === 'interaction.answer') &&
        command.kind !== kind)
    )
      throw new Error('tui_receipt_identity_mismatch');
    // The original rejection event can be observed before its earlier POST receipt arrives.
    if (updatedDisposition()) return;
    const savedAnswer = this.answerIntent;
    if (kind === 'interaction.answer') {
      const result = record(command.receipt) ? command.receipt : {};
      if (
        !savedAnswer ||
        savedAnswer.request.commandId !== commandId ||
        (command.status !== 'rejected' &&
          (command.status !== 'applied' ||
            result.outcome !== 'answer_saved' ||
            result.interactionId !== savedAnswer.interactionId ||
            !/^(0|[1-9][0-9]*)$/.test(savedAnswer.request.expectedRevision) ||
            result.decisionRevision !==
              (BigInt(savedAnswer.request.expectedRevision) + 1n).toString()))
      )
        throw new Error('tui_answer_receipt_identity_mismatch');
      savedAnswer.phase = command.status === 'rejected' ? 'rejected' : 'applied';
      if (savedAnswer.phase === 'applied')
        this.answered.add(
          `${savedAnswer.sessionId}/${savedAnswer.interactionId}/${savedAnswer.request.expectedRevision}`,
        );
    }
    this.recordRejectedInput(command);
    if (command.status === 'needs_review')
      this.unknownIntents.set(commandId, { sessionId, commandId, kind, phase: 'unknown' });
    else this.unknownIntents.delete(commandId);
    this.publish({
      ...(start && command.status === 'rejected' ? { startSubmission: undefined } : {}),
      intent: {
        sessionId,
        commandId,
        kind,
        phase:
          command.status === 'needs_review'
            ? 'unknown'
            : command.status === 'rejected'
              ? 'rejected'
              : command.status === 'applied'
                ? 'applied'
                : 'accepted',
      },
    });
  } catch (error) {
    if (updatedDisposition()) return;
    if (
      error &&
      typeof error === 'object' &&
      'notSubmitted' in error &&
      error.notSubmitted === true
    ) {
      if (kind === 'interaction.answer' && this.answerIntent?.request.commandId === commandId)
        this.answerIntent.phase = 'rejected';
      this.publish({
        ...(start ? { startSubmission: undefined } : {}),
        intent: { sessionId, commandId, kind, phase: 'rejected' },
        error: error instanceof Error ? error.message : 'caller_prepare_failed',
        errorSource: this.value.localMessages.some(
          (message) => message.submissionFailure?.commandId === commandId,
        )
          ? 'input'
          : undefined,
      });
      return;
    }
    if (kind === 'interaction.answer' && this.answerIntent?.request.commandId === commandId)
      this.answerIntent.phase = 'unknown';
    this.unknownIntents.set(commandId, { sessionId, commandId, kind, phase: 'unknown' });
    this.publish({ intent: { sessionId, commandId, kind, phase: 'unknown' } });
  } finally {
    if (concurrent && this.answerIntent?.phase === 'unknown')
      this.publish({
        intent: {
          sessionId: this.answerIntent.sessionId,
          commandId: this.answerIntent.request.commandId,
          kind: 'interaction.answer',
          phase: 'unknown',
        },
      });
    if (!concurrent) this.busy = false;
  }
}

export async function send(this: TuiController) {
  if (this.value.creatingSession) return;
  if (this.value.draft.trim().startsWith('/')) {
    await this.routeCommand(this.value.draft);
    return;
  }
  await this.sendTask(this.value.draft, this.value.planning);
}

function hasUnappliedEffort(controller: TuiController, configuration: unknown) {
  const modelId = record(configuration) ? configuration.modelId : undefined;
  for (const { intent, status } of [...controller.modelIntents.values()].reverse()) {
    const operation = intent.request.operation;
    if (
      status === 'failed' ||
      operation.kind !== 'effort' ||
      (typeof modelId === 'string' && operation.modelId !== modelId)
    )
      continue;
    if (status !== 'applied' || typeof modelId !== 'string') return true;

    const snapshot = record(configuration) ? configuration.snapshot : undefined;
    const settings = record(snapshot) ? snapshot.configuration : undefined;
    const model =
      record(settings) && Array.isArray(settings.models)
        ? settings.models.find((model) => record(model) && model.id === modelId)
        : undefined;
    if (!record(model)) return true;
    const active = record(model.options) ? model.options.reasoningEffort : undefined;
    return (active ?? null) !== operation.reasoningEffort;
  }
  return false;
}

export async function sendTask(this: TuiController, draft: string, planning: boolean) {
  const snapshot = this.value.snapshot;
  if (
    !snapshot ||
    !draft.trim() ||
    this.callerRestoring ||
    this.value.callerUnavailable ||
    this.pendingCaller() ||
    this.value.creatingSession ||
    this.value.stale ||
    this.hasUnknownAnswer() ||
    this.pendingRecovery() ||
    this.value.intent?.phase === 'unknown' ||
    this.busy
  )
    return;
  const run = snapshot.view.runs.find((r) => r.isActive);
  const cancelling = run?.status === 'cancelling';
  if (
    run &&
    !cancelling &&
    !['running', 'waiting_interaction', 'waiting_execution'].includes(run.status)
  )
    return;
  const commandId = this.port.nextCommandId(),
    sessionId = snapshot.view.session.id;
  const observedDraftVersion = this.draftVersions.get(sessionId) ?? 0;
  const draftScope = {
    storeId: this.port.storeId,
    workspaceId: snapshot.view.session.workspaceId,
    sessionId,
  };
  let storedDraftVersion: number | undefined;
  try {
    storedDraftVersion = this.port.drafts?.version(draftScope);
  } catch {
    this.draftUnavailable('tui_draft_storage_unavailable');
  }
  const origin = snapshot.activeCommand;
  const maintenance =
    run && origin && ['context.compress', 'context.compression.reset'].includes(origin.kind);
  if (
    maintenance &&
    (origin.id !== run.originCommandId ||
      origin.sessionId !== sessionId ||
      origin.originStoreId !== this.port.storeId)
  ) {
    this.publish({ error: 'active_command_identity_unavailable' });
    return;
  }
  const planInputs = planning
    ? {
        extensionInputs: [
          { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'plan' } },
        ],
      }
    : {};
  const queue =
    !!run && (maintenance || cancelling || planning || !currentActivityVerified(snapshot));
  let modelSelection: Awaited<ReturnType<TuiController['readCheckpointModel']>>;
  if (this.port.models && !run && !snapshot.view.runs.length && !this.value.sessionModelId) {
    await this.openModels('models');
    return;
  }
  if (this.port.models && (this.value.sessionModelId || (run && !queue))) {
    const generation = this.generation;
    const read = this.reading();
    this.busy = true;
    try {
      modelSelection = await this.readCheckpointModel(
        snapshot.view.session.workspaceId,
        read.signal,
      );
    } catch (error) {
      // Plain steering can keep the active Run's binding during a settings service outage.
      // An explicit selection still needs its current settings.
      const keepBinding =
        run &&
        !queue &&
        !this.value.sessionModelId &&
        error instanceof ClientError &&
        error.code === 'service_unavailable' &&
        error.status === 503 &&
        !hasUnappliedEffort(this, run.configuration);
      if (!keepBinding) {
        if (!read.signal.aborted && generation === this.generation)
          this.publish({
            error: error instanceof Error ? error.message : 'model_settings_unavailable',
          });
        return;
      }
    } finally {
      this.reads.delete(read);
      this.busy = false;
    }
    if (
      read.signal.aborted ||
      generation !== this.generation ||
      this.value.sessionId !== sessionId ||
      this.value.stale ||
      this.value.snapshotStale ||
      (this.draftVersions.get(sessionId) ?? 0) !== observedDraftVersion
    )
      return;
  }
  const intent: StartCommandRequest | SteerCommandRequest | FollowUpCommandRequest = freezeIntent(
    run && queue
      ? {
          kind: 'input.follow_up',
          expectedStoreId: this.port.storeId,
          commandId,
          afterRunId: run.id,
          contextSelectionId: snapshot.view.session.contextSelectionId,
          content: draft,
          ...modelSelection,
          ...planInputs,
        }
      : run
        ? {
            kind: 'input.steer',
            expectedStoreId: this.port.storeId,
            commandId,
            targetRunId: run.id,
            contextSelectionId: snapshot.view.session.contextSelectionId,
            content: draft,
            ...modelSelection,
          }
        : {
            kind: 'run.start',
            expectedStoreId: this.port.storeId,
            commandId,
            content: draft,
            ...modelSelection,
            ...planInputs,
          },
  );
  this.submittedDrafts.set(commandId, {
    scope: draftScope,
    localRevision: observedDraftVersion,
    storedRevision: storedDraftVersion,
    request: intent,
    ...(planning && intent.kind !== 'input.steer'
      ? {
          planningVersion: this.planningDrafts.get(this.planningKey(draftScope))?.version ?? 0,
        }
      : {}),
  });
  if (intent.kind === 'run.start')
    this.publish({
      startSubmission: {
        scope: draftScope,
        commandId,
        content: draft,
        draftVersion: observedDraftVersion,
        displayGeneration: this.displayGeneration,
      },
    });
  await this.write(sessionId, commandId, intent.kind, () =>
    this.port.callers ? this.submitCaller(draftScope, intent) : this.port.submit(sessionId, intent),
  );
  this.settleDraft(commandId);
}

export async function answer(this: TuiController, card: Interaction, text: string) {
  const snapshot = this.value.snapshot;
  const original = snapshot?.interactions.find(
    (i) => i.id === card.id && i.revision === card.revision,
  );
  const answer = original && interactionAnswer(original, text);
  if (original) card = original;
  if (
    !snapshot ||
    this.busy ||
    this.value.stale ||
    this.hasUnknownAnswer() ||
    this.value.intent?.phase === 'unknown' ||
    !answer ||
    this.answered.has(`${card.presentationSessionId}/${card.id}/${card.revision}`) ||
    !snapshot.interactions.some((i) => i.id === card.id && i.revision === card.revision) ||
    card.originStoreId !== this.port.storeId ||
    card.presentationSessionId !== snapshot.view.session.id
  )
    return;
  if (requiresInteractionAttachment(card)) {
    try {
      const review = interactionAttachment(card);
      if (
        !review ||
        !this.value.attachments.has(interactionKey(card)) ||
        this.attachmentProofs.get(interactionKey(card)) !== review.key
      )
        return;
    } catch {
      return;
    }
  }
  const commandId = this.port.nextCommandId(),
    sessionId = card.presentationSessionId;
  const request = freezeIntent({
    expectedStoreId: this.port.storeId,
    commandId,
    expectedRevision: card.revision,
    answer: structuredClone(answer),
  });
  const interactionId = card.id;
  this.answerIntent = { sessionId, interactionId, request, phase: 'submitting' };
  await this.write(sessionId, commandId, 'interaction.answer', () =>
    this.port.answer(sessionId, interactionId, request),
  );
}

export async function cancelInteraction(this: TuiController, card: Interaction) {
  const snapshot = this.value.snapshot;
  if (!snapshot || this.value.loading || this.value.stale || this.busy || this.hasUnknownAnswer())
    return;
  const current = snapshot.interactions.find(
    (item) => interactionKey(item) === interactionKey(card),
  );
  const port = this.port.executions;
  if (
    current?.state !== 'pending' ||
    card.kind !== 'question' ||
    !port ||
    card.originStoreId !== this.port.storeId ||
    card.presentationSessionId !== snapshot.view.session.id
  )
    return;
  const key = `question:${interactionKey(card)}`;
  if (this.cancelled.has(key)) return;
  this.cancelled.add(key);
  const scope = {
    storeId: this.port.storeId,
    workspaceId: snapshot.view.session.workspaceId,
    sessionId: card.sessionId,
  };
  const request = freezeIntent({
    kind: 'execution.cancel' as const,
    expectedStoreId: scope.storeId,
    commandId: this.port.nextCommandId(),
    executionId: card.executionId,
  });
  await this.write(
    scope.sessionId,
    request.commandId,
    request.kind,
    async () => {
      try {
        return this.port.callers
          ? await this.submitCaller(scope, request, {
              id: current.id,
              revision: current.revision,
              presentationSessionId: current.presentationSessionId,
            })
          : port.stop(scope.sessionId, request);
      } catch (error) {
        if (error instanceof Error && 'notSubmitted' in error) this.cancelled.delete(key);
        throw error;
      }
    },
    true,
  );
}

export async function cancel(this: TuiController) {
  if (this.pendingRecovery(true) || this.value.panel === 'recovery') {
    this.cancelRecoveryRead();
    return;
  }
  const snapshot = this.value.snapshot,
    run = snapshot?.view.runs.find(
      (r) =>
        r.isActive &&
        r.sessionId === snapshot.view.session.id &&
        r.originStoreId === this.port.storeId,
    );
  const pending = this.value.intent;
  const originalCaller = [...this.value.callers.values()]
    .reverse()
    .find(
      (row) =>
        row.intent.scope.storeId === this.port.storeId &&
        (row.intent.scope.sessionId === snapshot?.view.session.id ||
          row.intent.request.commandId === pending?.commandId) &&
        row.intent.request.kind === 'run.start' &&
        ['submitting', 'unknown', 'accepted'].includes(row.phase) &&
        !snapshot?.view.runs.some(
          (saved) => saved.originCommandId === row.intent.request.commandId && !saved.isActive,
        ),
    );
  const target =
    run?.originCommandId ??
    originalCaller?.intent.request.commandId ??
    (pending?.sessionId === snapshot?.view.session.id && pending?.kind === 'run.start'
      ? pending.commandId
      : undefined);
  if (!snapshot || !target || this.cancelled.has(target)) return;
  this.cancelled.add(target);
  const commandId = this.port.nextCommandId(),
    sessionId = run
      ? snapshot.view.session.id
      : (originalCaller?.intent.scope.sessionId ?? snapshot.view.session.id);
  const cancelScope = run
    ? this.draftScope()!
    : (originalCaller?.intent.scope ?? this.draftScope()!);
  await this.write(
    sessionId,
    commandId,
    'command.cancel',
    async () => {
      try {
        return this.port.callers
          ? await this.submitCaller(cancelScope, {
              kind: 'command.cancel',
              expectedStoreId: this.port.storeId,
              commandId,
              targetCommandId: target,
            })
          : this.port.cancel(sessionId, {
              kind: 'command.cancel',
              expectedStoreId: this.port.storeId,
              commandId,
              targetCommandId: target,
            });
      } catch (error) {
        if (error instanceof Error && 'notSubmitted' in error) this.cancelled.delete(target);
        throw error;
      }
    },
    true,
  );
}

export async function lookup(this: TuiController) {
  if (!this.hasUnknownAnswer() && (await this.lookupCaller())) return;
  const answer = this.answerIntent;
  const intent =
    answer?.phase === 'unknown'
      ? {
          sessionId: answer.sessionId,
          commandId: answer.request.commandId,
          kind: 'interaction.answer',
          phase: 'unknown' as const,
        }
      : (this.unknownIntents.values().next().value ?? this.value.intent);
  if (intent?.phase !== 'unknown' || this.busy) {
    if (await this.lookupJobStop()) return;
    await this.lookupRecovery();
    return;
  }
  await this.write(intent.sessionId, intent.commandId, intent.kind, () =>
    this.port.getCommand(intent.commandId, intent.sessionId),
  );
  this.settleDraft(intent.commandId);
  const unresolved = this.unknownIntents.values().next().value;
  if (unresolved) this.publish({ intent: unresolved });
}

export function openExecutions(this: TuiController, executionId?: string) {
  if (!this.port.executions) {
    this.publish({ error: 'tui_execution_reader_unavailable' });
    return;
  }
  this.closePanel();
  const selected = this.value.snapshot?.view.executions.find(
    (item) =>
      item.id === executionId && item.kind !== 'model' && item.sessionId === this.value.sessionId,
  );
  this.publish({
    panel: 'executions',
    executionSelectedId: selected?.id,
    executionReading:
      selected?.id === this.value.executionReading?.target.executionId
        ? this.value.executionReading
        : undefined,
  });
}

export function jobTarget(this: TuiController, id: string): TuiJobTarget | undefined {
  const snapshot = this.value.snapshot;
  if (
    !snapshot ||
    snapshot.storeId !== this.port.storeId ||
    snapshot.view.session.id !== this.value.sessionId
  )
    return;
  const job = snapshot.view.executions.find(
    (execution) =>
      execution.id === id &&
      execution.kind === 'job' &&
      execution.sessionId === snapshot.view.session.id &&
      typeof execution.originStoreId === 'string',
  );
  if (!job) return;
  return Object.freeze({
    storeId: this.port.storeId,
    sessionId: job.sessionId,
    executionId: job.id,
    originStoreId: job.originStoreId!,
    definitionId: job.definitionId,
    definitionVersion: job.definitionVersion,
  });
}

export async function readExecution(this: TuiController, id: string, child: boolean) {
  const target = this.jobTarget(id),
    port = this.port.executions,
    snapshot = this.value.snapshot;
  if (!target || !port || !snapshot) return;
  this.executionRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.executionRead = read;
  const old = this.value.executionReading;
  this.publish({
    panel: 'executions',
    executionSelectedId: target.executionId,
    executionReading: {
      target,
      phase: 'reading',
      ...(old && JSON.stringify(old.target) === JSON.stringify(target)
        ? { output: old.output, child: old.child }
        : {}),
    },
  });
  try {
    const result = child
      ? { child: await readChildLog(port, target, snapshot.view, read.signal) }
      : { output: await readJobOutput(port, target, read.signal) };
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      this.value.sessionId === target.sessionId &&
      this.value.panel === 'executions'
    )
      this.publish({ executionReading: { target, phase: 'ready', ...result } });
  } catch (error) {
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      this.value.sessionId === target.sessionId
    )
      this.publish({
        executionReading: {
          ...this.value.executionReading!,
          target,
          phase: 'failed',
          error: error instanceof Error ? error.message : 'execution_read_failed',
        },
      });
  } finally {
    this.reads.delete(read);
  }
}

export async function stopJob(this: TuiController, id: string) {
  const target = this.jobTarget(id),
    port = this.port.executions;
  if (
    !target ||
    target.originStoreId !== target.storeId ||
    !port ||
    this.disposed ||
    this.busy ||
    this.jobStopBusy ||
    this.callerRestoring ||
    this.value.callerUnavailable ||
    this.pendingCaller() ||
    this.value.stale ||
    this.hasUnknownAnswer() ||
    this.value.intent?.phase === 'unknown' ||
    [...this.value.jobStops.values()].some(
      (intent) => intent.phase === 'unknown' || intent.phase === 'submitting',
    )
  )
    return;
  this.jobStopBusy = true;
  this.executionRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.executionRead = read;
  try {
    const job = originalJob(target, await port.getExecution(id, read.signal));
    read.signal.throwIfAborted();
    if (
      this.disposed ||
      generation !== this.generation ||
      this.value.sessionId !== target.sessionId ||
      this.value.stale ||
      !['planned', 'dispatching', 'running'].includes(job.status) ||
      job.cancelRequestedAt !== null
    )
      return;
    const request = Object.freeze({
      kind: 'execution.cancel' as const,
      expectedStoreId: target.storeId,
      commandId: this.port.nextCommandId(),
      executionId: target.executionId,
    });
    const intent: TuiJobStop = { target, request, phase: 'submitting' };
    this.publish({ jobStops: new Map(this.value.jobStops).set(request.commandId, intent) });
    let phase: TuiJobStop['phase'] = 'unknown';
    try {
      phase = jobStopReceipt(
        intent,
        await (this.port.callers
          ? this.submitCaller(
              {
                storeId: target.storeId,
                sessionId: target.sessionId,
                workspaceId: this.value.snapshot!.view.session.workspaceId,
              },
              request,
            )
          : port.stop(target.sessionId, request)),
      );
    } catch (error) {
      if (error instanceof Error && 'notSubmitted' in error) {
        phase = 'rejected';
        this.publish({ error: error.message });
      }
      if (
        error instanceof ClientError &&
        error.code !== 'mutation_incomplete' &&
        error.status &&
        [400, 401, 403, 404, 409, 410, 413, 422, 429].includes(error.status)
      )
        phase = 'rejected';
    }
    this.publish({
      jobStops: new Map(this.value.jobStops).set(request.commandId, { ...intent, phase }),
    });
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({ error: error instanceof Error ? error.message : 'job_stop_prepare_failed' });
  } finally {
    this.jobStopBusy = false;
    this.reads.delete(read);
  }
}

export async function lookupJobStop(this: TuiController, sessionId?: string): Promise<boolean> {
  const port = this.port.executions,
    intent = [...this.value.jobStops.values()].find(
      (value) => value.phase === 'unknown' && (!sessionId || value.target.sessionId === sessionId),
    );
  if (!port || !intent || this.jobStopBusy) return false;
  this.executionRead?.abort();
  const read = this.reading();
  this.executionRead = read;
  try {
    const command = await port.getCommand(intent.request.commandId, read.signal);
    read.signal.throwIfAborted();
    const phase = jobStopReceipt(intent, command);
    this.publish({
      jobStops: new Map(this.value.jobStops).set(intent.request.commandId, { ...intent, phase }),
    });
  } catch {
  } finally {
    this.reads.delete(read);
  }
  return true;
}

export function dispose(this: TuiController) {
  this.disposed = true;
  if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
  ++this.generation;
  for (const read of this.reads) read.abort();
  this.reads.clear();
  this.listeners.clear();
}
