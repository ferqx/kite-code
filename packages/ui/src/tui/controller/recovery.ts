import {
  type Command,
  decodeJobReportResumeCommand,
  decodeRunResumeCommand,
  decodeSessionRecoveryCommand,
  type Interaction,
} from '@kite-ai/client';
import { canonicalFileRecoveryIntent } from '@kite-ai/client/file-recovery-intent';
import {
  callerKey,
  type TuiCallerIntent,
  type TuiCallerOutcome,
  type TuiCallerRequest,
} from '../caller';
import type { TuiDraftScope } from '../drafts';
import { buildTuiMcpPromptRegistry } from '../mcp-prompts';
import {
  parseTuiRecoveryIntent,
  type TuiRecoveryIntent,
  type TuiRecoveryOutcome,
} from '../recovery';
import { freezeIntent } from './contracts';
import type { TuiController } from './core';

export async function openFileRecovery(this: TuiController) {
  if (!this.port.fileRecovery || !this.value.sessionId) {
    this.publish({ error: 'file_recovery_unavailable' });
    return;
  }
  this.closePanel();
  const sessionId = this.value.sessionId,
    generation = this.generation,
    read = new AbortController();
  this.fileRecoveryRead = read;
  this.publish({ panel: 'rewind', fileRecovery: { phase: 'reading' }, error: undefined });
  try {
    const points = await this.port.fileRecovery.listPoints(sessionId, read.signal);
    const saved = (await this.port.fileRecovery.listSaved()).filter(
      (intent) => intent.sessionId === sessionId,
    );
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      sessionId === this.value.sessionId
    )
      this.publish({ fileRecovery: { points, saved, phase: 'ready' } });
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({
        fileRecovery: { phase: 'failed' },
        error: error instanceof Error ? error.message : 'file_recovery_failed',
      });
  }
}

export async function readFileRecoveryPoint(this: TuiController, pointId: string) {
  if (!this.port.fileRecovery || !this.value.sessionId) return;
  this.fileRecoveryRead?.abort();
  const sessionId = this.value.sessionId,
    generation = this.generation,
    read = new AbortController();
  this.fileRecoveryRead = read;
  const {
    scopeChoice: _scope,
    intent: _intent,
    detail: _detail,
    ...directory
  } = this.value.fileRecovery ?? { phase: 'reading' };
  this.publish({ fileRecovery: { ...directory, phase: 'reading' } });
  try {
    const detail = await this.port.fileRecovery.readPoint(sessionId, pointId, read.signal);
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      sessionId === this.value.sessionId
    )
      this.publish({ fileRecovery: { ...this.value.fileRecovery, detail, phase: 'ready' } });
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({ error: error instanceof Error ? error.message : 'file_recovery_failed' });
  }
}

export function chooseFileRecoveryScope(
  this: TuiController,
  scope: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent['scope'],
) {
  if (
    this.value.fileRecovery?.detail &&
    !this.value.fileRecovery.intent &&
    this.value.fileRecovery.phase === 'ready'
  )
    this.publish({ fileRecovery: { ...this.value.fileRecovery, scopeChoice: scope } });
}

export function selectSavedFileRecovery(this: TuiController, index: number) {
  const intent = this.value.fileRecovery?.saved?.[index];
  if (intent)
    this.publish({ fileRecovery: { ...this.value.fileRecovery, intent, phase: 'ready' } });
}

export async function startFileRecovery(
  this: TuiController,
  scope: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent['scope'],
) {
  const detail = this.value.fileRecovery?.detail,
    sessionId = this.value.sessionId;
  if (
    !this.port.fileRecovery ||
    !detail ||
    !sessionId ||
    detail.boundary.sessionId !== sessionId ||
    this.value.fileRecovery?.intent ||
    this.value.fileRecovery?.phase !== 'ready'
  )
    return;
  this.fileRecoveryRead?.abort();
  const read = new AbortController(),
    generation = this.generation;
  this.fileRecoveryRead = read;
  this.publish({ fileRecovery: { ...this.value.fileRecovery, phase: 'submitting' } });
  try {
    const intent = await this.port.fileRecovery.begin(
      sessionId,
      detail.boundary.checkpoint.id,
      scope,
      read.signal,
    );
    if (read.signal.aborted || generation !== this.generation || sessionId !== this.value.sessionId)
      return;
    this.publish({ fileRecovery: { ...this.value.fileRecovery, intent, phase: 'submitting' } });
    const result = await this.port.fileRecovery.continue(intent, read.signal);
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      sessionId === this.value.sessionId
    ) {
      this.publishFileRecoveryResult(result);
      await this.applyFileRecoverySession(result);
    }
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({
        fileRecovery: { ...this.value.fileRecovery, phase: 'failed' },
        error: error instanceof Error ? error.message : 'file_recovery_failed',
      });
  }
}

export function publishFileRecoveryResult(
  this: TuiController,
  intent: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent,
) {
  const identity = canonicalFileRecoveryIntent(intent);
  this.publish({
    fileRecovery: {
      ...this.value.fileRecovery,
      intent,
      saved: this.value.fileRecovery?.saved?.map((saved) =>
        canonicalFileRecoveryIntent(saved) === identity ? intent : saved,
      ),
      phase: 'ready',
    },
  });
}

export async function applyFileRecoverySession(
  this: TuiController,
  intent: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent,
) {
  if (intent.fork?.phase !== 'succeeded' || this.value.sessionId !== intent.sessionId) return;
  const generation = this.generation,
    read = this.fileRecoveryRead;
  const original = this.value.snapshot?.view.session;
  const current = () =>
    !this.disposed &&
    !read?.signal.aborted &&
    generation === this.generation &&
    this.value.sessionId === intent.sessionId &&
    this.value.snapshot?.storeId === intent.storeId &&
    intent.storeId === this.port.storeId &&
    original?.workspaceId === intent.workspaceId &&
    this.value.snapshot?.view.session.workspaceId === intent.workspaceId &&
    this.value.fileRecovery?.intent !== undefined &&
    canonicalFileRecoveryIntent(this.value.fileRecovery.intent) ===
      canonicalFileRecoveryIntent(intent);
  if (!current()) return;
  this.publish({ fileRecovery: { ...this.value.fileRecovery, phase: 'submitting' } });
  let restoredFiles: number | undefined;
  if (intent.scope === 'both') {
    if (intent.code?.phase !== 'succeeded' || !this.port.fileRecovery?.readCompletion)
      throw Error('file_recovery_completion_unavailable');
    const completion = await this.port.fileRecovery.readCompletion(intent, read?.signal);
    if (!current()) return;
    if (
      canonicalFileRecoveryIntent(completion.intent) !== canonicalFileRecoveryIntent(intent) ||
      !Number.isSafeInteger(completion.restoredFiles) ||
      completion.restoredFiles < 0
    )
      throw Error('file_recovery_completion_mismatch');
    restoredFiles = completion.restoredFiles;
  }
  await this.list();
  if (!current()) return;
  const newSessionId = intent.fork.request.newSessionId;
  await this.select(newSessionId);
  if (
    this.disposed ||
    this.value.sessionId !== newSessionId ||
    this.value.snapshot?.storeId !== intent.storeId ||
    this.value.snapshot?.view.session.workspaceId !== intent.workspaceId
  )
    return;
  this.closePanel();
  if (restoredFiles !== undefined) {
    this.publish({
      localMessages: [
        ...this.value.localMessages,
        {
          id: `file-recovery-${intent.fork.request.commandId}`,
          sessionId: newSessionId,
          afterMessageId: this.visibleMessages.at(-1)?.id ?? null,
          role: 'assistant',
          content:
            this.value.preferences.resolvedLanguage === 'zh-CN'
              ? `已从检查点创建新会话，并恢复 ${restoredFiles} 个文件`
              : `Created a new Session from the checkpoint and restored ${restoredFiles} files.`,
        },
      ],
    });
  }
}

export async function observeFileRecovery(this: TuiController, continueLeg = false) {
  const intent = this.value.fileRecovery?.intent;
  if (!intent || !this.port.fileRecovery || this.value.fileRecovery?.phase === 'submitting') return;
  this.fileRecoveryRead?.abort();
  const read = new AbortController(),
    generation = this.generation;
  this.fileRecoveryRead = read;
  this.publish({ fileRecovery: { ...this.value.fileRecovery, phase: 'submitting' } });
  try {
    const result = await (continueLeg
      ? this.port.fileRecovery.continue(intent, read.signal)
      : this.port.fileRecovery.lookup(intent, read.signal));
    if (!read.signal.aborted && generation === this.generation) {
      this.publishFileRecoveryResult(result);
      await this.applyFileRecoverySession(result);
    }
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({
        fileRecovery: { ...this.value.fileRecovery, phase: 'ready' },
        error: error instanceof Error ? error.message : 'file_recovery_failed',
      });
  }
}

export function closePanel(this: TuiController) {
  this.fileRecoveryRead?.abort();
  this.executionRead?.abort();
  if (this.value.executionReading?.phase === 'reading')
    this.publish({ executionReading: { ...this.value.executionReading, phase: 'cancelled' } });
  this.recoveryRead?.abort();
  this.skillsRead?.abort();
  this.statusRead?.abort();
  this.modelRead?.abort();
  this.mcpRead?.abort();
  this.mcpToolsRead?.abort();
  this.mcpConnectionRead?.abort();
  this.mcpReconnectionRead?.abort();
  this.mcpAuthRead?.abort();
  this.mcpSourceRead?.abort();
  this.mcpSourceLookupRead?.abort();
  this.permissionRead?.abort();
  this.contextRead?.abort();
  this.managementRead?.abort();
  this.publish({
    panel: undefined,
    managementRequests: undefined,
    chooserRequested: false,
    mcpReconnectionOpen: false,
    mcpReconnectionObservation: undefined,
    mcpReconnectionReading: false,
    mcpReconnectionObserving: false,
    mcpAuthOpen: false,
    mcpAuthReading: false,
    mcpSourceOpen: false,
    mcpSourceReading: false,
  });
}

export async function openSkills(this: TuiController) {
  await this.readSkills(true);
}

export async function refreshMcpPromptCommands(this: TuiController) {
  const session = this.value.snapshot?.view.session,
    port = this.port.mcp;
  if (!session || !port?.readDirectory || this.disposed) return undefined;
  this.mcpPromptRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.mcpPromptRead = read;
  try {
    const facts = await port.read(session.id, read.signal);
    if (
      facts.storeId !== this.port.storeId ||
      facts.sessionId !== session.id ||
      facts.workspaceId !== session.workspaceId
    )
      throw Error('mcp_prompt_scope_mismatch');
    const pages: import('../mcp').TuiMcpReadDirectory[] = [],
      cursors = new Set<string>();
    let afterKey: string | undefined;
    do {
      const page = await port.readDirectory(
        session.id,
        'prompts',
        read.signal,
        afterKey ? { afterKey } : undefined,
      );
      pages.push(page);
      afterKey = page.nextAfterKey ?? undefined;
      if (afterKey && (cursors.has(afterKey) || pages.length >= 256))
        throw Error('mcp_prompt_directory_incomplete');
      if (afterKey) cursors.add(afterKey);
    } while (afterKey);
    if (
      read.signal.aborted ||
      generation !== this.generation ||
      this.value.sessionId !== session.id
    )
      return undefined;
    const registry = buildTuiMcpPromptRegistry(facts, pages);
    this.publish({ mcpPromptCommands: registry });
    return registry;
  } catch {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({ mcpPromptCommands: undefined });
    return undefined;
  } finally {
    this.reads.delete(read);
  }
}

export async function refreshSkillCommands(this: TuiController) {
  await this.readSkills(false, false);
}

export async function readSkills(this: TuiController, showPanel: boolean, reportError = true) {
  const port = this.port.skills,
    session = this.value.snapshot?.view.session;
  if (!port || !session || this.disposed) {
    if (reportError) this.publish({ error: 'skill_catalogue_unavailable' });
    return;
  }
  this.skillsRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.skillsRead = read;
  this.publish({
    ...(showPanel ? { panel: 'skills' as const } : {}),
    skills: { facts: this.value.skills?.facts, read: 'reading' },
    error: undefined,
  });
  try {
    const facts = await port.read(session.id, session.workspaceId, read.signal);
    if (
      read.signal.aborted ||
      generation !== this.generation ||
      (showPanel && this.value.panel !== 'skills')
    )
      return;
    if (
      facts.storeId !== this.port.storeId ||
      facts.workspaceId !== session.workspaceId ||
      !facts.complete ||
      facts.nextAfterId !== null
    )
      throw Error('skill_catalogue_scope_mismatch');
    if (facts.availability === 'unavailable') {
      this.publish({
        ...(!showPanel && reportError
          ? { error: facts.reason ?? 'skill_catalogue_unavailable' }
          : {}),
        skills: {
          facts: this.value.skills?.facts ?? freezeIntent(structuredClone(facts)),
          read: 'unknown',
          error: facts.reason ?? 'skill_catalogue_unavailable',
        },
      });
      return;
    }
    this.publish({ skills: { facts: freezeIntent(structuredClone(facts)), read: 'verified' } });
    return facts;
  } catch {
    if (
      !read.signal.aborted &&
      generation === this.generation &&
      (!showPanel || this.value.panel === 'skills')
    )
      this.publish({
        ...(!showPanel && reportError ? { error: 'skill_catalogue_unavailable' } : {}),
        skills: {
          facts: this.value.skills?.facts,
          read: 'unknown',
          error: 'skill_catalogue_unavailable',
        },
      });
  } finally {
    this.reads.delete(read);
  }
  return undefined;
}

export async function restoreCallers(this: TuiController) {
  if (!this.port.callers || this.callerRestoring || this.disposed) return;
  this.callerRestoring = true;
  try {
    const rows = await this.port.callers.list();
    if (rows.length > 128) throw Error('caller_intent_limit');
    const restored = new Map<string, TuiCallerOutcome>();
    for (const row of rows) {
      const key = callerKey(row.intent);
      if (restored.has(key)) throw Error('caller_restore_conflict');
      const known = this.value.callers.get(key);
      if (known && JSON.stringify(known.intent) !== JSON.stringify(row.intent))
        throw Error('caller_restore_conflict');
      restored.set(key, known ?? freezeIntent(structuredClone(row)));
    }
    if (!this.disposed) this.publish({ callers: restored, callerUnavailable: undefined });
  } catch (error) {
    if (!this.disposed)
      this.publish({
        callerUnavailable: error instanceof Error ? error.message : 'caller_journal_unavailable',
      });
  } finally {
    this.callerRestoring = false;
  }
}

export function pendingCaller(this: TuiController) {
  return [...this.value.callers.values()].find(
    (row) =>
      row.intent.scope.storeId === this.port.storeId &&
      row.intent.scope.sessionId === this.value.sessionId &&
      ['submitting', 'unknown'].includes(row.phase),
  );
}

export async function submitCaller(
  this: TuiController,
  scope: TuiDraftScope,
  request: TuiCallerRequest,
  question?: Pick<Interaction, 'id' | 'revision' | 'presentationSessionId'>,
): Promise<Command> {
  const port = this.port.callers;
  if (!port) throw Error('caller_port_unavailable');
  let intent: TuiCallerIntent;
  try {
    intent = await port.prepare(scope, request, question);
    if (
      intent.scope.storeId !== scope.storeId ||
      intent.scope.sessionId !== scope.sessionId ||
      intent.scope.workspaceId !== scope.workspaceId ||
      JSON.stringify(intent.request) !== JSON.stringify(request)
    )
      throw Error('caller_prepare_identity_mismatch');
  } catch (error) {
    throw Object.assign(error instanceof Error ? error : Error('caller_prepare_failed'), {
      notSubmitted: true,
    });
  }
  const key = callerKey(intent);
  this.publish({
    callers: new Map(this.value.callers).set(key, { intent, phase: 'submitting' }),
  });
  const result = await port.submit(intent);
  if (JSON.stringify(result.intent) !== JSON.stringify(intent))
    throw Error('caller_submit_identity_mismatch');
  this.publish({ callers: new Map(this.value.callers).set(key, result) });
  if (!result.command) {
    if (
      request.kind === 'input.steer' &&
      result.phase === 'rejected' &&
      result.error === 'input_target_stopped'
    ) {
      this.recordInputRejection(request.commandId, scope.sessionId, result.error);
      if (!this.disposed && this.value.sessionId === scope.sessionId) await this.refresh();
      throw Object.assign(Error(result.error), { notSubmitted: true });
    }
    throw Error('caller_outcome_unknown');
  }
  return result.command;
}

export async function lookupCaller(this: TuiController, key?: string): Promise<boolean> {
  const original = key ? this.value.callers.get(key) : this.pendingCaller();
  if (!original || !this.port.callers || this.disposed) return false;
  this.callerRead?.abort();
  const read = this.reading();
  this.callerRead = read;
  this.publish({ callerReading: callerKey(original.intent) });
  try {
    const result = await this.port.callers.lookup(original.intent, read.signal);
    if (read.signal.aborted || this.disposed) return true;
    if (JSON.stringify(result.intent) !== JSON.stringify(original.intent))
      throw Error('caller_lookup_identity_mismatch');
    this.publish({
      callers: new Map(this.value.callers).set(callerKey(original.intent), result),
    });
    if (result.command) this.recordRejectedInput(result.command);
    const pending = this.unknownIntents.get(original.intent.request.commandId);
    if (pending && result.command && ['accepted', 'applied', 'rejected'].includes(result.phase)) {
      this.unknownIntents.delete(pending.commandId);
      this.publish({
        ...(result.phase === 'rejected' &&
        this.value.startSubmission?.commandId === pending.commandId
          ? { startSubmission: undefined }
          : {}),
        intent: { ...pending, phase: result.phase },
      });
      this.settleDraft(pending.commandId);
    }
    if (original.intent.request.kind === 'execution.cancel') {
      const intent = this.value.jobStops.get(original.intent.request.commandId);
      if (intent)
        this.publish({
          jobStops: new Map(this.value.jobStops).set(original.intent.request.commandId, {
            ...intent,
            phase: result.phase === 'accepted' ? 'unknown' : result.phase,
          }),
        });
    }
  } catch {
  } finally {
    this.reads.delete(read);
    if (this.callerRead === read) this.publish({ callerReading: undefined });
  }
  return true;
}

export function cancelCallerRead(this: TuiController) {
  this.callerRead?.abort();
  this.publish({ callerReading: undefined });
}

export async function clearCaller(this: TuiController, key: string) {
  const original = this.value.callers.get(key);
  if (!original || !this.port.callers || !['applied', 'rejected'].includes(original.phase)) return;
  try {
    await this.port.callers.clear(original.intent);
    const callers = new Map(this.value.callers);
    callers.delete(key);
    this.publish({ callers });
  } catch (error) {
    this.publish({ error: error instanceof Error ? error.message : 'caller_clear_unavailable' });
  }
}

export async function openRecovery(this: TuiController) {
  if ((!this.port.recovery && !this.port.callers) || !this.value.snapshot || this.disposed) {
    this.publish({ error: 'recovery_unavailable' });
    return;
  }
  await this.restoreCallers();
  this.recoveryRestoring = true;
  this.recoveryRestoreFailed = false;
  this.publish({ panel: 'recovery', error: undefined });
  try {
    const restored = ((await this.port.recovery?.restore?.()) ?? []).map((saved) => {
      if (saved.status !== 'outcome_unknown') throw Error('recovery_restore_invalid');
      return { intent: parseTuiRecoveryIntent(saved.intent), status: 'outcome_unknown' as const };
    });
    if (restored.length > 128) throw Error('recovery_intent_limit');
    if (
      new Set([
        ...this.recoveryIntents.keys(),
        ...restored.map((saved) => saved.intent.request.commandId),
      ]).size > 128
    )
      throw Error('recovery_intent_limit');
    for (const saved of restored) {
      if (saved.status !== 'outcome_unknown') throw Error('recovery_restore_invalid');
      const original = this.recoveryIntents.get(saved.intent.request.commandId);
      if (original && JSON.stringify(original.intent) !== JSON.stringify(saved.intent))
        throw Error('recovery_restore_conflict');
      if (!original)
        this.recoveryIntents.set(
          saved.intent.request.commandId,
          freezeIntent(structuredClone(saved)),
        );
    }
    const first = [...this.recoveryIntents.values()].find((entry) =>
      ['submitting', 'accepted', 'outcome_unknown'].includes(entry.status),
    );
    if (first) this.publish({ recovery: first });
  } catch (error) {
    this.recoveryRestoreFailed = true;
    this.publish({
      error: error instanceof Error ? error.message : 'recovery_journal_unavailable',
    });
  } finally {
    this.recoveryRestoring = false;
  }
}

export async function submitRecovery(
  this: TuiController,
  kind: 'run' | 'report' | 'interrupt',
  targetId: string,
) {
  const port = this.port.recovery,
    snapshot = this.value.snapshot;
  if (
    !port ||
    !snapshot ||
    this.disposed ||
    this.recoveryRestoring ||
    this.recoveryRestoreFailed ||
    this.value.panel !== 'recovery' ||
    this.value.stale ||
    this.value.snapshotStale ||
    snapshot.view.session.rootSessionId !== snapshot.view.session.id ||
    snapshot.view.session.parentSessionId !== null ||
    (kind === 'interrupt' ? targetId !== 'confirm' : !/^[A-Za-z0-9_-]{1,128}$/.test(targetId))
  ) {
    this.publish({ error: 'recovery_scope_unavailable' });
    return;
  }
  if (this.recoveryRead && !this.recoveryRead.signal.aborted) return;
  if (
    [...this.recoveryIntents.values()].some(
      (entry) =>
        entry.intent.sessionId === snapshot.view.session.id &&
        ['submitting', 'accepted', 'outcome_unknown'].includes(entry.status),
    )
  ) {
    this.publish({ error: 'recovery_intent_pending' });
    return;
  }
  if (this.recoveryIntents.size >= 128) {
    this.publish({ error: 'recovery_intent_limit' });
    return;
  }
  const sessionId = snapshot.view.session.id,
    commandId = this.port.nextCommandId();
  const generation = this.generation;
  const read = this.reading();
  this.recoveryRead = read;
  let modelSelection: Awaited<ReturnType<TuiController['readCheckpointModel']>>;
  try {
    modelSelection =
      kind === 'run' && this.port.models
        ? await this.readCheckpointModel(snapshot.view.session.workspaceId, read.signal)
        : undefined;
  } catch (error) {
    this.reads.delete(read);
    if (this.recoveryRead === read) this.recoveryRead = undefined;
    if (!read.signal.aborted && generation === this.generation)
      this.publish({
        error: error instanceof Error ? error.message : 'model_settings_unavailable',
      });
    return;
  }
  if (read.signal.aborted || generation !== this.generation || this.value.panel !== 'recovery') {
    this.reads.delete(read);
    if (this.recoveryRead === read) this.recoveryRead = undefined;
    return;
  }
  const intent: TuiRecoveryIntent = freezeIntent(
    kind === 'interrupt'
      ? {
          kind,
          sessionId,
          request: {
            kind: 'session.recover',
            expectedStoreId: this.port.storeId,
            commandId,
            decision: 'interrupt',
          },
        }
      : kind === 'run'
        ? {
            kind,
            sessionId,
            request: {
              kind: 'run.resume',
              expectedStoreId: this.port.storeId,
              commandId,
              runId: targetId,
              ...(modelSelection ? { modelSelection } : {}),
            },
          }
        : {
            kind,
            sessionId,
            reportCommandId: targetId,
            request: { expectedStoreId: this.port.storeId, commandId },
          },
  );
  const pending: TuiRecoveryOutcome = { intent, status: 'submitting' };
  this.recoveryIntents.set(commandId, pending);
  this.publish({ recovery: pending, error: undefined });
  try {
    this.saveRecovery(intent, await port.submit(intent, read.signal));
  } catch {
    this.saveRecovery(intent, { intent, status: 'outcome_unknown' });
  } finally {
    this.reads.delete(read);
    if (this.recoveryRead === read) this.recoveryRead = undefined;
  }
}

export function saveRecovery(
  this: TuiController,
  intent: TuiRecoveryIntent,
  result: TuiRecoveryOutcome,
) {
  let safe: TuiRecoveryOutcome = { intent, status: 'outcome_unknown' };
  try {
    if (JSON.stringify(result.intent) !== JSON.stringify(intent))
      throw Error('recovery_scope_mismatch');
    if (result.status === 'failed' || result.status === 'outcome_unknown')
      safe = { ...result, intent };
    else {
      const command = result.command;
      if (
        !command ||
        command.id !== intent.request.commandId ||
        command.sessionId !== intent.sessionId ||
        command.originStoreId !== intent.request.expectedStoreId
      )
        throw Error('recovery_scope_mismatch');
      if (intent.kind === 'interrupt') {
        const checked = decodeSessionRecoveryCommand(command);
        if (
          result.status !== 'interrupted' ||
          checked.receipt.sessionId !== intent.sessionId ||
          checked.receipt.storeId !== intent.request.expectedStoreId
        )
          throw Error('recovery_scope_mismatch');
      } else if (intent.kind === 'run') {
        const checked = decodeRunResumeCommand(command);
        if (checked.status === 'accepted') {
          if (result.status !== 'accepted' || result.run) throw Error('recovery_scope_mismatch');
        } else if (
          result.status !== 'resumed' ||
          checked.receipt.runId !== intent.request.runId ||
          result.run?.id !== intent.request.runId ||
          result.run.originCommandId !== checked.receipt.originalCommandId
        )
          throw Error('recovery_scope_mismatch');
      } else {
        const checked = decodeJobReportResumeCommand(command);
        if (checked.receipt.reportCommandId !== intent.reportCommandId)
          throw Error('recovery_scope_mismatch');
        if (checked.receipt.outcome === 'report_suppressed') {
          if (result.status !== 'suppressed' || result.run) throw Error('recovery_scope_mismatch');
        } else if (checked.receipt.outcome === 'report_deferred') {
          if (result.status !== 'deferred' || result.run) throw Error('recovery_scope_mismatch');
        } else if (
          result.status !== 'resumed' ||
          result.run?.id !== checked.receipt.runId ||
          result.run.originCommandId !== intent.reportCommandId
        )
          throw Error('recovery_scope_mismatch');
      }
      if (
        result.run &&
        (result.run.sessionId !== intent.sessionId ||
          result.run.originStoreId !== intent.request.expectedStoreId)
      )
        throw Error('recovery_scope_mismatch');
      safe = { ...result, intent };
    }
  } catch {
    /* Preserve the original identity and keep the unverified receipt unknown. */
  }
  this.recoveryIntents.set(intent.request.commandId, safe);
  this.publish({ recovery: safe });
}

export async function lookupRecovery(this: TuiController, commandId?: string) {
  const saved = commandId
    ? this.recoveryIntents.get(commandId)
    : ([...this.recoveryIntents.values()].find((entry) =>
        ['submitting', 'accepted', 'outcome_unknown'].includes(entry.status),
      ) ?? this.value.recovery);
  if (!saved || !this.port.recovery || (this.recoveryRead && !this.recoveryRead.signal.aborted))
    return;
  const read = this.reading();
  this.recoveryRead = read;
  try {
    const result = await this.port.recovery.lookup(saved.intent, read.signal);
    if (!read.signal.aborted) this.saveRecovery(saved.intent, result);
  } catch {
    if (!read.signal.aborted)
      this.saveRecovery(saved.intent, { intent: saved.intent, status: 'outcome_unknown' });
  } finally {
    this.reads.delete(read);
    if (this.recoveryRead === read) this.recoveryRead = undefined;
  }
}

export function cancelRecoveryRead(this: TuiController) {
  this.recoveryRead?.abort();
}

export function pendingRecovery(this: TuiController, anySession = false) {
  return [...this.recoveryIntents.values()].some(
    (entry) =>
      (anySession || entry.intent.sessionId === this.value.sessionId) &&
      ['submitting', 'accepted', 'outcome_unknown'].includes(entry.status),
  );
}

export async function openStatus(this: TuiController) {
  const port = this.port.status,
    session = this.value.snapshot?.view.session;
  if (!port || !session || this.disposed) {
    this.publish({ error: 'host_status_unavailable' });
    return;
  }
  this.statusRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.statusRead = read;
  this.publish({
    panel: 'status',
    status: { facts: this.value.status?.facts, connection: 'checking' },
    error: undefined,
  });
  try {
    const facts = await port.read(session.id, session.workspaceId, read.signal);
    if (read.signal.aborted || generation !== this.generation || this.value.panel !== 'status')
      return;
    if (
      facts.identity.storeId !== this.port.storeId ||
      facts.scope.sessionId !== session.id ||
      facts.scope.workspaceId !== session.workspaceId
    )
      throw Error('host_status_scope_mismatch');
    this.publish({
      status: { facts: freezeIntent(structuredClone(facts)), connection: 'verified' },
    });
  } catch {
    if (!read.signal.aborted && generation === this.generation && this.value.panel === 'status')
      this.publish({
        status: {
          facts: this.value.status?.facts,
          connection: 'unknown',
          error: 'host_status_unavailable',
        },
      });
  } finally {
    this.reads.delete(read);
  }
}
