import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';

type Dependencies = {
  executable: string;
  agent: string;
  loader?: string;
  // Only local development may reuse previously verified functional probes.
  dev?: {
    cache: string;
    keys: { files: string; shell: string; workers: string };
    service: string;
    browser: boolean;
  };
};

export async function verifyRuntimeDependencies({ executable, agent, loader, dev }: Dependencies) {
  const script = join(import.meta.dir, 'runtime-probe.mjs');
  const probe = join(realpathSync.native(tmpdir()), 'kite-runtime-' + randomUUID());
  const cache = dev && join(dev.cache, 'checks');
  if (cache) privateDirectory(cache);
  const receipts = new Map<string, string>();
  const smoke: string[] = [];
  if (dev && cache) {
    const runtime = createHash('sha256')
      .update(readFileSync(script))
      .update(readFileSync(executable))
      .update(readFileSync(join(agent, 'storage/node-engine/engine-selection.json')))
      .digest('hex');
    for (const [group, key] of Object.entries(dev.keys)) {
      // Native files and SQLite always perform real I/O. Only expensive tool runs have receipts.
      if (group === 'files') continue;
      const path = join(
        cache,
        createHash('sha256')
          .update(runtime + group + key)
          .digest('hex'),
      );
      receipts.set(group, path);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (
        !stat?.isFile() ||
        stat.nlink !== 1 ||
        stat.size !== 64 ||
        readFileSync(path, 'utf8') !== key
      )
        smoke.push(group);
    }
  } else smoke.push('files', 'shell', 'workers');
  privateDirectory(probe);
  let closed = false;
  try {
    const child = Bun.spawn(
      [
        executable,
        ...(loader ? ['--import', pathToFileURL(loader).href] : []),
        script,
        JSON.stringify({
          agent,
          probe,
          loader,
          smoke,
          service: dev?.service,
          browserInService: dev?.browser,
        }),
      ],
      {
        cwd: probe,
        env: {
          PATH: process.env.PATH ?? '',
          LANG: 'en_US.UTF-8',
          HOME: probe,
          TMPDIR: probe,
          TEMP: probe,
          TMP: probe,
          ...(process.platform === 'win32'
            ? {
                USERPROFILE: probe,
                APPDATA: probe,
                LOCALAPPDATA: probe,
                SystemRoot: process.env.SystemRoot,
              }
            : {}),
          ELECTRON_RUN_AS_NODE: '1',
          OFFICECLI_SKIP_UPDATE: '1',
          OFFICECLI_NO_AUTO_RESIDENT: '1',
        },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    let timeout = false;
    const timer = setTimeout(
      () => {
        timeout = true;
        child.kill('SIGKILL');
      },
      smoke.length ? 90000 : 15000,
    );
    try {
      const [exit, out, err] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]).catch((cause) => {
        throw new AggregateError([cause], 'terminal_build_close_unconfirmed');
      });
      closed = !timeout && !err.includes('runtime_probe_cleanup_unknown');
      if (!closed || exit !== 0 || !out.trimEnd().endsWith('kite_runtime_verified')) {
        const message = timeout
          ? 'runtime_probe_timeout'
          : err.slice(-3000).trim() || 'runtime_probe_failed';
        if (!closed) throw new AggregateError([Error(message)], 'terminal_build_close_unconfirmed');
        const stage = /^kite_probe_stage=(storage|workers|shell)$/m.exec(err)?.[1];
        throw Object.assign(Error(message), {
          code: dev ? 'development_service_load_failed' : `runtime_${stage ?? 'dependency'}_failed`,
        });
      }
      if (dev)
        for (const group of smoke) {
          const file = receipts.get(group)!,
            tmp = file + '.' + randomUUID();
          writeFileSync(tmp, dev.keys[group as keyof typeof dev.keys], { flag: 'wx', mode: 0o600 });
          try {
            renameSync(tmp, file);
          } finally {
            rmSync(tmp, { force: true });
          }
        }
    } finally {
      clearTimeout(timer);
    }
  } finally {
    if (closed) rmSync(probe, { recursive: true, force: true, maxRetries: 3 });
  }
}
