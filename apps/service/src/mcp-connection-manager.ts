import type { McpPrivateSourceEntry } from '@kite-ai/agent/config';
import { createMcpOAuthProvider } from '@kite-ai/agent/mcp';
import type { McpConnectionConfig } from '@kite-ai/plugins/releases';
import type { McpOAuthSessionOptions } from './mcp-oauth-session';

// Only a confirmed, formerly ready transport gets one delayed recovery. A
// short-lived replacement must not create a loop. Never retry an operation.
export function retryEndedMcp(
  signal: AbortSignal,
  recovering: boolean,
  readyAt: number,
  restore: () => Promise<void>,
) {
  if (signal.aborted || (recovering && performance.now() - readyAt < 60_000)) return false;
  const timer = setTimeout(() => void restore().catch(() => {}), 1000);
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return true;
}

// Publish the owner before starting any transport. No peer holds a startup permit.
export function startMcp<T>(signal: AbortSignal, start: () => Promise<T>) {
  return Promise.resolve().then(() => {
    signal.throwIfAborted();
    return start();
  });
}

// A manager belongs to exactly one authority. Never share a slot across profiles,
// app installations or user settings, even when their URLs are identical.
export class McpConnectionSlots<T extends { controller: AbortController }> extends Map<string, T> {
  private closing = new WeakMap<T, Promise<void>>();
  publish(id: string, slot: T) {
    if (this.has(id)) throw Error('mcp_connection_busy');
    this.set(id, slot);
  }
  async discover<R>(id: string, slot: T, read: () => Promise<R>, verify: () => void) {
    const check = () => {
      slot.controller.signal.throwIfAborted();
      if (this.get(id) !== slot) throw Error('mcp_connection_changed');
      verify();
    };
    check();
    const result = await read();
    check();
    return result;
  }
  retire(id: string, slot: T, cleanup: () => Promise<void>) {
    const pending = this.closing.get(slot);
    if (pending) return pending;
    const done = Promise.resolve()
      .then(cleanup)
      .then(() => {
        if (this.get(id) === slot) this.delete(id);
      })
      .finally(() => this.closing.delete(slot));
    this.closing.set(slot, done);
    slot.controller.abort();
    return done;
  }
}
// One owner per Service. User commands and installed/workspace publications
// have disjoint evidence, so each target has exactly one typed slot.
export class McpConnectionManager {
  readonly users = new McpConnectionSlots<import('./user-mcp-management').UserMcpConnection>();
  readonly publications = new McpConnectionSlots<
    import('./profile-app-connections').McpPublicationSlot
  >();
}

export function authenticationPolicy(config: McpConnectionConfig) {
  switch (config.authentication) {
    case 'auto':
    case 'oauth':
    case 'none':
      return config.authentication;
    default:
      return 'environment';
  }
}

export function sourceConnectionConfig(
  entry: McpPrivateSourceEntry,
): McpConnectionConfig | undefined {
  const transport = entry.transport;
  if (transport?.type === 'stdio' && typeof transport.command === 'string')
    return { type: 'stdio', command: transport.command, authentication: 'none' };
  if (transport?.type !== 'http' || typeof transport.url !== 'string') return;
  const auth = (transport.auth as { type?: string } | undefined)?.type;
  return {
    type: 'http',
    endpoint: transport.url,
    authentication:
      auth === 'environment'
        ? transport.bearerTokenEnv
          ? 'bearer'
          : 'custom'
        : auth === 'credential'
          ? 'bearer'
          : auth === 'oauth'
            ? 'oauth'
            : entry.raw && typeof entry.raw === 'object' && Object.hasOwn(entry.raw, 'auth')
              ? 'none'
              : 'auto',
  };
}
export function sourceAuthPolicy(entry: McpPrivateSourceEntry) {
  const config = sourceConnectionConfig(entry);
  if (!config || config.type === 'stdio') return 'none';
  if ((entry.transport?.auth as { type?: string } | undefined)?.type === 'credential')
    return 'credential';
  return authenticationPolicy(config);
}
export function connectionProvider(
  options: Pick<McpOAuthSessionOptions, 'scope' | 'signal' | 'vault' | 'assertFresh' | 'now'>,
) {
  return createMcpOAuthProvider({
    ...options,
    redirectUrl: new URL('http://127.0.0.1/oauth/callback'),
  });
}
