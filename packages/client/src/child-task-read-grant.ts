import type { PermissionGrantPage } from './generated/api';

type Grant = PermissionGrantPage['items'][number]['grant'];
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

const sharedTools: Record<string, readonly string[]> = {
  'builtin.mcp.session-connection': ['builtin.mcp.connection', 'mcp.connect'],
  'builtin.files.read-slot': ['builtin.files.read', 'files.read'],
  'builtin.images.exact-batch': ['builtin.images.read', 'files.view_images'],
  'builtin.files.exact-location': ['builtin.files.location', 'files.edit', 'files.write'],
  'builtin.web.exact-origin': ['builtin.web.origin', 'web_fetch'],
  'builtin.web.search-provider': ['builtin.web.search', 'web.search'],
  'builtin.shell.exact-command': ['builtin.shell.command', 'shell.execute', 'shell.launch'],
  'builtin.worktree.action-scope': ['builtin.worktree.action', 'git.worktree'],
  'builtin.browser.session': ['builtin.browser.session', 'browser.open', 'browser.navigate'],
  'builtin.gui.session': [
    'builtin.gui.session',
    'computer.execute',
    'browser.execute',
    'shell.command',
  ],
};

export function matchesSessionTool(option: Record<string, unknown>, id: string, version: string) {
  const key = option.contractId;
  if (typeof key !== 'string' || !Object.hasOwn(sharedTools, key)) return false;
  const [rule, ...tools] = sharedTools[key]!;
  return (
    rule === option.ruleId &&
    tools.includes(id) &&
    object(option.scope) &&
    !option.scope.task &&
    Array.isArray(option.bindings) &&
    option.bindings.some(
      (b) =>
        object(b) &&
        b.kind === (id === 'shell.command' ? 'job' : 'tool') &&
        b.definitionId === id &&
        b.definitionVersion === version,
    )
  );
}

/** The Store projects a grouped or shared child grant to its exact root for inspection and revocation only. */
export function isChildTaskReadGrant(grant: Grant, root: string) {
  if (grant.familyRootSessionId !== undefined) {
    if (grant.contractId !== 'builtin.mcp.session-tool')
      return (
        grant.familyRootSessionId === root &&
        grant.sessionId !== root &&
        grant.kind === (grant.definitionId === 'shell.command' ? 'job' : 'tool') &&
        matchesSessionTool({ ...grant }, grant.definitionId, grant.definitionVersion)
      );
    const binding = grant.bindings[0];
    return (
      grant.familyRootSessionId === root &&
      grant.sessionId !== root &&
      grant.kind === 'tool' &&
      grant.ruleId === 'builtin.mcp.tool' &&
      grant.contractId === 'builtin.mcp.session-tool' &&
      /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(grant.definitionId) &&
      /^[0-9a-f]{64}$/.test(grant.definitionVersion) &&
      grant.bindings.length === 1 &&
      binding?.kind === 'tool' &&
      binding.definitionId === grant.definitionId &&
      binding.definitionVersion === grant.definitionVersion &&
      object(grant.scope) &&
      Object.keys(grant.scope).sort().join(',') === 'boundary,mcpReadProof,registration' &&
      [grant.scope.boundary, grant.scope.mcpReadProof, grant.scope.registration].every(
        (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v),
      )
    );
  }
  if (
    grant.kind !== 'tool' ||
    grant.bindings.length !== 1 ||
    grant.sessionId === root ||
    !object(grant.scope) ||
    !object(grant.scope.task) ||
    grant.scope.task.rootSessionId !== root ||
    typeof grant.scope.task.rootWorkCommandId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(grant.scope.task.rootWorkCommandId) ||
    typeof grant.scope.task.rootWorkSeq !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(grant.scope.task.rootWorkSeq)
  )
    return false;
  const [binding] = grant.bindings;
  if (
    binding?.kind !== 'tool' ||
    binding.definitionId !== grant.definitionId ||
    binding.definitionVersion !== grant.definitionVersion
  )
    return false;
  switch (grant.contractId) {
    case 'builtin.files.read-slot':
      return (
        grant.ruleId === 'builtin.files.read' &&
        grant.definitionId === 'files.read' &&
        grant.definitionVersion === '5'
      );
    case 'builtin.web.exact-origin':
      return grant.ruleId === 'builtin.web.origin' && grant.definitionId === 'web_fetch';
    case 'builtin.mcp.session-tool':
      return grant.ruleId === 'builtin.mcp.tool' && grant.definitionId.startsWith('mcp.');
    default:
      return false;
  }
}
