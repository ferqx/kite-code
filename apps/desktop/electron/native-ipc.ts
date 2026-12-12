import { lstat, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  type CallerCommandRequest,
  canonicalCallerCommandRequest,
  validateRequest,
} from '@kite-ai/client';
import {
  evidenceCloseRequestSchema,
  evidenceOpenSchema,
  evidenceReadRequestSchema,
  trajectoryReadRequestSchema,
  trajectoryScopeSchema,
} from '@kite-ai/trajectory';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { composeBrowserDraft, readBrowserAnnotations } from '../src/browser-annotation-content';
import {
  type DesktopEditor,
  isDesktopApplicationId,
  isDesktopEditor,
} from '../src/file-changes-bridge';
import { isFilePreviewCopyAction } from '../src/file-preview-actions';
import { type ImageZoomControl, validateImageZoom } from '../src/image-zoom';
import { inputImageCount } from '../src/input-images-bridge';
import {
  type NativeReply,
  type NativeRequest,
  type NativeResult,
  type NativeShellPreference,
  type NativeShellSettingsFacts,
  type NativeStartupReply,
  type NativeThemePreference,
  type NativeWindowAppearance,
  type NativeWindowAppearanceReply,
  type NativeWorktreeSettingsFacts,
  nativeChannel,
  nativeClipboardChannel,
  nativeStartupDiagnosticSaveChannel,
  nativeStartupStatusChannel,
  nativeThemeChannel,
  nativeWindowAppearanceChannel,
  nativeWindowMaximizeChannel,
} from '../src/native-bridge';
import {
  isNativeRecommendedModel,
  type NativeModelPreferenceReply,
  nativeModelPreferenceChannel,
} from '../src/native-model-preference-bridge';
import { type NativePlanModeReply, nativePlanModeChannel } from '../src/native-plan-mode';
import {
  type NativePreviewLayoutReply,
  nativePreviewLayoutChannel,
  parseNativePreviewLayout,
} from '../src/native-preview-layout-bridge';
import {
  isNativeSessionSectionChange,
  isNativeSessionSidebarChange,
  isNativeSessionSidebarId,
} from '../src/native-session-sidebar-bridge';
import {
  isOfficeEditContext,
  isOutputFileTarget,
  readOutputDraftFiles,
} from '../src/output-files-bridge';
import { isNativePluginRequest, nativePluginFields } from '../src/plugin-bridge';
import { promptTextForSend } from '../src/prompt-text';
import {
  isSkillMarketplaceQuery,
  isSkillMarketplaceSelection,
  isSkillMarketplaceUninstallSelection,
} from '../src/skill-marketplace-contract';
import { WORKSPACE_HISTORY_LIMIT, WORKSPACE_HISTORY_PAGE } from '../src/workspace-changes-bridge';
import type { DesktopFileApplicationHost } from './desktop-file-applications';
import {
  operateUploadedPreviewCopy,
  type PreviewFileHost,
  savePreviewOriginal,
} from './file-preview-actions';
import { LocalFilePreview } from './local-file-preview';
import { LocalPreviewSubmissions, localPreviewRequestContent } from './local-preview-submit';
import { parseNativeMcpOperation, parseNativeUserMcpOperation } from './mcp-input';
import type { nativeDisplayPreferences, nativeModelPreferences } from './model-preference';
import type { NativeCaller } from './native-caller';
import type { NativeRootWindow as BrowserWindow } from './native-root-window';
import { officeInteractionControlScript } from './office-preview-interaction';
import { canOpenOutputInApp } from './output-files';
import type { NativeOutputPreview } from './output-preview';
import { parseScheduledTaskSaveInput } from './scheduled-tasks';
import { saveStartupDiagnosticReport } from './startup-report';
import { decodeNativeTraceOperation } from './trace-extensions';
import { NativeUploadedFilePreview } from './uploaded-file-preview';

import { validateSearchOperation } from './web-search-ipc';

const requestBytes = 1048576,
  responseBytes = 4 * 1048576;
const fields: Record<NativeRequest['method'], readonly string[]> = {
  'localPreview.open': ['handleId', 'previewId', 'bounds'],
  'localPreview.release': ['handleId'],
  'localPreview.check': ['handleId'],
  'localPreview.action': ['handleId', 'action'],
  'localPreview.openApplications': ['handleId'],
  'localPreview.interaction': ['handleId', 'previewId', 'consumeRequest'],
  'localPreview.request.result': ['handleId', 'previewId', 'requestId', 'outcome'],
  'localPreview.submit': ['handleId', 'previewId', 'requestId', 'sessionId', 'intent'],
  'outputs.office.preview': [
    'target',
    'editorId',
    'revision',
    'previewId',
    'bounds',
    'initialSlide',
    'initialZoom',
  ],
  'outputs.office.save': ['target', 'editorId', 'revision'],
  'outputs.preview.interaction': ['previewId', 'consumeRequest'],
  'outputs.preview.control': ['previewId', 'control'],
  'outputs.preview.request.result': ['previewId', 'requestId', 'outcome'],
  'outputs.pdf.page': ['target', 'page'],
  'outputs.retry': ['scope', 'collectionId', 'expectedRevision'],
  'outputs.sources': ['scope'],
  'outputs.query': ['scope', 'runId', 'beforeKey', 'collectionBeforeKey', 'limit'],
  'outputs.library': ['storeId', 'search', 'category', 'before'],
  'outputs.library.thumbnail': ['target'],
  'outputs.library.save': ['target'],
  'outputs.library.remove': ['target'],
  'outputs.save': ['target'],
  'outputs.reveal': ['target'],
  'outputs.openInApp': ['target'],
  'outputs.openWith': ['target', 'action'],
  'outputs.openApplications': ['target'],
  'outputs.info': ['target'],
  'outputs.preview.open': ['target', 'bounds', 'previewId'],
  'outputs.preview.frame.ready': ['previewId'],
  'outputs.preview.close': ['previewId'],
  'outputs.preview.bounds': ['previewId', 'bounds'],
  'input.files.fromOutput': ['id', 'target', 'context'],
  'webSearch.settings.read': ['expectedStoreId'],
  'webSearch.settings.save': ['expectedStoreId', 'revision', 'draft', 'credential'],
  'webSearch.settings.test': ['expectedStoreId', 'revision', 'sessionId'],
  'webSearch.evidence': ['expectedStoreId', 'sessionId', 'executionId', 'viewSelection'],
  'trace.manage': ['operation'],
  'session.markRead': ['expectedStoreId', 'sessionId', 'runId', 'status'],
  'session.sidebar.change': ['expectedStoreId', 'sessionId', 'change'],
  'session.sidebar.section.change': ['expectedStoreId', 'change'],
  'session.window.open': ['expectedStoreId', 'sessionId'],
  'input.queue.read': ['readId', 'viewSelection', 'historyEpoch'],
  'input.queue.close': ['readId'],
  'input.queue.steer': ['observationId', 'targetCommandId', 'defer', 'modelSelection'],
  'input.queue.withdraw': ['observationId', 'targetCommandId', 'purpose'],
  'input.queue.reorder': ['observationId', 'commandIds'],
  'input.queue.lookup': ['commandId'],
  'input.queue.ack': ['commandId'],
  'input.attachments.read': ['sessionId', 'workspaceId'],
  'input.attachments.move': [
    'sessionId',
    'workspaceId',
    'revision',
    'targetRevision',
    'worktreeCommandId',
  ],
  'input.attachments.write': ['sessionId', 'workspaceId', 'revision', 'attachments'],
  'input.attachments.preview': ['sessionId', 'workspaceId', 'id', 'offset'],
  'input.images.begin': ['id', 'name', 'mediaType', 'size', 'hash'],
  'input.files.begin': ['id', 'name', 'mediaType', 'size'],
  'input.files.append': ['id', 'offset', 'data'],
  'input.files.finish': ['id'],
  'input.files.release': ['id'],
  'input.images.append': ['id', 'offset', 'data'],
  'input.images.finish': ['id'],
  'input.images.release': ['id'],
  'input.references.search': ['expectedStoreId', 'workspaceId', 'sessionId', 'query'],
  'input.references.resolve': ['expectedStoreId', 'workspaceId', 'sessionId', 'ids'],
  'input.image.open': ['readId', 'messageId', 'index', 'viewSelection', 'historyEpoch'],
  'input.file.preview': ['messageId', 'referenceId', 'fileIndex', 'viewSelection', 'historyEpoch'],
  'input.image.read': ['readId', 'offset'],
  'input.image.close': ['readId'],
  'scheduled.list': [],
  'scheduled.save': ['input', 'operation'],
  'scheduled.toggle': ['id', 'enabled'],
  'scheduled.delete': ['id'],
  'scheduled.runNow': ['id'],
  'extensions.open': ['readId', 'viewSelection', 'historyEpoch'],
  'planning.progress': ['viewSelection', 'historyEpoch', 'runId', 'history'],
  'extensions.query': ['readId', 'observationId', 'extensionId', 'queryId', 'input'],
  'extensions.read': ['readId', 'offset', 'limit'],
  'extensions.close': ['readId'],
  'extensions.release': [],
  'extensions.invoke': [
    'observationId',
    'commandId',
    'extensionId',
    'actionId',
    'definitionVersion',
    'input',
    'viewIndex',
    'actionIndex',
  ],
  'extensions.lookup': ['commandId'],
  'toolMessages.contextUsage': [
    'readId',
    'messageIds',
    'viewSelection',
    'historyEpoch',
    'activeExecutionId',
  ],
  'toolMessages.usage': ['readId', 'messageIds', 'viewSelection', 'historyEpoch'],
  'toolMessages.list': [
    'readId',
    'messageIds',
    'viewSelection',
    'historyEpoch',
    'commandOffsets',
    'executionIds',
    'includeAgentMessageBody',
  ],
  'toolMessages.runs': ['readId', 'messageIds', 'viewSelection', 'historyEpoch'],
  'toolMessages.close': ['readId'],
  'interactionHistory.open': ['readId', 'viewSelection', 'historyEpoch'],
  'interactionHistory.next': ['readId'],
  'interactionHistory.close': ['readId'],
  'interactionHistory.attachment.open': ['readId', 'key'],
  'interactionHistory.attachment.read': ['readId', 'offset', 'limit'],
  'interactionHistory.attachment.close': ['readId'],
  'fileChanges.list': ['readId', 'messageIds', 'viewSelection', 'historyEpoch'],
  'fileTargets.list': ['readId', 'messageIds', 'viewSelection', 'historyEpoch'],
  'workspaceChanges.worktrees': ['viewSelection'],
  'workspaceChanges.list': ['readId', 'viewSelection', 'review', 'knownReadId', 'side'],
  'workspaceChanges.lineStats': ['readId', 'side'],
  'workspaceChanges.detail': ['readId', 'changeId', 'listReadId', 'side'],
  'workspaceChanges.close': ['readId', 'side'],
  'fileChanges.detail': ['readId', 'changeId', 'offset', 'view'],
  'fileChanges.close': ['readId'],
  'fileChanges.open': ['changeId', 'editor'],
  'messageFile.open': ['viewSelection', 'historyEpoch', 'messageId', 'path', 'line', 'editor'],
  'background.open': ['readId'],
  'background.next': ['readId'],
  'background.close': ['readId'],
  'background.stop': ['observationId', 'executionId', 'commandId'],
  'background.output.open': ['observationId', 'executionId', 'readId', 'knownUpperSeq'],
  'background.shellCommand': ['observationId', 'executionId', 'readId', 'label'],
  'background.shellCommand.close': ['readId'],
  'background.output.next': ['readId'],
  'background.output.close': ['readId'],
  'background.child.open': [
    'earlier',
    'deferredBodies',
    'observationId',
    'executionId',
    'readId',
    'cursor',
    'changes',
    'preview',
    'target',
  ],
  'background.child.read': ['readId', 'offset', 'limit'],
  'background.child.close': ['readId'],
  'background.child.file': ['changeId', 'readId', 'offset', 'view'],
  'background.child.file.close': ['readId'],
  'background.child.text': ['handle', 'offset'],
  'background.child.model.open': ['handle', 'readId'],
  'background.child.model.read': ['readId', 'offset', 'limit'],
  'background.child.model.close': ['readId'],
  'background.child.image.open': ['handle', 'readId', 'index'],
  'background.child.image.read': ['readId', 'offset'],
  'background.child.image.close': ['readId'],
  ...nativePluginFields,
  'settings.skills.open': ['readId'],
  'settings.skills.document': ['readId', 'skillId', 'skillVersion', 'revision'],
  'settings.skills.document.close': ['readId'],
  'settings.skills.next': ['readId'],
  'settings.skills.close': ['readId'],
  'settings.skills.setEnabled': ['expectedStoreId', 'skillId', 'revision', 'enabled'],
  'settings.skills.search': ['query'],
  'settings.skills.install': ['selection'],
  'settings.skills.uninstall': ['selection'],
  'jobOutput.open': ['readId', 'executionId', 'viewSelection', 'historyEpoch'],
  'jobOutput.next': ['readId'],
  'jobOutput.close': ['readId'],
  'settings.userMcp.read': [],
  'settings.workspaceMcp.read': ['expectedStoreId', 'sessionId', 'workspaceId'],
  'settings.userMcp.close': [],
  'settings.userMcp.submit': ['observationId', 'operation'],
  'settings.userMcp.lookup': ['commandId'],
  'settings.userMcp.cancel': ['commandId'],
  'settings.userMcp.clear': ['commandId'],
  'settings.userMcp.tools': ['observationId', 'serverId', 'connectionGeneration', 'afterIndex'],
  'settings.mcp.read': [],
  'settings.mcp.close': [],
  'settings.mcp.sources': ['observationId', 'afterId'],
  'settings.mcp.snapshots': ['observationId', 'afterKey'],
  'settings.mcp.auth': ['observationId', 'serverId'],
  'settings.mcp.removePreview': ['observationId', 'serverId', 'scope'],
  'settings.mcp.submit': ['observationId', 'operation'],
  'settings.mcp.lookup': ['commandId'],
  'settings.mcp.cancel': ['commandId'],
  'settings.mcp.clear': ['commandId'],
  'settings.mcp.tools': ['observationId', 'recordKey', 'startIndex'],
  'settings.mcp.descriptor': ['observationId', 'recordKey', 'index', 'readId'],
  'settings.mcp.descriptor.read': ['readId', 'offset', 'limit'],
  'settings.mcp.descriptor.close': ['readId'],
  'interactions.next': ['viewGeneration', 'afterId'],
  'interactions.close': ['viewGeneration'],
  'settings.general.shell.read': [],
  'settings.general.fileApplications.read': [],
  'settings.general.shell.save': ['preference'],
  'settings.general.worktree.read': [],
  'settings.general.worktree.pick': [],
  'settings.general.worktree.save': ['directory'],
  'settings.models.read': ['scope', 'afterCommandId'],
  'input.models.read': [],
  'conversation.models.read': [],
  'conversation.branch': ['workspaceId'],
  'conversation.send': [
    'preparationRevision',
    'attachmentRevision',
    'attachmentSessionId',
    'creation',
    'intent',
    'draftLineEndings',
    'draftDocument',
    'permissionMode',
    'targetBranch',
    'worktree',
    'continueFromWorktreeFailure',
    'imageIds',
    'fileIds',
  ],
  'conversation.lookup': ['commandId'],
  'conversation.cancel': ['commandId', 'continueInWorkspace'],
  'settings.providers.read': [],
  'settings.providers.close': [],
  'settings.providers.remove.confirm': ['observationId', 'provider', 'connectionId'],
  'settings.providers.discover': ['observationId', 'readId', 'operation', 'secret'],
  'settings.providers.discover.cancel': ['readId'],
  'settings.providers.save': ['observationId', 'operation', 'secret'],
  'settings.providers.lookup': ['commandId'],
  'settings.models.close': [],
  'settings.models.enabled': ['observationId', 'modelId', 'enabled'],
  'settings.models.default': ['observationId', 'modelId'],
  'settings.models.lookup': ['commandId'],
  'fileRecovery.list': ['readId', 'afterKey'],
  'fileRecovery.detail': ['readId', 'pointId', 'inputRevision'],
  'fileRecovery.status': ['readId', 'pointId', 'restoreId'],
  'fileRecovery.begin': ['observationId', 'scope', 'title', 'inputRevision'],
  'fileRecovery.continue': ['intentId'],
  'fileRecovery.lookup': ['intentId', 'readId'],
  'fileRecovery.listSaved': [],
  'fileRecovery.close': ['readId'],
  'recovery.prepare': ['kind', 'targetId', 'readId'],
  'recovery.submit': ['observationId', 'confirm', 'modelSelection'],
  'recovery.lookup': ['commandId', 'readId'],
  'recovery.close': ['readId'],
  'session.observe': ['sessionId'],
  'session.directory.observe': ['sessionId'],
  'session.directory.copyMarkdown': ['sessionId'],
  'session.directory.submit': ['observationId', 'mutation'],
  'session.message.fork': [
    'sessionId',
    'messageId',
    'viewSelection',
    'historyEpoch',
    'modelSelection',
  ],
  'session.fork': ['observationId', 'title'],
  'messageEdit.send': [
    'sessionId',
    'messageId',
    'commandId',
    'content',
    'modelId',
    'reasoningEffort',
  ],
  'messageEdit.lookup': ['sessionId', 'messageId', 'commandId'],
  'messageEdit.cancel': ['sessionId', 'messageId', 'commandId'],
  'session.rename': ['observationId', 'title'],
  'session.delete': ['observationId'],
  lookupSessionMutation: ['commandId'],
  'context.read': ['sessionId', 'readId'],
  'context.next': ['sessionId', 'readId'],
  'context.close': ['readId'],
  'context.results.next': ['observationId'],
  'context.rewind': ['observationId', 'boundary'],
  'context.include': ['observationId', 'executionId', 'resultRevision', 'scope'],
  lookupContext: ['commandId'],
  'context.compress': ['observationId', 'focus', 'modelId', 'reasoningEffort'],
  'context.compressCurrent': [
    'sessionId',
    'viewSelection',
    'commandId',
    'modelId',
    'reasoningEffort',
  ],
  'context.resetCompression': ['observationId'],
  lookupCompression: ['commandId'],
  'grants.read': ['sessionId', 'afterSeq', 'upperSeq', 'revision'],
  'grants.clear': ['observationId'],
  lookupGrant: ['commandId'],
  'modelInputs.close': ['readId'],
  'modelInputs.list': ['readId', 'expectedStoreId', 'sessionId', 'afterSeq', 'upperSeq', 'limit'],
  'modelInput.open': ['readId', 'expectedStoreId', 'sessionId', 'executionId'],
  'modelInput.read': ['readId', 'offset', 'limit'],
  'modelInput.close': ['readId'],
  'modelOutput.open': ['readId', 'expectedStoreId', 'sessionId', 'executionId', 'messageId'],
  'modelOutput.read': ['readId', 'offset', 'limit'],
  'modelOutput.close': ['readId'],
  'trajectory.open': ['request'],
  'trajectory.events': ['request'],
  'trajectory.evidence.open': ['request'],
  'trajectory.evidence.read': ['request'],
  'trajectory.evidence.close': ['request'],
  'trajectory.cancel': [],
  'interactionAttachment.open': ['readId', 'key'],
  'interactionAttachment.read': ['readId', 'offset', 'limit'],
  'interactionAttachment.close': ['readId'],
  attach: [],
  state: [],
  directory: [],
  detach: [],
  'workspace.pick': [],
  'workspace.remove': ['workspaceId'],
  'workspace.openFolder': ['viewSelection', 'executionRootRevision'],
  'workspace.rename': ['expectedStoreId', 'workspaceId', 'name'],
  'workspace.removal.lookup': ['commandId'],
  select: ['sessionId', 'activationId'],
  createSession: ['workspaceId', 'commandId', 'sessionId', 'title', 'expectedStoreId'],
  messages: [
    'sessionId',
    'expectedStoreId',
    'readId',
    'afterSeq',
    'upperSeq',
    'limit',
    'changes',
    'resume',
    'previews',
    'window',
    'beforeSeq',
  ],
  'messages.close': ['readId'],
  'messages.text': ['viewSelection', 'historyEpoch', 'messageId', 'offset'],
  'execution.result': [
    'viewSelection',
    'historyEpoch',
    'executionId',
    'resultRevision',
    'planMessageId',
  ],
  submit: [
    'sessionId',
    'intent',
    'draft',
    'imageIds',
    'fileIds',
    'officeDocument',
    'attachmentRevision',
  ],
  'caller.prepare': ['sessionId', 'intent', 'draft'],
  'caller.submit': ['commandId'],
  'caller.lookup': ['commandId'],
  'caller.clear': ['commandId'],
  'caller.list': [],
  'caller.body': ['commandId', 'readId', 'offset', 'limit'],
  'caller.close': ['readId'],
  lookupInput: ['commandId'],
  lookupCreation: ['commandId'],
  'draft.list': ['afterId'],
  'draft.original': ['draftId'],
  cancelInput: ['commandId'],
  lookupPermission: ['commandId'],
  lookupInteraction: ['commandId'],
  'draft.read': ['sessionId', 'workspaceId'],
  'draft.write': [
    'sessionId',
    'workspaceId',
    'revision',
    'content',
    'browserAnnotations',
    'annotationImageOffset',
    'outputFiles',
  ],
  'permission.mode': ['observationId', 'mode', 'makeDefault'],
  'permission.trust': ['observationId', 'trusted'],
  'permission.refresh': [],
  'interaction.answer': ['interactionId', 'revision', 'answer'],
};
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('invalid_native_request');
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, keys: readonly string[]) {
  if (Object.keys(value).some((key) => !keys.includes(key))) throw Error('invalid_native_request');
}
export function decodeNativeRequest(value: unknown): NativeRequest {
  let bytes: number;
  try {
    const candidate = record(value);
    bytes =
      candidate.method === 'input.files.append' && candidate.data instanceof Uint8Array
        ? candidate.data.byteLength +
          Buffer.byteLength(JSON.stringify({ ...candidate, data: null }))
        : Buffer.byteLength(JSON.stringify(value));
  } catch {
    throw Error('invalid_native_request');
  }
  const candidate = record(value);
  if (
    candidate.method === 'settings.skills.document' &&
    (typeof candidate.skillId !== 'string' ||
      !candidate.skillId ||
      candidate.skillId.length > 128 ||
      typeof candidate.skillVersion !== 'string' ||
      !/^[a-f0-9]{64}$/.test(candidate.skillVersion) ||
      typeof candidate.revision !== 'string' ||
      !/^[a-f0-9]{64}$/.test(candidate.revision))
  )
    throw Error('invalid_native_request');
  if (
    bytes >
    (candidate.method === 'caller.prepare' ||
    candidate.method === 'submit' ||
    candidate.method === 'messageEdit.send' ||
    candidate.method === 'extensions.invoke'
      ? 16777216
      : candidate.method === 'trace.manage'
        ? 2 * 1048576 + 4096
        : requestBytes)
  )
    throw Error('native_request_too_large');
  const input = record(value),
    method = input.method;
  const skillCatalogueRevision =
    method === 'settings.skills.document' || method === 'settings.skills.setEnabled';
  if (
    method === 'session.markRead' &&
    (typeof input.runId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(input.runId) ||
      !['completed', 'failed', 'cancelled', 'interrupted'].includes(String(input.status)))
  )
    throw Error('invalid_native_request');
  if (
    (method === 'session.sidebar.change' || method === 'session.window.open') &&
    (!isNativeSessionSidebarId(input.expectedStoreId) ||
      !isNativeSessionSidebarId(input.sessionId) ||
      (method === 'session.sidebar.change' && !isNativeSessionSidebarChange(input.change)))
  )
    throw Error('invalid_native_request');
  if (
    method === 'session.sidebar.section.change' &&
    (!isNativeSessionSidebarId(input.expectedStoreId) ||
      !isNativeSessionSectionChange(input.change))
  )
    throw Error('invalid_native_request');
  if (
    method === 'input.references.search' &&
    (typeof input.query !== 'string' ||
      input.query.length > 192 ||
      [...input.query].some((character) => character.charCodeAt(0) < 32))
  )
    throw Error('invalid_native_request');
  if (
    method === 'input.references.resolve' &&
    (!Array.isArray(input.ids) ||
      input.ids.length < 1 ||
      input.ids.length > 12 ||
      new Set(input.ids).size !== input.ids.length ||
      input.ids.some(
        (id) =>
          typeof id !== 'string' ||
          !/^(?:skill|plugin):[^（）]{1,192}$/u.test(id) ||
          /[（）]/u.test(id) ||
          [...id].some((c) => c.charCodeAt(0) < 32),
      ))
  )
    throw Error('invalid_native_request');
  if (typeof method !== 'string' || !Object.hasOwn(fields, method))
    throw Error('invalid_native_request');
  if (method.startsWith('settings.plugins.')) {
    if (!isNativePluginRequest(input)) throw Error('invalid_native_request');
    return input;
  }
  if (
    [
      'outputs.office.preview',
      'outputs.office.save',
      'outputs.save',
      'outputs.reveal',
      'outputs.openInApp',
      'outputs.openWith',
      'outputs.openApplications',
      'outputs.info',
      'outputs.library.thumbnail',
      'outputs.library.save',
      'outputs.library.remove',
      'outputs.pdf.page',
      'outputs.preview.open',
      'input.files.fromOutput',
    ].includes(method) &&
    !isOutputFileTarget(input.target)
  )
    throw Error('invalid_native_request');
  if (
    (method === 'outputs.openWith' || method === 'localPreview.action') &&
    !isFilePreviewCopyAction(input.action) &&
    !(method === 'localPreview.action' && (input.action === 'save' || input.action === 'github'))
  )
    throw Error('invalid_native_request');
  if (
    method === 'input.files.fromOutput' &&
    input.context !== undefined &&
    !isOfficeEditContext(input.context)
  )
    throw Error('invalid_native_request');
  if (
    (method === 'outputs.preview.interaction' || method === 'localPreview.interaction') &&
    input.consumeRequest !== undefined &&
    typeof input.consumeRequest !== 'boolean'
  )
    throw Error('invalid_native_request');
  if (method === 'outputs.preview.request.result' || method === 'localPreview.request.result') {
    if (typeof input.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.requestId))
      throw Error('invalid_native_request');
    const outcome = record(input.outcome);
    if (
      Object.keys(outcome).some((k) => !['status', 'message'].includes(k)) ||
      !['accepted', 'failed', 'unknown'].includes(String(outcome.status)) ||
      (outcome.message !== undefined &&
        (typeof outcome.message !== 'string' || outcome.message.length > 1024))
    )
      throw Error('invalid_native_request');
  }
  if (method === 'outputs.preview.control') {
    const control = record(input.control);
    if (control.kind === 'image-zoom') validateImageZoom(control as ImageZoomControl);
    else
      officeInteractionControlScript(
        control as import('../src/output-files-bridge').OfficePreviewControl,
      );
  }
  if (method === 'outputs.office.preview') {
    if (input.initialSlide !== undefined)
      officeInteractionControlScript({ kind: 'slide', value: input.initialSlide as number });
    if (input.initialZoom !== undefined)
      officeInteractionControlScript({ kind: 'zoom', value: input.initialZoom as number | 'fit' });
  }
  if (method.startsWith('outputs.office.')) {
    if (typeof input.editorId !== 'string' || !/^[a-f0-9]{64}$/.test(input.editorId))
      throw Error('invalid_native_request');
    const revision = input.revision;
    if (!Number.isSafeInteger(revision) || Number(revision) < 0 || Number(revision) > 10000)
      throw Error('invalid_native_request');
  }
  if (
    method === 'outputs.pdf.page' &&
    (!Number.isSafeInteger(input.page) || Number(input.page) < 1 || Number(input.page) > 100000)
  )
    throw Error('invalid_native_request');
  if (method === 'outputs.retry') {
    const scope = record(input.scope);
    exact(scope, ['storeId', 'sessionId']);
    if (
      ![scope.storeId, scope.sessionId].every(
        (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v),
      ) ||
      typeof input.collectionId !== 'string' ||
      !/^collection\/[0-9]{20}\/[A-Za-z0-9_.:-]+$/.test(input.collectionId) ||
      input.collectionId.length > 1024 ||
      typeof input.expectedRevision !== 'string' ||
      !/^(0|[1-9][0-9]*)$/.test(input.expectedRevision)
    )
      throw Error('invalid_native_request');
  }
  if (method === 'outputs.library') {
    if (
      typeof input.storeId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(input.storeId) ||
      (input.search !== undefined &&
        (typeof input.search !== 'string' || input.search.length > 200)) ||
      (input.category !== undefined &&
        !['all', 'documents', 'spreadsheets', 'presentations', 'images', 'other'].some(
          (value) => value === input.category,
        )) ||
      (input.before !== undefined &&
        (!Array.isArray(input.before) ||
          input.before.length !== 3 ||
          !input.before.every((value) => typeof value === 'string' && value.length <= 256)))
    )
      throw Error('invalid_native_request');
  }
  if (method === 'outputs.query' || method === 'outputs.sources') {
    const scope = record(input.scope);
    exact(scope, ['storeId', 'sessionId']);
    if (
      ![scope.storeId, scope.sessionId].every(
        (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v),
      ) ||
      (input.runId !== undefined &&
        (typeof input.runId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.runId))) ||
      (input.beforeKey !== undefined &&
        (typeof input.beforeKey !== 'string' || input.beforeKey.length > 1024)) ||
      (input.collectionBeforeKey !== undefined &&
        (typeof input.collectionBeforeKey !== 'string' ||
          input.collectionBeforeKey.length > 1024)) ||
      (input.limit !== undefined &&
        (!Number.isInteger(input.limit) || Number(input.limit) < 1 || Number(input.limit) > 50))
    )
      throw Error('invalid_native_request');
  }
  if (
    (method.startsWith('outputs.preview.') ||
      method === 'outputs.office.preview' ||
      [
        'localPreview.open',
        'localPreview.interaction',
        'localPreview.request.result',
        'localPreview.submit',
      ].includes(method)) &&
    (typeof input.previewId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.previewId))
  )
    throw Error('invalid_native_request');
  if (
    method === 'localPreview.open' ||
    method === 'outputs.preview.open' ||
    method === 'outputs.preview.bounds' ||
    method === 'outputs.office.preview'
  ) {
    const bounds = record(input.bounds);
    exact(bounds, ['x', 'y', 'width', 'height']);
    if (
      !Object.values(bounds).every(
        (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 16384,
      )
    )
      throw Error('invalid_native_request');
  }
  if (
    method.startsWith('localPreview.') &&
    (typeof input.handleId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.handleId))
  )
    throw Error('invalid_native_request');
  if (
    method === 'settings.general.shell.save' &&
    input.preference !== 'auto' &&
    input.preference !== 'git-bash' &&
    input.preference !== 'powershell' &&
    input.preference !== 'powershell-7'
  )
    throw Error('invalid_native_request');
  if (method === 'settings.skills.search' && !isSkillMarketplaceQuery(input.query))
    throw Error('invalid_skill_marketplace_query');
  if (
    method === 'settings.general.worktree.save' &&
    input.directory !== null &&
    (typeof input.directory !== 'string' ||
      input.directory.length < 1 ||
      input.directory.length > 4096)
  )
    throw Error('invalid_native_request');
  if (method === 'settings.skills.install' && !isSkillMarketplaceSelection(input.selection))
    throw Error('invalid_skill_marketplace_selection');
  if (
    method === 'settings.skills.uninstall' &&
    !isSkillMarketplaceUninstallSelection(input.selection)
  )
    throw Error('invalid_skill_marketplace_selection');
  const resourceId = (value: unknown) =>
    typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  if (
    method === 'settings.skills.setEnabled' &&
    (typeof input.skillId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u.test(input.skillId) ||
      typeof input.revision !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(input.revision) ||
      typeof input.enabled !== 'boolean')
  )
    throw Error('invalid_native_request');
  if (
    input.attachmentRevision !== undefined &&
    (!['submit', 'conversation.send'].includes(method) ||
      !Number.isSafeInteger(input.attachmentRevision) ||
      Number(input.attachmentRevision) < 0)
  )
    throw Error('invalid_native_request');
  if (method.startsWith('input.attachments.')) {
    if (
      method === 'input.attachments.move' &&
      (input.sessionId === 'new-conversation' ||
        !resourceId(input.workspaceId) ||
        !Number.isSafeInteger(input.targetRevision) ||
        Number(input.targetRevision) < 0 ||
        (input.worktreeCommandId !== undefined && !resourceId(input.worktreeCommandId)))
    )
      throw Error('invalid_native_request');
    if (input.sessionId === 'new-conversation' && !resourceId(input.workspaceId))
      throw Error('invalid_native_request');
    if (
      method === 'input.attachments.preview' &&
      (!resourceId(input.id) || !Number.isSafeInteger(input.offset) || Number(input.offset) < 0)
    )
      throw Error('invalid_native_request');
    if (method === 'input.attachments.write') {
      if (!Array.isArray(input.attachments) || input.attachments.length > 128)
        throw Error('invalid_native_request');
      const ids = new Set();
      for (const raw of input.attachments) {
        const item = record(raw);
        exact(item, ['id', 'kind', 'name', 'state', 'mediaType', 'size', 'hash', 'uri', 'error']);
        if (
          !resourceId(item.id) ||
          ids.has(item.id) ||
          !['image', 'file', 'reference'].includes(String(item.kind)) ||
          typeof item.name !== 'string' ||
          !item.name ||
          item.name.length > 512 ||
          (item.state !== undefined && !['ready', 'error'].includes(String(item.state))) ||
          (item.mediaType !== undefined &&
            (typeof item.mediaType !== 'string' || item.mediaType.length > 256)) ||
          (item.size !== undefined &&
            (!Number.isSafeInteger(item.size) ||
              Number(item.size) < 0 ||
              Number(item.size) > 256 * 1024 * 1024)) ||
          (item.hash !== undefined &&
            (typeof item.hash !== 'string' || !/^[a-f0-9]{64}$/.test(item.hash))) ||
          (item.error !== undefined && (typeof item.error !== 'string' || item.error.length > 1024))
        )
          throw Error('invalid_native_request');
        if (item.kind === 'reference') {
          try {
            if (typeof item.uri !== 'string' || item.uri.length > 32768 || !fileURLToPath(item.uri))
              throw Error();
          } catch {
            throw Error('invalid_native_request');
          }
        } else if (item.uri !== undefined) throw Error('invalid_native_request');
        ids.add(item.id);
      }
    }
  }
  if (method.startsWith('input.files.')) {
    if (typeof input.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(input.id))
      throw Error('invalid_native_request');
    if (
      method === 'input.files.begin' &&
      (typeof input.name !== 'string' ||
        !input.name ||
        input.name.length > 512 ||
        typeof input.mediaType !== 'string' ||
        !input.mediaType ||
        input.mediaType.length > 256 ||
        !Number.isSafeInteger(input.size) ||
        Number(input.size) < 0 ||
        Number(input.size) > 256 * 1024 * 1024)
    )
      throw Error('invalid_native_request');
    if (
      method === 'input.files.append' &&
      (!(input.data instanceof Uint8Array) ||
        !input.data.byteLength ||
        input.data.byteLength > 65536 ||
        !Number.isSafeInteger(input.offset) ||
        Number(input.offset) < 0)
    )
      throw Error('invalid_native_request');
  }
  if (
    input.fileIds !== undefined &&
    (!['submit', 'conversation.send'].includes(method) ||
      !Array.isArray(input.fileIds) ||
      input.fileIds.length > 128 ||
      !input.fileIds.every((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id)) ||
      new Set(input.fileIds).size !== input.fileIds.length)
  )
    throw Error('invalid_native_request');
  if (method.startsWith('input.images.')) {
    if (typeof input.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(input.id))
      throw Error('invalid_native_request');
    if (
      method === 'input.images.begin' &&
      (typeof input.name !== 'string' ||
        !input.name ||
        input.name.length > 512 ||
        !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(input.mediaType)) ||
        !Number.isSafeInteger(input.size) ||
        Number(input.size) <= 0 ||
        Number(input.size) > 16 * 1024 * 1024 ||
        typeof input.hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(input.hash))
    )
      throw Error('invalid_native_request');
    if (
      method === 'input.images.append' &&
      (!Number.isSafeInteger(input.offset) ||
        Number(input.offset) < 0 ||
        typeof input.data !== 'string' ||
        input.data.length > 87384 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(input.data))
    )
      throw Error('invalid_native_request');
  }
  if (method.startsWith('input.queue.')) {
    const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
    if (
      (method === 'input.queue.read' &&
        (!Number.isSafeInteger(input.viewSelection) ||
          Number(input.viewSelection) < 0 ||
          !Number.isSafeInteger(input.historyEpoch) ||
          Number(input.historyEpoch) < 0)) ||
      (method === 'input.queue.steer' &&
        (!id(input.targetCommandId) ||
          (input.defer !== undefined && input.defer !== true) ||
          (input.modelSelection !== undefined && !isNativeRecommendedModel(input.modelSelection)) ||
          !Number.isSafeInteger(input.observationId) ||
          Number(input.observationId) < 1)) ||
      (method === 'input.queue.withdraw' &&
        (!id(input.targetCommandId) || !['edit', 'delete'].includes(String(input.purpose)))) ||
      (method === 'input.queue.reorder' &&
        (!Array.isArray(input.commandIds) ||
          input.commandIds.length > 4096 ||
          !input.commandIds.every(id) ||
          new Set(input.commandIds).size !== input.commandIds.length))
    )
      throw Error('invalid_native_request');
  }
  if (
    input.imageIds !== undefined &&
    (!['submit', 'conversation.send'].includes(method) ||
      !Array.isArray(input.imageIds) ||
      input.imageIds.length > inputImageCount ||
      !input.imageIds.every((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id)) ||
      new Set(input.imageIds).size !== input.imageIds.length)
  )
    throw Error('invalid_native_request');
  if (method.startsWith('input.image.')) {
    if (typeof input.readId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.readId))
      throw Error('invalid_native_request');
    if (
      method === 'input.image.open' &&
      (typeof input.messageId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(input.messageId) ||
        !Number.isSafeInteger(input.index) ||
        Number(input.index) < 0 ||
        !Number.isSafeInteger(input.viewSelection) ||
        Number(input.viewSelection) < 0 ||
        !Number.isSafeInteger(input.historyEpoch) ||
        Number(input.historyEpoch) < 0)
    )
      throw Error('invalid_native_request');
    if (
      method === 'input.image.read' &&
      (!Number.isSafeInteger(input.offset) || Number(input.offset) < 0)
    )
      throw Error('invalid_native_request');
  }
  if (
    method === 'input.file.preview' &&
    (!Number.isSafeInteger(input.viewSelection) ||
      Number(input.viewSelection) < 1 ||
      !Number.isSafeInteger(input.historyEpoch) ||
      Number(input.historyEpoch) < 0 ||
      typeof input.messageId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(input.messageId) ||
      (input.fileIndex === undefined
        ? typeof input.referenceId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.referenceId)
        : input.referenceId !== undefined ||
          !Number.isSafeInteger(input.fileIndex) ||
          Number(input.fileIndex) < 0 ||
          Number(input.fileIndex) >= 128))
  )
    throw Error('invalid_native_request');
  if (method === 'scheduled.save') {
    parseScheduledTaskSaveInput(input.input);
    if (input.operation !== 'create' && input.operation !== 'update')
      throw Error('invalid_native_request');
    if (input.operation === 'update' && !(input.input as { id?: string }).id)
      throw Error('invalid_native_request');
  }
  if (
    method.startsWith('scheduled.') &&
    method !== 'scheduled.list' &&
    method !== 'scheduled.save'
  ) {
    if (typeof input.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.id))
      throw Error('invalid_native_request');
    if (method === 'scheduled.toggle' && typeof input.enabled !== 'boolean')
      throw Error('invalid_native_request');
  }
  if (method === 'extensions.open' || method === 'planning.progress') {
    for (const key of ['viewSelection', 'historyEpoch'])
      if (!Number.isSafeInteger(input[key]) || Number(input[key]) < 0)
        throw Error('invalid_native_request');
  }
  if (
    method === 'planning.progress' &&
    (!resourceId(input.runId) || typeof input.history !== 'boolean')
  )
    throw Error('invalid_native_request');
  if (method === 'extensions.read') {
    if (
      !Number.isSafeInteger(input.offset) ||
      Number(input.offset) < 0 ||
      !Number.isInteger(input.limit) ||
      Number(input.limit) < 1 ||
      Number(input.limit) > 65536
    )
      throw Error('invalid_native_request');
  }
  if (method === 'extensions.invoke') {
    try {
      validateRequest('ExtensionCommandRequest', {
        kind: 'extension.invoke',
        expectedStoreId: 'native-observed-store',
        commandId: input.commandId,
        extensionId: input.extensionId,
        actionId: input.actionId,
        definitionVersion: input.definitionVersion,
        input: input.input,
      });
    } catch {
      throw Error('invalid_native_request');
    }
    if ((input.viewIndex === undefined) !== (input.actionIndex === undefined))
      throw Error('invalid_native_request');
    for (const key of ['viewIndex', 'actionIndex'])
      if (input[key] !== undefined && (!Number.isSafeInteger(input[key]) || Number(input[key]) < 0))
        throw Error('invalid_native_request');
  }
  if (method === 'extensions.query') {
    if (
      typeof input.extensionId !== 'string' ||
      !input.extensionId ||
      typeof input.queryId !== 'string' ||
      !input.queryId ||
      input.input === undefined
    )
      throw Error('invalid_native_request');
    try {
      validateRequest('ExtensionCommandRequest', {
        kind: 'extension.invoke',
        expectedStoreId: 'native-observed-store',
        commandId: 'native-query-validation',
        extensionId: input.extensionId,
        actionId: input.queryId,
        definitionVersion: 'query',
        input: input.input,
      });
      if (encodeURIComponent(JSON.stringify(input.input)).length > 8192)
        throw Error('invalid_native_request');
    } catch {
      throw Error('invalid_native_request');
    }
  }
  if (
    method.startsWith('background.') &&
    input.surface !== undefined &&
    input.surface !== 'environment'
  )
    throw Error('invalid_native_request');
  if (method === 'settings.userMcp.submit') parseNativeUserMcpOperation(input.operation);
  if (
    method === 'settings.userMcp.tools' &&
    (typeof input.serverId !== 'string' ||
      !/^mcp-[a-f0-9]{64}$/.test(input.serverId) ||
      !Number.isSafeInteger(input.connectionGeneration) ||
      Number(input.connectionGeneration) < 1 ||
      (input.afterIndex !== undefined &&
        (!Number.isSafeInteger(input.afterIndex) ||
          Number(input.afterIndex) < 0 ||
          Number(input.afterIndex) > 16383)))
  )
    throw Error('invalid_native_request');
  if (
    method === 'settings.workspaceMcp.read' &&
    [input.expectedStoreId, input.sessionId, input.workspaceId].some(
      (part) => typeof part !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(part),
    )
  )
    throw Error('invalid_native_request');
  if (method.startsWith('settings.mcp.')) {
    if (method === 'settings.mcp.submit') parseNativeMcpOperation(input.operation);
    if (method === 'settings.mcp.removePreview')
      parseNativeMcpOperation({ kind: 'remove', serverId: input.serverId, scope: input.scope });
    if (
      method === 'settings.mcp.sources' &&
      (typeof input.afterId !== 'string' || !/^mcp-[a-f0-9]{64}$/.test(input.afterId))
    )
      throw Error('invalid_native_request');
    for (const key of ['recordKey', 'afterKey'])
      if (
        fields[method as NativeRequest['method']].includes(key) &&
        (typeof input[key] !== 'string' || !/^tools\/[a-f0-9]{64}$/.test(input[key] as string))
      )
        throw Error('invalid_native_request');
    if (
      method === 'settings.mcp.auth' &&
      (typeof input.serverId !== 'string' || !/^mcp-[a-f0-9]{64}$/.test(input.serverId))
    )
      throw Error('invalid_native_request');
    for (const key of ['startIndex', 'index'])
      if (
        fields[method as NativeRequest['method']].includes(key) &&
        (!Number.isSafeInteger(input[key]) || Number(input[key]) < 0 || Number(input[key]) > 16383)
      )
        throw Error('invalid_native_request');
    if (
      method === 'settings.mcp.descriptor.read' &&
      (!Number.isSafeInteger(input.offset) ||
        Number(input.offset) < 0 ||
        Number(input.offset) > 134217728 ||
        !Number.isSafeInteger(input.limit) ||
        Number(input.limit) < 1 ||
        Number(input.limit) > 65536)
    )
      throw Error('invalid_native_request');
  }
  if (
    (method === 'interactionHistory.open' ||
      method === 'jobOutput.open' ||
      method === 'fileChanges.list' ||
      method === 'fileTargets.list' ||
      method === 'toolMessages.list' ||
      method === 'toolMessages.runs' ||
      method === 'toolMessages.usage' ||
      method === 'toolMessages.contextUsage' ||
      method === 'messageFile.open') &&
    (!Number.isSafeInteger(input.viewSelection) ||
      Number(input.viewSelection) < 1 ||
      !Number.isSafeInteger(input.historyEpoch) ||
      Number(input.historyEpoch) < 0)
  )
    throw Error('invalid_native_request');
  if (
    (method === 'settings.models.enabled' || method === 'settings.models.default') &&
    (typeof input.modelId !== 'string' || !input.modelId.length || input.modelId.length > 128)
  )
    throw Error('invalid_native_request');
  if (method === 'settings.models.enabled' && typeof input.enabled !== 'boolean')
    throw Error('invalid_native_request');
  if (
    method === 'settings.models.read' &&
    (input.scope !== 'user' ||
      (input.afterCommandId !== undefined &&
        (typeof input.afterCommandId !== 'string' ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(input.afterCommandId))))
  )
    throw Error('invalid_native_request');
  if (
    method === 'settings.providers.remove.confirm' &&
    (!['openai', 'deepseek', 'compatible', 'ollama'].includes(String(input.provider)) ||
      typeof input.connectionId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(input.connectionId))
  )
    throw Error('invalid_native_request');
  if (method === 'settings.providers.save' || method === 'settings.providers.discover') {
    const operation = record(input.operation);
    const save = method === 'settings.providers.save';
    exact(operation, [
      ...(save ? ['kind', 'name', 'modelNames'] : []),
      'provider',
      'protocol',
      'connectionId',
      'baseURL',
      'credential',
    ]);
    if (
      (operation.kind !== undefined &&
        operation.kind !== 'upsert' &&
        operation.kind !== 'remove') ||
      (operation.name !== undefined &&
        (typeof operation.name !== 'string' ||
          !operation.name.trim() ||
          operation.name.length > 120 ||
          [...operation.name].some(
            (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
          ))) ||
      (operation.kind === 'remove' &&
        (operation.connectionId === null ||
          operation.credential !== 'none' ||
          input.secret !== undefined ||
          !Array.isArray(operation.modelNames) ||
          operation.modelNames.length !== 0)) ||
      !['openai', 'deepseek', 'compatible', 'ollama', 'codex'].includes(
        String(operation.provider),
      ) ||
      (operation.protocol !== undefined &&
        operation.protocol !== 'chat-completions' &&
        operation.protocol !== 'responses') ||
      (operation.protocol === 'responses' &&
        operation.provider !== 'openai' &&
        operation.provider !== 'compatible' &&
        operation.provider !== 'codex') ||
      (operation.provider === 'codex' && operation.protocol !== 'responses') ||
      !(
        operation.connectionId === null ||
        (typeof operation.connectionId === 'string' &&
          /^[a-f0-9]{64}$/.test(operation.connectionId))
      ) ||
      typeof operation.baseURL !== 'string' ||
      !operation.baseURL ||
      operation.baseURL.length > 4096 ||
      (save &&
        (!Array.isArray(operation.modelNames) ||
          operation.modelNames.some(
            (name) => typeof name !== 'string' || !name.trim() || name.length > 256,
          ))) ||
      !['keep', 'replace', 'none'].includes(String(operation.credential)) ||
      (operation.credential === 'replace') !== (input.secret !== undefined) ||
      (input.secret !== undefined &&
        (typeof input.secret !== 'string' ||
          !input.secret.trim() ||
          Buffer.byteLength(input.secret) > 65536))
    )
      throw Error('invalid_native_request');
  }
  if (
    method === 'recovery.prepare' &&
    (!['run', 'report', 'interrupt'].includes(String(input.kind)) ||
      (input.kind === 'interrupt'
        ? input.targetId !== undefined
        : typeof input.targetId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.targetId)))
  )
    throw Error('invalid_native_request');
  if (method.startsWith('fileRecovery.')) {
    if (
      (fields[method as NativeRequest['method']].includes('pointId') &&
        (typeof input.pointId !== 'string' || !/^[a-f0-9]{64}$/.test(input.pointId))) ||
      (fields[method as NativeRequest['method']].includes('inputRevision') &&
        (!Number.isSafeInteger(input.inputRevision) || Number(input.inputRevision) < 0)) ||
      (method === 'fileRecovery.begin' &&
        (!['session', 'code', 'both'].includes(String(input.scope)) ||
          typeof input.title !== 'string' ||
          !input.title.trim() ||
          Buffer.byteLength(input.title) > 8192)) ||
      (method === 'fileRecovery.list' &&
        input.afterKey !== undefined &&
        (typeof input.afterKey !== 'string' ||
          !/^checkpoint\/[a-f0-9]{64}\/point$/.test(input.afterKey)))
    )
      throw Error('invalid_native_request');
  }
  if (
    method === 'recovery.submit' &&
    (typeof input.confirm !== 'boolean' ||
      (input.modelSelection !== undefined && !isNativeRecommendedModel(input.modelSelection)))
  )
    throw Error('invalid_native_request');
  exact(input, [
    'method',
    ...(method === 'attach' ? [] : ['generation']),
    ...fields[method as NativeRequest['method']],
    ...(method.startsWith('background.') ? ['surface'] : []),
  ]);
  if (
    method === 'webSearch.settings.read' ||
    method === 'webSearch.settings.save' ||
    method === 'webSearch.settings.test' ||
    method === 'webSearch.evidence'
  )
    validateSearchOperation(method, input);
  if (method === 'trace.manage') decodeNativeTraceOperation(input.operation);
  if (method.startsWith('trajectory.') && method !== 'trajectory.cancel') {
    const schema =
      method === 'trajectory.open'
        ? trajectoryScopeSchema
        : method === 'trajectory.events'
          ? trajectoryReadRequestSchema
          : method === 'trajectory.evidence.open'
            ? evidenceOpenSchema
            : method === 'trajectory.evidence.read'
              ? evidenceReadRequestSchema
              : evidenceCloseRequestSchema;
    if (!schema.safeParse(input.request).success) throw Error('invalid_native_request');
  }
  if (
    method !== 'attach' &&
    (!Number.isSafeInteger(input.generation) || Number(input.generation) < 1)
  )
    throw Error('invalid_native_request');
  for (const key of [
    'sessionId',
    'workspaceId',
    'commandId',
    'interactionId',
    'expectedStoreId',
    'executionId',
    'readId',
    'intentId',
    'restoreId',
    'draftId',
  ]) {
    if (
      fields[method as NativeRequest['method']].includes(key) &&
      !(
        (method.startsWith('input.attachments.') ||
          ((method === 'input.references.search' || method === 'input.references.resolve') &&
            input.sessionId === 'new-conversation') ||
          method === 'draft.read' ||
          method === 'draft.write') &&
        key === 'workspaceId' &&
        input[key] === undefined
      ) &&
      !(
        method === 'messages' &&
        (key === 'readId' || key === 'expectedStoreId') &&
        input[key] === undefined
      ) &&
      !(method === 'context.compressCurrent' && key === 'commandId' && input[key] === undefined) &&
      (typeof input[key] !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input[key] as string))
    )
      throw Error('invalid_native_request');
  }
  if (
    method === 'select' &&
    input.activationId !== undefined &&
    (!Number.isSafeInteger(input.activationId) || Number(input.activationId) < 1)
  )
    throw Error('invalid_native_request');
  for (const key of ['revision', 'observationId'])
    if (
      method !== 'interaction.answer' &&
      method !== 'grants.read' &&
      method !== 'background.child.open' &&
      !(skillCatalogueRevision && key === 'revision') &&
      fields[method as NativeRequest['method']].includes(key) &&
      (!Number.isSafeInteger(input[key]) || Number(input[key]) < 0)
    )
      throw Error('invalid_native_request');
  if (
    method === 'draft.list' &&
    input.afterId !== undefined &&
    (typeof input.afterId !== 'string' || !/^[0-9a-f]{64}$/.test(input.afterId))
  )
    throw Error('invalid_native_request');
  if (
    method === 'draft.write' &&
    (input.browserAnnotations !== undefined || input.annotationImageOffset !== undefined)
  ) {
    readBrowserAnnotations(input.browserAnnotations);
    composeBrowserDraft({ ...input, outputFiles: undefined } as unknown as Parameters<
      typeof composeBrowserDraft
    >[0]);
  }
  if (method === 'conversation.send' && input.draftDocument !== undefined) {
    const doc = input.draftDocument;
    if (
      !doc ||
      typeof doc !== 'object' ||
      Array.isArray(doc) ||
      Object.keys(doc).some(
        (key) =>
          !['content', 'browserAnnotations', 'annotationImageOffset', 'outputFiles'].includes(key),
      )
    )
      throw Error('invalid_native_request');
    composeBrowserDraft(doc as Parameters<typeof composeBrowserDraft>[0]);
  }
  if (method === 'draft.write')
    readOutputDraftFiles(input.outputFiles, { allowLegacyExcelRanges: true });
  if (method === 'draft.write' && typeof input.content !== 'string')
    throw Error('invalid_native_request');
  if (
    (method === 'workspaceChanges.list' ||
      method === 'workspaceChanges.worktrees' ||
      method === 'workspace.openFolder') &&
    (!Number.isSafeInteger(input.viewSelection) || Number(input.viewSelection) < 1)
  )
    throw Error('invalid_native_request');
  if (
    method.startsWith('workspaceChanges.') &&
    input.side !== undefined &&
    input.side !== 'source' &&
    input.side !== 'worktree'
  )
    throw Error('invalid_native_request');
  if (
    method === 'workspace.openFolder' &&
    input.executionRootRevision !== undefined &&
    !resourceId(input.executionRootRevision)
  )
    throw Error('invalid_native_request');
  for (const id of [
    method === 'workspaceChanges.list' ? input.knownReadId : undefined,
    method === 'workspaceChanges.detail' ? input.listReadId : undefined,
  ]) {
    if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)))
      throw Error('invalid_native_request');
  }
  if (method === 'workspaceChanges.list' && input.review !== undefined) {
    const review = record(input.review);
    exact(review, ['comparison', 'historyLimit']);
    const limit = review.historyLimit;
    if (
      typeof limit !== 'number' ||
      limit < WORKSPACE_HISTORY_PAGE ||
      limit > WORKSPACE_HISTORY_LIMIT ||
      limit % WORKSPACE_HISTORY_PAGE !== 0
    )
      throw Error('invalid_native_request');
    const comparison = record(review.comparison);
    switch (comparison.kind) {
      case 'worktree':
        exact(comparison, ['kind']);
        break;
      case 'branch':
        exact(comparison, ['kind', 'ref']);
        if (
          typeof comparison.ref !== 'string' ||
          comparison.ref.length > 1024 ||
          !/^refs\/(heads|remotes)\/[!-~\u0080-\uffff]+$/.test(comparison.ref)
        )
          throw Error('invalid_native_request');
        break;
      case 'commit':
        exact(comparison, ['kind', 'id']);
        if (
          typeof comparison.id !== 'string' ||
          !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(comparison.id)
        )
          throw Error('invalid_native_request');
        break;
      default:
        throw Error('invalid_native_request');
    }
  }
  if (
    method === 'fileChanges.detail' &&
    input.view !== undefined &&
    !['diff', 'snapshot'].includes(String(input.view))
  )
    throw Error('invalid_native_request');
  if (
    (method === 'fileChanges.list' ||
      method === 'fileTargets.list' ||
      method === 'toolMessages.list' ||
      method === 'toolMessages.runs' ||
      method === 'toolMessages.usage' ||
      method === 'toolMessages.contextUsage') &&
    (!Array.isArray(input.messageIds) ||
      input.messageIds.length <
        (method === 'toolMessages.contextUsage' ||
        (method === 'toolMessages.list' && input.executionIds !== undefined)
          ? 0
          : 1) ||
      input.messageIds.length > 32 ||
      !input.messageIds.every(resourceId) ||
      new Set(input.messageIds).size !== input.messageIds.length)
  )
    throw Error('invalid_native_request');
  if (
    method === 'toolMessages.list' &&
    input.executionIds !== undefined &&
    (!Array.isArray(input.executionIds) ||
      input.executionIds.length < 1 ||
      input.executionIds.length > 32 ||
      (input.messageIds as unknown[]).length !== 0 ||
      !input.executionIds.every(resourceId) ||
      new Set(input.executionIds).size !== input.executionIds.length)
  )
    throw Error('invalid_native_request');
  if (
    method === 'toolMessages.contextUsage' &&
    ((input.messageIds as unknown[]).length > 1 ||
      (input.activeExecutionId !== undefined &&
        (!resourceId(input.activeExecutionId) || (input.messageIds as unknown[]).length !== 0)))
  )
    throw Error('invalid_native_request');
  if (
    method === 'toolMessages.list' &&
    input.includeAgentMessageBody !== undefined &&
    (input.includeAgentMessageBody !== true ||
      input.executionIds !== undefined ||
      input.commandOffsets !== undefined ||
      (input.messageIds as string[]).length !== 1)
  )
    throw Error('invalid_native_request');
  if (method === 'toolMessages.list' && input.commandOffsets !== undefined) {
    const offsets = input.commandOffsets;
    if (
      !offsets ||
      typeof offsets !== 'object' ||
      Array.isArray(offsets) ||
      Object.entries(offsets).some(
        ([id, offset]) =>
          !(
            input.executionIds !== undefined
              ? (input.executionIds as string[]).map((id) => `native-execution:${id}`)
              : (input.messageIds as string[])
          ).includes(id) ||
          !Number.isSafeInteger(offset) ||
          Number(offset) < 0 ||
          Number(offset) > 524288,
      )
    )
      throw Error('invalid_native_request');
  }
  if (
    (method === 'workspaceChanges.detail' ||
      method === 'fileChanges.detail' ||
      method === 'fileChanges.open') &&
    !resourceId(input.changeId)
  )
    throw Error('invalid_native_request');
  if (
    (method === 'fileChanges.open' || method === 'messageFile.open') &&
    !isDesktopEditor(input.editor)
  )
    throw Error('invalid_native_request');
  if (
    method === 'messageFile.open' &&
    (!resourceId(input.messageId) ||
      typeof input.path !== 'string' ||
      !input.path ||
      (input.line !== undefined && (!Number.isSafeInteger(input.line) || Number(input.line) < 1)) ||
      Buffer.byteLength(input.path) > 8192 ||
      Buffer.from(input.path).toString('utf8') !== input.path ||
      (/^[a-z][a-z\d+.-]*:|^#/i.test(input.path) &&
        !(process.platform === 'win32' && /^[a-z]:[/\\][^/\\]/i.test(input.path))) ||
      [...input.path].some(
        (character) => (character.codePointAt(0) ?? 0) <= 0x1f || character.codePointAt(0) === 0x7f,
      ))
  )
    throw Error('invalid_native_request');
  if (
    method === 'modelOutput.open' &&
    input.messageId !== undefined &&
    !resourceId(input.messageId)
  )
    throw Error('invalid_native_request');
  if (
    (method === 'session.fork' || method === 'session.rename') &&
    (typeof input.title !== 'string' ||
      Buffer.byteLength(input.title) > 8192 ||
      !input.title.trim())
  )
    throw Error('invalid_native_request');
  if (
    (method === 'session.directory.observe' || method === 'session.directory.copyMarkdown') &&
    !resourceId(input.sessionId)
  )
    throw Error('invalid_native_request');
  if (
    method === 'session.message.fork' &&
    (!resourceId(input.sessionId) ||
      !resourceId(input.messageId) ||
      (input.modelSelection !== undefined && !isNativeRecommendedModel(input.modelSelection)) ||
      !Number.isSafeInteger(input.viewSelection) ||
      Number(input.viewSelection) < 0 ||
      !Number.isSafeInteger(input.historyEpoch) ||
      Number(input.historyEpoch) < 0)
  )
    throw Error('invalid_native_request');
  if (
    method === 'messageEdit.send' ||
    method === 'messageEdit.lookup' ||
    method === 'messageEdit.cancel'
  ) {
    if (
      !resourceId(input.sessionId) ||
      !resourceId(input.messageId) ||
      !resourceId(input.commandId)
    )
      throw Error('invalid_native_request');
  }
  if (
    method === 'messageEdit.send' &&
    (typeof input.content !== 'string' ||
      Buffer.byteLength(input.content) > 1048576 ||
      input.modelId === undefined)
  )
    throw Error('invalid_native_request');
  if (method === 'session.directory.submit') {
    const mutation = record(input.mutation);
    if (mutation.kind === 'rename') {
      exact(mutation, ['kind', 'title']);
      if (
        typeof mutation.title !== 'string' ||
        !mutation.title.trim() ||
        Buffer.byteLength(mutation.title) > 4096
      )
        throw Error('invalid_native_request');
    } else if (mutation.kind === 'delete' || mutation.kind === 'fork') exact(mutation, ['kind']);
    else throw Error('invalid_native_request');
    if (!Number.isSafeInteger(input.observationId) || Number(input.observationId) < 1)
      throw Error('invalid_native_request');
  }
  const sequence = (value: unknown) =>
    typeof value === 'string' &&
    /^(0|[1-9][0-9]{0,18})$/.test(value) &&
    BigInt(value) <= 9223372036854775807n;
  if (
    (method === 'background.output.open' &&
      input.knownUpperSeq !== undefined &&
      (input.surface !== 'environment' || !sequence(input.knownUpperSeq))) ||
    (method === 'background.shellCommand' &&
      (input.surface !== 'environment' ||
        !resourceId(input.executionId) ||
        !resourceId(input.readId) ||
        !Number.isSafeInteger(input.observationId) ||
        Number(input.observationId) < 1 ||
        (input.label !== undefined && input.label !== true))) ||
    (method === 'background.shellCommand.close' &&
      (input.surface !== 'environment' || !resourceId(input.readId)))
  )
    throw Error('invalid_native_request');
  if (
    method === 'background.child.text' &&
    (input.surface !== 'environment' || !resourceId(input.handle) || !sequence(input.offset))
  )
    throw Error('invalid_native_request');
  if (
    method.startsWith('background.child.model.') &&
    (input.surface !== 'environment' ||
      (method === 'background.child.model.open' && !resourceId(input.handle)))
  )
    throw Error('invalid_native_request');
  if (
    method.startsWith('background.child.image.') &&
    (input.surface !== 'environment' ||
      (method === 'background.child.image.open' &&
        (!resourceId(input.handle) ||
          !Number.isSafeInteger(input.index) ||
          Number(input.index) < 0 ||
          Number(input.index) > 9)) ||
      (method === 'background.child.image.read' &&
        (!Number.isSafeInteger(input.offset) || Number(input.offset) < 0)))
  )
    throw Error('invalid_native_request');
  if (
    (method === 'background.child.file' || method === 'background.child.file.close') &&
    (input.surface !== 'environment' ||
      (method === 'background.child.file' &&
        (!resourceId(input.changeId) ||
          (input.view !== undefined && input.view !== 'diff' && input.view !== 'snapshot') ||
          (input.offset !== undefined &&
            (!Number.isSafeInteger(input.offset) || Number(input.offset) < 0)))))
  )
    throw Error('invalid_native_request');
  if (method === 'background.child.open') {
    if (!resourceId(input.executionId) || !resourceId(input.readId))
      throw Error('invalid_native_request');
    if (input.earlier !== undefined) {
      const earlier = record(input.earlier);
      exact(earlier, ['beforeSeq', 'upperSeq', 'contextSelectionId']);
      if (
        input.preview !== true ||
        !sequence(earlier.beforeSeq) ||
        earlier.beforeSeq === '0' ||
        !sequence(earlier.upperSeq) ||
        BigInt(String(earlier.beforeSeq)) > BigInt(String(earlier.upperSeq)) ||
        !resourceId(earlier.contextSelectionId)
      )
        throw Error('invalid_native_request');
    }
    if (
      input.deferredBodies !== undefined &&
      (input.deferredBodies !== true || input.surface !== 'environment')
    )
      throw Error('invalid_native_request');
    if (
      input.preview !== undefined &&
      (input.preview !== true || input.surface !== 'environment' || input.cursor !== undefined)
    )
      throw Error('invalid_native_request');
    if (input.target !== undefined) {
      const target = record(input.target);
      exact(target, ['rootSessionId', 'viewSelection', 'childSessionId']);
      if (
        input.surface !== 'environment' ||
        input.observationId !== undefined ||
        !resourceId(target.rootSessionId) ||
        !Number.isSafeInteger(target.viewSelection) ||
        Number(target.viewSelection) < 1 ||
        !resourceId(target.childSessionId)
      )
        throw Error('invalid_native_request');
    } else if (!Number.isSafeInteger(input.observationId) || Number(input.observationId) < 1)
      throw Error('invalid_native_request');
    if (input.cursor !== undefined) {
      const cursor = record(input.cursor);
      exact(cursor, ['afterSeq', 'contextSelectionId']);
      if (
        input.surface !== 'environment' ||
        !sequence(cursor.afterSeq) ||
        !resourceId(cursor.contextSelectionId)
      )
        throw Error('invalid_native_request');
    }
    if (input.changes !== undefined) {
      const changes = record(input.changes);
      exact(changes, ['afterCursor', 'contextSelectionId']);
      if (
        input.surface !== 'environment' ||
        input.cursor !== undefined ||
        input.preview !== undefined ||
        !sequence(changes.afterCursor) ||
        !resourceId(changes.contextSelectionId)
      )
        throw Error('invalid_native_request');
    }
  }
  if (
    method === 'fileChanges.detail' &&
    input.offset !== undefined &&
    (!Number.isSafeInteger(input.offset) || Number(input.offset) < 0)
  )
    throw Error('invalid_native_request');
  if (
    method === 'context.compressCurrent' &&
    (!resourceId(input.sessionId) ||
      !Number.isSafeInteger(input.viewSelection) ||
      Number(input.viewSelection) < 1)
  )
    throw Error('invalid_native_request');
  if (
    method === 'context.compress' &&
    input.focus !== undefined &&
    (typeof input.focus !== 'string' || Buffer.byteLength(input.focus) > 1048576)
  )
    throw Error('invalid_native_request');
  if (
    (method === 'context.compress' ||
      method === 'context.compressCurrent' ||
      method === 'messageEdit.send') &&
    ((input.modelId !== undefined &&
      (typeof input.modelId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(input.modelId))) ||
      (input.reasoningEffort !== undefined &&
        (input.modelId === undefined ||
          !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'].includes(
            input.reasoningEffort as string,
          ))))
  )
    throw Error('invalid_native_request');
  if (method === 'context.rewind' && input.boundary !== null) {
    const boundary = record(input.boundary);
    exact(boundary, ['messageId', 'seq']);
    if (!resourceId(boundary.messageId) || !sequence(boundary.seq))
      throw Error('invalid_native_request');
  }
  if (method === 'context.include') {
    if (!sequence(input.resultRevision)) throw Error('invalid_native_request');
    const scope = record(input.scope);
    exact(scope, ['storeId', 'sessionId', 'contextSelectionId', 'targetRunId']);
    if (
      ![scope.storeId, scope.sessionId, scope.contextSelectionId].every(resourceId) ||
      (scope.targetRunId !== undefined && !resourceId(scope.targetRunId))
    )
      throw Error('invalid_native_request');
  }
  if (
    method === 'createSession' &&
    (typeof input.title !== 'string' || Buffer.byteLength(input.title) > 8192)
  )
    throw Error('invalid_native_request');
  if (
    (method === 'background.child.read' ||
      method === 'background.child.model.read' ||
      method === 'interactionHistory.attachment.read' ||
      method === 'modelOutput.read' ||
      method === 'modelInput.read' ||
      method === 'interactionAttachment.read') &&
    (!Number.isSafeInteger(input.offset) ||
      Number(input.offset) < 0 ||
      !Number.isInteger(input.limit) ||
      Number(input.limit) < 1 ||
      Number(input.limit) > 65536)
  )
    throw Error('invalid_native_request');
  if (
    method === 'execution.result' &&
    (!resourceId(input.executionId) ||
      (input.planMessageId !== undefined && !resourceId(input.planMessageId)) ||
      !sequence(input.resultRevision) ||
      !Number.isSafeInteger(input.viewSelection) ||
      Number(input.viewSelection) < 0 ||
      !Number.isSafeInteger(input.historyEpoch) ||
      Number(input.historyEpoch) < 0)
  )
    throw Error('invalid_native_request');
  if (
    method === 'messages.text' &&
    (typeof input.messageId !== 'string' ||
      !input.messageId ||
      input.messageId.length > 512 ||
      !Number.isSafeInteger(input.viewSelection) ||
      Number(input.viewSelection) < 0 ||
      !Number.isSafeInteger(input.historyEpoch) ||
      Number(input.historyEpoch) < 0 ||
      !sequence(input.offset))
  )
    throw Error('invalid_native_request');
  if (method === 'messages' || method === 'modelInputs.list' || method === 'grants.read') {
    if (method === 'messages' && input.previews !== undefined && input.previews !== true)
      throw Error('invalid_native_request');
    if (
      method === 'messages' &&
      (input.window !== undefined || input.beforeSeq !== undefined) &&
      (input.window !== true ||
        !input.expectedStoreId ||
        !input.readId ||
        !input.upperSeq ||
        input.afterSeq !== undefined ||
        input.changes !== undefined ||
        input.resume !== undefined ||
        (input.limit !== undefined && Number(input.limit) > 48))
    )
      throw Error('invalid_native_request');
    if (
      method === 'messages' &&
      input.resume !== undefined &&
      (input.changes !== undefined ||
        input.afterSeq !== '0' ||
        !input.expectedStoreId ||
        !input.upperSeq ||
        !input.readId)
    )
      throw Error('invalid_native_request');
    if (method === 'messages' && (input.changes !== undefined || input.resume !== undefined)) {
      const changes = (input.changes ?? input.resume) as Record<string, unknown>;
      if (
        !changes ||
        typeof changes !== 'object' ||
        Array.isArray(changes) ||
        Object.keys(changes).some((key) => !['afterCursor', 'upperCursor'].includes(key)) ||
        !['afterCursor', 'upperCursor'].every(
          (key) =>
            typeof changes[key] === 'string' &&
            /^(0|[1-9][0-9]{0,18})$/.test(changes[key] as string) &&
            BigInt(changes[key] as string) <= 9223372036854775807n,
        ) ||
        BigInt(changes.afterCursor as string) > BigInt(changes.upperCursor as string)
      )
        throw Error('invalid_native_request');
    }
    for (const key of [
      'afterSeq',
      'upperSeq',
      'beforeSeq',
      ...(method === 'grants.read' ? ['revision'] : []),
    ])
      if (
        input[key] !== undefined &&
        (typeof input[key] !== 'string' ||
          !/^(0|[1-9][0-9]{0,18})$/.test(input[key] as string) ||
          BigInt(input[key] as string) > 9223372036854775807n)
      )
        throw Error('invalid_native_request');
    if (
      input.limit !== undefined &&
      (!Number.isInteger(input.limit) || Number(input.limit) < 1 || Number(input.limit) > 200)
    )
      throw Error('invalid_native_request');
  }
  if (
    method === 'permission.mode' &&
    (!['accept_edits', 'auto', 'full'].includes(String(input.mode)) ||
      typeof input.makeDefault !== 'boolean')
  )
    throw Error('invalid_native_request');
  if (method === 'permission.trust' && typeof input.trusted !== 'boolean')
    throw Error('invalid_native_request');
  if (
    method === 'conversation.cancel' &&
    input.continueInWorkspace !== undefined &&
    input.continueInWorkspace !== true
  )
    throw Error('invalid_native_request');
  if (method === 'conversation.send') {
    if (
      input.continueFromWorktreeFailure !== undefined &&
      (input.worktree === undefined || !resourceId(input.continueFromWorktreeFailure))
    )
      throw Error('invalid_native_request');
    if (input.worktree !== undefined) {
      const selection = record(input.worktree);
      exact(selection, ['branch']);
      if (
        input.targetBranch !== undefined ||
        input.preparationRevision === undefined ||
        (selection.branch !== undefined &&
          (typeof selection.branch !== 'string' ||
            !selection.branch.length ||
            Buffer.byteLength(selection.branch) > 1024))
      )
        throw Error('invalid_native_request');
    }
    if (
      input.preparationRevision !== undefined &&
      (!Number.isSafeInteger(input.preparationRevision) ||
        Number(input.preparationRevision) < 0 ||
        input.draftDocument !== undefined ||
        (input.attachmentSessionId !== undefined && input.worktree === undefined))
    )
      throw Error('invalid_native_request');
    const creation = record(input.creation);
    if (
      input.attachmentSessionId !== undefined &&
      (input.attachmentSessionId !== creation.sessionId ||
        (input.attachmentRevision === undefined && input.worktree === undefined))
    )
      throw Error('invalid_native_request');
    if (input.draftLineEndings !== undefined) {
      const intent = record(input.intent);
      if (
        typeof intent.content !== 'string' ||
        typeof input.draftLineEndings !== 'string' ||
        !/^[\r\n]*$/u.test(input.draftLineEndings) ||
        promptTextForSend(intent.content + input.draftLineEndings) !== intent.content ||
        Buffer.byteLength(intent.content + input.draftLineEndings) > 1048576
      )
        throw Error('invalid_native_request');
    }
    exact(creation, ['commandId', 'sessionId', 'workspaceId', 'expectedStoreId', 'title']);
    if (
      ![
        creation.commandId,
        creation.sessionId,
        creation.workspaceId,
        creation.expectedStoreId,
      ].every(resourceId) ||
      typeof creation.title !== 'string' ||
      Buffer.byteLength(creation.title) > 8192 ||
      (input.permissionMode !== undefined &&
        !['accept_edits', 'auto', 'full'].includes(String(input.permissionMode))) ||
      (input.targetBranch !== undefined &&
        (typeof input.targetBranch !== 'string' ||
          !input.targetBranch.length ||
          Buffer.byteLength(input.targetBranch) > 1024))
    )
      throw Error('invalid_native_request');
  }
  if (method === 'submit' && input.officeDocument !== undefined) {
    const officeIntent = record(input.intent);
    if (officeIntent.files !== undefined || officeIntent.images !== undefined)
      throw Error('invalid_native_request');
    const document = record(input.officeDocument);
    exact(document, ['content', 'outputFiles']);
    if (
      typeof document.content !== 'string' ||
      !document.content.trim() ||
      document.content.length > 16000 ||
      input.draft !== undefined ||
      (input.imageIds !== undefined && (!Array.isArray(input.imageIds) || input.imageIds.length))
    )
      throw Error('invalid_native_request');
    const outputs = readOutputDraftFiles(document.outputFiles);
    if (
      outputs.length !== 1 ||
      !outputs[0]!.context ||
      !Array.isArray(input.fileIds) ||
      input.fileIds.length !== 1 ||
      input.fileIds[0] !== outputs[0]!.id
    )
      throw Error('invalid_native_request');
  }
  if (method === 'localPreview.submit') {
    const intent = record(input.intent);
    if (
      typeof input.requestId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(input.requestId) ||
      intent.files !== undefined ||
      intent.images !== undefined
    )
      throw Error('invalid_native_request');
  }
  if (
    method === 'submit' ||
    method === 'localPreview.submit' ||
    method === 'caller.prepare' ||
    method === 'conversation.send'
  ) {
    const intent = record(input.intent);
    if (
      ['input.steer', 'input.follow_up'].includes(String(intent.kind)) &&
      typeof intent.content === 'string' &&
      !intent.content.trim() &&
      !(intent.images as unknown[] | undefined)?.length &&
      !(intent.files as unknown[] | undefined)?.length &&
      !(input.imageIds as unknown[] | undefined)?.length &&
      !(input.fileIds as unknown[] | undefined)?.length
    )
      throw Error('invalid_native_request');
    if (
      method === 'caller.prepare' &&
      ![
        'run.start',
        'input.steer',
        'input.follow_up',
        'command.cancel',
        'execution.cancel',
      ].includes(String(intent.kind))
    )
      throw Error('invalid_native_request');
    try {
      // Staged bytes are resolved by Main before the real command is journaled.
      // Validate the remaining closed intent here; attachment-only steer/follow-up
      // cannot carry immutable references until host publication finishes.
      canonicalCallerCommandRequest(
        (typeof intent.content === 'string' &&
        !intent.content.trim() &&
        ((input.imageIds as unknown[] | undefined)?.length ||
          (input.fileIds as unknown[] | undefined)?.length)
          ? { ...intent, content: 'attachment' }
          : intent) as CallerCommandRequest,
      );
    } catch {
      throw Error('invalid_native_request');
    }
    if (
      (method === 'submit' || method === 'localPreview.submit') &&
      !['run.start', 'input.steer', 'input.follow_up'].includes(String(intent.kind))
    )
      throw Error('invalid_native_request');
    if (
      method === 'conversation.send' &&
      (intent.kind !== 'run.start' ||
        typeof intent.content !== 'string' ||
        (!intent.content.trim() &&
          !(intent.files as unknown[] | undefined)?.length &&
          !(input.imageIds as unknown[] | undefined)?.length &&
          !(input.fileIds as unknown[] | undefined)?.length))
    )
      throw Error('invalid_native_request');
    if (input.draft !== undefined) {
      const draft = record(input.draft);
      exact(draft, ['id', 'revision', 'textDigest']);
      if (
        typeof draft.id !== 'string' ||
        !/^[a-f0-9]{64}$/.test(draft.id) ||
        typeof draft.textDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(draft.textDigest) ||
        typeof draft.revision !== 'string' ||
        !/^(0|[1-9][0-9]{0,18})$/.test(draft.revision) ||
        BigInt(draft.revision) > 9223372036854775807n
      )
        throw Error('invalid_native_request');
    }
  }
  if (
    method === 'caller.body' &&
    (!Number.isSafeInteger(input.offset) ||
      Number(input.offset) < 0 ||
      !Number.isSafeInteger(input.limit) ||
      Number(input.limit) < 1 ||
      Number(input.limit) > 65536)
  )
    throw Error('invalid_native_request');
  if (
    (method === 'interactionAttachment.open' || method === 'interactionHistory.attachment.open') &&
    (typeof input.key !== 'string' || !input.key)
  )
    throw Error('invalid_native_request');
  if (method === 'interaction.answer') {
    if (
      typeof input.revision !== 'string' ||
      !/^(0|[1-9][0-9]{0,18})$/.test(input.revision) ||
      BigInt(input.revision) > 9223372036854775807n
    )
      throw Error('invalid_native_request');
    const answer = record(input.answer);
    const extras =
      answer.kind === 'question'
        ? ['answers']
        : answer.kind === 'approval'
          ? ['decision', ...(answer.decision === 'approve' ? ['optionId'] : [])]
          : answer.kind === 'plan_review'
            ? ['decision', 'feedback', 'asUserMessage']
            : undefined;
    if (!extras) throw Error('invalid_native_request');
    exact(answer, ['kind', ...extras]);
    if (
      answer.kind === 'approval' &&
      (!['approve', 'deny'].includes(String(answer.decision)) ||
        (answer.decision === 'approve' &&
          (typeof answer.optionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(answer.optionId))))
    )
      throw Error('invalid_native_request');
    if (
      answer.kind === 'plan_review' &&
      Object.hasOwn(answer, 'asUserMessage') &&
      (answer.asUserMessage !== true ||
        answer.decision === 'deny' ||
        typeof answer.feedback !== 'string' ||
        !answer.feedback.trim())
    )
      throw Error('invalid_native_request');
  }
  if (
    (method === 'interactions.next' || method === 'interactions.close') &&
    (!Number.isSafeInteger(input.viewGeneration) || Number(input.viewGeneration) < 1)
  )
    throw Error('invalid_native_request');
  if (
    method === 'interactions.next' &&
    (!Number.isSafeInteger(input.viewGeneration) ||
      Number(input.viewGeneration) < 1 ||
      typeof input.afterId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(input.afterId))
  )
    throw Error('invalid_native_request');
  return structuredClone(input) as NativeRequest;
}
export function assertNativeSender(
  event: IpcMainInvokeEvent,
  window: BrowserWindow | undefined,
  rendererUrl: string,
) {
  const frame = event.senderFrame;
  if (
    !window ||
    window.isDestroyed() ||
    event.sender !== window.webContents ||
    !frame ||
    frame !== event.sender.mainFrame
  )
    throw Error('native_sender_denied');
  let same = false;
  try {
    const actual = new URL(frame.url),
      expected = new URL(rendererUrl);
    same =
      actual.protocol === expected.protocol &&
      (actual.protocol === 'file:'
        ? fileURLToPath(actual) === fileURLToPath(expected)
        : actual.origin === expected.origin && actual.pathname === expected.pathname);
  } catch {
    /* Unparseable authority is denied. */
  }
  if (!same) throw Error('native_sender_denied');
}
/** Small non-secret client preferences, independent of renderer origin and Service state. */
export function registerNativeModelPreferenceIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  preferences: () => ReturnType<typeof nativeModelPreferences>;
}) {
  options.ipcMain.handle(
    nativeModelPreferenceChannel,
    (event, payload: unknown): NativeModelPreferenceReply => {
      try {
        assertNativeSender(event, options.window(), options.rendererUrl);
        const input = record(payload);
        if (input.action === 'read') {
          exact(input, ['action', 'storeId']);
          if (typeof input.storeId !== 'string') throw Error('model_preference_invalid');
          return { ok: true, value: options.preferences().read(input.storeId) };
        }
        exact(input, ['action', 'storeId', 'choice']);
        if (
          input.action !== 'remember' ||
          typeof input.storeId !== 'string' ||
          !isNativeRecommendedModel(input.choice)
        )
          throw Error('model_preference_invalid');
        options.preferences().remember(input.storeId, input.choice);
        return { ok: true, value: null };
      } catch {
        return { ok: false, code: 'model_preference_unavailable' };
      }
    },
  );
  return () => options.ipcMain.removeHandler(nativeModelPreferenceChannel);
}

export function registerNativePlanModeIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  preferences: () => ReturnType<typeof nativeDisplayPreferences<boolean>>;
}) {
  options.ipcMain.handle(nativePlanModeChannel, (event, payload: unknown): NativePlanModeReply => {
    try {
      assertNativeSender(event, options.window(), options.rendererUrl);
      const input = record(payload);
      const { action, storeId, sessionId, active } = input;
      const id = /^[A-Za-z0-9_.:/-]{1,128}$/;
      if (
        typeof storeId !== 'string' ||
        typeof sessionId !== 'string' ||
        !id.test(storeId) ||
        !id.test(sessionId)
      )
        throw Error('plan_mode_invalid');
      const key = JSON.stringify([storeId, sessionId]);
      if (action === 'read') {
        exact(input, ['action', 'storeId', 'sessionId']);
        return { ok: true, active: options.preferences().read(key) === true };
      }
      exact(input, ['action', 'storeId', 'sessionId', 'active']);
      if (action !== 'remember' || typeof active !== 'boolean') throw Error('plan_mode_invalid');
      options.preferences().remember(key, active);
      return { ok: true, active };
    } catch {
      return { ok: false, code: 'plan_mode_unavailable' };
    }
  });
  return () => options.ipcMain.removeHandler(nativePlanModeChannel);
}

/** Original window-only theme operation; it never opens the business caller. */
export function registerNativeThemeIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  setTheme: (theme: NativeThemePreference) => void;
}) {
  options.ipcMain.handle(nativeThemeChannel, (event, payload: unknown): NativeReply => {
    try {
      assertNativeSender(event, options.window(), options.rendererUrl);
      const input = record(payload);
      exact(input, ['theme']);
      if (input.theme !== 'dark' && input.theme !== 'light' && input.theme !== 'system')
        throw Error('invalid_native_theme');
      options.setTheme(input.theme);
      return { ok: true, value: null };
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      return {
        ok: false,
        code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_theme_failed',
      };
    }
  });
  return () => options.ipcMain.removeHandler(nativeThemeChannel);
}

/** Retained native clipboard and zoom actions; these never open the Service caller. */
export function registerNativeWindowIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  writeClipboardText: (text: string) => void;
  getAppearance: () => NativeWindowAppearance;
}) {
  options.ipcMain.handle(
    nativeWindowAppearanceChannel,
    (event, payload: unknown): NativeWindowAppearanceReply => {
      try {
        assertNativeSender(event, options.window(), options.rendererUrl);
        if (payload !== undefined) throw Error('invalid_native_request');
        return { ok: true, value: options.getAppearance() };
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        return {
          ok: false,
          code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_window_failed',
        };
      }
    },
  );
  options.ipcMain.handle(nativeClipboardChannel, (event, payload: unknown): NativeReply => {
    try {
      assertNativeSender(event, options.window(), options.rendererUrl);
      const input = record(payload);
      exact(input, ['text']);
      if (typeof input.text !== 'string' || Buffer.byteLength(input.text, 'utf8') > 1048576)
        throw Error('invalid_native_clipboard_text');
      options.writeClipboardText(input.text);
      return { ok: true, value: null };
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      return {
        ok: false,
        code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_clipboard_failed',
      };
    }
  });
  options.ipcMain.handle(nativeWindowMaximizeChannel, (event, payload: unknown): NativeReply => {
    try {
      const window = options.window();
      assertNativeSender(event, window, options.rendererUrl);
      if (payload !== undefined) throw Error('invalid_native_request');
      if (window!.isMaximized()) window!.unmaximize();
      else window!.maximize();
      return { ok: true, value: null };
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      return {
        ok: false,
        code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_window_failed',
      };
    }
  });
  return () => {
    options.ipcMain.removeHandler(nativeClipboardChannel);
    options.ipcMain.removeHandler(nativeWindowMaximizeChannel);
    options.ipcMain.removeHandler(nativeWindowAppearanceChannel);
  };
}

/** Report content and destination remain Main-owned; no business caller is opened. */
export function registerNativeStartupIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  report: () => string | null;
  pickPath: (window: BrowserWindow) => Promise<string | null>;
  write: (path: string, report: string) => Promise<void>;
}) {
  options.ipcMain.handle(
    nativeStartupStatusChannel,
    (event, payload: unknown): NativeStartupReply => {
      try {
        assertNativeSender(event, options.window(), options.rendererUrl);
        if (payload !== undefined) throw Error('invalid_native_request');
        return { ok: true, value: { diagnosticAvailable: options.report() !== null } };
      } catch {
        return { ok: false, code: 'native_startup_status_unavailable' };
      }
    },
  );
  options.ipcMain.handle(
    nativeStartupDiagnosticSaveChannel,
    async (event, payload: unknown): Promise<NativeStartupReply> => {
      try {
        const window = options.window();
        assertNativeSender(event, window, options.rendererUrl);
        if (payload !== undefined) throw Error('invalid_native_request');
        const report = options.report();
        const saved = await saveStartupDiagnosticReport(
          report,
          () => options.pickPath(window!),
          async (path, content) => {
            assertNativeSender(event, options.window(), options.rendererUrl);
            if (options.window() !== window || options.report() !== report)
              throw Error('native_startup_diagnostic_changed');
            await options.write(path, content);
          },
        );
        return { ok: true, value: saved };
      } catch {
        return { ok: false, code: 'native_startup_diagnostic_save_failed' };
      }
    },
  );
  return () => {
    options.ipcMain.removeHandler(nativeStartupStatusChannel);
    options.ipcMain.removeHandler(nativeStartupDiagnosticSaveChannel);
  };
}

export function registerNativeIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  caller: () => Promise<NativeCaller>;
  openSessionWindow?: (
    selection: { storeId: string; sessionId: string },
    checkSource: () => void,
  ) => Promise<void>;
  attached?: (result: NativeResult) => void;
  writeSessionMarkdown?: (text: string) => void;
  assertRequestAllowed?: (request: NativeRequest) => void;
  confirmWorkspaceRemoval?: (label: string) => Promise<boolean>;
  confirmProviderRemoval?: (summary: { label: string; modelCount: number }) => Promise<boolean>;
  openEditor?: (editor: DesktopEditor, path: string, line?: number) => Promise<void>;
  fileApplications?: DesktopFileApplicationHost;
  openEditorUrl?: (url: string) => Promise<void>;
  previewFiles?: PreviewFileHost;
  vscodeExecutable?: () => Promise<string>;
  desktopShell?: (
    caller: NativeCaller,
    preference?: NativeShellPreference,
  ) => Promise<NativeShellSettingsFacts>;
  desktopWorktreeSettings?: (
    caller: NativeCaller,
    directory?: string | null,
  ) => Promise<NativeWorktreeSettingsFacts>;
  pickDesktopWorktreeDirectory?: (caller: NativeCaller) => Promise<string | undefined>;
  pickWorkspace?: (
    generation: number,
    caller: NativeCaller,
  ) => Promise<undefined | { workspaceId: string }>;
}) {
  type PreviewOpen = Extract<
    NativeRequest,
    { method: 'localPreview.open' | 'outputs.preview.open' | 'outputs.office.preview' }
  >;
  let preview: NativeOutputPreview | undefined;
  let unwatchPreviewRoot: (() => void) | undefined;
  const openingPreviews = new Map<number, PreviewOpen>();
  const localFiles = new Map<string, LocalFilePreview | NativeUploadedFilePreview>();
  const registerLocalFile = (file: LocalFilePreview | NativeUploadedFilePreview) => {
    if (localFiles.size >= 32) {
      const oldest = localFiles.keys().next().value!;
      localFiles.get(oldest)?.release();
      localFiles.delete(oldest);
    }
    localFiles.set(file.id, file);
  };
  const localSubmissions = new LocalPreviewSubmissions<NativeResult>();
  const releaseLocalFiles = () => {
    for (const file of localFiles.values()) file.release();
    localFiles.clear();
    localSubmissions.clear();
  };
  const closePreview = () => {
    unwatchPreviewRoot?.();
    unwatchPreviewRoot = undefined;
    openingPreviews.clear();
    releaseLocalFiles();
    preview?.dispose();
    preview = undefined;
  };
  const checkPreviewOpening = (request: PreviewOpen) => {
    if (openingPreviews.get(request.generation) !== request) throw Error('preview_replaced');
  };
  const openPreview = async (
    request: PreviewOpen,
    input: Parameters<NativeOutputPreview['open']>[0],
  ) => {
    if (!preview) {
      const { NativeOutputPreview } = await import('./output-preview');
      checkPreviewOpening(request);
      preview = new NativeOutputPreview();
      const window = input.window;
      const root = window.webContents;
      const navigation = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => {
        if (mainFrame && !inPlace) closePreview();
      };
      window.once('closed', closePreview);
      root.once('render-process-gone', closePreview);
      root.on('did-start-navigation', navigation);
      unwatchPreviewRoot = () => {
        window.off('closed', closePreview);
        if (root.isDestroyed()) return;
        root.off('render-process-gone', closePreview);
        root.off('did-start-navigation', navigation);
      };
    }
    checkPreviewOpening(request);
    input.check();
    openingPreviews.delete(request.generation);
    return preview.open(input);
  };

  const presentLayout = (event: IpcMainInvokeEvent, payload: unknown): NativePreviewLayoutReply => {
    try {
      assertNativeSender(event, options.window(), options.rendererUrl);
      const request = parseNativePreviewLayout(payload);
      if (!preview) throw Error('preview_replaced');
      preview.present(request);
      return { ok: true, value: { previewId: request.previewId, generation: request.generation } };
    } catch (error) {
      const code = error instanceof Error ? error.message : 'preview_layout_unavailable';
      return {
        ok: false,
        code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'preview_layout_unavailable',
      };
    }
  };
  const presentLayoutSync = (event: Electron.IpcMainEvent, payload: unknown) => {
    event.returnValue = presentLayout(event as unknown as IpcMainInvokeEvent, payload);
  };
  options.ipcMain.on?.(nativePreviewLayoutChannel, presentLayoutSync);
  options.ipcMain.handle(nativePreviewLayoutChannel, presentLayout);

  options.ipcMain.handle(nativeChannel, async (event, payload: unknown): Promise<NativeReply> => {
    let opening: PreviewOpen | undefined;
    try {
      assertNativeSender(event, options.window(), options.rendererUrl);
      const request = decodeNativeRequest(payload);
      options.assertRequestAllowed?.(request);
      if (request.method === 'outputs.preview.close') {
        if (openingPreviews.get(request.generation)?.previewId === request.previewId)
          openingPreviews.delete(request.generation);
        preview?.closeOwned(request.previewId, request.generation);
        return { ok: true, value: null };
      }
      if (
        request.method === 'localPreview.open' ||
        request.method === 'outputs.preview.open' ||
        request.method === 'outputs.office.preview'
      ) {
        // The renderer can close or replace this request while its file is still being admitted.
        opening = request;
        openingPreviews.set(request.generation, request);
      }
      const caller = await options.caller();
      options.assertRequestAllowed?.(request);
      // Recheck sender after startup/admission awaits; a replaced frame cannot submit work.
      assertNativeSender(event, options.window(), options.rendererUrl);
      if (opening) {
        caller.assertGeneration(opening.generation);
        checkPreviewOpening(opening);
      }
      if (
        request.method === 'select' ||
        request.method === 'attach' ||
        request.method === 'detach'
      ) {
        if (request.method !== 'attach') caller.assertGeneration(request.generation);
        // Recovery rereads an existing activation while a Run is taking over the conversation.
        if (request.method !== 'select' || caller.startsSelectionActivation(request)) {
          openingPreviews.clear();
          preview?.close();
          releaseLocalFiles();
        }
      }
      let value: NativeResult;
      const checkSender = () => {
        assertNativeSender(event, options.window(), options.rendererUrl);
        options.assertRequestAllowed?.(request);
      };
      if (request.method === 'session.window.open') {
        if (!options.openSessionWindow) throw Error('session_window_unavailable');
        const checkSource = () => {
          checkSender();
          caller.requireSidebarSession(request);
        };
        checkSource();
        await options.openSessionWindow(
          { storeId: request.expectedStoreId, sessionId: request.sessionId },
          checkSource,
        );
        return { ok: true, value: null };
      }
      const pickSavePath = async (name: string) => {
        const window = options.window();
        if (!window) throw Error('native_window_unavailable');
        const result = await (await import('electron')).dialog.showSaveDialog(window, {
          defaultPath: name.replace(/[\\/]/g, '_'),
        });
        return result.canceled ? undefined : result.filePath;
      };
      if (request.method === 'session.directory.copyMarkdown') {
        if (!options.writeSessionMarkdown) throw Error('native_host_operation_unavailable');
        await caller.copySessionMarkdown(request, checkSender, options.writeSessionMarkdown);
        value = null;
      } else if (request.method === 'localPreview.check') {
        caller.checkOutputGeneration(request.generation);
        const file = localFiles.get(request.handleId);
        if (!file) throw Error('local_preview_released');
        file.check();
        value = null;
      } else if (request.method === 'localPreview.openApplications') {
        if (!options.fileApplications) throw Error('file_applications_unavailable');
        caller.checkOutputGeneration(request.generation);
        const file = localFiles.get(request.handleId);
        if (!file) throw Error('local_preview_released');
        await file.verifyAccess();
        checkSender();
        const applications = await caller.listPreviewApplications(
          file.name,
          options.fileApplications,
        );
        checkSender();
        caller.checkOutputGeneration(request.generation);
        file.check();
        value = { kind: 'preview.applications', applications };
      } else if (request.method === 'localPreview.action') {
        const host = options.previewFiles;
        if (!host) throw Error('native_host_operation_unavailable');
        const check = () => {
          checkSender();
          caller.checkOutputGeneration(request.generation);
        };
        check();
        const file = localFiles.get(request.handleId);
        if (!file) throw Error('local_preview_released');
        const action = request.action;
        if (action === 'save') {
          await savePreviewOriginal(file, pickSavePath, check);
        } else if (action === 'github') {
          if (!(file instanceof LocalFilePreview)) throw Error('preview_github_unavailable');
          const url = await file.withOriginal((path) => caller.githubPreviewUrl(path));
          if (!url) throw Error('preview_github_unavailable');
          await file.withOriginal(async () => {
            check();
            await host.openExternal(url);
          });
        } else {
          if (action === 'default' && !canOpenOutputInApp(file.name))
            throw Error('output_open_in_app_unsupported');
          if (isDesktopApplicationId(action)) {
            await file.verifyAccess();
            check();
            await caller.checkPreviewApplication(action, file.name);
            check();
            file.check();
          }
          const perform = (path: string) =>
            caller.openPreviewApplication(action, path, host, () => {
              check();
              file.check();
            });
          if (file instanceof LocalFilePreview) await file.withOriginal(perform);
          else await operateUploadedPreviewCopy(file, host, perform);
        }
        value = null;
      } else if (request.method === 'localPreview.release') {
        caller.checkOutputGeneration(request.generation);
        localFiles.get(request.handleId)?.release();
        localFiles.delete(request.handleId);
        value = null;
      } else if (request.method === 'input.file.preview' && request.fileIndex !== undefined) {
        const original = caller.localInputFilePreview(request, request.fileIndex);
        const file = await LocalFilePreview.create(original.authorize, () => {
          assertNativeSender(event, options.window(), options.rendererUrl);
          original.check();
        });
        registerLocalFile(file);
        value = {
          kind: 'input.file.preview',
          handleId: file.id,
          name: original.name,
          mediaType: file.mediaType,
          ...original.scope,
        };
      } else if (request.method === 'input.file.preview') {
        const { scope, preview: candidate } = caller.uploadedFilePreview(request);
        await candidate.verifyAccess();
        assertNativeSender(event, options.window(), options.rendererUrl);
        let existing = [...localFiles.values()].find(
          (file) => file instanceof NativeUploadedFilePreview && file.key === candidate.key,
        );
        if (existing) {
          try {
            existing.check();
          } catch {
            existing.release();
            localFiles.delete(existing.id);
            existing = undefined;
          }
        }
        const file = existing ?? candidate;
        if (!existing) registerLocalFile(file);
        value = {
          kind: 'input.file.preview',
          handleId: file.id,
          name: file.name,
          mediaType: file.mediaType,
          ...scope,
        };
      } else if (request.method === 'localPreview.open') {
        const file = localFiles.get(request.handleId);
        const window = options.window();
        if (!file || !window) throw Error('local_preview_unavailable');
        file.check();
        value = await openPreview(request, {
          id: request.previewId,
          generation: request.generation,
          localHandleId: file.id,
          localEditRequests: file instanceof LocalFilePreview || file.supportsEditRequests,
          bounds: request.bounds,
          window,
          check: () => {
            assertNativeSender(event, options.window(), options.rendererUrl);
            caller.checkOutputGeneration(request.generation);
            file.check();
          },
          materialize: (path, signal) => file.materialize(path, signal),
          renderPdfPage: (page, signal) =>
            file instanceof NativeUploadedFilePreview
              ? file.renderPdf(page, signal)
              : file.renderPdf(page, signal, (bytes, hash, page, signal) =>
                  caller.renderLocalPreviewPdf(request.generation, bytes, hash, page, signal),
                ),
          verifyAccess: () =>
            file.verifyAccess().catch((error) => {
              file.release();
              throw error;
            }),
        });
      } else if (
        request.method === 'outputs.preview.open' ||
        request.method === 'outputs.office.preview'
      ) {
        const window = options.window();
        if (!window) throw Error('native_window_unavailable');
        await caller.admitOutputTarget(request.generation, request.target);
        checkPreviewOpening(request);
        const access = caller.outputTargetCheck(request.generation, request.target);
        const check = () => {
          assertNativeSender(event, options.window(), options.rendererUrl);
          access();
        };
        const edited =
          request.method === 'outputs.office.preview'
            ? await caller.officeRevision(request, () => {
                checkPreviewOpening(request);
                check();
              })
            : undefined;
        value = await openPreview(request, {
          renderPdfPage: async (page, signal) => {
            check();
            const result = await caller.renderPreviewPdf(
              request.generation,
              request.target,
              page,
              signal,
            );
            check();
            return result;
          },
          id: request.previewId,
          generation: request.generation,
          target: request.target,
          bounds: request.bounds,
          ...(request.method === 'outputs.office.preview' && edited
            ? {
                initialControls: [
                  ...(edited.revision.snapshot.slideCount > 0
                    ? [
                        {
                          kind: 'slide' as const,
                          value: Math.min(
                            request.initialSlide ?? 1,
                            edited.revision.snapshot.slideCount,
                          ),
                        },
                      ]
                    : []),
                  { kind: 'zoom' as const, value: request.initialZoom ?? 'fit' },
                ],
              }
            : {}),
          window,
          check,
          materialize: async (path) =>
            edited
              ? {
                  ...edited.summary,
                  ...(await edited.editor.materialize(
                    edited.snapshot.editorId,
                    edited.revision.snapshot.revision,
                    path,
                    check,
                  )),
                }
              : caller.materializeOutput(request.generation, request.target, path, check),
        });
      } else if (request.method === 'outputs.office.save') {
        value = await caller.saveOfficeRevision(
          request,
          async (name) => {
            const window = options.window();
            if (!window) throw Error('native_window_unavailable');
            const result = await (await import('electron')).dialog.showSaveDialog(window, {
              defaultPath: name.replace(/[\\/]/g, '_'),
            });
            return result.canceled ? undefined : result.filePath;
          },
          () => assertNativeSender(event, options.window(), options.rendererUrl),
        );
      } else if (
        request.method === 'localPreview.interaction' ||
        request.method === 'localPreview.request.result' ||
        request.method === 'localPreview.submit'
      ) {
        caller.checkOutputGeneration(request.generation);
        const file = localFiles.get(request.handleId);
        if (!file || !preview) throw Error('local_preview_released');
        if (file instanceof NativeUploadedFilePreview) {
          if (request.method !== 'localPreview.interaction' && !file.supportsEditRequests)
            throw Error('local_preview_readonly');
          file.check();
        } else {
          await file.verifyAccess();
        }
        const interaction = await preview.readLocalInteraction(
          request.previewId,
          request.generation,
          request.handleId,
          request.method === 'localPreview.interaction' && request.consumeRequest !== false,
        );
        if (request.method === 'localPreview.interaction') {
          value = { kind: 'localPreview.interaction', interaction };
        } else if (request.method === 'localPreview.request.result') {
          await preview.settleRequest(
            request.previewId,
            request.generation,
            request.requestId,
            request.outcome,
          );
          value = null;
        } else {
          const inline = interaction.inlineRequest;
          if (
            !inline ||
            inline.requestId !== request.requestId ||
            inline.context.sourceHash !== interaction.sourceHash ||
            !inline.context.selection
          )
            throw Error('local_preview_request_replaced');
          const scope = caller.messagePreviewScope(request.generation);
          if (
            scope.sessionId !== request.sessionId ||
            scope.storeId !== request.intent.expectedStoreId
          )
            throw Error('local_preview_replaced');
          const source = await file.reference(interaction.sourceHash);
          const selection = inline.context.selection;
          const frozen = JSON.stringify(inline);
          const check = async () => {
            assertNativeSender(event, options.window(), options.rendererUrl);
            caller.checkOutputGeneration(request.generation);
            const current = await preview!.readLocalInteraction(
              request.previewId,
              request.generation,
              request.handleId,
              false,
            );
            if (
              JSON.stringify(current.inlineRequest) !== frozen ||
              current.sourceHash !== source.sourceHash
            )
              throw Error('local_preview_request_replaced');
            await file.reference(source.sourceHash);
          };
          value = await localSubmissions.run(
            JSON.stringify([
              request.generation,
              request.handleId,
              request.previewId,
              request.requestId,
            ]),
            request.intent.commandId,
            async () => {
              const image =
                selection.kind === 'pdf'
                  ? await preview!.readLocalPdfSelectionImage(
                      request.previewId,
                      request.generation,
                      request.handleId,
                      source.sourceHash,
                      selection,
                    )
                  : undefined;
              return caller.submitLocalPreview(
                request,
                localPreviewRequestContent(
                  inline.prompt,
                  {
                    name: source.name,
                    sourceHash: source.sourceHash,
                    path: 'path' in source ? source.path : undefined,
                  },
                  selection,
                  !!image,
                ),
                check,
                { image, upload: 'read' in source ? source : undefined },
              );
            },
          );
        }
      } else if (request.method === 'outputs.preview.frame.ready') {
        caller.checkOutputGeneration(request.generation);
        if (!preview) throw Error('preview_replaced');
        value = await preview.attachFrame(request.previewId, request.generation);
      } else if (request.method === 'outputs.preview.interaction') {
        caller.checkOutputGeneration(request.generation);
        if (!preview) throw Error('preview_replaced');
        const interaction = await preview.readInteraction(
          request.previewId,
          request.generation,
          request.consumeRequest !== false,
        );
        caller.checkOutputScope(request.generation, interaction.target);
        assertNativeSender(event, options.window(), options.rendererUrl);
        value = { kind: 'outputs.preview.interaction', interaction };
      } else if (request.method === 'outputs.preview.request.result') {
        caller.checkOutputGeneration(request.generation);
        if (!preview) throw Error('preview_replaced');
        const interaction = await preview.readInteraction(
          request.previewId,
          request.generation,
          false,
        );
        caller.checkOutputScope(request.generation, interaction.target);
        await preview.settleRequest(
          request.previewId,
          request.generation,
          request.requestId,
          request.outcome,
        );
        value = null;
      } else if (request.method === 'outputs.preview.control') {
        caller.checkOutputGeneration(request.generation);
        if (!preview) throw Error('preview_replaced');
        if (preview.isLocal(request.previewId, request.generation)) {
          await preview.control(request.previewId, request.generation, request.control);
          return { ok: true, value: null };
        }
        const interaction = await preview.readInteraction(
          request.previewId,
          request.generation,
          false,
        );
        caller.checkOutputScope(request.generation, interaction.target);
        value =
          (await preview.control(request.previewId, request.generation, request.control)) ?? null;
      } else if (request.method === 'outputs.preview.bounds') {
        caller.checkOutputGeneration(request.generation);
        preview?.bounds(request.previewId, request.bounds);
        value = null;
      } else if (request.method === 'outputs.openApplications') {
        if (!options.fileApplications) throw Error('file_applications_unavailable');
        const file = await caller.admitOutputTarget(request.generation, request.target);
        const check = caller.outputTargetCheck(request.generation, request.target);
        checkSender();
        check();
        const applications = await caller.listPreviewApplications(
          file.summary.name,
          options.fileApplications,
        );
        checkSender();
        check();
        value = { kind: 'preview.applications', applications };
      } else if (
        request.method === 'outputs.reveal' ||
        request.method === 'outputs.openInApp' ||
        request.method === 'outputs.openWith'
      ) {
        const host = options.previewFiles;
        if (!host) throw Error('native_host_operation_unavailable');
        const action =
          request.method === 'outputs.openWith'
            ? request.action
            : request.method === 'outputs.reveal'
              ? 'reveal'
              : 'default';
        await caller.operateOutputCopy(request, host, action, checkSender);
        value = null;
      } else if (request.method === 'outputs.save' || request.method === 'outputs.library.save') {
        const { method, generation, target } = request;
        value = await caller.saveOutput({ method, generation, target }, pickSavePath, checkSender);
      } else if (request.method === 'outputs.library.remove') {
        value = await caller.removeLibraryOutput(
          request,
          async (name) => {
            const window = options.window();
            if (!window) throw Error('native_window_unavailable');
            const { response } = await (await import('electron')).dialog.showMessageBox(window, {
              type: 'warning',
              title: '删除资料',
              message: `从资料空间删除「${name}」？`,
              detail: '原文件仍可在来源会话中打开。',
              buttons: ['取消', '删除'],
              defaultId: 0,
              cancelId: 0,
              noLink: true,
            });
            return response === 1;
          },
          checkSender,
        );
      } else if (request.method === 'settings.general.fileApplications.read') {
        if (!options.fileApplications) throw Error('file_applications_unavailable');
        value = await caller.listFileApplications(request.generation, options.fileApplications);
        checkSender();
      } else if (
        request.method === 'settings.general.shell.read' ||
        request.method === 'settings.general.shell.save'
      ) {
        if (!options.desktopShell) throw Error('desktop_shell_settings_unavailable');
        caller.assertGeneration(request.generation);
        value = await options.desktopShell(
          caller,
          request.method === 'settings.general.shell.save' ? request.preference : undefined,
        );
      } else if (
        request.method === 'settings.general.worktree.read' ||
        request.method === 'settings.general.worktree.save'
      ) {
        if (!options.desktopWorktreeSettings) throw Error('desktop_worktree_settings_unavailable');
        caller.assertGeneration(request.generation);
        value = await options.desktopWorktreeSettings(
          caller,
          request.method === 'settings.general.worktree.save' ? request.directory : undefined,
        );
      } else if (request.method === 'settings.general.worktree.pick') {
        if (!options.pickDesktopWorktreeDirectory)
          throw Error('desktop_worktree_settings_unavailable');
        caller.assertGeneration(request.generation);
        const directoryPath = await options.pickDesktopWorktreeDirectory(caller);
        assertNativeSender(event, options.window(), options.rendererUrl);
        caller.assertGeneration(request.generation);
        value = directoryPath ? { kind: 'settings.general.worktree.picked', directoryPath } : null;
      } else if (request.method === 'workspace.pick') {
        if (!options.pickWorkspace) throw Error('native_host_operation_unavailable');
        const picked = await options.pickWorkspace(request.generation, caller);
        value = picked ? { kind: 'workspace.picked', workspaceId: picked.workspaceId } : null;
      } else if (request.method === 'workspace.openFolder') {
        const host = options.previewFiles;
        if (!host) throw Error('native_host_operation_unavailable');
        const path = caller.workspaceFolderPath(request);
        const [folder, physicalPath] = await Promise.all([lstat(path), realpath(path)]).catch(
          () => {
            throw Error('workspace_folder_unavailable');
          },
        );
        checkSender();
        if (
          !folder.isDirectory() ||
          physicalPath !== path ||
          caller.workspaceFolderPath(request) !== path
        )
          throw Error('workspace_folder_unavailable');
        if (await host.openPath(path)) throw Error('workspace_folder_open_failed');
        value = null;
      } else if (request.method === 'workspace.remove') {
        if (!options.confirmWorkspaceRemoval) throw Error('native_host_operation_unavailable');
        value = await caller.removeWorkspace(
          request.generation,
          request.workspaceId,
          async (label) => {
            const confirmed = await options.confirmWorkspaceRemoval!(label);
            assertNativeSender(event, options.window(), options.rendererUrl);
            return confirmed;
          },
        );
      } else if (request.method === 'settings.providers.remove.confirm') {
        if (!options.confirmProviderRemoval) throw Error('native_host_operation_unavailable');
        const summary = caller.providerRemovalSummary(request);
        const confirmed = await options.confirmProviderRemoval(summary);
        assertNativeSender(event, options.window(), options.rendererUrl);
        if (confirmed) caller.providerRemovalSummary(request, true);
        value = confirmed ? { kind: 'settings.providers.remove.confirmed' } : null;
      } else if (request.method === 'fileChanges.open' || request.method === 'messageFile.open') {
        const openInEditor = request.method === 'fileChanges.open' || request.line !== undefined;
        const vscodeExecutable =
          !options.fileApplications &&
          openInEditor &&
          request.editor === 'vscode' &&
          options.vscodeExecutable
            ? await options.vscodeExecutable().catch(() => undefined)
            : undefined;
        const perform = async (
          editor: DesktopEditor,
          target: string,
          line: number | undefined,
          checkTarget: () => void,
        ) => {
          const check = () => {
            checkSender();
            checkTarget();
          };
          try {
            check();
            if (options.openEditor) await options.openEditor(editor, target, line);
            else if (options.fileApplications)
              await caller.openFileApplication(
                editor,
                target,
                line,
                options.fileApplications,
                check,
              );
            else if (editor === 'vscode' || editor === 'zed' || editor === 'textedit')
              await caller.openEditor(
                editor,
                target,
                line,
                options.openEditorUrl
                  ? { openUrl: options.openEditorUrl, vscodeExecutable }
                  : undefined,
              );
            else throw Error('file_application_unavailable');
          } catch (error) {
            check();
            if (
              error instanceof Error &&
              (error.message === 'file_application_unavailable' ||
                error.message === 'file_application_target_unsupported')
            )
              throw error;
            throw Error('file_editor_open_failed');
          }
        };
        if (request.method === 'fileChanges.open') await caller.openChangedFile(request, perform);
        else if (openInEditor) await caller.openMessageFile(request, perform);
        else {
          const scope = caller.messagePreviewScope(request.generation, request);
          const file = await LocalFilePreview.create(
            (consume) => caller.openMessageFile(request, async (_editor, path) => consume(path)),
            () => {
              assertNativeSender(event, options.window(), options.rendererUrl);
              const current = caller.messagePreviewScope(request.generation, request);
              if (current.storeId !== scope.storeId || current.sessionId !== scope.sessionId)
                throw Error('local_preview_replaced');
            },
          );
          registerLocalFile(file);
          value = {
            kind: 'messageFile.preview',
            handleId: file.id,
            name: file.name,
            mediaType: file.mediaType,
            ...scope,
          };
        }
        value ??= null;
      } else value = await caller.invoke(request);
      if (Buffer.byteLength(JSON.stringify(value)) > responseBytes)
        throw Error('native_response_too_large');
      if (request.method === 'attach' && options.attached) {
        checkSender();
        options.attached(value);
      }
      return { ok: true, value };
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String(error.code)
          : error instanceof Error
            ? error.message
            : '';
      return {
        ok: false,
        code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_request_failed',
      };
    } finally {
      if (opening && openingPreviews.get(opening.generation) === opening)
        openingPreviews.delete(opening.generation);
    }
  });
  return () => {
    closePreview();
    options.ipcMain.removeHandler(nativeChannel);
    options.ipcMain.removeHandler(nativePreviewLayoutChannel);
    options.ipcMain.off?.(nativePreviewLayoutChannel, presentLayoutSync);
  };
}
