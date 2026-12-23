import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { isAbsolute, join, relative, sep } from 'node:path';
import { type JobContext, type JobDefinition, type JobHandle, JobStartError } from '../extensions';
import { previewMime, previewPlan } from '../files-native-binding';
import { hostExecutionScope } from '../permissions/shell-dispatch-scope';
import { createWorkspaceFiles } from '../tools/files';
import { launchIdentity, verifyLaunchIdentities } from './launch-identity';

export function planPreview(cwd: string, command: string, protectedRoots: readonly string[]) {
  const plan = previewPlan(command);
  if (!plan) throw Error('preview_command_invalid');
  const path = join(cwd, plan.directory);
  const root = launchIdentity(path);
  if (root.canonical !== path) throw Error('preview_root_changed');
  const outside = (rel: string) => isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep);
  for (const deny of protectedRoots) {
    if (!outside(relative(path, deny)) || !outside(relative(deny, path)))
      throw Error('preview_root_protected');
  }
  return { root, port: plan.port ?? null };
}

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
export async function bindPreview(server: Server, port: number | null, signal: AbortSignal) {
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

export async function startPreview(
  job: JobDefinition,
  context: JobContext,
  plan: ReturnType<typeof planPreview>,
  owners: WeakMap<JobHandle, JobDefinition>,
) {
  if (hostExecutionScope(context).network !== 'internet')
    throw new JobStartError(undefined, 'preview_scope_denied');
  const { root } = plan;
  verifyLaunchIdentities([root]);
  const token = randomBytes(24).toString('hex');
  const prefix = '/' + token + '/';
  const abort = new AbortController();
  const files = createWorkspaceFiles({
    root: root.canonical,
    expectedRootIdentity: { dev: root.device, ino: root.inode },
    strictReads: true,
    protectReads: true,
  });
  let authority = '';
  let active = 0;
  const server = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('Connection', 'close');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; worker-src 'none'",
    );
    const reject = () => {
      res.statusCode = 404;
      res.end();
    };
    const path = req.url?.split('?')[0];
    if (
      !authority ||
      req.headers.host !== authority ||
      !path?.startsWith(prefix) ||
      !['GET', 'HEAD'].includes(req.method ?? '') ||
      abort.signal.aborted ||
      active >= 8
    )
      return reject();
    const name = path.slice(prefix.length) || 'index.html';
    const mime = previewMime(name);
    if (!mime) return reject();
    active++;
    try {
      verifyLaunchIdentities([root]);
      const { bytes } = await files.readBytes(name, {
        maxBytes: 8 * 1024 * 1024,
        signal: abort.signal,
      });
      res.setHeader('Content-Type', mime);
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch {
      reject();
    } finally {
      active--;
    }
  });
  server.maxConnections = 16;
  server.setTimeout(10000, (s) => s.destroy());
  let ended!: () => void;
  const done = new Promise<void>((r) => {
    ended = r;
  });
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      abort.abort();
      context.signal.removeEventListener('abort', onAbort);
      if (server.listening)
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      await files.close();
    })().finally(ended));
  const onAbort = () => {
    void close().catch(() => {});
  };
  let failed = false;
  try {
    await files.readBytes('index.html', { maxBytes: 8 * 1024 * 1024, signal: abort.signal });
    await bindPreview(server, plan.port, context.signal);
    server.on('error', () => {
      failed = true;
      onAbort();
    });
    const address = server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1') throw Error();
    authority = '127.0.0.1:' + address.port;
    context.signal.throwIfAborted();
    context.signal.addEventListener('abort', onAbort, { once: true });
    const handle: JobHandle = { reference: { executor: 'static_preview', port: address.port } };
    owners.set(handle, {
      ...job,
      async *observe() {
        if (!abort.signal.aborted)
          yield {
            type: 'output',
            stream: 'stdout',
            content: 'http://' + authority + prefix + '\n',
          };
        await done;
        await close();
        yield {
          type: 'terminal',
          supervision: 'ended',
          result: {
            outcome: failed ? 'failed' : 'cancelled',
            content: failed ? 'preview_failed' : 'preview_stopped',
            details: { cleanupConfirmed: true },
          },
        };
      },
      async cancel() {
        await close();
        return { status: 'stopped' };
      },
      async dispose() {
        await close();
      },
    });
    return handle;
  } catch (error) {
    await close();
    throw new JobStartError(
      undefined,
      context.signal.aborted
        ? 'cancelled'
        : (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
          ? 'preview_port_busy'
          : 'preview_unavailable',
    );
  }
}
