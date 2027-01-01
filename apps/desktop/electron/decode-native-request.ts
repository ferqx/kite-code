import { fileURLToPath } from 'node:url';
import {
  type CallerCommandRequest,
  canonicalCallerCommandRequest,
  validateRequest,
} from '@kite-ai/client';
import { googleWorkspaceServices } from '@kite-ai/plugins/google-workspace';
import {
  evidenceCloseRequestSchema,
  evidenceOpenSchema,
  evidenceReadRequestSchema,
  fitsInputEnvelope,
  trajectoryReadRequestSchema,
  trajectoryScopeSchema,
} from '@kite-ai/trajectory';
import { composeBrowserDraft, readBrowserAnnotations } from '../src/browser-annotation-content';
import { readContentReferences } from '../src/content-references';
import { isDesktopEditor } from '../src/file-changes-bridge';
import { isFilePreviewCopyAction } from '../src/file-preview-actions';
import { type ImageZoomControl, validateImageZoom } from '../src/image-zoom';
import { inputImageCount } from '../src/input-images-bridge';
import type { NativeRequest } from '../src/native-bridge';
import { isNativeRecommendedModel } from '../src/native-model-preference-bridge';
import {
  isNativeSessionSectionChange,
  isNativeSessionSidebarChange,
  isNativeSessionSidebarId,
} from '../src/native-session-sidebar-bridge';
import { isNativeSettingsRequest } from '../src/native-settings-bridge';
import {
  isOfficeEditContext,
  isOutputFileTarget,
  readOutputDraftFiles,
} from '../src/output-files-bridge';
import { isNativePluginRequest } from '../src/plugin-bridge';
import { promptTextForSend } from '../src/prompt-text';
import { isSkillMarketplaceUninstallSelection } from '../src/skill-marketplace-contract';
import { WORKSPACE_HISTORY_LIMIT, WORKSPACE_HISTORY_PAGE } from '../src/workspace-changes-bridge';
import { parseNativeMcpOperation, parseNativeUserMcpOperation } from './mcp-input';
import { fields, requestBytes } from './native-request-fields';
import { officeInteractionControlScript } from './office-preview-interaction';
import { officeReferenceScript } from './office-reference-marks';
import { parseScheduledTaskSaveInput } from './scheduled-tasks';
import { decodeNativeTraceOperation } from './trace-extensions';
import { validateSearchOperation } from './web-search-ipc';

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('invalid_native_request');
  return value as Record<string, unknown>;
}
export function exact(value: Record<string, unknown>, keys: readonly string[]) {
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
    (candidate.method === 'draft.write' &&
      typeof candidate.content === 'string' &&
      Buffer.byteLength(candidate.content) > 1048576) ||
    (candidate.method === 'conversation.send' &&
      typeof candidate.draftLineEndings === 'string' &&
      candidate.draftLineEndings.length >= 1048576)
  )
    throw Error('native_request_too_large');
  if (
    bytes >
    (candidate.method === 'draft.write' ||
    candidate.method === 'conversation.send' ||
    candidate.method === 'caller.prepare' ||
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
  // These operations validate their own string revisions before the shared integer checks.
  const stringRevision =
    method === 'settings.skills.document' ||
    method === 'settings.skills.project.document' ||
    method === 'settings.skills.project.change' ||
    method === 'settings.skills.setEnabled' ||
    method === 'webSearch.settings.save' ||
    method === 'webSearch.settings.test';
  if (
    ((typeof method === 'string' && method.startsWith('settings.storage.')) ||
      method === 'settings.archive.read' ||
      method === 'settings.archive.restore' ||
      method === 'settings.archive.delete') &&
    !isNativeSettingsRequest(value)
  )
    throw Error('invalid_native_request');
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
      (method === 'session.sidebar.change' &&
        (!isNativeSessionSidebarChange(input.change) ||
          (input.change.kind === 'batch' && input.change.additionalIds.includes(input.sessionId)))))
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
  if (
    method === 'localPreview.interaction' &&
    input.requireSourceHash !== undefined &&
    typeof input.requireSourceHash !== 'boolean'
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
    if (control.kind === 'save-slide-copy') {
      if (Object.keys(control).length !== 1) throw Error('invalid_native_request');
    } else if (control.kind === 'image-zoom') validateImageZoom(control as ImageZoomControl);
    else if (control.kind === 'reference-marks')
      officeReferenceScript(control as import('../src/output-files-bridge').OfficeReferenceControl);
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
    (!Number.isSafeInteger(input.page) || Number(input.page) < 1)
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
    input.preference !== 'powershell'
  )
    throw Error('invalid_native_request');
  if (
    method === 'settings.general.worktree.save' &&
    input.directory !== null &&
    (typeof input.directory !== 'string' ||
      input.directory.length < 1 ||
      input.directory.length > 4096)
  )
    throw Error('invalid_native_request');
  if (
    (method === 'settings.skills.uninstall' ||
      method === 'settings.skills.openFile' ||
      method === 'settings.skills.reveal') &&
    !isSkillMarketplaceUninstallSelection(input.selection)
  )
    throw Error('invalid_skill_marketplace_selection');
  const resourceId = (value: unknown) =>
    typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  if (
    (method === 'settings.storage.read' ||
      method === 'settings.general.mcpTls.save' ||
      method === 'settings.general.mcpTls.read') &&
    (!resourceId(input.expectedStoreId) ||
      (method === 'settings.general.mcpTls.save' && typeof input.enabled !== 'boolean'))
  )
    throw Error('invalid_native_request');
  if (
    method === 'settings.skills.projects' &&
    ((input.refreshWorkspace !== undefined && !resourceId(input.refreshWorkspace)) ||
      (input.force !== undefined && typeof input.force !== 'boolean'))
  )
    throw Error('invalid_native_request');
  if (
    (method === 'settings.skills.project.change' ||
      method === 'settings.skills.project.document') &&
    (!resourceId(input.workspaceId) ||
      !resourceId(input.expectedStoreId) ||
      typeof input.skillId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u.test(input.skillId) ||
      typeof input.revision !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(input.revision) ||
      (method === 'settings.skills.project.change' &&
        (typeof input.operation !== 'string' ||
          !['enable', 'disable', 'remove'].includes(input.operation) ||
          (input.operation === 'remove'
            ? typeof input.target !== 'string' || !/^[a-f0-9]{64}$/.test(input.target)
            : input.target !== undefined))))
  )
    throw Error('invalid_native_request');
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
    (method === 'input.file.preview' || method === 'messageFile.open') &&
    input.expectedSourceIdentity !== undefined &&
    (typeof input.expectedSourceIdentity !== 'string' ||
      !/^[a-f0-9]{64}$/.test(input.expectedSourceIdentity) ||
      (method === 'messageFile.open' && input.line !== undefined))
  )
    throw Error('invalid_native_request');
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
    method !== 'scheduled.branch' &&
    method !== 'scheduled.save'
  ) {
    if (typeof input.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.id))
      throw Error('invalid_native_request');
    if (method === 'scheduled.toggle' && typeof input.enabled !== 'boolean')
      throw Error('invalid_native_request');
  }
  if (
    method === 'extensions.open' ||
    method === 'planning.progress' ||
    method === 'visualize.history'
  ) {
    for (const key of ['viewSelection', 'historyEpoch'])
      if (!Number.isSafeInteger(input[key]) || Number(input[key]) < 0)
        throw Error('invalid_native_request');
  }
  if (
    method === 'planning.progress' &&
    (!resourceId(input.runId) || typeof input.history !== 'boolean')
  )
    throw Error('invalid_native_request');
  if (
    method === 'visualize.history' &&
    input.afterKey !== undefined &&
    (typeof input.afterKey !== 'string' || !/^revision-[a-f0-9]{64}$/.test(input.afterKey))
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
  if (
    (method === 'settings.googleWorkspace.connect' ||
      method === 'settings.googleWorkspace.disconnect') &&
    !googleWorkspaceServices.some((service) => service === input.service)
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
    method.startsWith('settings.workspaceMcp.') &&
    [input.expectedStoreId, input.sessionId, input.workspaceId].some(
      (part) => typeof part !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(part),
    )
  )
    throw Error('invalid_native_request');
  if (
    method === 'settings.workspaceMcp.review' &&
    (typeof input.reviewId !== 'string' || !/^[0-9a-f-]{36}$/.test(input.reviewId))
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
    method === 'settings.models.enabled' &&
    (typeof input.modelId !== 'string' || !input.modelId.length || input.modelId.length > 128)
  )
    throw Error('invalid_native_request');
  if (method === 'settings.models.enabled' && typeof input.enabled !== 'boolean')
    throw Error('invalid_native_request');
  if (method === 'settings.models.contextWindow' || method === 'settings.models.providerEfforts') {
    try {
      validateRequest(
        'ModelSettingsOperation',
        method === 'settings.models.contextWindow'
          ? {
              kind: 'contextWindow',
              modelId: input.modelId,
              contextWindowTokens: input.contextWindowTokens,
            }
          : { kind: 'providerEfforts', connectionId: input.connectionId, choices: input.choices },
      );
    } catch {
      throw Error('invalid_native_request');
    }
  }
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
      ...(save
        ? [
            'kind',
            'name',
            'modelNames',
            'removeModelNames',
            'initialModelSettings',
            'modelChanges',
            'effortChoices',
          ]
        : []),
      'provider',
      'protocol',
      'connectionId',
      'baseURL',
      'credential',
    ]);
    if (
      operation.modelChanges !== undefined ||
      operation.effortChoices !== undefined ||
      operation.initialModelSettings !== undefined ||
      operation.removeModelNames !== undefined
    ) {
      try {
        validateRequest('ProviderSettingsOperation', operation);
      } catch {
        throw Error('invalid_native_request');
      }
    }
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
          operation.removeModelNames !== undefined ||
          !Array.isArray(operation.modelNames) ||
          operation.modelNames.length !== 0)) ||
      (operation.removeModelNames !== undefined &&
        (!Array.isArray(operation.removeModelNames) ||
          !operation.removeModelNames.length ||
          operation.connectionId === null ||
          new Set(operation.removeModelNames).size !== operation.removeModelNames.length ||
          operation.removeModelNames.some(
            (name) =>
              typeof name !== 'string' ||
              !name ||
              name.trim() !== name ||
              name.length > 256 ||
              /[\r\n]/.test(name) ||
              name.includes(String.fromCharCode(0)),
          ) ||
          (Array.isArray(operation.modelNames) &&
            operation.modelNames.some(
              (name) =>
                typeof name === 'string' &&
                (operation.removeModelNames as string[]).includes(name.trim()),
            )))) ||
      !['openai', 'deepseek', 'compatible', 'ollama', 'codex'].includes(
        String(operation.provider),
      ) ||
      (operation.protocol !== undefined &&
        operation.protocol !== 'chat-completions' &&
        operation.protocol !== 'responses') ||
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
  if (method === 'attach' && input.sidebarPaging !== undefined && input.sidebarPaging !== true)
    throw Error('invalid_native_request');
  if (method === 'attach' && input.restoreSidebarSelection !== undefined) {
    const restore = input.restoreSidebarSelection as Record<string, unknown> | null;
    if (
      input.sidebarPaging !== true ||
      !restore ||
      typeof restore !== 'object' ||
      Array.isArray(restore)
    )
      throw Error('invalid_native_request');
    exact(restore, ['storeId', 'sessionId']);
    if (
      ![restore.storeId, restore.sessionId].every(
        (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id),
      )
    )
      throw Error('invalid_native_request');
  }
  if (method === 'directory.page') {
    const action = input.action as Record<string, unknown> | undefined;
    if (!action || typeof action !== 'object' || Array.isArray(action))
      throw Error('invalid_native_request');
    if (action.kind === 'workspaces.more') exact(action, ['kind']);
    else {
      exact(action, ['kind', 'workspaceId']);
      if (
        !['workspace.open', 'workspace.close', 'sessions.more'].includes(String(action.kind)) ||
        typeof action.workspaceId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(action.workspaceId)
      )
        throw Error('invalid_native_request');
    }
  }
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
      !(
        method === 'interaction.answer' &&
        ['commandId', 'expectedStoreId', 'sessionId'].includes(key) &&
        input[key] === undefined
      ) &&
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
      method !== 'interaction.admission' &&
      method !== 'background.child.open' &&
      !(stringRevision && key === 'revision') &&
      !(method === 'settings.archive.read' && input.revision === undefined) &&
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
    composeBrowserDraft({
      ...input,
      references: undefined,
      outputFiles: undefined,
    } as unknown as Parameters<typeof composeBrowserDraft>[0]);
  }
  if (
    (method === 'conversation.send' || method === 'submit') &&
    input.draftDocument !== undefined
  ) {
    if (input.officeDocument !== undefined || input.draft !== undefined)
      throw Error('invalid_native_request');
    const doc = input.draftDocument;
    if (
      !doc ||
      typeof doc !== 'object' ||
      Array.isArray(doc) ||
      Object.keys(doc).some(
        (key) =>
          ![
            'content',
            'browserAnnotations',
            'annotationImageOffset',
            'outputFiles',
            'references',
          ].includes(key),
      )
    )
      throw Error('invalid_native_request');
    composeBrowserDraft(doc as Parameters<typeof composeBrowserDraft>[0]);
  }
  if (method === 'draft.write') readContentReferences(input.references);
  if (method === 'draft.write') readOutputDraftFiles(input.outputFiles);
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
    input.side !== 'worktree' &&
    !(typeof input.side === 'string' && /^activity-[a-f0-9]{64}$/.test(input.side))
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
    (typeof input.view !== 'string' || !['diff', 'snapshot', 'turn'].includes(input.view))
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
    (input.includeAgentMessageBody !== undefined || input.includeMcpBody !== undefined) &&
    ((input.includeAgentMessageBody !== undefined && input.includeMcpBody !== undefined) ||
      (input.includeAgentMessageBody ?? input.includeMcpBody) !== true ||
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
    method === 'reply.preview' &&
    (!resourceId(input.expectedStoreId) ||
      !resourceId(input.sessionId) ||
      !resourceId(input.runId) ||
      !resourceId(input.messageId) ||
      !resourceId(input.executionId) ||
      !Number.isSafeInteger(input.viewSelection) ||
      Number(input.viewSelection) < 1 ||
      !Number.isSafeInteger(input.historyEpoch) ||
      Number(input.historyEpoch) < 0 ||
      !Number.isSafeInteger(input.offset) ||
      Number(input.offset) < 0 ||
      Number(input.offset) > 1048576)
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
      !fitsInputEnvelope(input.content) ||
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
  if (method === 'messages' || method === 'modelInputs.list') {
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
    for (const key of ['afterSeq', 'upperSeq', 'beforeSeq'])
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
    method === 'conversation.switchBranch' &&
    (!resourceId(input.expectedStoreId) ||
      !resourceId(input.workspaceId) ||
      typeof input.target !== 'string' ||
      !input.target ||
      Buffer.byteLength(input.target) > 1024 ||
      /\p{Cc}/u.test(input.target))
  )
    throw Error('invalid_native_request');
  if (
    method === 'conversation.cancel' &&
    input.continueInWorkspace !== undefined &&
    input.continueInWorkspace !== true
  )
    throw Error('invalid_native_request');
  if (method === 'conversation.send') {
    if (
      input.firstInputRetryToken !== undefined &&
      (!resourceId(input.firstInputRetryToken) ||
        input.preparationRevision === undefined ||
        input.worktree !== undefined)
    )
      throw Error('invalid_native_request');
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
    if (method === 'caller.prepare' && input.approval !== undefined) {
      const approval = record(input.approval);
      exact(approval, ['interactionId', 'revision']);
      if (
        intent.kind !== 'execution.cancel' ||
        input.draft !== undefined ||
        typeof approval.interactionId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(approval.interactionId) ||
        typeof approval.revision !== 'string' ||
        !/^(0|[1-9][0-9]{0,18})$/.test(approval.revision) ||
        BigInt(approval.revision) > 9223372036854775807n
      )
        throw Error('invalid_native_request');
    }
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
  if (method === 'interaction.answer' || method === 'interaction.admission') {
    if (
      typeof input.revision !== 'string' ||
      !/^(0|[1-9][0-9]{0,18})$/.test(input.revision) ||
      BigInt(input.revision) > 9223372036854775807n
    )
      throw Error('invalid_native_request');
    if (method === 'interaction.admission') return structuredClone(input) as NativeRequest;
    const supplied = ['commandId', 'expectedStoreId', 'sessionId'].filter(
      (key) => input[key] !== undefined,
    );
    if (supplied.length !== 0 && supplied.length !== 3) throw Error('invalid_native_request');
    const answer = record(input.answer);
    if (supplied.length && answer.kind !== 'approval' && answer.kind !== 'question')
      throw Error('invalid_native_request');
    if (supplied.length && answer.kind === 'question' && !Object.hasOwn(answer, 'answers'))
      throw Error('invalid_native_request');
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
