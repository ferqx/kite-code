import type { Execution, Run } from '@kite-ai/client';
import { nativeBuiltinSkillName } from './skills-bridge';

const versions: Readonly<Record<string, readonly string[]>> = {
  'files.read': ['2', '3', '4', '5'],
  'files.view_images': ['1'],
  'files.write': ['2', '3'],
  'files.edit': ['2'],
  web_fetch: ['1'],
  'web.search': ['1'],
  'shell.execute': ['1'],
  'shell.launch': ['1'],
  'shell.read': ['1'],
  'shell.wait': ['1'],
  'shell.stop': ['1'],
  'mcp.tools.search': ['1'],
  search_tools: ['unavailable'],
  'mcp.connect': ['1'],
  'mcp.catalogue.refresh': ['1'],
  'mcp.reconnection': ['1'],
  'mcp.resources.list': ['1'],
  'mcp.resources.read': ['1'],
  'mcp.prompts.list': ['1'],
  'mcp.prompts.get': ['1'],
  'planning.write': ['1'],
  'planning.review': ['1'],
  'planning.update': ['1'],
  'task.message': ['1'],
  'task.follow_up': ['1'],
  'skills.search': ['1'],
  'skills.load': ['1'],
  'skills.resource': ['1'],
  'browser.execute': ['1'],
  'computer.execute': ['1'],
};

type ToolTargetExecution = Pick<
  Execution,
  'definitionId' | 'definitionVersion' | 'runId' | 'sessionId' | 'originStoreId'
>;

function isSkillRequest(execution: ToolTargetExecution) {
  return (
    execution.definitionVersion === '1' &&
    (execution.definitionId === 'skills.load' || execution.definitionId === 'skills.resource')
  );
}

export function nativePluginSkillTargetId(
  target: string | undefined,
  execution: ToolTargetExecution,
) {
  if (!isSkillRequest(execution)) return;
  return /^(plugin-skill-[a-f0-9]{64})(?= · |$)/u.exec(target ?? '')?.[1];
}

/** Display the original installed component name without exposing its snapshot path. */
export function nativeToolDisplayTarget(
  target: string | undefined,
  execution: ToolTargetExecution,
  run?: Pick<Run, 'id' | 'sessionId' | 'originStoreId' | 'configuration'>,
) {
  const id = nativePluginSkillTargetId(target, execution);
  if (!id) {
    if (!target || !isSkillRequest(execution)) return target;
    const [skillId = target] = target.split(' · ', 1);
    const name = nativeBuiltinSkillName(skillId);
    return name ? name + target.slice(skillId.length) : target;
  }
  const path = target!.slice(id.length + ' · '.length);
  const object = (value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  let name: string | undefined;
  if (
    run?.id === execution.runId &&
    run.sessionId === execution.sessionId &&
    run.originStoreId === execution.originStoreId
  ) {
    const snapshot = object(object(run.configuration)?.snapshot);
    const captured = object(snapshot?.configuration);
    const configuration =
      typeof snapshot?.roleId === 'string' ? object(captured?.configuration) : captured;
    if (Array.isArray(configuration?.skills)) {
      const matches = configuration.skills.map(object).filter((row) => row?.id === id);
      const skill = matches.length === 1 ? matches[0] : undefined;
      if (object(skill?.options)?.managedPluginSkill === true && typeof skill?.path === 'string') {
        const pin =
          /^kite-plugin-skill:v1\/plugin-[a-f0-9]{64}\/[a-f0-9]{40}\/[a-f0-9]{64}\/skills\/([a-z0-9][a-z0-9-]{0,63})$/u.exec(
            skill.path,
          );
        if (pin?.[0] === skill.path) name = pin?.[1];
      }
    }
  }
  return [name, path].filter(Boolean).join(' · ') || undefined;
}

/** Keep request text bounded without splitting Unicode code points. */
function bounded(value: string): string {
  const points: string[] = [];
  for (const point of value) {
    if (points.length === 4096) return `${points.slice(0, 4095).join('')}…`;
    points.push(point);
  }
  return points.join('');
}

export function nativeComputerDescription(input: unknown, id: string, version: string) {
  if (!nativeComputerScript(input, id, version)) return;
  const { description } = input as Record<string, unknown>;
  if (typeof description === 'string' && description.length <= 240)
    return description.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim() || undefined;
  return undefined;
}

export function nativeComputerScript(input: unknown, id: string, version: string) {
  if (id !== 'computer.execute' || version !== '1' || !input || typeof input !== 'object') return;
  const { app, code } = input as Record<string, unknown>;
  if (
    typeof app !== 'string' ||
    !app.trim() ||
    app.length > 200 ||
    typeof code !== 'string' ||
    !code.trim() ||
    code.length > 16384
  )
    return;
  return code;
}

/** Display only: the caller must first verify the original Execution identity and input.
 * A target never grants file, resource, or execution authority. Shell input uses its own
 * verified bounded command reader; arbitrary extension arguments are never summarized.
 */
export function nativeToolRequestTarget(
  input: unknown,
  definitionId: string,
  definitionVersion: string,
): string | undefined {
  if (
    !Object.hasOwn(versions, definitionId) ||
    !versions[definitionId]?.includes(definitionVersion) ||
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input)
  )
    return undefined;
  const request = input as Record<string, unknown>;
  const text = (key: string) => {
    const value = request[key];
    return typeof value === 'string' && value.trim() ? bounded(value) : undefined;
  };
  const join = (...parts: (string | undefined)[]) =>
    bounded(parts.filter((part): part is string => part !== undefined).join(' · ')) || undefined;
  switch (definitionId) {
    case 'task.follow_up':
      return typeof request.agentId === 'string' && request.agentId.length <= 128
        ? text('agentId')
        : undefined;
    case 'task.message': {
      const target = request.agentId ?? request.target;
      return !(Object.hasOwn(request, 'agentId') && Object.hasOwn(request, 'target')) &&
        typeof target === 'string' &&
        /^(?:parent|a[1-9][0-9]{0,18})$/u.test(target)
        ? target
        : undefined;
    }
    case 'skills.search':
      return text('query');
    case 'skills.load':
      return text('id');
    case 'skills.resource':
      return join(text('id'), text('path'));
    case 'computer.execute':
      return nativeComputerScript(input, definitionId, definitionVersion) ? text('app') : undefined;
    case 'browser.execute': {
      const description = request.description;
      if (typeof description !== 'string') return undefined;
      const text = description.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim();
      const chars = [...text];
      return chars.length > 80 ? chars.slice(0, 79).join('') + '…' : text || undefined;
    }
    case 'files.view_images':
      if (request.path !== undefined) return request.paths === undefined ? text('path') : undefined;
      return Array.isArray(request.paths) &&
        request.paths.length > 0 &&
        request.paths.length <= 10 &&
        request.paths.every((path) => typeof path === 'string' && path.trim())
        ? bounded(request.paths.join(' · '))
        : undefined;
    case 'files.read':
    case 'files.write':
    case 'files.edit':
      return text('path');
    case 'web.search': {
      const query = text('query');
      return (
        query
          ?.slice(0, 256)
          .replace(/[\uD800-\uDBFF]$/u, '')
          .replace(/[\p{Cf}\p{Cc}]/gu, ' ')
          .trim() || undefined
      );
    }
    case 'web_fetch': {
      const urls = request.urls;
      let address = text('url');
      if (Array.isArray(urls)) {
        if (
          Object.hasOwn(request, 'url') ||
          urls.length < 1 ||
          urls.length > 5 ||
          !urls.every((url) => typeof url === 'string' && url.length > 0)
        )
          return undefined;
        if (urls.length > 1) return `请求 ${urls.length} 页`;
        address = bounded(urls[0]!);
      }
      // Leave address redaction to the shared UI. An address cannot impersonate the host's count.
      return /^请求 [1-5] 页$/.test(address ?? '') ? undefined : address;
    }
    case 'shell.execute':
    case 'shell.launch':
      return text('command');
    case 'shell.read':
    case 'shell.wait':
    case 'shell.stop':
      return text('shellId');
    case 'search_tools':
      return text('server_name') ?? text('query') ?? text('name') ?? text('source');
    case 'mcp.tools.search':
      return text('query') ?? text('name') ?? text('source');
    case 'mcp.connect':
    case 'mcp.catalogue.refresh':
    case 'mcp.reconnection':
    case 'mcp.resources.list':
    case 'mcp.prompts.list':
      return text('serverId');
    case 'mcp.resources.read':
      return join(text('serverId'), text('uri'));
    case 'mcp.prompts.get':
      return join(text('serverId'), text('name'));
    case 'planning.write':
      return text('title') ?? text('planId');
    case 'planning.review':
      return text('planId');
    case 'planning.update':
      return join(text('planId'), text('stepId'));
    default:
      return undefined;
  }
}
