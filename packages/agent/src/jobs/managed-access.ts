import { lstatSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { basename, dirname, isAbsolute, normalize, parse } from 'node:path';
import type { ShellAccess } from '../shell-access';
import { createWorkspaceFiles } from '../tools/files';
import { launchIdentity, verifyLaunchIdentities } from './launch-identity';
import { resolveTunnel } from './public-egress';

export function externalBinding(name: string, output: boolean) {
  if (!isAbsolute(name)) return null;
  const path = normalize(name);
  if (
    path !== name.replaceAll('/', process.platform === 'win32' ? '\\' : '/') ||
    /(?:^|[\\/])(?:\.\.?|\.\S+|credentials?|secrets?|node_modules|windows|system32|programdata|etc|proc|dev|sys|library|keychains|id_rsa|id_ed25519)(?:[.\\/]|$)/iu.test(
      path,
    )
  )
    throw Error('script_path_denied');
  const parent = dirname(path);
  if (parent === parse(path).root) throw Error('script_path_denied');
  const root = launchIdentity(parent);
  if (root.canonical !== parent || (output && lstatSync(path, { throwIfNoEntry: false })))
    throw Error('script_path_denied');
  return { root, leaf: basename(path) };
}
export async function withExternalFile<T>(
  binding: NonNullable<ReturnType<typeof externalBinding>>,
  op: (files: ReturnType<typeof createWorkspaceFiles>, leaf: string) => Promise<T>,
) {
  const { root, leaf } = binding;
  verifyLaunchIdentities([root]);
  const files = createWorkspaceFiles({
    root: root.canonical,
    expectedRootIdentity: { dev: root.device, ino: root.inode },
    strictReads: true,
    protectReads: true,
  });
  try {
    return await op(files, leaf);
  } finally {
    await files.close();
  }
}

// This is a single uncredentialed GET, never an HTTP tunnel. The exact URL is
// part of the job digest. Do not inherit proxy variables, cookies or redirects.
export function getTarget(command: string, access?: ShellAccess) {
  const match = /^kite get (https?:\/\/[a-zA-Z0-9.:-]+(?:\/[\w./-]*)?)$/u.exec(command);
  if (!match || match[0] !== command || command.length > 2048)
    throw Error('network_target_invalid');
  const url = new URL(match[1]!);
  const local = access?.network === 'localhost';
  if (local) {
    if (
      url.protocol !== 'http:' ||
      !/^http:\/\/(?:127\.0\.0\.1|localhost):[0-9]+(?:\/|$)/u.test(match[1]!) ||
      Number(url.port) < 1024
    )
      throw Error('network_target_invalid');
  } else if (
    access?.network !== 'public' ||
    url.protocol !== 'https:' ||
    url.port ||
    !url.hostname.includes('.')
  )
    throw Error('network_target_invalid');
  return { local, host: url.hostname, port: local ? Number(url.port) : 443, path: url.pathname };
}
// Cancelling a lookup cannot stop every OS resolver. Discard late answers
// before creating a socket and release the waiting Job immediately.
export function resolveForGet(host: string, signal: AbortSignal, lookup = resolveTunnel) {
  signal.throwIfAborted();
  return new Promise<Awaited<ReturnType<typeof resolveTunnel>>>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void lookup(host + ':443')
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
export async function managedGet(target: ReturnType<typeof getTarget>, signal: AbortSignal) {
  return (await managedResponse(target, signal)).text;
}
export async function managedResponse(target: ReturnType<typeof getTarget>, signal: AbortSignal) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  timeout.throwIfAborted();
  const dest = target.local
    ? { address: '127.0.0.1', family: 4 }
    : await resolveForGet(target.host, timeout);
  timeout.throwIfAborted();
  return new Promise<{ text: string; status: number; type: string }>((resolve, reject) => {
    const fail = () => reject(Error('network_request_failed'));
    const request = (target.local ? httpGet : httpsGet)(
      {
        hostname: dest.address,
        port: target.port,
        family: dest.family,
        path: target.path,
        agent: false,
        signal: timeout,
        ...(!target.local ? { servername: target.host, rejectUnauthorized: true } : {}),
        headers: {
          Host: target.host + (target.local ? ':' + target.port : ''),
          Connection: 'close',
          'Accept-Encoding': 'identity',
        },
      },
      (response) => {
        if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
          response.destroy();
          return fail();
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 524288) {
            response.destroy();
            fail();
            return;
          }
          chunks.push(chunk);
        });
        response.once('aborted', fail);
        response.once('error', fail);
        response.once('end', () => {
          try {
            const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
            if (!response.complete || text.includes('\0')) return fail();
            const type = response.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
            resolve({
              text,
              status: response.statusCode!,
              type:
                type &&
                [
                  'application/json',
                  'text/html',
                  'text/plain',
                  'text/csv',
                  'application/xml',
                ].includes(type)
                  ? type
                  : 'text/plain',
            });
          } catch {
            fail();
          }
        });
      },
    );
    request.once('error', fail);
  });
}

type Owner = { sessionId: string; rootWorkCommandId?: string; executionId: string };
export class ActiveEndpoints {
  private readonly active = new Map<
    number,
    { owner: Owner; prefix: string; signal: AbortSignal; revoke: AbortController }
  >();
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
  match(target: ReturnType<typeof getTarget> | null, request?: Owner) {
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
