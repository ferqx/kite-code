import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import type { Json, ToolContext } from '../extensions';
import { McpAdapterError } from './errors';
import type { McpTransportConfiguration } from './index';
import type { McpLifecycleTransportPort } from './lifecycle';

export type McpSessionTransportBinding = Parameters<McpLifecycleTransportPort['open']>[0];
/** A local user's original durable settings operation, never an Agent Execution. */
export interface McpUserTransportBinding {
  readonly owner: 'user';
  readonly originalStoreId: string;
  readonly subjectId: string;
  readonly commandId: string;
  readonly requestDigest: string;
  readonly serverId: string;
  readonly scopeId: string;
  readonly configDigest: string;
  readonly configuration: McpTransportConfiguration;
}
export interface McpWorkspaceTransportBinding
  extends Omit<McpUserTransportBinding, 'owner' | 'commandId' | 'requestDigest'> {
  readonly owner: 'workspace';
  readonly workspaceId: string;
  readonly sourceDigest: string;
}
type ManagedBinding = McpUserTransportBinding | McpWorkspaceTransportBinding;
export type McpHostTransportBinding = McpSessionTransportBinding | ManagedBinding;
export interface McpHostTransportPort<
  B extends McpHostTransportBinding = McpSessionTransportBinding,
> {
  open(binding: B, options: { signal: AbortSignal }): ReturnType<McpLifecycleTransportPort['open']>;
}
export function isUserMcpTransportBinding(
  value: McpHostTransportBinding,
): value is McpUserTransportBinding {
  return 'owner' in value && value.owner === 'user';
}
/** Disjoint closed owners: adding user fields can never upgrade a Session Job. */
export function validMcpTransportOwner(binding: McpHostTransportBinding): boolean {
  if ('owner' in binding && binding.owner === 'workspace') {
    const { originalStoreId, workspaceId, subjectId, serverId, sourceDigest, scopeId } = binding;
    return (
      Object.keys(binding).sort().join(',') ===
        'configDigest,configuration,originalStoreId,owner,scopeId,serverId,sourceDigest,subjectId,workspaceId' &&
      !!originalStoreId &&
      typeof workspaceId === 'string' &&
      !!workspaceId &&
      workspaceId.length <= 256 &&
      typeof subjectId === 'string' &&
      !!subjectId &&
      subjectId.length <= 256 &&
      typeof sourceDigest === 'string' &&
      /^[a-f0-9]{64}$/.test(sourceDigest) &&
      scopeId === JSON.stringify(['workspace', originalStoreId, workspaceId, subjectId, serverId])
    );
  }
  if (isUserMcpTransportBinding(binding))
    return (
      Object.keys(binding).sort().join(',') ===
        'commandId,configDigest,configuration,originalStoreId,owner,requestDigest,scopeId,serverId,subjectId' &&
      /^[A-Za-z0-9_-]{1,128}$/.test(binding.commandId) &&
      !!binding.subjectId &&
      binding.subjectId.length <= 256 &&
      !!binding.originalStoreId &&
      /^[a-f0-9]{64}$/.test(binding.requestDigest) &&
      binding.scopeId ===
        JSON.stringify(['user', binding.originalStoreId, binding.subjectId, binding.serverId])
    );
  return (
    Object.keys(binding).sort().join(',') ===
      'configDigest,configuration,executionId,originalStoreId,scopeId,serverId,sessionId' &&
    !!binding.originalStoreId &&
    !!binding.sessionId &&
    !!binding.executionId &&
    binding.scopeId ===
      JSON.stringify([binding.originalStoreId, binding.sessionId, binding.serverId])
  );
}
export function mcpTransportEvidenceBinding(binding: McpHostTransportBinding) {
  const common = {
    originalStoreId: binding.originalStoreId,
    serverId: binding.serverId,
    scopeId: binding.scopeId,
    configDigest: binding.configDigest,
  };
  if ('owner' in binding && binding.owner === 'workspace')
    return {
      ...common,
      owner: 'workspace' as const,
      workspaceId: binding.workspaceId,
      subjectId: binding.subjectId,
      sourceDigest: binding.sourceDigest,
    };
  return isUserMcpTransportBinding(binding)
    ? {
        ...common,
        owner: 'user' as const,
        subjectId: binding.subjectId,
        commandId: binding.commandId,
        requestDigest: binding.requestDigest,
      }
    : { ...common, sessionId: binding.sessionId, executionId: binding.executionId };
}
// The SDK assigns its RPC id asynchronously. Carry the exact host call through
// that async chain without a connection-wide switch or any extra wire fields.
const businessCall = new AsyncLocalStorage<{
  binding: ManagedBinding;
  name: string;
  args: Json;
  signal: AbortSignal;
  sent: boolean;
}>();

const businessRead = new AsyncLocalStorage<{
  binding: ManagedBinding;
  method: string;
  signal: AbortSignal;
}>();

export function authorizeMcpBusinessTransport(binding: ManagedBinding) {
  const call = <T>(context: ToolContext, name: string, args: Json, send: () => Promise<T>) => {
    if (!context.runId || !context.executionId || !context.dispatchAuthorization)
      throw new McpAdapterError('mcp_admission_rejected');
    return businessCall.run({ binding, name, args, signal: context.signal, sent: false }, send);
  };
  return Object.assign(call, {
    read<T>(method: string, signal: AbortSignal, send: () => Promise<T>) {
      return businessRead.run({ binding, method, signal }, send);
    },
  });
}

/** Global settings can initialize and inspect catalogue metadata, never execute a Tool/Task. */
export function userMcpMessageAllowed(binding: McpHostTransportBinding, value: unknown): boolean {
  if (!('owner' in binding)) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  if (message.method === 'subscriptions/listen') {
    const params = message.params as { notifications?: unknown } | undefined;
    return (
      isDeepStrictEqual(params?.notifications, { toolsListChanged: true }) &&
      Object.keys(params ?? {}).every((key) => key === 'notifications' || key === '_meta')
    );
  }
  const read = businessRead.getStore();
  if (
    read?.binding === binding &&
    !read.signal.aborted &&
    ((read.method === message.method &&
      ['resources/list', 'resources/read', 'prompts/list', 'prompts/get'].includes(read.method)) ||
      (read.method === 'skill' &&
        ['skills/list', 'skills/get', 'resources/read'].includes(String(message.method))))
  )
    return true;
  if (message.method === 'tools/call') {
    const call = businessCall.getStore();
    const params = message.params as { name?: unknown; arguments?: unknown } | undefined;
    if (
      !call ||
      call.binding !== binding ||
      call.signal.aborted ||
      call.sent ||
      params?.name !== call.name ||
      !isDeepStrictEqual(params.arguments, call.args)
    )
      return false;
    call.sent = true;
    return true;
  }
  return (
    typeof message.method !== 'string' ||
    ['server/discover', 'tools/list', 'ping', 'notifications/cancelled'].includes(message.method)
  );
}
export type McpTransportEvidenceBinding = ReturnType<typeof mcpTransportEvidenceBinding>;
export function sameMcpTransportEvidenceBinding(
  value: unknown,
  binding: McpTransportEvidenceBinding,
): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const fields =
    'owner' in binding && binding.owner === 'workspace'
      ? 'configDigest,originalStoreId,owner,scopeId,serverId,sourceDigest,subjectId,workspaceId'
      : 'owner' in binding && binding.owner === 'user'
        ? 'commandId,configDigest,originalStoreId,owner,requestDigest,scopeId,serverId,subjectId'
        : 'configDigest,executionId,originalStoreId,scopeId,serverId,sessionId';
  // The expected host object may be the full open binding (including configuration).
  // The evidence itself remains closed; only its original identity fields are compared.
  if (Object.keys(row).sort().join(',') !== fields) return false;
  return Object.entries(row).every(
    ([key, entry]) =>
      typeof entry === 'string' &&
      !!entry &&
      entry.length <= 8192 &&
      entry === binding[key as keyof typeof binding],
  );
}
