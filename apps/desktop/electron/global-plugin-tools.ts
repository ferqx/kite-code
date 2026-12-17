import { setTimeout as delay } from 'node:timers/promises';
import { ClientError } from '@kite-ai/client';
import type { PluginAuthorizationPort } from '@kite-ai/service/agent-plugins';

type Scope = Omit<
  Extract<Parameters<PluginAuthorizationPort>[0], { operation: 'tools' }>,
  'operation'
>;
type Tools = Extract<Awaited<ReturnType<PluginAuthorizationPort>>, { kind: 'tools' }>;
type Read = { key: string; controller: AbortController; result: Promise<Tools>; expires: number };
const unavailable = () => new ClientError('mcp_plugin_catalogue_unavailable');

// Account discovery belongs to the attachment, not to a renderer panel or a session.
// Only metadata is shared. Execution always uses the admitted runtime transport.
export class GlobalPluginTools {
  private lifetime = new AbortController();
  private readonly reads = new Map<string, Read>();

  invalidate(serverId: string) {
    this.reads.get(serverId)?.controller.abort();
    this.reads.delete(serverId);
  }
  reset() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    for (const id of this.reads.keys()) this.invalidate(id);
  }
  async read(port: PluginAuthorizationPort, scope: Scope, check: () => void) {
    const { serverId } = scope;
    check();
    const statusSignal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(5000)]);
    const status = await port({ ...scope, operation: 'status' }, statusSignal);
    statusSignal.throwIfAborted();
    check();
    if (
      status.kind !== 'status' ||
      (!status.credentialPresent && !status.anonymousReady) ||
      status.requiresLogin ||
      status.submission?.phase === 'pending' ||
      status.submission?.phase === 'outcome_unknown'
    )
      throw unavailable();
    const key = JSON.stringify([scope, status.observation]);
    const old = this.reads.get(serverId);
    if (old && old.key === key && old.expires > Date.now()) return old.result;
    old?.controller.abort();
    if (!old && this.reads.size >= 8) {
      // Pending reads have infinite expiry. Only evict completed catalogues.
      let victim: string | undefined;
      let earliest = Infinity;
      for (const [id, read] of this.reads) {
        if (read.expires < earliest) {
          victim = id;
          earliest = read.expires;
        }
      }
      if (victim === undefined) throw unavailable();
      this.reads.delete(victim);
    }
    const controller = new AbortController();
    const signal = controller.signal;
    const load = async () => {
      const list = () => port({ ...scope, operation: 'tools' }, signal);
      const result = await list().catch(async (error: unknown) => {
        if (
          !(error instanceof Error) ||
          !['mcp_plugin_catalogue_unavailable', 'mcp_operation_pending'].includes(error.message)
        )
          throw error;
        await delay(750, undefined, { signal });
        check();
        const next = await port({ ...scope, operation: 'status' }, signal);
        signal.throwIfAborted();
        check();
        if (
          next.kind !== 'status' ||
          (!next.credentialPresent && !next.anonymousReady) ||
          next.requiresLogin ||
          next.observation !== status.observation ||
          (next.submission && next.submission.phase !== 'completed')
        )
          throw error;
        return list();
      });
      signal.throwIfAborted();
      check();
      if (result.kind !== 'tools') throw unavailable();
      return result;
    };
    const read: Read = { key, controller, expires: Infinity, result: load() };
    this.reads.set(serverId, read);
    try {
      const result = await read.result;
      read.expires = result.credentialRefreshed ? 0 : Date.now() + 30000;
      return result;
    } catch (error) {
      if (this.reads.get(serverId) === read) this.reads.delete(serverId);
      throw error;
    }
  }
}
