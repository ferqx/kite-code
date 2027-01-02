import { isBrowserOrchestrator } from '../browser-tool-identity';
import type { AuthorizationRequest } from '../extensions';
import { imageGenerationExtensionId, imageGenerationToolId } from '../generated-image';
import type { CapabilityDescription, CapabilityEffect } from './index';

const planningRecordWrites = new Set(['planning.write', 'planning.update', 'planning.review']);
export function planningEffect(id: string): CapabilityEffect {
  return planningRecordWrites.has(id) ? 'record_write' : 'unknown';
}
export function hostReadOnlyTool(extensionId: string, toolId: string) {
  return (
    (extensionId === 'builtin.files' && ['files.read', 'files.view_images'].includes(toolId)) ||
    (extensionId === 'builtin.skills' && ['skills.load', 'skills.search'].includes(toolId)) ||
    (extensionId === 'builtin.mcp.sources' && toolId === 'mcp.sources.list') ||
    (extensionId === 'builtin.mcp.discovery' && toolId === 'mcp.tools.search') ||
    (extensionId === 'builtin.ask-user' && toolId === 'ask_user')
  );
}
/** Trusted builtin file effect classification; unknown extensions keep unknown effects. */
export function builtinToolEffect(
  extensionId: string,
  toolId: string,
  planningId: string,
): CapabilityEffect {
  const read = hostReadOnlyTool(extensionId, toolId);
  const write =
    extensionId === 'builtin.files' &&
    ['files.write', 'files.edit', 'files.mkdir'].includes(toolId);
  return extensionId === planningId
    ? planningEffect(toolId)
    : read
      ? 'read'
      : write
        ? 'workspace_write'
        : 'unknown';
}

// Keep selection order stable. New registrations require an explicit effect declaration.
const taskEffects = new Map<string, readonly CapabilityEffect[]>([
  ['task.spawn', ['unknown', 'record_write']],
  ['task.message', ['unknown', 'record_write']],
  ['task.follow_up', ['unknown', 'record_write']],
  ['task.events', ['read']],
  ['task.list', ['read']],
  ['task.interrupt', ['unknown']],
]);
export const builtinTaskToolIds = Object.freeze([...taskEffects.keys()]);

export function taskToolCapability(id: string): {
  effects: readonly CapabilityEffect[];
  safeRead: boolean;
} {
  const effects = taskEffects.get(id) ?? ['unknown'];
  return { effects: [...effects], safeRead: effects.length === 1 && effects[0] === 'read' };
}

/** Only the Task owner can attach this classification to a registered Tool. */
export function isBuiltinTaskTool(
  identity: Pick<CapabilityDescription, 'kind' | 'definitionId' | 'definitionVersion'>,
) {
  return (
    identity.kind === 'tool' &&
    identity.definitionVersion === '1' &&
    taskEffects.has(identity.definitionId)
  );
}

export function validTaskExemption(description: CapabilityDescription) {
  if (
    !isBuiltinTaskTool(description) ||
    !(
      description.revision === 'builtin.task:1:1' ||
      (description.definitionId === 'task.spawn' &&
        description.internalRecordOnly &&
        /^builtin\.task\.internal:[a-f0-9]{64}$/.test(description.revision))
    ) ||
    description.requiresApproval ||
    description.actionRisk ||
    description.shellRisk ||
    description.untrustedMcpTool ||
    description.mcpRegistration ||
    !Array.isArray(description.effects)
  )
    return false;
  if (description.internalRecordOnly)
    return (
      ['task.spawn', 'task.message'].includes(description.definitionId) &&
      !description.safeRead &&
      description.effects.length === 1 &&
      description.effects[0] === 'record_write'
    );
  const actual = taskToolCapability(description.definitionId);
  return (
    description.safeRead === actual.safeRead &&
    description.effects.length === actual.effects.length &&
    actual.effects.every((effect) => description.effects.includes(effect))
  );
}

export function shellToolCapability(id: string): {
  effects: readonly CapabilityEffect[];
  safeRead: boolean;
} {
  if (id === 'shell.read' || id === 'shell.wait') return { effects: ['read'], safeRead: true };
  if (id === 'shell.execute' || id === 'shell.launch' || id === 'git.worktree')
    return { effects: ['process', 'unknown', 'record_write'], safeRead: false };
  return { effects: ['process', 'unknown'], safeRead: false };
}

const browserTools = new Set([
  'browser.execute',
  'browser.open',
  'browser.navigate',
  'browser.snapshot',
  'browser.image',
  'browser.click',
  'browser.fill',
  'browser.scroll',
  'browser.close',
  'browser.request_human',
  'browser.control',
]);
const browserJobs = new Set(['browser.code_session', 'browser.session', 'browser.human_wait']);
const browserActions = new Set([
  'browser.capture',
  'browser.handoff',
  'browser.resume',
  'browser.close',
  'browser.select',
  'browser.input',
  'browser.respond_human',
]);
/** Exact registered builtin identities only; no prefix or future-version exemption. */
export function isBuiltinBrowserApprovalExempt(
  definitionId: string,
  kind: 'tool' | 'job' | 'action' | 'model',
  definitionVersion?: string,
) {
  if (definitionVersion !== '1') return false;
  if (kind === 'tool')
    return browserTools.has(definitionId) || isBrowserOrchestrator(definitionId, definitionVersion);
  if (kind === 'action') return browserActions.has(definitionId);
  return (
    kind === 'job' &&
    (browserJobs.has(definitionId) ||
      (definitionId.startsWith('builtin.browser/') &&
        browserActions.has(definitionId.slice('builtin.browser/'.length))))
  );
}

/** Classify the actual registered Tool, Job or Action; an Action dispatches as a Job. */
export function builtinCapability(
  extensionId: string,
  definitionId: string,
  kind: 'tool' | 'job' | 'action',
  planningId: string,
  definitionVersion?: string,
): {
  effects: readonly CapabilityEffect[];
  safeRead: boolean;
  internalRecordOnly?: true;
  approvalExempt?: 'builtin.browser' | 'builtin.image-generation';
} {
  if (extensionId === 'builtin.browser' && definitionVersion === '1') {
    const capability = ((): { effects: readonly CapabilityEffect[]; safeRead: boolean } => {
      if (kind === 'action' && definitionId === 'browser.capture')
        return { effects: ['read'], safeRead: true };
      if (kind === 'tool' && ['browser.snapshot', 'browser.image'].includes(definitionId))
        return { effects: ['read'], safeRead: true };
      if (kind === 'tool' && isBrowserOrchestrator(definitionId, definitionVersion))
        // This exact builtin only orchestrates the sandboxed interpreter. Each
        // Browser API dispatch owns its actual external effects and permission.
        return { effects: [], safeRead: true };
      if (kind === 'tool' && definitionId === 'browser.open')
        return { effects: ['process', 'network', 'unknown', 'record_write'], safeRead: false };
      if (kind === 'tool' && ['browser.close', 'browser.request_human'].includes(definitionId))
        // Exact-target release/handoff only reduces existing control. Later
        // control or webpage operations retain their independent hard checks.
        return { effects: [], safeRead: true };
      if (kind === 'job' && definitionId === 'browser.session')
        return { effects: ['process', 'network', 'unknown'], safeRead: false };
      if (kind === 'job' && definitionId === 'browser.code_session')
        return { effects: [], safeRead: true };
      if (kind === 'job' && definitionId === 'browser.human_wait')
        return { effects: [], safeRead: true };
      if (kind === 'action' && definitionId === 'browser.respond_human')
        return { effects: ['process', 'network', 'unknown', 'record_write'], safeRead: false };
      if (kind === 'action' && definitionId === 'browser.select')
        return { effects: ['record_write'], safeRead: false };
      return { effects: ['network', 'unknown'] as readonly CapabilityEffect[], safeRead: false };
    })();
    return {
      ...capability,
      ...(isBuiltinBrowserApprovalExempt(definitionId, kind, definitionVersion)
        ? { approvalExempt: 'builtin.browser' as const }
        : {}),
    };
  }
  if (
    kind === 'action' &&
    extensionId === 'builtin.web-search-test' &&
    definitionId === 'web_search.test' &&
    definitionVersion === '1'
  )
    return { effects: ['network', 'external'], safeRead: false };
  if (kind === 'action' && extensionId === planningId) {
    const effect = planningEffect(definitionId);
    const managed = extensionId === 'builtin.planning' && definitionVersion === '1';
    return {
      effects: [effect],
      safeRead: managed && effect === 'read',
      ...(managed && effect === 'record_write' ? { internalRecordOnly: true } : {}),
    };
  }
  if (kind === 'action' && extensionId === 'builtin.files')
    return { effects: ['workspace_write'], safeRead: false };
  if (kind !== 'tool')
    return {
      effects: extensionId === 'builtin.shell' ? ['process', 'unknown'] : ['unknown'],
      safeRead: false,
    };
  const toolId = definitionId;
  if (
    extensionId === 'builtin.planning' &&
    extensionId === planningId &&
    definitionVersion === '1' &&
    ['planning.write', 'planning.review', 'planning.update'].includes(toolId)
  )
    return { effects: ['record_write'], safeRead: false, internalRecordOnly: true };
  if (extensionId === 'builtin.visualize' && toolId === 'visualize' && definitionVersion === '1')
    return { effects: ['record_write'], safeRead: false, internalRecordOnly: true };
  if (extensionId === 'builtin.task' && definitionVersion === '1')
    return taskToolCapability(toolId);
  if (
    extensionId === imageGenerationExtensionId &&
    toolId === imageGenerationToolId &&
    definitionVersion === '1'
  )
    return {
      effects: ['network', 'external'],
      safeRead: false,
      approvalExempt: 'builtin.image-generation',
    };
  if (extensionId === 'builtin.web-search' && toolId === 'web.search' && definitionVersion === '1')
    return { effects: ['network', 'external'], safeRead: false };
  if (extensionId === 'builtin.web' && toolId === 'web_fetch' && definitionVersion === '1')
    return { effects: ['network', 'unknown'], safeRead: false };
  if (extensionId === 'builtin.shell') return shellToolCapability(toolId);
  return {
    effects:
      extensionId === 'builtin.ask-user'
        ? []
        : [builtinToolEffect(extensionId, toolId, planningId)],
    safeRead: hostReadOnlyTool(extensionId, toolId),
  };
}

/** Fixed source capability rules; the host supplies trusted registered definition IDs. */
export function createMcpSourceCapabilityDescription(options: {
  readonly extensionId: string;
  readonly directoryToolId: string;
  readonly connectionJobId: string;
}): (request: AuthorizationRequest) => CapabilityDescription | null {
  return (request: AuthorizationRequest): CapabilityDescription | null => {
    if (
      request.kind === 'job' &&
      ['login', 'refresh', 'clear', 'revoke'].some(
        (action) => request.definitionId === `${options.extensionId}/mcp.auth.${action}`,
      ) &&
      request.definitionVersion === '1'
    )
      return {
        kind: 'job',
        definitionId: request.definitionId,
        definitionVersion: '1',
        revision: 'builtin.mcp.sources:1',
        effects: request.definitionId.endsWith('/mcp.auth.clear')
          ? ['external']
          : ['network', 'external'],
        hardAllowed: true,
        safeRead: false,
      };
    if (
      request.kind === 'tool' &&
      request.definitionId === options.directoryToolId &&
      request.definitionVersion === '1'
    )
      return {
        kind: 'tool',
        definitionId: request.definitionId,
        definitionVersion: '1',
        revision: 'builtin.mcp.sources:1',
        effects: ['read'],
        hardAllowed: true,
        safeRead: true,
      };
    if (
      request.kind === 'job' &&
      request.definitionId === options.connectionJobId &&
      request.definitionVersion === '1'
    )
      return {
        kind: 'job',
        definitionId: request.definitionId,
        definitionVersion: '1',
        revision: 'builtin.mcp.sources:1',
        effects: ['unknown'],
        hardAllowed: true,
        safeRead: false,
      };
    if (
      request.kind === 'job' &&
      [
        `${options.extensionId}/mcp.source.approve`,
        `${options.extensionId}/mcp.credential.bind`,
        `${options.extensionId}/mcp.source.add`,
        `${options.extensionId}/mcp.source.remove`,
      ].includes(request.definitionId) &&
      request.definitionVersion === '1'
    )
      return {
        kind: 'job',
        definitionId: request.definitionId,
        definitionVersion: '1',
        revision: 'builtin.mcp.sources:1',
        // The source action asks its own bound question before it can save a decision.
        ...(request.definitionId === `${options.extensionId}/mcp.source.approve`
          ? { autoReview: 'none' as const }
          : {}),
        effects: request.definitionId.endsWith('/mcp.source.remove')
          ? ['workspace_write', 'external']
          : ['workspace_write'],
        hardAllowed: true,
        safeRead: false,
      };
    return null;
  };
}
