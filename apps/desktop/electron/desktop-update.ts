import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { UpdateState } from '../src/desktop-update-bridge';

const repository = 'ferqx/kite-code';
const latest = `https://api.github.com/repos/${repository}/releases/latest`;
const stable = /^v?(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/u;
export function installerName(platform: string, arch: string) {
  if (platform === 'win32' && arch === 'x64') return 'KiteDesktopSetup.exe';
  if (platform === 'darwin' && arch === 'arm64') return 'KiteDesktop-arm64.zip';
  return undefined;
}

type Asset = { version: string; url: string; size: number; hash: string };
export function selectUpdate(current: string, name: string, data: unknown): Asset | undefined {
  if (!data || typeof data !== 'object') return;
  const release = data as Record<string, unknown>;
  const tag = release.tag_name;
  if (release.draft !== false || release.prerelease !== false || typeof tag !== 'string') return;
  const local = stable.exec(current)?.slice(1).map(Number);
  const remote = stable.exec(tag)?.slice(1).map(Number);
  if (!local || !remote || remote.some((n) => n > 65535)) return;
  const first = remote.findIndex((n, i) => n !== local[i]);
  if (first < 0 || remote[first]! < local[first]! || !Array.isArray(release.assets)) return;
  const asset = release.assets.find((item) => item?.name === name);
  const url = `https://github.com/${repository}/releases/download/${tag}/${name}`;
  if (
    asset?.state !== 'uploaded' ||
    asset.browser_download_url !== url ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > 2 ** 31 ||
    typeof asset.digest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/u.test(asset.digest)
  )
    return;
  return { version: remote.join('.'), url, size: asset.size, hash: asset.digest.slice(7) };
}

async function verified(path: string, asset: Asset, progress?: (bytes: number) => void) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size !== asset.size) return false;
  const hash = createHash('sha256');
  let count = 0;
  for await (const bytes of createReadStream(path)) {
    hash.update(bytes);
    count += bytes.byteLength;
    progress?.(count);
  }
  return hash.digest('hex') === asset.hash;
}

export type PreparedUpdate = { cancel(): void; install(): Promise<void> };
export function desktopUpdate(options: {
  prepare?: (path: string, version: string, hash: string) => Promise<PreparedUpdate>;
  current: string;
  name: string;
  directory: string;
  request: (url: string, init: RequestInit) => Promise<Response>;
  changed: (state: UpdateState) => void;
  confirm: (version: string) => Promise<boolean>;
  quit: () => void;
}) {
  let state: UpdateState = { phase: 'idle' };
  let available: Asset | undefined;
  let checking = false;
  let busy = false;
  let pending = false;
  let prepared: PreparedUpdate | undefined;
  function discard() {
    prepared?.cancel();
    prepared = undefined;
  }
  const path = join(options.directory, options.name);
  function publish(next: UpdateState) {
    state = next;
    options.changed(next);
  }
  function report(asset: Asset, phase: 'downloading' | 'verifying' | 'opening') {
    let next = 0;
    return (bytes: number) => {
      const now = performance.now();
      if (bytes !== asset.size && now < next) return;
      next = now + 150;
      publish({ phase, version: asset.version, bytes, total: asset.size });
    };
  }
  async function download(asset: Asset) {
    await mkdir(options.directory, { recursive: true, mode: 0o700 });

    const progress = report(asset, 'downloading');
    progress(0);
    const temp = join(options.directory, randomUUID() + '.part');
    try {
      const response = await options.request(asset.url, {
        signal: AbortSignal.timeout(30 * 60_000),
      });
      if (response.status !== 200 || !response.body) throw Error('update_download_failed');
      let size = 0;
      await pipeline(
        response.body,
        async function* (source) {
          for await (const chunk of source) {
            size += chunk.byteLength;
            if (size > asset.size) throw Error('update_size_mismatch');
            progress(size);
            yield chunk;
          }
        },
        createWriteStream(temp, { flags: 'wx', mode: 0o600 }),
      );
      const verify = report(asset, 'verifying');
      verify(0);
      if (!(await verified(temp, asset, verify))) throw Error('update_invalid');
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
  }
  async function check() {
    if (checking || busy || pending) return;
    checking = true;
    const previous = state;
    try {
      const response = await options.request(latest, {
        signal: AbortSignal.timeout(20_000),
        redirect: 'error',
        cache: 'no-store',
      });
      if (!response.ok) return;
      const asset = selectUpdate(options.current, options.name, await response.json());
      // An in-flight check cannot replace the package the user is confirming.
      if (busy || pending || previous !== state) return;
      if (asset?.hash === available?.hash && asset?.version === available?.version) return;
      available = asset;
      publish(asset ? { phase: 'available', version: asset.version } : { phase: 'idle' });
    } catch {
      // Offline checks leave the last known release and any retry action intact.
    } finally {
      checking = false;
    }
  }
  function cancel() {
    if (!pending || !available) return;
    pending = false;
    discard();
    publish({ phase: 'ready', version: available.version });
  }
  return {
    check,
    cancel,
    state: () => state,
    async activate() {
      if (busy || pending || !available) return;
      const asset = available;
      const { version } = asset;
      const cached = state.phase === 'ready';
      busy = true;
      try {
        if (!(await options.confirm(version))) return;
        if (cached) {
          const prepare = report(asset, 'opening');
          prepare(0);
          if (!(await verified(path, asset, prepare))) throw Error('update_invalid');
        } else if (!(await verified(path, asset).catch(() => false))) {
          await download(asset);
        }
        if (options.prepare) {
          publish({ phase: 'preparing', version });
          prepared = await options.prepare(path, version, asset.hash);
        }
        publish({ phase: 'quitting', version });
        pending = true;
        options.quit();
      } catch {
        pending = false;
        discard();
        publish({ phase: 'failed', version });
      } finally {
        busy = false;
      }
    },
    async launch(install: (path: string, version: string, hash: string) => Promise<void>) {
      if (!pending || !available) return;
      pending = false;
      const staged = prepared;
      prepared = undefined;
      try {
        if (!(await verified(path, available))) throw Error('update_invalid');
        if (staged) await staged.install();
        else await install(path, available.version, available.hash);
      } catch (error) {
        staged?.cancel();
        throw error;
      }
    },
  };
}
