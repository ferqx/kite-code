import { createHash, randomUUID } from 'node:crypto';
import { open, rename, rm, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { OutputFileTarget } from '@kite-ai/client';
import { ClientError, type CreateWorkspaceRequest } from '@kite-ai/client';
import { isDesktopApplicationId } from '../../src/file-changes-bridge';
import type { FilePreviewCopyAction } from '../../src/file-preview-actions';
import type { InputMetadata, InputSubmission } from '../../src/input';
import { inputMetadata as buildInputMetadata } from '../../src/input';
import type {
  NativeCallerRecord,
  NativeRequest,
  NativeSessionSubmission,
} from '../../src/native-bridge';
import { nativeHasUnsettledWork } from '../../src/native-execution-observation';
import { projectlessDraftWorkspace } from '../../src/native-projectless';
import type { OutputDraftFile } from '../../src/output-files-bridge';
import { callerMetadata as buildCallerMetadata, callerCanonical } from '../caller-journal';
import type { DesktopFileApplicationHost } from '../desktop-file-applications';
import { openPreviewFile, type PreviewFileHost } from '../file-preview-actions';
import { LocalFilePreview } from '../local-file-preview';
import { NativeOfficeEditor } from '../office-editor';
import { canOpenOutputInApp, createOutputCopyPath, saveOutputFile } from '../output-files';
import { workspaceDelivery } from '../pptx-delivery-source';
import type { DraftScope } from '../private-data';
import { registerProjectlessWorkspace } from '../projectless-workspace';
import { NativeUploadedFilePreview } from '../uploaded-file-preview';
import type { NativeCaller } from './core';
import { sidebarPages } from './sidebar-pages';

export function messagePreviewScope(
  this: NativeCaller,
  generation: number,
  original?: { viewSelection: number; historyEpoch: number },
  source: 'workspace' | 'session' = 'workspace',
) {
  this.assertGeneration(generation);
  if (
    original &&
    (original.viewSelection !== this.selection || original.historyEpoch !== this.historyEpoch)
  )
    throw new ClientError('native_selection_changed');
  const storeId = this.client.serverInfo?.storeId;
  const sessionId = this.selected;
  const snapshot = this.messageReadSnapshot();
  if (!storeId || !sessionId || this.permissionUnavailable || snapshot?.view.storeId !== storeId)
    throw new ClientError('output_scope_unavailable');
  if (snapshot.view.session.parentSessionId !== null)
    throw new ClientError('child_session_readonly');
  // Only the host selects the source. Saved session data does not read a live path.
  if (
    snapshot.view.session.deletedAt !== null ||
    (source === 'workspace' && snapshot.workspaceUnavailable)
  )
    throw new ClientError('workspace_identity_unavailable');
  return { storeId, sessionId };
}

export function localInputFilePreview(
  this: NativeCaller,
  request: Extract<NativeRequest, { method: 'input.file.preview' }>,
  index: number,
) {
  const scope = this.messagePreviewScope(request.generation, request);
  const attachment = () => {
    const message = this.observedMessages.get(request.messageId);
    if (
      message?.role === 'user' &&
      message.status === 'complete' &&
      message.sessionId === scope.sessionId
    )
      return message.files?.[index];
    return undefined;
  };
  const original = attachment();
  if (
    !this.localFileReferences ||
    !original ||
    original.reference ||
    !original.uri.startsWith('file://')
  )
    throw new ClientError('local_preview_unavailable');
  const path = fileURLToPath(original.uri);
  const check = () => {
    const current = this.messagePreviewScope(request.generation, request);
    const file = attachment();
    if (
      current.storeId !== scope.storeId ||
      current.sessionId !== scope.sessionId ||
      !file ||
      file.reference ||
      file.name !== original.name ||
      file.uri !== original.uri
    )
      throw new ClientError('local_preview_replaced');
  };
  return {
    scope,
    name: original.name,
    check,
    authorize: async (read: (path: string) => Promise<void>) => {
      check();
      await this.openMessageFile(
        { ...request, method: 'messageFile.open', path, editor: 'vscode' },
        async (_editor, verified) => {
          check();
          await read(verified);
          check();
        },
      );
    },
  };
}

export function uploadedFilePreview(
  this: NativeCaller,
  request: Extract<NativeRequest, { method: 'input.file.preview' }>,
) {
  const scope = this.messagePreviewScope(request.generation, request);
  const subjectId = this.client.serverInfo?.subjectId;
  const attachment = () => {
    const message = this.observedMessages.get(request.messageId);
    if (
      message?.role !== 'user' ||
      message.status !== 'complete' ||
      message.sessionId !== scope.sessionId
    )
      return undefined;
    return [...(message.files ?? []), ...(message.images ?? [])].find(
      (item) => item.reference?.id === request.referenceId,
    );
  };
  const file = attachment();
  const reference = file?.reference;
  if (
    !file ||
    !reference ||
    !subjectId ||
    reference.subjectId !== subjectId ||
    reference.storeId !== scope.storeId ||
    reference.sessionId !== scope.sessionId ||
    reference.scope.kind !== 'session' ||
    reference.scope.id !== scope.sessionId ||
    !/^(0|[1-9][0-9]*)$/.test(reference.size)
  )
    throw new ClientError('local_preview_unavailable');
  const identity = JSON.stringify(file);
  const check = () => {
    const current = this.messagePreviewScope(request.generation, request);
    if (
      current.storeId !== scope.storeId ||
      current.sessionId !== scope.sessionId ||
      this.client.serverInfo?.subjectId !== subjectId ||
      JSON.stringify(attachment()) !== identity
    )
      throw new ClientError('local_preview_replaced');
  };
  const preview = new NativeUploadedFilePreview({
    key: JSON.stringify([
      request.generation,
      request.viewSelection,
      request.historyEpoch,
      scope,
      request.referenceId,
    ]),
    name: file.name,
    reference,
    inputFile: 'uri' in file,
    check,
    verify: async (signal) => {
      const current = await this.client.getSessionState(scope.sessionId, { signal });
      if (
        current.storeId !== scope.storeId ||
        current.session.id !== scope.sessionId ||
        current.session.deletedAt !== null
      )
        throw new ClientError('local_preview_replaced');
    },
    read: async (signal) =>
      (
        await this.client.readArtifact(
          scope.sessionId,
          { expectedStoreId: scope.storeId, refId: reference.id, scope: reference.scope },
          { expectedReference: reference, signal },
        )
      ).content,
    stream: (signal) => this.client.readInputFileStream(reference, { signal }),
    renderPdf: (page, signal) =>
      this.client.renderLocalPdfSnapshot(
        {
          expectedStoreId: scope.storeId,
          sessionId: scope.sessionId,
          sourceHash: reference.hash,
          refId: reference.id,
          page,
        },
        signal,
      ),
  });
  return { scope, preview };
}

export function checkOutputGeneration(this: NativeCaller, generation: number) {
  this.assertGeneration(generation);
}

export function startsSelectionActivation(
  this: NativeCaller,
  request: Extract<NativeRequest, { method: 'select' }>,
) {
  return (
    request.activationId === undefined ||
    this.activation === undefined ||
    request.activationId > this.activation.id
  );
}

export function checkOutputScope(this: NativeCaller, generation: number, target: OutputFileTarget) {
  this.assertGeneration(generation);
  this.outputSources.checkTarget(generation, target);
}

export function outputTargetCheck(
  this: NativeCaller,
  generation: number,
  target: OutputFileTarget,
) {
  this.assertGeneration(generation);
  return this.outputSources.targetCheck(generation, target);
}

export async function admitOutputTarget(
  this: NativeCaller,
  generation: number,
  target: OutputFileTarget,
) {
  this.assertGeneration(generation);
  const resolved = await this.outputSources.resolve(generation, target);
  this.checkOutputScope(generation, target);
  return resolved;
}

export async function renderLocalPreviewPdf(
  this: NativeCaller,
  generation: number,
  bytes: Uint8Array,
  sourceHash: string,
  page: number,
  signal: AbortSignal,
) {
  const scope = this.messagePreviewScope(generation);
  const result = await this.client.renderLocalPdfSnapshot(
    {
      expectedStoreId: scope.storeId,
      sessionId: scope.sessionId,
      sourceHash,
      page,
      data: Buffer.from(bytes).toString('base64'),
    },
    signal,
  );
  const current = this.messagePreviewScope(generation);
  if (current.storeId !== scope.storeId || current.sessionId !== scope.sessionId)
    throw new ClientError('local_preview_replaced');
  return result;
}

export async function renderPreviewPdf(
  this: NativeCaller,
  generation: number,
  target: OutputFileTarget,
  page: number,
  signal: AbortSignal,
) {
  const check = this.outputTargetCheck(generation, target);
  check();
  const result = await this.client.renderOutputPdfPage(target, { page, signal });
  check();
  return result;
}

export function officeSourceKey(this: NativeCaller, target: OutputFileTarget) {
  return callerCanonical([target.storeId, target.sessionId, target.fileId, target.locator]);
}

export async function openOfficeEditor(
  this: NativeCaller,
  request: { generation: number; target: OutputFileTarget },
  checkSender: () => void = () => {},
) {
  const resolved = await this.admitOutputTarget(request.generation, request.target);
  const access = this.outputTargetCheck(request.generation, request.target);
  const check = () => {
    access();
    checkSender();
  };
  check();
  if (!this.officeEditor) {
    const root = this.requirePrivateData().officeEditorRoot?.();
    if (!root) throw new ClientError('office_editor_storage_unavailable');
    this.officeEditor = new NativeOfficeEditor({
      root,
      storage: this.requirePrivateData().officeEditorStorage?.(),
    });
  }
  const editor = this.officeEditor;
  const snapshot = await editor.open({
    sourceKey: this.officeSourceKey(request.target),
    name: resolved.summary.name,
    check,
  });
  check();
  return { editor, snapshot, summary: resolved.summary, check };
}

export async function officeRevision(
  this: NativeCaller,
  request: {
    generation: number;
    target: OutputFileTarget;
    editorId: string;
    revision: number;
  },
  checkSender: () => void = () => {},
) {
  const state = await this.openOfficeEditor(request, checkSender);
  state.editor.assertSource(request.editorId, this.officeSourceKey(request.target));
  const revision = await state.editor.resolve(request.editorId, request.revision);
  state.check();
  return { ...state, revision };
}

export async function prepareOfficeDraft(
  this: NativeCaller,
  file: OutputDraftFile,
  generation: number,
) {
  const resolved = await this.admitOutputTarget(generation, file.target);
  if (
    resolved.summary.name !== file.name ||
    (file.ownerRunId && file.ownerRunId !== resolved.summary.ownerRunId)
  )
    throw new ClientError('output_draft_mismatch');
  if (!file.context?.editor) {
    if (file.context && file.context.sourceHash !== resolved.reference.hash)
      throw new ClientError('output_draft_mismatch');
    this.inputFiles.fromOutput(file.id, file.target, file.name);
    return;
  }
  const ref = file.context.editor;
  const state = await this.officeRevision({
    generation,
    target: file.target,
    editorId: ref.editorId,
    revision: ref.revision,
  });
  if (state.revision.hash !== ref.sourceHash) throw new ClientError('output_draft_mismatch');
  const editor = state.editor;
  this.inputFiles.fromOutput(file.id, file.target, file.name, {
    identity: JSON.stringify(ref),
    publish: async (client, storeId, sessionId, importId) => {
      const revision = await editor.resolve(ref.editorId, ref.revision);
      if (revision.hash !== ref.sourceHash) throw new ClientError('output_draft_mismatch');
      const mediaType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
      try {
        const previous = await client.getInputFileImport(sessionId, importId);
        if (
          previous.originStoreId !== storeId ||
          previous.sessionId !== sessionId ||
          previous.state === 'released' ||
          previous.name !== file.name ||
          previous.reference.hash !== ref.sourceHash ||
          previous.reference.size !== String(revision.size) ||
          previous.reference.mediaType !== mediaType
        )
          throw new ClientError('input_file_import_conflict');
        return {
          name: previous.name,
          uri: previous.uri,
          reference: previous.reference,
        };
      } catch (error) {
        if (!(error instanceof ClientError) || error.code !== 'input_file_not_found') throw error;
      }
      const stream = revision.openStream();
      try {
        return await client.uploadInputFile(
          sessionId,
          {
            expectedStoreId: storeId,
            id: importId,
            name: file.name,
            mediaType,
            size: String(revision.size),
            hash: revision.hash,
          },
          // The file stream emits bytes. Node and Bun declare different Web reader overloads.
          Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>,
        );
      } finally {
        stream.destroy();
      }
    },
  });
}

export async function saveOfficeRevision(
  this: NativeCaller,
  request: {
    generation: number;
    target: OutputFileTarget;
    editorId: string;
    revision: number;
  },
  pick: (name: string) => Promise<string | undefined>,
  checkSender: () => void = () => {},
) {
  const state = await this.officeRevision(request, checkSender);
  const destination = await pick(state.summary.name);
  state.check();
  if (!destination) return { kind: 'outputs.saved' as const, cancelled: true };
  const temporary = join(dirname(destination), `.kite-office-save-${randomUUID()}.tmp`);
  let file: Awaited<ReturnType<typeof open>> | undefined;
  const stream = state.revision.openStream();
  try {
    file = await open(temporary, 'wx', 0o600);
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of stream) {
      state.check();
      size += chunk.length;
      if (size > state.revision.size) throw Error('office_editor_integrity_failed');
      hash.update(chunk);
      let offset = 0;
      while (offset < chunk.length) {
        const written = await file.write(chunk, offset, chunk.length - offset);
        if (!written.bytesWritten) throw Error('office_editor_write_failed');
        offset += written.bytesWritten;
      }
    }
    if (size !== state.revision.size || hash.digest('hex') !== state.revision.hash)
      throw Error('office_editor_integrity_failed');
    await file.sync();
    await file.close();
    file = undefined;
    state.check();
    await rename(temporary, destination);
    return { kind: 'outputs.saved' as const, cancelled: false };
  } finally {
    stream.destroy();
    await file?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
  }
}

export async function materializeOutput(
  this: NativeCaller,
  generation: number,
  target: OutputFileTarget,
  path: string,
  check: () => void,
  signal?: AbortSignal,
) {
  const resolved = await this.admitOutputTarget(generation, target);
  const access = this.outputTargetCheck(generation, target);
  const current = () => {
    signal?.throwIfAborted();
    access();
    check();
  };
  current();
  if (/\.svg$/i.test(resolved.summary.name)) {
    const original = await workspaceDelivery(
      this,
      generation,
      target,
      resolved.reference.hash,
      resolved.summary.name,
      current,
    ).catch(() => undefined);
    current();
    if (original) {
      const handle = await LocalFilePreview.create(async (use) => {
        original.validate();
        await use(original.path);
      }, current).catch(() => undefined);
      current();
      if (handle) {
        try {
          const snapshot = await handle.materialize(path, signal);
          return { ...resolved.summary, ...snapshot };
        } finally {
          handle.release();
        }
      }
    }
  }
  await saveOutputFile(this.client, target, path, current, signal);
  return { ...resolved.summary, sourceHash: resolved.reference.hash };
}

export function invalidateOutputLibrary(this: NativeCaller) {
  this.clearOutputLibraryRefresh();
  this.outputLibraryRevision++;
  this.outputLibraryThumbnails.reset();
  this.changed();
}

export function scheduleOutputLibraryRefresh(this: NativeCaller) {
  // A collection publishes immutable delivery rows individually. Keep the
  // current admission through the burst. Hides, deletes and resets stay immediate.
  clearTimeout(this.outputLibraryRefreshTimer);
  const now = Date.now();
  this.outputLibraryRefreshDeadline ??= now + 1500;
  this.outputLibraryRefreshTimer = setTimeout(
    () => {
      this.clearOutputLibraryRefresh();
      this.outputLibraryRevision++;
      this.changed();
    },
    Math.max(0, Math.min(350, this.outputLibraryRefreshDeadline - now)),
  );
}

export function clearOutputLibraryRefresh(this: NativeCaller) {
  clearTimeout(this.outputLibraryRefreshTimer);
  this.outputLibraryRefreshTimer = undefined;
  this.outputLibraryRefreshDeadline = undefined;
}

export function checkLibraryOutput(
  this: NativeCaller,
  generation: number,
  target: OutputFileTarget,
) {
  this.assertGeneration(generation);
  if (this.observationUnavailable || this.client.serverInfo?.storeId !== target.storeId)
    throw new ClientError('output_library_unavailable');
}

export async function saveOutput(
  this: NativeCaller,
  request: {
    method?: 'outputs.save' | 'outputs.library.save';
    generation: number;
    target: OutputFileTarget;
  },
  pick: (name: string) => Promise<string | undefined>,
  checkSender: () => void,
  onSaved?: (path: string, current: () => void) => void | Promise<void>,
) {
  const { generation, target } = request;
  const library = request.method === 'outputs.library.save';
  const scopedFile = library ? undefined : await this.admitOutputTarget(generation, target);
  const access = library
    ? () => this.checkLibraryOutput(generation, target)
    : this.outputTargetCheck(generation, target);
  const current = () => {
    access();
    checkSender();
  };
  current();
  const resolved = scopedFile ?? (await this.client.resolveOutputFile(target));
  current();
  const destination = await pick(resolved.summary.name);
  current();
  if (!destination) return { kind: 'outputs.saved' as const, cancelled: true };
  await saveOutputFile(this.client, request.target, destination, current);
  if (onSaved) {
    current();
    await onSaved(destination, current);
  }
  return { kind: 'outputs.saved' as const, cancelled: false };
}

export async function removeLibraryOutput(
  this: NativeCaller,
  { generation, target }: { generation: number; target: OutputFileTarget },
  confirm: (name: string) => Promise<boolean>,
  checkSender: () => void,
) {
  const current = () => {
    this.checkLibraryOutput(generation, target);
    checkSender();
  };
  current();
  const resolved = await this.client.resolveOutputFile(target);
  current();
  if (!(await confirm(resolved.summary.name)))
    return { kind: 'outputs.library.removed' as const, removed: false };
  current();
  await this.client.removeOutputLibraryFile(target);
  current();
  this.invalidateOutputLibrary();
  return { kind: 'outputs.library.removed' as const, removed: true };
}

export async function operateOutputCopy(
  this: NativeCaller,
  request: { generation: number; target: OutputFileTarget },
  host: PreviewFileHost,
  action: FilePreviewCopyAction,
  checkSender: () => void,
) {
  const { generation, target } = request;
  const file = await this.admitOutputTarget(generation, target);
  const access = this.outputTargetCheck(generation, target);
  const current = () => {
    access();
    checkSender();
  };
  current();
  const name = file.summary.name;
  if (action === 'default' && !canOpenOutputInApp(name))
    throw Error('output_open_in_app_unsupported');
  if (action === 'default' || action === 'reveal') {
    const original = await workspaceDelivery(
      this,
      generation,
      target,
      file.reference.hash,
      name,
      current,
    ).catch(() => undefined);
    current();
    if (original)
      return this.openPreviewApplication(action, original.path, host, original.validate);
  }
  if (isDesktopApplicationId(action)) {
    await this.checkPreviewApplication(action, name);
    current();
  }
  let destination: string | undefined;
  try {
    destination = await createOutputCopyPath(host.downloadsDirectory(), name);
    current();
    await saveOutputFile(this.client, target, destination, current);
    current();
    await this.openPreviewApplication(action, destination, host, current);
  } catch (error) {
    if (destination) {
      await rm(destination, { force: true }).catch(() => {});
      await rmdir(dirname(destination)).catch(() => {});
    }
    throw error;
  }
}

export function openPreviewApplication(
  this: NativeCaller,
  action: FilePreviewCopyAction,
  path: string,
  host: PreviewFileHost,
  check: () => void,
) {
  if (isDesktopApplicationId(action))
    return this.fileApplications.openForPreview(action, path, check);
  return openPreviewFile(action, path, host, this.processes, check);
}

export function listPreviewApplications(
  this: NativeCaller,
  name: string,
  host: Pick<DesktopFileApplicationHost, 'icon'>,
) {
  return this.fileApplications.listForPreview(name, host);
}

export async function checkPreviewApplication(
  this: NativeCaller,
  action: FilePreviewCopyAction,
  name: string,
) {
  if (isDesktopApplicationId(action)) await this.fileApplications.previewApplication(name, action);
}

export function githubPreviewUrl(this: NativeCaller, path: string) {
  return this.workspaceChanges.githubUrl(path);
}

export function detach(this: NativeCaller) {
  this.resetModelRetryHistory();
  this.clearOutputLibraryRefresh();
  this.outputLibraryThumbnails.reset();
  if (this.selected && this.client.serverInfo?.storeId)
    this.detachedSelection = {
      storeId: this.client.serverInfo.storeId,
      sessionId: this.selected,
    };
  this.initialAdmission = undefined;
  this.directoryEnabled = false;
  this.releaseReads();
  this.background.release();
  this.invalidateDirectory(true);
  this.preparationConfiguration.release();
  this.workspaceObservation = undefined;
  this.selection++;
  this.generation = this.nextGeneration();
  this.images.reset();
  this.inputFiles.reset();
  this.selected = undefined;
  this.removedSelection = undefined;
}

export async function disposeNetwork(this: NativeCaller) {
  this.initialAdmission = undefined;
  clearTimeout(this.refreshTimer);
  this.refreshTimer = undefined;
  this.refreshRequested = false;
  this.releaseReads();
  this.background.release();
  this.invalidateDirectory();
  this.observer?.abort();
  this.client.disposeNetwork();
  await this.stream;
  this.observer = undefined;
  this.stream = undefined;
}

export async function close(this: NativeCaller) {
  this.closed = true;
  this.sessions.close();
  const skillMutation = this.skillMutation;
  this.detach();
  const stopped = Promise.all([
    this.processes.close(),
    this.workspaceChanges.close(),
    this.agentPlugins?.close(),
  ]);
  void stopped.catch(() => {});
  try {
    await this.images.close();
    await this.inputFiles.close();
    await this.officeEditor?.close();
    await this.imageReads.closeAll();
    await this.trajectory.close();
    await this.disposeNetwork();
    await this.inputQueue.close();
    await this.settingsMutations.tail;
    if (skillMutation) await Promise.allSettled([skillMutation]);
    await Promise.allSettled(this.creating.values());
    await this.conversation.close();
    this.input.disposeObserver();
    this.controller.disposeNetwork();
  } finally {
    await stopped;
  }
}

export async function exportTrajectory(
  this: NativeCaller,
  generation: number,
  path: string,
  snapshot: import('@kite-ai/trajectory').TrajectorySnapshot,
  includeEvidence: boolean,
  diagnostics = false,
): Promise<void> {
  this.assertGeneration(generation);
  await this.trajectory.export(path, snapshot, includeEvidence, diagnostics);
  this.assertGeneration(generation);
}

export function acceptWorkspaceRemoval(
  this: NativeCaller,
  result: import('../../src/native-bridge').NativeWorkspaceRemoval,
) {
  if (result.phase !== 'applied' || result.storeId !== this.client.serverInfo?.storeId) return;
  if (
    this.directory?.sessions.find((s) => s.id === this.selected)?.workspaceId ===
      result.workspaceId ||
    this.lastView?.snapshot.view.session.workspaceId === result.workspaceId
  ) {
    this.releaseReads(false);
    this.selected = undefined;
    this.lastView = undefined;
    this.contextWorkspace = undefined;
    this.resetModelRetryHistory();
    this.selection++;
  }
  this.invalidateDirectory();
  this.changed();
}

export function inputMetadata(this: NativeCaller, row: InputSubmission): InputMetadata {
  const metadata = buildInputMetadata(row);
  return this.callerJournal?.withdrawal(row.intent.commandId) === true
    ? { ...metadata, withdrawn: true }
    : metadata;
}

export function callerMetadata(this: NativeCaller, row: NativeCallerRecord) {
  const { commandId, kind } = row.intent.request;
  const withdrawn =
    row.phase === 'rejected' ? this.callerJournal?.withdrawal(commandId) : undefined;
  const attachmentDraft = this.privateData?.attachments?.proof(commandId);
  // Older interrupted clients may have committed rejection before recording the
  // recovery marker. The persisted consumed binding is still an unresolved proof.
  const recoveryAllowed =
    row.phase !== 'rejected' ||
    !['input.follow_up', 'input.steer'].includes(kind) ||
    withdrawn === false;
  const attachmentRecovery = recoveryAllowed
    ? (attachmentDraft?.recovery ??
      (row.phase === 'rejected' && this.privateData?.attachments?.recoveryItems(commandId)?.length
        ? {
            phase: 'unavailable' as const,
            sessionId: row.intent.scope.sessionId,
            workspaceId: row.intent.scope.workspaceId,
            error: 'attachment_recovery_pending',
          }
        : undefined))
    : undefined;
  return {
    ...buildCallerMetadata(row),
    ...(withdrawn === undefined ? {} : { withdrawn }),
    ...(attachmentDraft ? { attachmentDraft } : {}),
    ...(attachmentRecovery ? { attachmentRecovery } : {}),
  };
}

export function requireAttachments(this: NativeCaller) {
  const data = this.requirePrivateData().attachments;
  if (!data) throw new ClientError('attachment_storage_unavailable');
  return data;
}

export async function attachmentScope(
  this: NativeCaller,
  generation: number,
  sessionId: string,
  workspaceId?: string,
): Promise<DraftScope> {
  const storeId = this.client.serverInfo!.storeId!;
  if (sessionId === 'new-conversation') {
    const observed = this.workspaceObservation;
    if (
      !workspaceId ||
      this.observationUnavailable ||
      observed?.generation !== generation ||
      observed.storeId !== storeId ||
      (!observed.workspaces.some((workspace) => workspace.id === workspaceId) &&
        !(this.projectlessRoot && workspaceId === projectlessDraftWorkspace))
    )
      throw new ClientError('attachment_scope_unavailable');
    return { storeId, workspaceId, rootSessionId: sessionId };
  }
  if (this.observationUnavailable) throw new ClientError('attachment_scope_unavailable');
  const view = await (this.client.serverInfo?.capabilities.includes('session_state')
    ? this.client.getSessionState(sessionId)
    : this.client.getView(sessionId, { includeMessages: false }));
  this.assertGeneration(generation);
  if (view.session.deletedAt !== null) this.requireAttachments().deleteSession(storeId, sessionId);
  if (
    this.client.serverInfo?.storeId !== storeId ||
    view.storeId !== storeId ||
    view.session.id !== sessionId ||
    view.session.parentSessionId !== null ||
    view.session.deletedAt !== null ||
    (workspaceId !== undefined && workspaceId !== view.session.workspaceId)
  )
    throw new ClientError('attachment_scope_unavailable');
  return { storeId, workspaceId: view.session.workspaceId, rootSessionId: sessionId };
}

export function acceptDirectorySessionMutation(
  this: NativeCaller,
  result: NativeSessionSubmission,
) {
  if (
    result.phase !== 'applied' ||
    result.intent.expectedStoreId !== this.client.serverInfo?.storeId
  )
    return;
  if (result.kind === 'fork') {
    this.scheduleDirectoryRefresh();
    return;
  }
  const receipt = result.session;
  if (!receipt) return;
  if (result.kind === 'delete') {
    this.acceptSessionDeletion(result.intent.expectedStoreId, receipt.id, receipt.workspaceId);
    return;
  }
  const directory = this.directory;
  if (directory?.storeId === result.intent.expectedStoreId) {
    const row = directory.sessions.find(({ id }) => id === receipt.id);
    if (row && BigInt(row.controlRevision) <= BigInt(receipt.controlRevision)) {
      this.retireDirectoryRead();
      this.directory = {
        ...directory,
        sessions: directory.sessions.map((item) =>
          item === row
            ? { ...item, title: receipt.title, controlRevision: receipt.controlRevision }
            : item,
        ),
      };
    }
  }
  this.scheduleDirectoryRefresh();
  if (this.selected === result.sessionId && this.observer)
    this.scheduleSelectionRefresh(this.observer.signal);
  this.changed();
}

export function acceptSessionDeletion(
  this: NativeCaller,
  storeId: string,
  sessionId: string,
  workspaceId?: string,
) {
  if (storeId !== this.client.serverInfo?.storeId) return;
  const directory = this.directory?.storeId === storeId ? this.directory : undefined;
  const row = directory?.sessions.find(({ id }) => id === sessionId);
  if (row || this.directoryRead) this.retireDirectoryRead();
  if (directory && row) {
    const sessions = directory.sessions.filter(({ id }) => id !== sessionId);
    this.directory = { ...directory, sessions };
    this.directorySessionIndexes = new Map(sessions.map((session, index) => [session.id, index]));
  }
  this.directoryMessageActivity.delete(sessionId);
  this.directoryNewSessions.delete(sessionId);
  if (this.detachedSelection?.storeId === storeId && this.detachedSelection.sessionId === sessionId)
    this.detachedSelection = undefined;
  const view = this.messageReadSnapshot()?.view ?? this.controller.permissionView;
  const removedWorkspace =
    workspaceId ??
    (view?.storeId === storeId && view.session.id === sessionId
      ? view.session.workspaceId
      : row?.workspaceId);
  if (this.selected === sessionId && removedWorkspace) {
    this.removedSelection = { storeId, sessionId, workspaceId: removedWorkspace };
    this.releaseReads(false);
    this.controller.resetObservation();
    this.selected = undefined;
    this.lastView = undefined;
    this.contextWorkspace = undefined;
    this.permissionUnavailable = true;
    this.resetModelRetryHistory();
    this.selection++;
  }
  try {
    try {
      this.privateData?.browserResults?.deleteSession(storeId, sessionId);
    } finally {
      this.privateData?.attachments?.deleteSession(storeId, sessionId);
    }
  } finally {
    this.scheduleDirectoryRefresh();
    this.changed();
  }
}

export function retireDirectoryRead(this: NativeCaller) {
  this.projectPageAbort?.abort();
  // An in-flight observation may still contain the pre-mutation row.
  this.directoryEpoch++;
  this.directoryRead?.abort.abort();
  this.directoryRead = undefined;
}

export function providerRemovalSummary(
  this: NativeCaller,
  request: Extract<NativeRequest, { method: 'settings.providers.remove.confirm' }>,
  confirmed = false,
) {
  this.assertGeneration(request.generation);
  return this.providers.removalSummary(
    request.observationId,
    request.provider,
    request.connectionId,
    confirmed,
  );
}

export async function removeWorkspace(
  this: NativeCaller,
  generation: number,
  workspaceId: string,
  confirm: (label: string) => Promise<boolean>,
) {
  this.assertGeneration(generation);
  const name = this.workspaceDisplayNames.get(workspaceId);
  const result = await this.workspaceRemoval.remove(workspaceId, (label) => confirm(name ?? label));
  this.assertGeneration(generation);
  this.acceptWorkspaceRemoval(result);
  return result;
}

export async function prepareProjectlessWorkspace(
  this: NativeCaller,
  request: Extract<NativeRequest, { method: 'conversation.send' }>,
) {
  const { generation, creation } = request;
  const { workspaceId, expectedStoreId } = creation;
  const check = () => {
    this.assertGeneration(generation);
    if (this.client.serverInfo?.storeId !== expectedStoreId)
      throw new ClientError('store_identity_mismatch');
  };
  const root = this.projectlessRoot;
  if (
    !root ||
    !this.localFileReferences ||
    request.worktree ||
    request.targetBranch !== undefined ||
    request.intent.files?.length
  )
    throw new ClientError('projectless_workspace_unavailable');
  try {
    await registerProjectlessWorkspace(this.client, root, creation, check);
    sidebarPages(this)?.include(workspaceId);
    const directory = await this.readDirectory();
    if (!directory.workspaces.some((row) => row.id === workspaceId)) await this.readDirectory();
    check();
  } catch {
    check();
    throw new ClientError('projectless_workspace_unavailable');
  }
}

export async function registerWorkspace(
  this: NativeCaller,
  generation: number,
  workspace: Omit<CreateWorkspaceRequest, 'expectedStoreId'>,
) {
  this.assertGeneration(generation);
  const existing = (await this.client.listAllWorkspaces()).find(
    (w) => w.rootUri === workspace.rootUri,
  );
  this.assertGeneration(generation);
  const result = await this.client.createWorkspace({
    ...workspace,
    id: existing?.id ?? workspace.id,
    expectedStoreId: this.client.serverInfo!.storeId!,
    projectCommandId: randomUUID(),
  });
  this.assertGeneration(generation);
  sidebarPages(this)?.include(result.id);
  return result;
}

export async function hasActiveWork(this: NativeCaller, signal?: AbortSignal) {
  const sessions = await this.client.listAllSessions({ signal });
  for (const session of sessions) {
    const view = this.client.serverInfo?.capabilities.includes('session_state')
      ? await this.client.getSessionState(session.id, { signal })
      : await this.client.getView(session.id, { signal });
    if (nativeHasUnsettledWork(view.runs, view.executions)) return true;
  }
  return false;
}
