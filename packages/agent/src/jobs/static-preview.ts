import { randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  type JobContext,
  type JobDefinition,
  type JobEvent,
  type JobHandle,
  JobStartError,
} from '../extensions';
import { previewMime, previewPlan, processLoopback, sandboxRoute } from '../files-native-binding';
import { acceptedScopeLeaves, hostExecutionScope } from '../permissions/shell-dispatch-scope';
import { type ShellAccess, workingTextPath } from '../shell-access';
import {
  frameworkCommand,
  scopedNodeScript,
  scriptFetch,
  scriptGet,
  scriptOperands,
} from '../shell-input';
import { createWorkspaceFiles } from '../tools/files';
import { frameworkHandler, nextCompilerInputs } from './framework-service';
import { frameworkUpdates, sourceUpdate } from './framework-updates';
import { launchIdentity, verifyLaunchIdentities } from './launch-identity';
import {
  ActiveEndpoints,
  externalBinding,
  getTarget,
  managedGet,
  withExternalFile,
} from './managed-access';
import { nativeScriptEngine } from './native-script';
import { type NodeProject, projectInputs, scriptProject } from './node-project';
import { dependencyDemand } from './project-demand';
import { pythonScriptEngine } from './python-script';
import { shellCompletion } from './shell-completion';

export interface ScriptEngine {
  digest: string;
  native?: boolean;
  openService?(
    source: string,
    signal: AbortSignal,
    project?: NodeProject,
    nextDev?: boolean,
    pages?: { entry: string; authority: string },
  ): Promise<import('./native-script').NativeService>;
  evaluate(
    source: string,
    request: { method: string; path: string; query: string } | null,
    signal: AbortSignal,
    inputs?: Record<string, string>,
    project?: NodeProject,
    network?: import('./script-network').ScriptNetwork,
    selection?: { entry: string; authority: string },
  ): Promise<string>;
}
export function resolveFramework(cmd: string, files: NodeProject) {
  if (cmd === 'next dev' || cmd === 'vite') return cmd;
  if (frameworkCommand(cmd)?.entry !== cmd) throw Error('project_dev_unsupported');
  const bytes = files.get('package.json');
  if (!bytes || bytes.length > 262144) throw Error('project_manifest_invalid');
  const scripts = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes))?.scripts;
  if (
    !scripts ||
    Object.hasOwn(scripts, 'predev') ||
    Object.hasOwn(scripts, 'postdev') ||
    !['vite', 'next dev'].includes(scripts.dev) ||
    sandboxRoute(scripts.dev, 'preview', [], []) !== 'preview'
  )
    throw Error('project_dev_unsupported');
  return scripts.dev as string;
}
export function previewPlanner(
  cwd: string,
  supervisor: { path: string; digest: string },
  protectedRoots: readonly string[],
  fallback?: ScriptEngine,
) {
  const endpoints = new ActiveEndpoints();
  const previewFor = (
    command: string,
    access?: ShellAccess,
    owner?: Pick<JobContext, 'sessionId' | 'rootWorkCommandId' | 'executionId'>,
  ) => resolvePreview(cwd, command, protectedRoots, fallback, access, owner, endpoints, supervisor);
  return { previewFor, endpoints };
}

export function planPreview(...args: Parameters<typeof resolvePreview>) {
  return resolvePreview(...args).preview;
}

function resolvePreview(
  cwd: string,
  command: string,
  protectedRoots: readonly string[],
  engine?: ScriptEngine,
  access?: ShellAccess,
  owner?: Pick<JobContext, 'sessionId' | 'rootWorkCommandId' | 'executionId'>,
  endpoints?: ActiveEndpoints,
  supervisor?: { path: string; digest: string },
) {
  const framework = frameworkCommand(command);
  const proxy = scriptFetch(command, access);
  const network = proxy
    ? {
        entry: proxy.file,
        urls: proxy.urls,
        targets: proxy.urls.map((url) => getTarget('kite get ' + url, access)),
      }
    : null;
  if (network && new Set(network.urls.map((url) => new URL(url).href)).size !== network.urls.length)
    throw Error('network_target_invalid');
  const project =
    (proxy?.file.endsWith('.py') ? undefined : proxy?.file) ??
    /^kite run ([A-Za-z0-9_][\w-]*\.[cm]?js) --project$/u.exec(command)?.[1];
  const operands = scriptOperands(command);
  const get = scriptGet(command);
  const download = get ? getTarget('kite get ' + get[2], access) : null;
  const script =
    proxy?.file ??
    operands?.file ??
    get?.[1] ??
    project ??
    (scopedNodeScript(command, access)
      ? command.slice(5)
      : /^kite run ([A-Za-z0-9_][\w-]*\.(?:c?js|py))$/u.exec(command)?.[1]);
  const inputs = access?.read_paths ?? [],
    outputs = access?.write_paths ?? [];
  const target = command.startsWith('kite get ') ? getTarget(command, access) : null;
  const route = sandboxRoute(
    operands ? 'kite run ' + operands.file : command,
    access?.service ? 'preview' : (access?.network ?? (script ? 'none' : 'preview')),
    inputs,
    outputs,
  );
  if (route !== (target ? 'get' : script ? 'script' : 'preview'))
    throw Error('managed_scope_denied');
  const direct = script
    ? null
    : /^node ([A-Za-z0-9_][\w-]*\.c?js)( --port [0-9]{4,5})?$/u.exec(command);
  const dynamic = !!framework || !!direct || command.startsWith('kite dev ');
  const native =
    !!project ||
    !!framework ||
    command.startsWith('node ') ||
    !!script?.endsWith('.cjs') ||
    !!script?.endsWith('.py') ||
    command.includes(' --node');
  if (native && supervisor)
    engine = script?.endsWith('.py')
      ? pythonScriptEngine(supervisor)
      : nativeScriptEngine(supervisor);
  if (native && !engine?.native) throw Error('script_engine_unavailable');
  if ((dynamic || script) && !engine) throw Error('script_engine_unavailable');
  const plan = framework
    ? { directory: '', port: framework.port }
    : direct
      ? { directory: '', port: direct[2] ? Number(direct[2].slice(8)) : null }
      : script || target
        ? { directory: '', port: null }
        : previewPlan(command.replace(/^kite dev /u, 'kite preview ').replace(' --node', ''));
  if (!plan) throw Error('preview_command_invalid');
  const directory = join(cwd, plan.directory);
  const root = launchIdentity(directory);
  if (root.canonical !== directory) throw Error('preview_root_changed');
  const path = direct ? join(directory, direct[1]!) : script ? join(directory, script) : directory;
  // Both supported platforms may resolve case and normalization aliases.
  const normalized = (path: string) => path.normalize('NFC').toLowerCase();
  const outside = (rel: string) => isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep);
  for (const candidate of target
    ? []
    : [path, ...[...inputs, ...outputs].map((name) => resolve(directory, name))])
    for (const deny of protectedRoots) {
      if (
        !outside(relative(normalized(candidate), normalized(deny))) ||
        !outside(relative(normalized(deny), normalized(candidate)))
      )
        throw Error('preview_root_protected');
    }
  const sources = script
    ? [script, ...inputs].map((name) => {
        const info = lstatSync(resolve(directory, name), { bigint: true });
        if (!info.isFile() || info.nlink !== 1n || info.size > 262144n)
          throw Error('script_unavailable');
        return {
          name,
          external: externalBinding(name, false),
          id: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':'),
        };
      })
    : [];
  const active = endpoints?.match(target ?? download ?? network?.targets[0] ?? null, owner);
  const preview = {
    ...(active ? { serviceExecution: active.executionId } : {}),
    root,
    sources,
    target,
    download,
    ...(network ? { network } : {}),
    entry: framework?.entry ?? direct?.[1] ?? null,
    framework: framework?.entry ?? null,
    project: !!project,
    protectedRoots: project || framework ? [...protectedRoots] : [],
    externalOutput: outputs[0] ? externalBinding(outputs[0], true) : null,
    output: outputs[0] ?? null,
    port: plan.port ?? null,
    dynamic,
    native,
    script: script ?? null,
    engineDigest: dynamic || script ? engine!.digest : null,
  };
  return { preview, engine };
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

export type WorkingInputResolver = (
  context: JobContext,
  name: string,
) => Promise<Pick<
  import('../input-working-files').WorkingInputRecord,
  'rootIdentity' | 'fileIdentity'
> | null>;
export async function startPreview(
  job: JobDefinition,
  context: JobContext,
  plan: ReturnType<typeof planPreview>,
  owners: WeakMap<JobHandle, JobDefinition>,
  engine?: ScriptEngine,
  {
    endpoints,
    resolveInput,
  }: { endpoints?: ActiveEndpoints; resolveInput?: WorkingInputResolver } = {},
) {
  const scope = hostExecutionScope(context);
  const dependencyAuthority = JSON.stringify([
    context.sessionId,
    acceptedScopeLeaves(context, 'shell.command'),
    context.dispatchAuthorization?.acceptedGrant,
    scope,
    engine?.digest,
  ]);
  if (plan.engineDigest && plan.engineDigest !== engine?.digest)
    throw new JobStartError(undefined, 'script_engine_changed');
  if ((!plan.script || plan.download || plan.network) && scope.network !== 'internet')
    throw new JobStartError(undefined, 'preview_scope_denied');
  if (plan.externalOutput && scope.filesystem !== 'full_access')
    throw new JobStartError(undefined, 'script_path_denied');
  const { root } = plan;
  const activeEndpoint = endpoints?.match(
    plan.target ?? plan.download ?? plan.network?.targets[0] ?? null,
    context,
  );
  if (plan.serviceExecution && activeEndpoint?.executionId !== plan.serviceExecution)
    throw new JobStartError(undefined, 'preview_owner_changed');
  const networkSignal = activeEndpoint
    ? AbortSignal.any([context.signal, activeEndpoint.signal])
    : context.signal;
  if (plan.target) {
    verifyLaunchIdentities([root]);
    const handle: JobHandle = { reference: { executor: 'managed_get' } };
    const abort = new AbortController();
    const signal = AbortSignal.any([networkSignal, abort.signal]);
    const done = managedGet(plan.target, signal).then<JobEvent[], JobEvent[]>(
      (text) => [
        { type: 'output', stream: 'stdout', content: text },
        {
          type: 'terminal',
          supervision: 'ended',
          result: {
            outcome: 'succeeded',
            content: '',
            details: { exitCode: 0, cleanupConfirmed: true },
          },
        },
      ],
      () => [
        {
          type: 'terminal',
          supervision: 'ended',
          result: {
            outcome: signal.aborted ? 'cancelled' : 'failed',
            content: 'network_request_failed',
            details: { exitCode: 1, cleanupConfirmed: true },
          },
        },
      ],
    );
    return shellCompletion(job, owners, handle, done, abort);
  }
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
  const readSource = async (name: string, signal: AbortSignal) => {
    const bound = plan.sources.find((s) => s.name === name);
    const check = () => {
      if (!bound) return;
      const info = lstatSync(resolve(root.canonical, name), { bigint: true });
      if (bound.id !== [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':'))
        throw Error('script_changed');
    };
    check();
    const working = workingTextPath(name);
    const proof = working ? await resolveInput?.(context, name) : undefined;
    if (working) {
      const held = await files.inspectRootIdentity!();
      if (
        !proof ||
        proof.rootIdentity.device !== held.device ||
        proof.rootIdentity.inode !== held.inode
      )
        throw Error('script_input_unavailable');
    }
    const { bytes, baseline } = bound?.external
      ? await withExternalFile(bound.external, (owner, leaf) =>
          owner.readBytes(leaf, { maxBytes: 262144, signal }),
        )
      : await files.readBytes(name, { maxBytes: 262144, signal });
    if (
      proof &&
      (proof.fileIdentity.device !== baseline.device || proof.fileIdentity.inode !== baseline.inode)
    )
      throw Error('script_input_changed');
    check();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  };
  if (plan.script) {
    const handle: JobHandle = {
      reference: {
        executor: plan.script.endsWith('.py')
          ? 'isolated_python'
          : plan.native
            ? 'isolated_node'
            : 'isolated_javascript',
      },
    };
    let output = '',
      error = '',
      writing = false;
    try {
      const source = await readSource(plan.script, context.signal);
      const inputs: Record<string, string> = {};
      for (const { name } of plan.sources.slice(1))
        inputs[name] = await readSource(name, context.signal);
      if (plan.download) {
        inputs.response = await managedGet(plan.download, networkSignal);
        networkSignal.throwIfAborted();
      }
      if (plan.project) {
        const snapshot = await projectInputs(
          root,
          plan.protectedRoots,
          context.signal,
          true,
          false,
          plan.script,
          dependencyAuthority,
        );
        if (new TextDecoder().decode(snapshot.files.get(plan.script)) !== source)
          throw Error('script_changed');
        output = await engine!.evaluate(
          'import(' +
            JSON.stringify('./' + plan.script) +
            ').catch(e=>{console.error(e);process.exitCode=1})',
          null,
          networkSignal,
          inputs,
          plan.network
            ? snapshot.files
            : scriptProject(snapshot.files, plan.script, context.signal),
          plan.network,
          {
            entry: plan.script,
            authority: JSON.stringify([root, plan.protectedRoots, dependencyAuthority]),
          },
        );
      } else
        output = await engine!.evaluate(
          source,
          null,
          networkSignal,
          inputs,
          undefined,
          plan.network,
        );
      context.signal.throwIfAborted();
      if (plan.output) {
        writing = true;
        if (plan.externalOutput)
          await withExternalFile(plan.externalOutput, (owner, leaf) =>
            owner.write({ path: leaf, content: output, base: null }),
          );
        else await files.write({ path: plan.output, content: output, base: null });
      }
    } catch (reason) {
      output = '';
      error = writing
        ? reason instanceof Error && reason.message === 'file_baseline_conflict'
          ? 'file_baseline_conflict'
          : 'script_creation_unconfirmed'
        : reason instanceof Error && /^(?:script|project|file)_[a-z_]+$/u.test(reason.message)
          ? reason.message
          : 'script_failed';
    } finally {
      await files.close();
    }
    const uncertain = error === 'script_creation_unconfirmed' || error === 'script_cleanup_unknown';
    const cancelled = !writing && context.signal.aborted;
    const events: JobEvent[] = [];
    if (output) events.push({ type: 'output', stream: 'stdout', content: output });
    events.push({
      type: 'terminal',
      supervision: uncertain ? 'unknown' : 'ended',
      result: {
        outcome: cancelled ? 'cancelled' : error ? 'failed' : 'succeeded',
        content: error,
        details: uncertain
          ? { exitCode: null, cleanupConfirmed: false }
          : { exitCode: error ? 1 : 0, cleanupConfirmed: true },
      },
    });
    return shellCompletion(job, owners, handle, events);
  }
  let authority = '';
  let active = 0;
  const handler = plan.entry ?? (plan.native ? 'server.cjs' : 'server.js');
  let service: import('./native-script').NativeService | undefined;
  let loaded: string | undefined;
  let failedSource: string | undefined;
  let previous: NodeProject | undefined;
  let framework: string | undefined;
  let imports: Set<string> | undefined;
  let publish: ((updates: unknown) => void) | undefined;
  async function instance() {
    abort.signal.throwIfAborted();
    const snapshot = plan.framework
      ? await projectInputs(root, plan.protectedRoots, abort.signal, false)
      : undefined;
    const source = snapshot?.digest ?? (await readSource(handler, abort.signal));
    if (!engine?.openService) throw Error('script_engine_unavailable');
    if (source === failedSource) throw Error('project_update_failed');
    if (service && source === loaded) return service;
    // Polls must not re-run a failed initialization against unchanged input.
    failedSource = source;
    if (previous && snapshot && service?.update) {
      const patch = sourceUpdate(previous, snapshot.files, framework);
      // A newly imported package may not exist in this guest. Rebuild the
      // selected projection before any code can observe a partial update.
      const needed =
        patch && imports
          ? dependencyDemand(snapshot.files, framework === 'vite' ? 'vite' : 'next dev')
          : undefined;
      if (patch && (!imports || (needed && [...needed].every((name) => imports!.has(name))))) {
        if (framework === 'next-app') publish?.([{ action: 'building' }]);
        const events = await service.update(patch).catch(async (error) => {
          await service!.close();
          service = undefined;
          throw error;
        });
        failedSource = undefined;
        previous = snapshot.files;
        loaded = source;
        publish?.(events);
        return service;
      }
    }
    await service?.close();
    service = undefined;
    if (plan.framework && snapshot) {
      const kind = resolveFramework(plan.framework, snapshot.files);
      imports = dependencyDemand(snapshot.files, kind);
      const appRouter =
        kind === 'next dev' &&
        [...snapshot.files.keys()].some((name) =>
          /^(?:src\/)?app\/(?:.*\/)?(?:page|layout)\.[jt]sx?$/u.test(name),
        );
      const pages =
        kind === 'next dev' &&
        [...snapshot.files.keys()].some((name) => /^(?:src\/)?pages\/.*[.][jt]sx?$/u.test(name));
      const project = await projectInputs(
        root,
        plan.protectedRoots,
        abort.signal,
        true,
        appRouter ? true : pages ? 'available' : false,
        kind,
        dependencyAuthority,
      );
      const needsTypes = [...snapshot.files.keys()].some(
        (name) => /[.]tsx?$/u.test(name) || name === 'tsconfig.json',
      );
      const typesReady = [
        'typescript/lib/typescript.js',
        '@types/node/index.d.ts',
        '@types/react/index.d.ts',
      ].every((file) => project.files.has('node_modules/' + file));
      const nextDev = project.compiler && (appRouter || !needsTypes || typesReady);
      if (project.compiler && !nextDev) {
        for (const path of project.files.keys())
          if (path.includes('/@next/swc-') && path.endsWith('.node')) project.files.delete(path);
      }
      if (project.digest !== source) throw Error('project_changed');
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('project_port_missing');
      framework = nextDev ? 'next-app' : kind;
      if (nextDev) nextCompilerInputs(project.files, prefix);
      service = await engine.openService(
        frameworkHandler(framework, prefix, address.port),
        abort.signal,
        project.files,
        nextDev,
        framework === 'next dev' && pages
          ? {
              entry: [...snapshot.files.keys()].find((p) => /^(?:src\/)?pages\//u.test(p))!,
              authority: JSON.stringify([root, plan.protectedRoots, dependencyAuthority, 'pages']),
            }
          : undefined,
      );
    } else service = await engine.openService(source, abort.signal);
    if (loaded !== undefined) publish?.(null);
    failedSource = undefined;
    previous = snapshot?.files;
    loaded = source;
    return service;
  }
  let pending = Promise.resolve();
  function dispatch(
    request: { method: string; path: string; query: string; direct?: boolean },
    response: import('node:http').ServerResponse,
  ) {
    const result = pending.then(async () => {
      abort.signal.throwIfAborted();
      if (response.destroyed) throw Error('client_closed');
      return (await instance()).request(request);
    });
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  let drain: (() => void) | undefined;
  const server = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('Connection', 'close');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      framework === 'next-app'
        ? "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; worker-src 'none'"
        : "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; worker-src 'none'",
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
    const route = !!plan.entry || (plan.dynamic && (name === 'api' || name.startsWith('api/')));
    if (plan.dynamic && ['server.js', 'server.cjs'].includes(name.toLowerCase())) return reject();
    const mime = route ? 'application/json; charset=utf-8' : previewMime(name);
    if (!mime) return reject();
    active++;
    try {
      verifyLaunchIdentities([root]);
      if (route) {
        const request = {
          method: req.method!,
          ...(plan.entry ? { direct: true } : {}),
          path: '/' + (plan.entry ? path.slice(prefix.length) : name),
          query: req.url!.slice(path.length),
        };
        const body = plan.native
          ? await dispatch(request, res)
          : await engine!.evaluate(await readSource(handler, abort.signal), request, abort.signal);

        if (plan.entry) {
          const reply = JSON.parse(body);
          if (
            !Number.isInteger(reply.status) ||
            reply.status < 200 ||
            reply.status > 599 ||
            typeof reply.text !== 'string' ||
            typeof reply.type !== 'string'
          )
            throw Error();
          res.statusCode = reply.status;
          const type = reply.type.split(';')[0].trim().toLowerCase();
          res.setHeader(
            'Content-Type',
            ([
              'text/html',
              'text/plain',
              'text/css',
              'application/json',
              'text/javascript',
              'text/x-component',
              'application/javascript',
            ].includes(type)
              ? type
              : 'text/plain') + '; charset=utf-8',
          );
          res.end(req.method === 'HEAD' ? undefined : reply.text);
          return;
        }
        res.setHeader('Content-Type', mime);
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      const { bytes } = await files.readBytes(name, {
        maxBytes: 8 * 1024 * 1024,
        signal: abort.signal,
      });
      res.setHeader('Content-Type', mime);
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch {
      if (route) {
        res.statusCode = 500;
        res.end('handler_failed');
        return;
      }
      reject();
    } finally {
      active--;
      if (!active) drain?.();
    }
  });
  if (plan.framework)
    publish = frameworkUpdates(
      server,
      prefix,
      () => authority,
      () => service?.token,
      () =>
        framework === 'vite' ? 'vite-hmr' : framework === 'next-app' ? 'next-app' : 'kite-pages',
      () => {
        const refresh = pending.then(async () => {
          await instance();
        });
        pending = refresh.catch(() => {});
        return refresh;
      },
      abort.signal,
    );
  server.maxConnections = 16;
  server.setTimeout(plan.framework ? 210000 : plan.native ? 16000 : 10000, (s) => s.destroy());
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
      if (active)
        await new Promise<void>((resolve) => {
          drain = resolve;
        });
      try {
        await pending;
        await service?.close();
      } finally {
        await files.close();
      }
    })().finally(ended));
  const onAbort = () => {
    void close().catch(() => {});
  };
  let failed = false;
  try {
    if (!plan.entry)
      await files.readBytes('index.html', { maxBytes: 8 * 1024 * 1024, signal: abort.signal });
    if (plan.dynamic && !plan.native) await readSource(handler, context.signal);
    await bindPreview(server, plan.port, context.signal);
    context.signal.throwIfAborted();
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    const port = processLoopback(address);
    if (plan.native) {
      context.signal.addEventListener('abort', onAbort, { once: true });
      await instance();
    }
    server.on('error', () => {
      failed = true;
      onAbort();
    });
    authority = '127.0.0.1:' + port;
    context.signal.throwIfAborted();
    context.signal.addEventListener('abort', onAbort, { once: true });
    endpoints?.add(context, port, prefix, abort.signal);
    const handle: JobHandle = {
      reference: {
        executor: plan.dynamic ? 'dynamic_preview' : 'static_preview',
        port: address.port,
      },
    };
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
          : error instanceof Error && /^(?:script|project|file)_[a-z_]+$/u.test(error.message)
            ? error.message
            : 'preview_unavailable',
    );
  }
}
