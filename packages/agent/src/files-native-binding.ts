import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertNoSymlinkPath } from './platform/profile-identity';
import { AgentError } from './storage/types';
import type { WorkspaceFileIo } from './tools/files-io';

export const filesNativeAbi = 'kite-files:2/cap-std:4.0.3';
/** Trusted assembly protection, including the loader chunk and every native companion asset. */
export function filesNativeAssets(): readonly URL[] {
  return [new URL(import.meta.url), new URL('./native/files', import.meta.url)];
}
interface NativeStat {
  dev: string;
  ino: string;
  size: string;
  birthtimeNs?: string;
  mtimeNs: string;
  ctimeNs: string;
  nlink: string;
  owner: string;
  kind: string;
}
interface NativeOwner {
  readonly root: number;
  verifyRoot(): void;
  stat(id: number): NativeStat;
  verifyOwner(id: number): void;
  openAt(parent: number, name: string, kind: string, strict: boolean): number;
  projectDirectory?: WorkspaceFileIo['projectDirectory'];
  readProjectSiblings?: WorkspaceFileIo['readProjectSiblings'];
  read(id: number, length: number): Uint8Array;
  write(id: number, bytes: Uint8Array): void;
  sync(id: number): void;
  publishAt(parent: number, temp: string, target: string, createOnly: boolean): void;
  unlinkAt(parent: number, name: string, strict: boolean): void;
  listAt(parent: number): ReturnType<WorkspaceFileIo['listAt']>;
  listAtBounded?(parent: number, maxEntries: number): ReturnType<WorkspaceFileIo['listAt']>;
  closeHandle(id: number): void;
  close(): void;
}
export function sandboxText(command: string, powerShell: boolean, major: number) {
  return load().sandboxText?.(command, powerShell, major);
}
export function previewPlan(command: string) {
  return load().previewPlan?.(command);
}
export function previewMime(path: string) {
  return load().previewMime?.(path);
}
export function sandboxRoute(command: string, network: string, reads: string[], writes: string[]) {
  return load().sandboxRoute?.(command, network, reads, writes) ?? 'deny';
}
export function removeEmptyProjectDirectory(parent: string[], name: string, identity: string[]) {
  return load().removeEmptyProjectDirectory(parent, name, identity);
}
export function publishBuildDirectory(stage: string[], workspace: string[], name: string) {
  return load().publishBuildDirectory(stage, workspace, name);
}
export function processProfile(...args: Parameters<Binding['processProfile']>) {
  return load().processProfile(...args);
}
export function processDirectories(roots: string[]) {
  return load().processDirectoryFilters(roots);
}
export function processTunnelHost(authority: string) {
  return load().processTunnelHost(authority);
}
export function processProxyRule(port: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error('invalid_loopback_endpoint');
  return load().processProxyRule(port);
}
export function processLoopback(address: { address: string; port: number }) {
  if (!Number.isInteger(address.port) || address.port < 1024 || address.port > 65535)
    throw Error('invalid_loopback_endpoint');
  return load().processLoopback(address.address, address.port);
}
export async function windowsGuardStatus(
  decision?: boolean,
): Promise<'ready' | 'hidden' | 'offer'> {
  if (process.platform !== 'win32') return 'ready';
  try {
    const value = await load().guardStatus?.(decision);
    return value === 2 ? 'ready' : value === 0 ? 'offer' : 'hidden';
  } catch {
    return 'hidden';
  }
}
export function consoleDigest(name: string) {
  return load().consoleDigest?.(name);
}
export function consoleExecution() {
  const Execution = load().ConsoleExecution;
  if (!Execution) throw Error('console_unavailable');
  return new Execution();
}
export interface SpawnAsset {
  path: string;
  sha256: string;
}
let verifiedAsset: SpawnAsset | undefined;
export function spawnAsset(): SpawnAsset {
  if (!load().spawnOwned || !verifiedAsset) throw Error('darwin_owned_child_unavailable');
  return verifiedAsset;
}
export function spawnOwned(asset?: SpawnAsset) {
  const spawn = load(asset).spawnOwned;
  if (!spawn) throw Error('darwin_owned_child_unavailable');
  return spawn;
}
interface Binding {
  spawnOwned?(
    executable: string,
    argv: readonly string[],
    cwd: string,
    env: string[],
    stdout: number,
    stderr: number,
  ): number;
  guardStatus?(decision?: boolean): Promise<number>;
  consoleDigest?(name: string): string | null;
  ConsoleExecution?: new () => {
    stop(): void;
    start(
      name: string,
      digest: string,
      args: string[],
      names: string[],
      bytes: Buffer[],
      output?: string,
      original?: {
        systemImage: boolean;
        proxy?: string;
        runnerDigest?: string;
        runnerPath?: string;
        modules: { path: string; digest: string }[];
        control: string;
        root: string;
        cwd: string;
        files: string[];
        identities: string[];
      },
      interpreter?: boolean,
    ): Promise<{
      code: number;
      stdout: Buffer;
      stderr: Buffer;
      output?: Buffer;
      projected: boolean;
      mappedFiles: number;
      mappedBytes: number;
      inspectedEntries: number;
      directoryEntries: number;
      leasedObjects: number;
      networkGuard: boolean;
      resourceHandles: number;
      profileMs: number;
      grantMs: number;
      revokeMs: number;
    }>;
  };
  removeEmptyProjectDirectory(parent: string[], name: string, identity: string[]): void;
  publishBuildDirectory(stage: string[], workspace: string[], name: string): void;
  processProfile(
    groups: string[][],
    fork: boolean,
    full: boolean,
    network: string,
    port: number,
    source?: string,
  ): string;
  processDirectoryFilters(roots: string[]): string;
  processTunnelHost(authority: string): string;
  processProxyRule(port: number): string;
  processLoopback(address: string, port: number): number;
  sandboxRoute?(command: string, network: string, reads: string[], writes: string[]): string;
  previewPlan?(command: string): { directory: string; port?: number } | null;
  previewMime?(path: string): string | null;
  sandboxText?(
    command: string,
    powerShell: boolean,
    major: number,
  ): { path: string; content: string } | null;
  backendVersion(): string;
  NativeFiles: new (
    root: string,
    protectedPaths: readonly string[],
    protectReads: boolean,
  ) => NativeOwner;
}
let binding: Binding | undefined;
function load(expected?: SpawnAsset): Binding {
  if (binding) {
    if (
      expected &&
      (verifiedAsset?.path !== expected.path || verifiedAsset?.sha256 !== expected.sha256)
    )
      throw new AgentError('file_native_identity_mismatch');
    return binding;
  }
  if (
    !['darwin', 'win32'].includes(process.platform) ||
    !['x64', 'arm64'].includes(process.arch) ||
    (process.platform === 'win32' && process.arch !== 'x64')
  )
    throw new AgentError('file_platform_unsupported');
  try {
    // Root-level source and split package chunks share this one fixed relative asset location.
    const asset = expected
      ? pathToFileURL(expected.path)
      : new URL('./native/files/files.node', import.meta.url);
    if (
      expected &&
      (fileURLToPath(asset) !== expected.path || !expected.path.endsWith('/files.node'))
    )
      throw new AgentError('file_native_identity_mismatch');
    const metadata = new URL('manifest.json', asset.href);
    for (const selected of [asset, metadata]) {
      assertNoSymlinkPath(fileURLToPath(selected));
      const stat = lstatSync(selected);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
        throw new AgentError('file_native_identity_mismatch');
    }
    const manifest = JSON.parse(readFileSync(metadata, 'utf8'));
    if (
      (expected && manifest.sha256 !== expected.sha256) ||
      manifest.abi !== filesNativeAbi ||
      manifest.platform !== process.platform ||
      manifest.arch !== process.arch ||
      !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
      createHash('sha256').update(readFileSync(asset)).digest('hex') !== manifest.sha256
    )
      throw new AgentError('file_native_identity_mismatch');
    const value: Binding = createRequire(import.meta.url)(fileURLToPath(asset));
    if (value.backendVersion?.() !== filesNativeAbi || typeof value.NativeFiles !== 'function')
      throw new AgentError('file_native_identity_mismatch');
    verifiedAsset = Object.freeze({ path: fileURLToPath(asset), sha256: manifest.sha256 });
    binding = value;
    return value;
  } catch (error) {
    if (error instanceof AgentError) throw error;
    throw new AgentError('file_native_unavailable');
  }
}
function native<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof AgentError) throw error;
    const match = /^(file_[a-z_]+|ENOENT|ENOTDIR|EEXIST|EACCES|EPERM)(?::(-?\d+))?$/.exec(
      (error as Error).message,
    );
    throw Object.assign(
      new AgentError(match?.[1] ?? 'file_io_failed'),
      match?.[2] ? { errno: Number(match[2]) } : {},
    );
  }
}
export function createNativeWorkspaceFileIo(
  root: string,
  protectedPaths: readonly string[],
  protectReads: boolean,
): WorkspaceFileIo {
  if (Buffer.from(root).toString('utf8') !== root) throw new AgentError('file_path_invalid');
  const owner = native(() => new (load().NativeFiles)(root, protectedPaths, protectReads));
  return Object.freeze({
    root: owner.root,
    createOnlyLeavesTemporary: process.platform !== 'win32',
    verifyRoot: () => native(() => owner.verifyRoot()),
    stat(id: number) {
      const stat = native(() => owner.stat(id));
      return {
        dev: BigInt(stat.dev),
        ino: BigInt(stat.ino),
        size: BigInt(stat.size),
        birthtimeNs: stat.birthtimeNs == null ? undefined : BigInt(stat.birthtimeNs),
        mtimeNs: BigInt(stat.mtimeNs),
        ctimeNs: BigInt(stat.ctimeNs),
        nlink: BigInt(stat.nlink),
        owner: stat.owner,
        isFile: () => stat.kind === 'file',
        isDirectory: () => stat.kind === 'directory',
      };
    },
    verifyOwner: (id: number) => native(() => owner.verifyOwner(id)),
    openAt: (
      parent: number,
      name: string,
      kind: 'directory' | 'create-directory' | 'read' | 'temporary',
      strict = false,
    ) => native(() => owner.openAt(parent, name, kind, strict)),
    ...(typeof owner.projectDirectory === 'function'
      ? {
          projectDirectory: (parent: number, expected: string) =>
            native(() => owner.projectDirectory!(parent, expected)),
        }
      : {}),
    ...(process.platform === 'win32' && typeof owner.readProjectSiblings === 'function'
      ? {
          readProjectSiblings(
            directories: number[],
            names: string[],
            remaining: number,
            stamps?: string[],
          ) {
            return native(() => owner.readProjectSiblings!(directories, names, remaining, stamps));
          },
        }
      : {}),
    read(id: number, bytes: Uint8Array) {
      if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > 65536)
        throw new AgentError('file_io_invalid');
      const read = native(() => owner.read(id, bytes.length));
      if (read.length > bytes.length) throw new AgentError('file_io_failed');
      bytes.set(read);
      return read.length;
    },
    write: (id: number, bytes: Uint8Array) => native(() => owner.write(id, bytes)),
    sync: (id: number) => native(() => owner.sync(id)),
    publishAt: (parent: number, temp: string, target: string, createOnly: boolean) =>
      native(() => owner.publishAt(parent, temp, target, createOnly)),
    unlinkAt: (parent: number, name: string, strict = false) =>
      native(() => owner.unlinkAt(parent, name, strict)),
    listAt(parent: number, maxEntries?: number) {
      if (
        maxEntries !== undefined &&
        (!Number.isInteger(maxEntries) || maxEntries < 0 || maxEntries > 0xffffffff)
      )
        throw new AgentError('file_io_invalid');
      if (maxEntries === undefined) return native(() => owner.listAt(parent));
      // Older same-ABI companions ignore extra arguments to listAt: never fall back to it.
      if (typeof owner.listAtBounded !== 'function')
        throw new AgentError('file_native_bounded_listing_unavailable');
      return native(() => owner.listAtBounded!(parent, maxEntries));
    },
    closeHandle: (id: number) => native(() => owner.closeHandle(id)),
    close: () => native(() => owner.close()),
  });
}
