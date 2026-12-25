import type { Server } from 'node:http';

async function listen(server: Server, port: number) {
  await new Promise<void>((resolve, reject) => {
    const failed = (error: Error) => {
      server.off('listening', ready);
      reject(error);
    };
    const ready = () => {
      server.off('error', failed);
      resolve();
    };
    server.once('error', failed);
    server.once('listening', ready);
    try {
      server.listen({ host: '127.0.0.1', port, exclusive: true });
    } catch (error) {
      server.off('error', failed);
      server.off('listening', ready);
      reject(error);
    }
  });
}

// Retry only a failed bind, never a command, a running server or a fixed port.
export async function bindLoopback(server: Server, port: number | null, signal: AbortSignal) {
  signal.throwIfAborted();
  try {
    await listen(server, port ?? 5173);
  } catch (error) {
    if (
      port !== null ||
      server.listening ||
      !['EACCES', 'EADDRINUSE'].includes(String((error as NodeJS.ErrnoException).code))
    )
      throw error;
    signal.throwIfAborted();
    await listen(server, 0);
  }
}

type Owner = { sessionId: string; rootWorkCommandId?: string; executionId: string };
export class PortManager {
  private readonly active = new Map<
    number,
    { owner: Owner; prefix: string; signal: AbortSignal; revoke: AbortController }
  >();
  // Register only a server that completed startup. Revocation follows the
  // actual socket even if the process outlives the service.
  register(owner: Owner, server: Server, prefix: string, signal: AbortSignal) {
    const address = server.address();
    if (
      !server.listening ||
      !address ||
      typeof address === 'string' ||
      address.address !== '127.0.0.1'
    )
      throw Error('preview_port_missing');
    const closed = new AbortController();
    server.once('close', () => closed.abort());
    this.add(owner, address.port, prefix, AbortSignal.any([closed.signal, signal]));
  }
  add(owner: Owner, port: number, prefix: string, signal: AbortSignal) {
    if (!owner.rootWorkCommandId || signal.aborted) return;
    // A reused port must never keep an older Job's in-flight requests alive.
    this.active.get(port)?.revoke.abort();
    const revoke = new AbortController();
    const live = {
      revoke,
      owner: {
        sessionId: owner.sessionId,
        rootWorkCommandId: owner.rootWorkCommandId,
        executionId: owner.executionId,
      },
      prefix,
      signal: AbortSignal.any([signal, revoke.signal]),
    };
    this.active.set(port, live);
    live.signal.addEventListener(
      'abort',
      () => {
        if (this.active.get(port) === live) this.active.delete(port);
      },
      { once: true },
    );
  }
  match(
    target: { local: boolean; host: string; port: number; path: string } | null | undefined,
    request?: Owner,
  ) {
    if (!request?.rootWorkCommandId || !target?.local || target.host !== '127.0.0.1') return;
    const item = this.active.get(target.port);
    if (
      !item ||
      item.signal.aborted ||
      !target.path.startsWith(item.prefix) ||
      item.owner.sessionId !== request.sessionId ||
      item.owner.rootWorkCommandId !== request.rootWorkCommandId
    )
      return;
    return { executionId: item.owner.executionId, signal: item.signal };
  }
}

// Control channels never enter the preview catalogue or grant network access.
export function loopbackControlEndpoint(endpoint: URL) {
  return (
    endpoint.protocol === 'ws:' &&
    endpoint.hostname === '127.0.0.1' &&
    !endpoint.username &&
    !endpoint.password &&
    !endpoint.search &&
    !endpoint.hash
  );
}
