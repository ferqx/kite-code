import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import * as nodeModule from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath, type URL as NodeURL, pathToFileURL } from 'node:url';
import { hostResourceBudget } from '../../execution/resources';
import { matchesImageType } from '../../input-images';
import { desktopAsset } from '../../platform/desktop-assets';
import {
  startWindowsOwnedChild,
  WindowsOwnedChildStartError,
} from '../../platform/process/windows-owned-child';
import { developmentWorkspaceLoader, runtimeEnvironment } from '../../platform/runtime';
import { AgentError, type Json } from '../../storage/types';
import {
  imageInputBytes,
  imageInputDimension,
  imageInputPixels,
  imageOutputBytes,
  imageOutputDimension,
  imageTimeoutMs,
  isLocalImageMediaType,
  type LocalImageMediaType,
} from './format';

export interface ImageAssets {
  child: string;
  checksum: string;
  dependencies: string[];
}

function imagePackageManifest(name: string, parent: string | NodeURL): string {
  const find = nodeModule.findPackageJSON;
  if (!find) return nodeModule.createRequire(parent).resolve(`${name}/package.json`);
  try {
    const manifest = find(name, parent);
    if (manifest) return manifest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') throw error;
    // Node's manifest lookup bypasses the workspace hooks used by a development generation.
    const entry = nodeModule.createRequire(parent).resolve(name);
    const manifest = find(pathToFileURL(entry));
    if (manifest && JSON.parse(readFileSync(manifest, 'utf8')).name === name) return manifest;
  }
  throw new AgentError('image_assets_invalid');
}

export function imageAssets(): ImageAssets {
  const child = fileURLToPath(
    new URL(
      import.meta.url.endsWith('.js')
        ? './tools/images/image-child.js'
        : '../../../dist/tools/images/image-child.js',
      import.meta.url,
    ),
  );
  const checksum = child.replace(/\.js$/, '.sha256');
  const desktop = desktopAsset('assets/sharp');
  if (desktop) return { child, checksum, dependencies: [desktop, desktopAsset('code/vendor')!] };
  const dependencies = new Set<string>();
  const visit = (located: string) => {
    // findPackageJSON can retain a workspace symlink. Resolve transitive
    // dependencies beside the actual package, just as the Node loader does.
    const manifest = realpathSync.native(located);
    const root = dirname(manifest);
    if (dependencies.has(root)) return;
    dependencies.add(root);
    const parent = pathToFileURL(manifest).href;
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    for (const name of Object.keys(pkg.dependencies ?? {}))
      visit(imagePackageManifest(name, parent));
    for (const name of Object.keys(pkg.optionalDependencies ?? {})) {
      try {
        visit(imagePackageManifest(name, parent));
      } catch {
        /* Uninstalled platform companions. */
      }
    }
  };
  visit(imagePackageManifest('sharp', import.meta.url));
  if (developmentWorkspaceLoader) dependencies.add(fileURLToPath(developmentWorkspaceLoader));
  return { child, checksum, dependencies: [...dependencies] };
}

export class ImageProcessCleanupError extends AgentError {
  constructor(cause: unknown) {
    super('image_process_exit_unconfirmed');
    this.cause = cause;
  }
}
const retained = new Set<object>();
const imageSlots = hostResourceBudget().process;
let active = 0,
  exclusive = false;
const waiters = new Set<{
  view: boolean;
  admit: () => void;
  reject: (error: unknown) => void;
}>();
function drainWaiters() {
  for (const waiter of waiters) {
    if (retained.size >= imageSlots || (!waiter.view && !canValidateGeneratedImage())) {
      waiter.reject(new ImageProcessCleanupError(undefined));
      continue;
    }
    // An exclusive request at the head stops new views until the pool drains.
    if (active > 0 && (!waiter.view || exclusive || active + retained.size >= imageSlots)) break;
    active++;
    exclusive = !waiter.view;
    waiter.admit();
  }
}
export function canValidateGeneratedImage() {
  return retained.size === 0;
}
function release() {
  // An unconfirmed owner remains charged separately in retained.
  if (--active === 0) exclusive = false;
  drainWaiters();
}
async function acquire(signal: AbortSignal, view: boolean) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const remove = () => {
      waiters.delete(waiter);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      waiter.reject(signal.reason);
      drainWaiters();
    };
    const waiter = {
      view,
      admit: () => {
        remove();
        resolve();
      },
      reject: (error: unknown) => {
        remove();
        reject(error);
      },
    };
    waiters.add(waiter);
    signal.addEventListener('abort', abort, { once: true });
    drainWaiters();
  });
}
async function collect(
  stream: AsyncIterable<Uint8Array>,
  maximum: number,
  stop: () => Promise<void>,
) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maximum) {
      // Let iterator cleanup close an overflowing pipe before waiting for child close.
      void stop().catch(() => {});
      throw new AgentError('image_process_output_invalid');
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size);
}

/** Fixed child/stdio supervision; options are trusted construction, never Tool/config/IPC input. */
type ProcessorOptions = { assets?: () => ImageAssets; timeoutMs?: number };

async function verifiedAssets(asset: ImageAssets) {
  const expected = (await readFile(asset.checksum, 'utf8')).trim();
  if (
    !/^[a-f0-9]{64}$/.test(expected) ||
    createHash('sha256')
      .update(await readFile(asset.child))
      .digest('hex') !== expected
  )
    throw new AgentError('image_assets_invalid');
  return asset;
}

/** Wait for prior child cleanup and verify local readiness before a billable
 * request. Do not hold the decoder pool during a potentially long provider call. */
export async function prepareImageGeneration(signal: AbortSignal) {
  await acquire(signal, false);
  try {
    signal.throwIfAborted();
    await verifiedAssets(imageAssets());
    signal.throwIfAborted();
  } finally {
    release();
  }
}

function makeImageProcessor(keepFormat: boolean, options: ProcessorOptions = {}) {
  return async <T extends { bytes: Uint8Array }>(
    read: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ) => {
    await acquire(signal, keepFormat);

    try {
      signal.throwIfAborted();
      const timeout = options.timeoutMs ?? imageTimeoutMs;
      if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > imageTimeoutMs)
        throw new AgentError('image_timeout_invalid');
      const asset = await verifiedAssets((options.assets ?? imageAssets)());
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new AgentError('image_processing_timeout')),
        timeout,
      );
      const abort = () => controller.abort(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      try {
        const source = await read(controller.signal);
        controller.signal.throwIfAborted();

        if (!source.bytes.length) throw new AgentError('image_invalid');
        if (source.bytes.length > imageInputBytes) throw new AgentError('image_input_too_large');
        const result = await execute(source.bytes, asset, controller.signal, keepFormat);
        return { source, ...result };
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      }
    } finally {
      release();
    }
  };
}
export function createImageProcessor(options: ProcessorOptions = {}) {
  const process = makeImageProcessor(false, options);
  return async <T extends { bytes: Uint8Array }>(
    read: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ) => {
    const { source, bytes, metadata } = await process(read, signal);
    return { source, png: bytes, metadata };
  };
}

export const processImage = createImageProcessor();
export const processViewImage = makeImageProcessor(true);

async function execute(
  bytes: Uint8Array,
  asset: ImageAssets,
  signal: AbortSignal,
  keepFormat: boolean,
): Promise<{ bytes: Uint8Array; mediaType: LocalImageMediaType; metadata: Record<string, Json> }> {
  const baseEnv: Record<string, string> = {
    VIPS_CONCURRENCY: '1',
    UV_THREADPOOL_SIZE: '1',
    MALLOC_ARENA_MAX: '2',
  };
  for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive', 'TEMP', 'TMP'])
    if (process.env[key]) baseEnv[key] = process.env[key]!;
  // A fixed codec must not load cwd preloads or tsconfig aliases before its checked program.
  const emptyConfig = process.platform === 'win32' ? '\\\\.\\NUL' : '/dev/null';
  const env = runtimeEnvironment(process.execPath, baseEnv);
  const argv = process.versions.bun
    ? [
        `--config=${emptyConfig}`,
        `--tsconfig-override=${emptyConfig}`,
        '--no-env-file',
        '--no-install',
        '--smol',
        asset.child,
      ]
    : [
        ...(developmentWorkspaceLoader ? ['--import', developmentWorkspaceLoader] : []),
        asset.child,
      ];
  if (keepFormat) argv.push('--kite-view-image-format');
  let owner: {
    stdout: AsyncIterable<Uint8Array>;
    stderr: AsyncIterable<Uint8Array>;
    exited: Promise<number | null>;
    write(): Promise<void>;
    stop(): Promise<void>;
    close(): Promise<void>;
  };
  if (process.platform === 'win32') {
    let child: ReturnType<typeof startWindowsOwnedChild>;
    try {
      child = startWindowsOwnedChild({
        executable: process.execPath,
        argv,
        cwd: dirname(asset.child),
        env,
        stdin: 'pipe',
        maxMemoryBytes: 512 * 1024 * 1024,
        maxProcesses: 1,
      });
    } catch (error) {
      if (error instanceof WindowsOwnedChildStartError) {
        try {
          await error.cleanup;
        } catch (cause) {
          retained.add(error);
          throw new ImageProcessCleanupError(cause);
        }
      }
      throw new AgentError('image_process_start_failed');
    }
    owner = {
      stdout: child.stdout,
      stderr: child.stderr,
      exited: child.exited,
      async write() {
        for (let offset = 0; offset < bytes.length; offset += 1024 * 1024)
          await child.writeStdin(bytes.subarray(offset, offset + 1024 * 1024));
        await child.endStdin();
      },
      async stop() {
        const fact = await child.stop({ graceMs: 0 });
        if (!fact.job.treeStopped || !fact.root.waitConfirmed)
          throw new ImageProcessCleanupError(fact);
      },
      close: () => child.close(),
    };
  } else {
    // This sealed program has no subprocess or code execution API. A native crash is confined to it.
    const child = spawn(process.execPath, argv, {
      cwd: dirname(asset.child),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let exited = false;
    const closed = new Promise<number | null>((resolve) => {
      child.once('close', (code) => {
        exited = true;
        resolve(code);
      });
    });
    // An operation error is not evidence that the original child/pipes failed to close.
    const result = Promise.race([
      closed,
      new Promise<never>((_resolve, reject) => child.once('error', reject)),
    ]);
    void result.catch(() => {});
    const stop = async () => {
      if (!exited && child.pid !== undefined) child.kill('SIGKILL');
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          closed,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new ImageProcessCleanupError(undefined)), 5000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    owner = {
      stdout: child.stdout,
      stderr: child.stderr,
      exited: result,
      stop,
      close: stop,
      write: () =>
        new Promise<void>((resolve, reject) => {
          child.stdin.on('error', reject);
          child.stdin.once('close', () => child.stdin.removeListener('error', reject));
          child.stdin.end(bytes, (error?: Error | null) => {
            // Writable.end may report failure before the stream emits its error event.
            if (error) reject(error);
            else resolve();
          });
        }),
    };
  }
  let stopping: Promise<void> | undefined;
  let rejectStop!: (error: ImageProcessCleanupError) => void;
  const stopFailure = new Promise<never>((_resolve, reject) => {
    rejectStop = reject;
  });
  void stopFailure.catch(() => {});
  const stop = () =>
    (stopping ??= owner.stop().catch((cause) => {
      const error =
        cause instanceof ImageProcessCleanupError ? cause : new ImageProcessCleanupError(cause);
      rejectStop(error);
      throw error;
    }));
  const abort = () => {
    void stop().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const io = [
    collect(owner.stdout, imageOutputBytes + 4100, stop),
    collect(owner.stderr, 4096, stop),
    owner.exited,
    owner.write(),
  ] as const;
  try {
    const [output, error, code] = await Promise.race([Promise.all(io), stopFailure]);
    signal.throwIfAborted();
    if (code !== 0) {
      const reason = error.toString('utf8');
      throw new AgentError(
        /^image_(?:invalid|format_unsupported|animation_unsupported|input_too_large|dimensions_exceeded|output_too_large|decode_failed)$/.test(
          reason,
        )
          ? reason
          : 'image_process_failed',
      );
    }
    if (output.length < 4) throw new AgentError('image_process_output_invalid');
    const size = output.readUInt32BE(0);
    if (size < 1 || size > 4096 || size + 4 >= output.length)
      throw new AgentError('image_process_output_invalid');
    let metadata: Record<string, Json>;
    try {
      metadata = JSON.parse(output.toString('utf8', 4, size + 4));
    } catch {
      throw new AgentError('image_process_output_invalid');
    }
    const result = output.subarray(size + 4);
    const mediaType = metadata?.mediaType;
    if (
      !isLocalImageMediaType(mediaType) ||
      (!keepFormat && mediaType !== 'image/png') ||
      (keepFormat &&
        (mediaType !== `image/${metadata.sourceFormat}` ||
          !matchesImageType(bytes, mediaType) ||
          metadata.originalBytes !== true ||
          metadata.resized !== false ||
          metadata.orientationApplied !== 1 ||
          metadata.frame !== null ||
          typeof metadata.frameCount !== 'number' ||
          !Number.isSafeInteger(metadata.frameCount) ||
          metadata.frameCount < 1 ||
          metadata.animated !== metadata.frameCount > 1 ||
          metadata.sourceWidth !== metadata.width ||
          metadata.sourceHeight !== metadata.height ||
          !result.equals(bytes))) ||
      metadata.size !== result.length ||
      result.length > imageOutputBytes ||
      !matchesImageType(result, mediaType) ||
      (mediaType === 'image/png' &&
        (result.readUInt32BE(16) !== metadata.width ||
          result.readUInt32BE(20) !== metadata.height)) ||
      (mediaType === 'image/gif' &&
        (result.readUInt16LE(6) !== metadata.width ||
          result.readUInt16LE(8) !== metadata.height)) ||
      typeof metadata.width !== 'number' ||
      typeof metadata.height !== 'number' ||
      !Number.isSafeInteger(metadata.width) ||
      !Number.isSafeInteger(metadata.height) ||
      metadata.width < 1 ||
      metadata.height < 1 ||
      (keepFormat
        ? metadata.width > imageInputDimension ||
          metadata.height > imageInputDimension ||
          metadata.width * metadata.height * Number(metadata.frameCount) > imageInputPixels
        : metadata.width > imageOutputDimension || metadata.height > imageOutputDimension)
    )
      throw new AgentError('image_process_output_invalid');
    return { bytes: result, mediaType, metadata };
  } catch (error) {
    if (!(error instanceof ImageProcessCleanupError)) {
      await stop();
      await Promise.allSettled(io);
      signal.throwIfAborted();
    }
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    try {
      await stop();
      await owner.close();
    } catch (error) {
      retained.add(owner);
      // biome-ignore lint/correctness/noUnsafeFinally: unconfirmed cleanup must override ordinary read results.
      throw new ImageProcessCleanupError(error);
    }
  }
}
