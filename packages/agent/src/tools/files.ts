import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import ignore, { type Ignore } from 'ignore';
import { Minimatch } from 'minimatch';
import type { FileChangeWindow } from '../output-files';
import { AgentError, type SessionExecutionRoot } from '../storage/types';
import { createProjectDirectory, projectStamp } from './files/project-io';
import type { ProjectSnapshot } from './files/project-snapshot';
import * as readScope from './files/read-scope';
import { exactFileLineCounts, fileChangePreview } from './files-diff';
import { changedInWindow, createWorkspaceFileIo } from './files-io';

export interface FileBaseline {
  hash: string;
  size: number;
  device: string;
  inode: string;
}
export interface FileIdentity {
  device: string;
  inode: string;
}
export interface FileSnapshot {
  path: string;
  content: string;
  baseline: FileBaseline;
  /** Saved from the verified preimage and the confirmed publication, only for text mutations. */
  change?: FileChangePreview;
  selection?: {
    fromLine: number;
    toLine: number | null;
    totalLines: number;
    nextOffset: number | null;
  };
}
export interface FileChangePreview {
  version: 1;
  format: 'line_diff' | 'file_content';
  path: string;
  before: FileBaseline | null;
  after: FileBaseline;
  text: string;
  truncated: boolean;
}
export interface FileByteSnapshot {
  path: string;
  bytes: Uint8Array;
  baseline: FileBaseline;
}
export interface FileRemoval {
  path: string;
  removedBaseline: FileBaseline;
}
export interface FileEntry {
  name: string;
  kind: 'file' | 'directory' | 'symlink' | 'other';
}
type IgnoreScope = { base: string; matcher: Ignore };
export interface FileSearchInput {
  mode?: 'files' | 'content';
  text: string;
  path?: string;
  after?: string;
  limit?: number;
  glob?: string;
  contextLines?: number;
  maxLineChars?: number;
  respectIgnore?: boolean;
}
export interface FileSearchMatch {
  path: string;
  line: number;
  content: string;
  truncated?: true;
  originalLength?: number;
  before?: { line: number; content: string; truncated?: true; originalLength?: number }[];
  after?: { line: number; content: string; truncated?: true; originalLength?: number }[];
}
export interface FileSearchResult {
  query?: {
    mode?: 'files' | 'content';
    path: string;
    text: string;
    glob: string | null;
    respectIgnore: boolean;
    after: string | null;
    limit: number | null;
    contextLines: number;
    maxLineChars: number | null;
  };
  stats?: {
    checkedTextFiles: number;
    matchedFiles: number;
    matches?: number;
    returnedMatches?: number;
    returnedFiles?: number;
  };
  files?: { path: string; baseline: FileBaseline; firstMatchLine?: number }[];
  feedback?: string;
  matches: FileSearchMatch[];
  next: string | null;
  scope?: {
    kind: 'current_page';
    complete: boolean;
    skipped: { binary: number; encoding: number; ignored: number; links: number };
    samples: { path: string; reason: string }[];
    filters: { glob: string | null; respectIgnore: boolean };
  };
}
interface FileEditReplacement {
  find: string;
  replace: string;
  occurrences: number;
  replaceAll?: boolean;
}
interface FileEditBatchInput {
  path: string;
  base: FileBaseline;
  replacements: readonly FileEditReplacement[];
}
interface NativeFileEditBatch {
  /** Trusted host primitive; callers must enforce authorization before invoking it. */
  editBatch(input: FileEditBatchInput): Promise<FileSnapshot>;
  /** Read-only metadata; the input must still match the previously admitted baseline. */
  countEditBatch(input: FileEditBatchInput): Promise<
    | {
        added: number;
        removed: number;
        members?: readonly ({ added: number; removed: number } | null)[];
      }
    | undefined
  >;
}
const MAX_FILE_EDIT_REPLACEMENTS = 32;

export interface WorkspaceFiles {
  /** Model Tool boundary: resolve against the fixed Workspace, never process cwd. */
  relativePath(path: string): string;
  /** Trusted host metadata only: strict parent/file identity from the actual native IO. */
  inspectIdentity(
    path: string,
    includeVersion?: boolean,
  ): Promise<{
    parent: FileIdentity;
    file: FileIdentity | null;
    version?: { size: number; mtime: string; ctime: string };
  }>;
  /** Stable identity of the actual held workspace directory, without reading a file. */
  inspectRootIdentity?(directory?: string): Promise<FileIdentity>;
  /** Trusted host byte primitives; not additional Model tools or authority. */
  readBytes(
    path: string,
    options: { maxBytes: number; signal?: AbortSignal; sharedRead?: boolean },
  ): Promise<FileByteSnapshot>;
  restore(input: {
    path: string;
    bytes: Uint8Array;
    base: FileBaseline | null;
    maxBytes: number;
  }): Promise<FileByteSnapshot>;
  remove(input: { path: string; base: FileBaseline; maxBytes: number }): Promise<FileRemoval>;
  read(
    path: string,
    options?: { offset?: number; limit?: number; signal?: AbortSignal; probeText?: boolean },
  ): Promise<FileSnapshot>;
  glob(
    input: {
      pattern: string;
      path?: string;
      after?: string;
      limit?: number;
      respectIgnore?: boolean;
    },
    options?: { signal?: AbortSignal },
  ): Promise<{ paths: string[]; next: string | null }>;
  write(input: { path: string; content: string; base: FileBaseline | null }): Promise<FileSnapshot>;
  edit(input: { path: string; base: FileBaseline } & FileEditReplacement): Promise<FileSnapshot>;
  editBatch?: NativeFileEditBatch['editBatch'];
  countEditBatch?: NativeFileEditBatch['countEditBatch'];
  list(input?: {
    path?: string;
    afterName?: string;
    limit?: number;
  }): Promise<{ entries: FileEntry[]; next: string | null }>;
  search(input: FileSearchInput, options?: { signal?: AbortSignal }): Promise<FileSearchResult>;
  close(): Promise<void>;
}
const missing = (error: unknown) => (error as { code?: string }).code === 'ENOENT';
const fail = (code: string): never => {
  throw new AgentError(code);
};
/** Shared lexical contract for path discovery and content filtering. */
function compileFileGlob(pattern: unknown): { match(path: string): boolean } {
  if (
    typeof pattern !== 'string' ||
    !pattern ||
    Buffer.from(pattern).toString('utf8') !== pattern ||
    pattern.length > 1024 ||
    pattern.includes('\\') ||
    pattern.includes('\0') ||
    isAbsolute(pattern) ||
    /^[a-z]:\//i.test(pattern) ||
    pattern.split('/').some((part) => part === '..' || part === '.' || !part) ||
    pattern.split('/').length > 64
  )
    return fail('file_glob_invalid');
  try {
    return process.versions.bun
      ? new Bun.Glob(pattern)
      : new Minimatch(pattern, { dot: true, nocomment: true });
  } catch {
    return fail('file_glob_invalid');
  }
}
function segments(path: string): string[] {
  if (
    typeof path !== 'string' ||
    Buffer.from(path).toString('utf8') !== path ||
    path.length > 4096 ||
    path.includes('\0') ||
    path.includes('\\') ||
    isAbsolute(path)
  )
    fail('file_path_invalid');
  const parts = path.split('/').filter(Boolean);
  if (parts.length > 64 || parts.some((p) => p === '.' || p === '..' || Buffer.byteLength(p) > 255))
    fail('file_path_invalid');
  return parts;
}
function pageLimit(value = 100): number {
  if (!Number.isInteger(value) || value < 1 || value > 200) fail('file_page_invalid');
  return value;
}
/** Explicit host selection. Operations retain the selected physical directory objects. */
export function createWorkspaceFiles(options: {
  root: string;
  /** Trusted persisted Session root identity, verified only while the native owner holds the root. */
  expectedRootIdentity?: NonNullable<SessionExecutionRoot['identity']>;
  maxFileBytes?: number;
  /** Trusted absolute user-file assembly: reject foreign-owner and hardlink read aliases. */
  strictReads?: boolean;
  /** Host-only time filter for final-reply identity checks and byte snapshots. */
  changedDuring?: FileChangeWindow | undefined;
  /** Trusted relative roots denied to byte recovery operations (including descendants). */
  protectedPaths?: readonly string[];
  /** Trusted host may apply the same deny scope to ordinary Tools as well as byte recovery. */
  protectReads?: boolean;
}): WorkspaceFiles & NativeFileEditBatch {
  const {
    readSiblings: _internal,
    projectEntries: _entries,
    createProjectDirectory: _mkdir,
    streamProjectFile: _stream,
    publishProjectFile: _publish,
    ...files
  } = createProjectFiles(options);
  return files;
}

// Internal project snapshot reader. No grouped reads are published to tools.
export function createProjectFiles(
  options: Parameters<typeof createWorkspaceFiles>[0],
  projectCapture = false,
  snapshot?: ProjectSnapshot,
): WorkspaceFiles &
  NativeFileEditBatch & {
    projectEntries(path: string): FileEntry[];
    createProjectDirectory(path: string, parent: FileIdentity): FileIdentity;
    streamProjectFile(
      path: string,
      signal: AbortSignal,
      consume?: (block: Uint8Array) => void,
    ): Promise<FileBaseline>;
    publishProjectFile(input: {
      path: string;
      parent: FileIdentity;
      base: FileBaseline | null;
      expected: FileBaseline;
      signal: AbortSignal;
      produce: (write: (block: Uint8Array) => void) => Promise<FileBaseline>;
    }): Promise<FileBaseline>;
    readSiblings(
      directory: string,
      names: readonly string[],
      signal: AbortSignal,
      remaining: number,
    ): Promise<FileByteSnapshot[]>;
  } {
  const max = options.maxFileBytes;
  if (max !== undefined && (!Number.isSafeInteger(max) || max < 1)) fail('file_limit_invalid');
  if (options.protectedPaths !== undefined && !Array.isArray(options.protectedPaths))
    fail('file_path_invalid');
  const protectedPaths = (options.protectedPaths ?? []).map((path) => {
    const parts = segments(path);
    if (!parts.length) fail('file_path_invalid');
    return parts.join('/');
  });
  if (options.protectReads !== undefined && typeof options.protectReads !== 'boolean')
    fail('file_path_invalid');
  const protectReads = options.protectReads === true;
  const isProtected = (normalized: string) =>
    protectedPaths.some((path) => {
      const name = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
      const denied = process.platform === 'win32' ? path.toLowerCase() : path;
      return name === denied || name.startsWith(`${denied}/`);
    });
  const root = resolve(options.root);
  const io = createWorkspaceFileIo(root, protectedPaths, protectReads);
  const rootFd = io.root;
  const expected = options.expectedRootIdentity;
  if (expected) {
    try {
      // Windows pins the native FILE_ID_INFO in directory handles opened without delete sharing.
      // Compare the Session's lstat identity while those same directory handles are held.
      const physical =
        process.platform === 'win32' ? lstatSync(root, { bigint: true }) : io.stat(rootFd);
      if (
        !physical.isDirectory() ||
        String(physical.dev) !== expected.dev ||
        String(physical.ino) !== expected.ino
      )
        fail('execution_root_changed');
    } catch (error) {
      io.close();
      throw error;
    }
  }
  let closed = false;
  const activeReads = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;
  function check(): void {
    if (closed) fail('file_closed');
    io.verifyRoot();
  }
  function withParent<T>(
    path: string,
    work: (parent: number, name: string) => T,
    strict = false,
    mutation = false,
    createParents = false,
  ): T {
    check();
    const parts = segments(path);
    if (!parts.length) fail('file_path_invalid');
    if ((strict || protectReads || createParents) && isProtected(parts.join('/')))
      fail('file_path_protected');
    if (strict) io.verifyOwner(rootFd);
    const opened: number[] = [];
    let fd = rootFd;
    let completed = false;
    let result: T | undefined;
    let failed = false;
    let failure: unknown;
    let parentCreationAttempted = false;
    let parentCreated = false;
    let parentPath: string | undefined;
    try {
      for (const [index, part] of parts.slice(0, -1).entries()) {
        parentPath = parts.slice(0, index + 1).join('/');
        const parent = fd;
        let created = false;
        try {
          fd = io.openAt(parent, part, 'directory', strict);
        } catch (error) {
          if (!createParents || !missing(error)) throw error;
          parentCreationAttempted = true;
          try {
            fd = io.openAt(parent, part, 'create-directory', true);
            parentCreated = true;
          } catch (creationError) {
            // Another writer may have created it. Reopen once through the same no-follow owner.
            if (!(creationError instanceof AgentError) || creationError.code !== 'EEXIST')
              throw creationError;
            fd = io.openAt(parent, part, 'directory', true);
          }
          created = true;
        }
        opened.push(fd);
        if (created) io.sync(parent);
        if (strict || created) io.verifyOwner(fd);
        if (createParents) {
          const stat = io.stat(fd);
          if (!stat.isDirectory()) fail('ENOTDIR');
        }
      }
      parentPath = undefined;
      result = work(fd, parts.at(-1)!);
      completed = true;
    } catch (error) {
      failed = true;
      failure =
        parentCreationAttempted &&
        error instanceof AgentError &&
        error.code === 'file_close_unknown'
          ? new AgentError(
              'file_publish_outcome_unknown',
              'Parent directory creation could not be confirmed. Do not repeat this write; inspect the original execution and filesystem outcome first.',
            )
          : parentPath && error instanceof AgentError
            ? new AgentError(
                error.code,
                `${error.message !== error.code ? `${error.message} ` : ''}${error.code}: Parent directory ${JSON.stringify(parentPath)} for ${JSON.stringify(path)} could not be opened${createParents ? ' or created' : ''}.`,
              )
            : error;
    } finally {
      for (const child of opened.reverse()) {
        try {
          io.closeHandle(child);
        } catch (error) {
          if (
            !failed ||
            (parentCreationAttempted &&
              error instanceof AgentError &&
              error.code === 'file_close_unknown')
          ) {
            failure =
              (completed && mutation) || parentCreationAttempted
                ? new AgentError(
                    'file_publish_outcome_unknown',
                    `${failed && failure instanceof Error ? `${failure.message}; ` : ''}parent_close_unknown: ${error instanceof Error ? error.message : String(error)}`,
                  )
                : error;
            failed = true;
          }
        }
      }
    }
    if (failed) {
      if (
        failure instanceof AgentError &&
        (parentCreated ||
          (parentCreationAttempted && failure.code === 'file_publish_outcome_unknown'))
      )
        throw new AgentError(
          failure.code,
          `${failure.message} Newly created empty parent directories may remain; this call attempted parent-directory creation and does not automatically remove those directories.`,
        );
      throw failure;
    }
    return result!;
  }
  function trackRead<T>(work: () => Promise<T>): Promise<T> {
    const pending = work().finally(() => activeReads.delete(pending));
    activeReads.add(pending);
    return pending;
  }
  // Only one serial project capture owns this cursor. Windows directory
  // handles deny delete sharing. Keep the common prefix pinned, never reopen
  // a path by string and never cache a permission decision.
  const pinned: { name: string; fd: number }[] = [];
  const cursor = projectCapture && process.platform === 'win32' && protectReads;
  function projectParent(parts: string[], strict: boolean) {
    if (activeReads.size || parts.length > 33) fail('file_input_invalid');
    let shared = 0;
    while (shared < pinned.length && pinned[shared]!.name === parts[shared]) shared++;
    while (pinned.length > shared) io.closeHandle(pinned.pop()!.fd);
    let parent = rootFd;
    for (const [i, name] of parts.entries()) {
      if (i === pinned.length)
        pinned.push({ name, fd: io.openAt(parent, name, 'directory', strict) });
      parent = pinned[i]!.fd;
      if (strict) io.verifyOwner(parent);
      else if (i < shared) io.stat(parent);
    }
    return parent;
  }
  async function withReadParent<T>(
    path: string,
    work: (parent: number, name: string, verifyParents: () => void) => Promise<T>,
    strict = false,
  ): Promise<T> {
    check();
    const parts = segments(path);
    if (!parts.length) fail('file_path_invalid');
    if ((strict || protectReads) && isProtected(parts.join('/'))) fail('file_path_protected');
    if (strict) io.verifyOwner(rootFd);
    if (cursor && strict) {
      const fd = projectParent(parts.slice(0, -1), true);
      return work(fd, parts.at(-1)!, () => {
        io.verifyOwner(rootFd);
        for (const entry of pinned) io.verifyOwner(entry.fd);
      });
    }
    const opened: number[] = [];
    let fd = rootFd;
    let failed = false;
    let failure: unknown;
    let result: T | undefined;
    try {
      for (const part of parts.slice(0, -1)) {
        fd = io.openAt(fd, part, 'directory', strict);
        opened.push(fd);
        if (strict) io.verifyOwner(fd);
      }
      result = await work(fd, parts.at(-1)!, () => {
        io.verifyOwner(rootFd);
        for (const id of opened) io.verifyOwner(id);
      });
    } catch (error) {
      failed = true;
      failure = error;
    } finally {
      for (const child of opened.reverse()) {
        try {
          io.closeHandle(child);
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      }
    }
    if (failed) throw failure;
    return result!;
  }

  function readAt(path: number, name: string, logical: string, expectedLinks = 1n): FileSnapshot {
    const steps = readSteps(path, name, logical, expectedLinks);
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
    }
  }
  async function readAtAsync(
    parent: number,
    name: string,
    logical: string,
    signal?: AbortSignal,
    selection?: { offset: number; limit?: number; probeText?: boolean },
  ): Promise<FileSnapshot> {
    signal?.throwIfAborted();
    const checkpoint = queryCheckpoint(signal);
    const steps = readSteps(parent, name, logical, 1n, selection);
    try {
      for (;;) {
        const step = steps.next();
        if (step.done) {
          signal?.throwIfAborted();
          check();
          return step.value;
        }
        const pause = checkpoint();
        if (pause) await pause;
      }
    } finally {
      steps.return(undefined as never);
    }
  }
  function* readSteps(
    path: number,
    name: string,
    logical: string,
    expectedLinks = 1n,
    selection?: { offset: number; limit?: number; probeText?: boolean },
  ): Generator<void, FileSnapshot, void> {
    const fd = io.openAt(path, name, 'read');
    try {
      const before = io.stat(fd);
      if (!before.isFile()) fail('file_not_regular');
      if (options.strictReads) {
        io.verifyOwner(fd);
        if (before.nlink !== expectedLinks) fail('file_owner_invalid');
      }
      if (max !== undefined && before.size > BigInt(max)) fail('file_too_large');
      if (selection?.probeText) readScope.checkWorkspaceTextProbeSize(before.size);
      const buffer = Buffer.alloc(64 * 1024);
      const digest = createHash('sha256');
      const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
      const parts: string[] = [];
      let count = 0;
      let line = 1;
      let characters = 0;
      let finalNewline = false;
      const lastLine =
        selection?.limit === undefined ? Infinity : selection.offset + selection.limit - 1;
      function accept(text: string) {
        if (!selection) {
          parts.push(text);
          return;
        }
        characters += text.length;
        if (text.length) finalNewline = text.endsWith('\n');
        let from = 0;
        for (;;) {
          const newline = text.indexOf('\n', from);
          const end = newline === -1 ? text.length : newline + 1;
          if (line >= selection.offset && line <= lastLine && end > from)
            parts.push(text.slice(from, end));
          if (newline === -1) break;
          line++;
          from = end;
        }
      }
      while (true) {
        const read = io.read(fd, buffer);
        if (!read) break;
        count += read;
        if (!Number.isSafeInteger(count) || (max !== undefined && count > max))
          fail('file_too_large');
        const bytes = buffer.subarray(0, read);
        if (selection?.probeText) readScope.checkWorkspaceTextProbeBytes(count, bytes);
        if (count === read && readScope.hasPdfHeader(bytes)) throw readScope.unsupportedFileRead();
        digest.update(bytes);
        try {
          accept(decoder.decode(bytes, { stream: true }));
        } catch {
          fail('file_encoding_invalid');
        }
        if (count === read) readScope.checkTextSample(bytes);
        yield;
      }
      const after = io.stat(fd);
      if (options.strictReads) {
        io.verifyOwner(fd);
        if (after.nlink !== expectedLinks) fail('file_owner_invalid');
      }
      if (
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs ||
        BigInt(count) !== after.size
      )
        fail('file_changed');
      let content: string;
      try {
        accept(decoder.decode());
        content = parts.join('');
      } catch {
        return fail('file_encoding_invalid');
      }
      return {
        path: logical,
        content,
        ...(selection
          ? {
              selection: {
                fromLine: selection.offset,
                toLine:
                  characters === 0 || selection.offset > line - Number(finalNewline)
                    ? null
                    : Math.min(lastLine, line - Number(finalNewline)),
                totalLines: characters === 0 ? 0 : line - Number(finalNewline),
                nextOffset:
                  characters !== 0 && lastLine < line - Number(finalNewline) ? lastLine + 1 : null,
              },
            }
          : {}),
        baseline: {
          hash: digest.digest('hex'),
          size: count,
          device: String(after.dev),
          inode: String(after.ino),
        },
      };
    } finally {
      io.closeHandle(fd);
    }
  }
  function baselineEqual(a: FileBaseline, b: FileBaseline): boolean {
    return a.hash === b.hash && a.size === b.size && a.device === b.device && a.inode === b.inode;
  }
  function write(input: {
    path: string;
    content: string;
    base: FileBaseline | null;
  }): FileSnapshot {
    if (
      typeof input.content !== 'string' ||
      (max !== undefined && Buffer.byteLength(input.content) > max)
    )
      fail('file_too_large');
    if (Buffer.from(input.content).toString('utf8') !== input.content)
      fail('file_encoding_invalid');
    readScope.checkTextSample(Buffer.from(input.content.slice(0, 8192)));
    return withParent(
      input.path,
      (parent, name) => {
        let before: FileSnapshot | null = null;
        const verify = () => {
          try {
            const current = readAt(parent, name, input.path);
            if (!input.base || !baselineEqual(current.baseline, input.base))
              fail('file_baseline_conflict');
            before = current;
          } catch (error) {
            if (!(missing(error) && input.base === null)) throw error;
          }
        };
        verify();
        const temp = `.kite-write-${randomUUID()}`;
        const fd = io.openAt(parent, temp, 'temporary');
        let published = false;
        let result: FileSnapshot | undefined;
        let failed = false;
        let failure: unknown;
        try {
          io.write(fd, Buffer.from(input.content));
          io.sync(fd);
          verify();
          check();
          io.publishAt(parent, temp, name, input.base === null);
          published = true;
          io.sync(parent);
          // POSIX create-only publication temporarily retains exactly our known temp hardlink.
          const after = readAt(
            parent,
            name,
            input.path,
            input.base === null && io.createOnlyLeavesTemporary ? 2n : 1n,
          );
          const publishedFile = io.stat(fd);
          if (
            after.content !== input.content ||
            after.baseline.device !== String(publishedFile.dev) ||
            after.baseline.inode !== String(publishedFile.ino)
          )
            fail('file_publication_changed');
          result = { ...after, change: fileChangePreview(before, after) };
        } catch (error) {
          failed = true;
          failure = error;
        } finally {
          try {
            io.closeHandle(fd);
          } catch (error) {
            failed = true;
            failure = error;
          }
          try {
            io.unlinkAt(parent, temp);
          } catch (error) {
            // Publication is authoritative; a failed temporary cleanup cannot undo it.
            if (error instanceof AgentError && error.code === 'file_close_unknown') {
              failed = true;
              failure = error;
            }
          }
        }
        if (failed) {
          if (published)
            throw new AgentError(
              'file_publish_outcome_unknown',
              failure instanceof Error ? failure.message : String(failure),
            );
          throw failure;
        }
        return result!;
      },
      false,
      true,
      input.base === null,
    );
  }
  function byteLimit(value: number): number {
    if (!Number.isSafeInteger(value) || value < 1) fail('file_limit_invalid');
    return max === undefined ? value : Math.min(value, max);
  }
  function assertBaseline(base: FileBaseline): void {
    if (
      !base ||
      !/^[a-f0-9]{64}$/.test(base.hash) ||
      !Number.isSafeInteger(base.size) ||
      base.size < 0 ||
      !/^(0|[1-9][0-9]*)$/.test(base.device) ||
      !/^(0|[1-9][0-9]*)$/.test(base.inode)
    )
      fail('file_baseline_invalid');
  }
  function readBytesAt(
    parent: number,
    name: string,
    path: string,
    limit: number,
    strict = true,
    consume?: (block: Uint8Array) => void,
  ): FileByteSnapshot {
    const steps = readByteSteps(parent, name, path, limit, strict, consume);
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
    }
  }
  function* readByteSteps(
    parent: number,
    name: string,
    path: string,
    limit: number,
    strict: boolean,
    consume?: (block: Uint8Array) => void,
  ): Generator<void, FileByteSnapshot, void> {
    const fd = io.openAt(parent, name, 'read', strict);
    try {
      const before = io.stat(fd);
      if (!before.isFile()) fail('file_not_regular');
      if (strict) {
        io.verifyOwner(fd);
        if (before.nlink !== 1n) fail('file_owner_invalid');
      }
      if (before.size > BigInt(limit)) fail('file_too_large');
      // Recheck on the handle that supplies the bytes, not only on the earlier probe.
      if (options.changedDuring && !changedInWindow(before, options.changedDuring))
        fail('file_changed');
      // A project file is already bounded by its strict pre-read stat.
      // Read directly into its final storage, including large SWC images.
      const dependency =
        !consume && strict && path.startsWith('node_modules/') ? snapshot : undefined;
      const image = path.endsWith('.node') ? undefined : dependency;
      const stamp = [before.dev, before.ino, before.size, before.mtimeNs, before.ctimeNs].join(':');
      const cached = image?.reuse(path, stamp, Number(before.size));
      const target =
        cached?.bytes ??
        (projectCapture && !consume ? Buffer.alloc(Number(before.size)) : undefined);
      const chunks: Buffer[] = [];
      const digest = createHash('sha256');
      let count = cached?.bytes.length ?? 0;
      const block = Buffer.alloc(target ? 1 : Math.min(65536, Math.max(4096, Number(before.size))));
      while (!cached) {
        const output =
          target && count < target.length ? target.subarray(count, count + 65536) : block;
        const size = io.read(fd, output);
        if (!size) break;
        count += size;
        if (!Number.isSafeInteger(count) || count > limit) fail('file_too_large');
        if (target && count > target.length) fail('file_changed');
        const chunk = output.subarray(0, size);
        digest.update(chunk);
        if (consume) consume(chunk);
        else if (!target) chunks.push(Buffer.from(chunk));
        yield;
      }
      const after = io.stat(fd);
      if (
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs ||
        before.birthtimeNs !== after.birthtimeNs ||
        before.owner !== after.owner ||
        (strict && after.nlink !== 1n) ||
        BigInt(count) !== after.size
      )
        fail('file_changed');
      const bytes = consume ? Buffer.alloc(0) : (target ?? Buffer.concat(chunks, count));
      const hash = cached?.hash ?? digest.digest('hex');
      if (!cached) dependency?.record(path, image ? stamp : '', hash, bytes);
      return {
        path,
        bytes,
        baseline: {
          hash,
          size: count,
          device: String(after.dev),
          inode: String(after.ino),
        },
      };
    } finally {
      io.closeHandle(fd);
    }
  }
  // Streaming callers hash the same pinned bytes without retaining a second image.
  const discard = () => {};
  function verifyBytes(
    parent: number,
    name: string,
    path: string,
    base: FileBaseline | null,
    limit: number,
  ): void {
    try {
      const current = readBytesAt(parent, name, path, limit, true, discard);
      if (base === null || !baselineEqual(current.baseline, base)) fail('file_baseline_conflict');
    } catch (error) {
      if (!(missing(error) && base === null)) throw error;
    }
  }
  function restore(input: {
    path: string;
    bytes: Uint8Array;
    base: FileBaseline | null;
    maxBytes: number;
  }): FileByteSnapshot {
    const limit = byteLimit(input.maxBytes);
    if (!(input.bytes instanceof Uint8Array)) fail('file_bytes_invalid');
    if (input.bytes.byteLength > limit) fail('file_too_large');
    if (input.base !== null) assertBaseline(input.base);
    // Freeze caller-owned mutable bytes before any publication.
    const bytes = Buffer.from(input.bytes);
    return withParent(
      input.path,
      (parent, name) => {
        verifyBytes(parent, name, input.path, input.base, limit);
        const temp = `.kite-write-${randomUUID()}`;
        const fd = io.openAt(parent, temp, 'temporary');
        let published = false;
        let result: FileByteSnapshot | undefined;
        let failed = false;
        let failure: unknown;
        try {
          io.write(fd, bytes);
          io.sync(fd);
          verifyBytes(parent, name, input.path, input.base, limit);
          check();
          io.publishAt(parent, temp, name, input.base === null);
          published = true;
          // POSIX create-only links retain a second name; Windows moves the original temporary.
          if (input.base === null && io.createOnlyLeavesTemporary) io.unlinkAt(parent, temp);
          io.sync(parent);
          result = readBytesAt(parent, name, input.path, limit);
          const publishedFile = io.stat(fd);
          if (
            result.baseline.device !== String(publishedFile.dev) ||
            result.baseline.inode !== String(publishedFile.ino) ||
            result.baseline.hash !== createHash('sha256').update(bytes).digest('hex') ||
            result.baseline.size !== bytes.length
          )
            fail('file_changed');
          check();
        } catch (error) {
          failed = true;
          failure = error;
        } finally {
          try {
            io.closeHandle(fd);
          } catch (error) {
            failed = true;
            failure = error;
          }
          try {
            io.unlinkAt(parent, temp);
          } catch (error) {
            /* Published outcome is authoritative. */
            if (error instanceof AgentError && error.code === 'file_close_unknown') {
              failed = true;
              failure = error;
            }
          }
        }
        if (failed) {
          if (published)
            throw new AgentError(
              'file_publish_outcome_unknown',
              failure instanceof Error ? failure.message : String(failure),
            );
          throw failure;
        }
        return result!;
      },
      true,
      true,
    );
  }
  async function projectVersion(
    path: string,
    base: FileBaseline,
    limit: number,
    signal: AbortSignal,
  ) {
    return withReadParent(
      path,
      async (parent, name, verify) => {
        const stamp = projectStamp(io, parent, name);
        const actual = await readPinnedBytes(
          parent,
          name,
          path,
          limit,
          true,
          signal,
          queryCheckpoint(signal),
          discard,
        );
        verify();
        if (!baselineEqual(actual.baseline, base)) fail('file_baseline_conflict');
        return (current: number) => {
          if (projectStamp(io, current, name) !== stamp) fail('file_baseline_conflict');
        };
      },
      true,
    );
  }
  async function remove(input: {
    path: string;
    base: FileBaseline;
    maxBytes: number;
  }): Promise<FileRemoval> {
    const limit = byteLimit(input.maxBytes);
    assertBaseline(input.base);
    const confirm = projectCapture
      ? await projectVersion(input.path, input.base, limit, new AbortController().signal)
      : undefined;
    return withParent(
      input.path,
      (parent, name) => {
        if (confirm) confirm(parent);
        else verifyBytes(parent, name, input.path, input.base, limit);
        check();
        io.unlinkAt(parent, name, true);
        try {
          io.sync(parent);
          try {
            const fd = io.openAt(parent, name, 'read');
            io.closeHandle(fd);
            fail('file_changed');
          } catch (error) {
            if (!missing(error)) throw error;
          }
          check();
          return { path: input.path, removedBaseline: { ...input.base } };
        } catch (error) {
          throw new AgentError(
            'file_publish_outcome_unknown',
            error instanceof Error ? error.message : String(error),
          );
        }
      },
      true,
      true,
    );
  }
  function entries(path: string): FileEntry[] {
    const parts = segments(path);
    const sentinel = [...parts, '.kite-list-sentinel'].join('/');
    const list = (parent: number) => {
      const listing =
        snapshot && (path === 'node_modules' || path.startsWith('node_modules/'))
          ? snapshot.directory(path, io, parent)
          : io.listAt(parent);
      const result = listing.filter(
        (entry) => !protectReads || !isProtected([...parts, entry.name].join('/')),
      );
      return result.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    };
    if (!cursor) return withParent(sentinel, list);
    check();
    if (isProtected(sentinel)) fail('file_path_protected');
    return list(projectParent(parts, false));
  }
  /** Cooperative budget; each caller retains ownership of its live handles until finally. */
  function queryCheckpoint(signal?: AbortSignal) {
    let remaining = 64;
    let until = performance.now() + 8;
    return () => {
      signal?.throwIfAborted();
      if (--remaining > 0 && performance.now() < until) return;
      return setImmediate(undefined, { signal }).then(() => {
        signal?.throwIfAborted();
        check();
        remaining = 64;
        until = performance.now() + 8;
      });
    };
  }
  async function ignoreScope(
    path: string,
    all: FileEntry[],
    parents: IgnoreScope[],
    read: (path: string) => Promise<FileSnapshot>,
    unreadable: (path: string, reason: 'binary' | 'encoding') => void,
  ): Promise<IgnoreScope[]> {
    if (!all.some((entry) => entry.name === '.gitignore' && entry.kind === 'file')) return parents;
    const file = path ? `${path}/.gitignore` : '.gitignore';
    try {
      return [...parents, { base: path, matcher: ignore().add((await read(file)).content) }];
    } catch (error) {
      if (
        !(error instanceof AgentError) ||
        !['file_binary', 'file_encoding_invalid'].includes(error.code)
      )
        throw error;
      unreadable(file, error.code === 'file_binary' ? 'binary' : 'encoding');
      return parents;
    }
  }
  async function ancestorIgnoreScopes(
    scope: string,
    read: (path: string) => Promise<FileSnapshot>,
    unreadable: (path: string, reason: 'binary' | 'encoding') => void,
  ) {
    const parts = scope.split('/');
    let rules: IgnoreScope[] = [];
    for (let index = 0; scope && index < parts.length; index++) {
      const path = parts.slice(0, index).join('/');
      if (path && ignored(path, true, rules)) return { rules, excluded: true };
      rules = await ignoreScope(path, entries(path), rules, read, unreadable);
    }
    return { rules, excluded: !!scope && ignored(scope, true, rules) };
  }
  function ignored(path: string, directory: boolean, rules: IgnoreScope[]) {
    let excluded = false;
    for (const rule of rules) {
      const local = (rule.base ? path.slice(rule.base.length + 1) : path) + (directory ? '/' : '');
      const verdict = rule.matcher.test(local);
      if (verdict.ignored) excluded = true;
      else if (verdict.unignored) excluded = false;
    }
    return excluded;
  }
  function composeEditBatch(
    input: FileEditBatchInput,
    budget = max,
    snapshot?: FileSnapshot,
  ): { before: string; after: string } {
    const { replacements } = input;
    if (
      !input.base ||
      replacements.length === 0 ||
      replacements.length > MAX_FILE_EDIT_REPLACEMENTS ||
      replacements.some(
        (edit) =>
          !edit ||
          typeof edit.find !== 'string' ||
          !edit.find ||
          typeof edit.replace !== 'string' ||
          !Number.isSafeInteger(edit.occurrences) ||
          edit.occurrences < 1,
      )
    )
      fail('file_edit_invalid');
    const original =
      snapshot ?? withParent(input.path, (parent, name) => readAt(parent, name, input.path));
    if (!baselineEqual(original.baseline, input.base)) fail('file_baseline_conflict');
    // Keep only the next match per replacement. No edit ever sees another edit's output.
    const matches = replacements.map((edit) => {
      const bytes = Buffer.byteLength(edit.replace);
      if (budget !== undefined && (Buffer.byteLength(edit.find) > budget || bytes > budget))
        fail('file_too_large');
      return { edit, bytes, start: original.content.indexOf(edit.find), count: 0 };
    });
    for (const { edit, start } of matches) {
      if (
        !edit.replaceAll &&
        edit.occurrences === 1 &&
        start >= 0 &&
        original.content.indexOf(edit.find, start + 1) !== -1
      )
        fail('file_edit_match_conflict');
    }
    const pieces: string[] = [];
    let cursor = 0;
    let bytes = 0;
    while (true) {
      let match: (typeof matches)[number] | undefined;
      for (const next of matches) {
        if (next.start !== -1 && (!match || next.start < match.start)) match = next;
      }
      if (!match) break;
      if (
        match.start < cursor ||
        (++match.count > match.edit.occurrences && !match.edit.replaceAll)
      )
        fail('file_edit_match_conflict');
      const part = original.content.slice(cursor, match.start);
      bytes += Buffer.byteLength(part) + match.bytes;
      if (budget !== undefined && bytes > budget) fail('file_too_large');
      pieces.push(part, match.edit.replace);
      cursor = match.start + match.edit.find.length;
      match.start = original.content.indexOf(match.edit.find, cursor);
    }
    if (
      matches.some(({ edit, count }) =>
        edit.replaceAll ? count === 0 : count !== edit.occurrences,
      )
    )
      fail('file_edit_match_conflict');
    const tail = original.content.slice(cursor);
    if (budget !== undefined && bytes + Buffer.byteLength(tail) > budget) fail('file_too_large');
    pieces.push(tail);
    const after = pieces.join('');
    // A shared publication must preserve the meaning of every ordered edit,
    // including matches introduced across a preceding replacement boundary.
    if (replacements.length > 1) {
      let content = original.content;
      for (const replacement of replacements) {
        content = composeEditBatch({ ...input, replacements: [replacement] }, budget, {
          ...original,
          content,
        }).after;
      }
      if (content !== after) fail('file_edit_match_conflict');
    }
    return { before: original.content, after };
  }
  async function editBatch(input: FileEditBatchInput) {
    return write({ path: input.path, base: input.base, content: composeEditBatch(input).after });
  }
  async function readPinnedBytes(
    parent: number,
    name: string,
    path: string,
    limit: number,
    strict: boolean,
    signal: AbortSignal,
    checkpoint: ReturnType<typeof queryCheckpoint>,
    consume?: (block: Uint8Array) => void,
  ) {
    const steps = readByteSteps(parent, name, path, limit, strict, consume);
    try {
      for (;;) {
        signal.throwIfAborted();
        const step = steps.next();
        if (step.done) {
          signal.throwIfAborted();
          check();
          return step.value;
        }
        const pause = checkpoint();
        if (pause) await pause;
      }
    } finally {
      steps.return(undefined as never);
    }
  }
  return {
    projectEntries: entries,
    createProjectDirectory(path, expected) {
      return withParent(
        path,
        (parent, name) => createProjectDirectory(io, parent, name, expected),
        true,
        true,
      );
    },
    async streamProjectFile(path, signal, consume = discard) {
      const limit = byteLimit(Number.MAX_SAFE_INTEGER);
      return trackRead(() =>
        withReadParent(
          path,
          async (parent, name, verify) => {
            const { baseline } = await readPinnedBytes(
              parent,
              name,
              path,
              limit,
              true,
              signal,
              queryCheckpoint(signal),
              consume,
            );
            verify();
            return baseline;
          },
          true,
        ),
      );
    },
    async publishProjectFile({ path, parent: expectedParent, base, expected, signal, produce }) {
      // The producer streams from a verified host file. Never publish a child-owned inode.
      const limit = byteLimit(Number.MAX_SAFE_INTEGER);
      assertBaseline(expected);
      if (base) assertBaseline(base);
      let published = false;
      try {
        return await trackRead(() =>
          withReadParent(
            path,
            async (parent, name, verify) => {
              const checkParent = (id: number) => {
                const stat = io.stat(id);
                if (
                  String(stat.dev) !== expectedParent.device ||
                  String(stat.ino) !== expectedParent.inode
                )
                  fail('file_baseline_conflict');
              };
              checkParent(parent);
              signal.throwIfAborted();
              const temp = '.kite-write-' + randomUUID();
              const fd = io.openAt(parent, temp, 'temporary');
              let linked = true;
              try {
                const source = await produce((block) => {
                  signal.throwIfAborted();
                  io.write(fd, block);
                });
                if (
                  source.hash !== expected.hash ||
                  source.size !== expected.size ||
                  source.size > limit
                )
                  fail('file_changed');
                io.sync(fd);
                verify();
                const confirm = base ? await projectVersion(path, base, limit, signal) : undefined;
                // Reopen the path after yielding to the producer. Pin the directory
                // and recheck the original immediately before conditional publication.
                withParent(
                  path,
                  (current) => {
                    checkParent(current);
                    if (confirm) confirm(current);
                    signal.throwIfAborted();
                    check();
                    io.publishAt(current, temp, name, base === null);
                    published = true;
                    linked = base === null && io.createOnlyLeavesTemporary;
                    if (linked) {
                      io.unlinkAt(current, temp);
                      linked = false;
                    }
                    io.sync(current);
                  },
                  true,
                  true,
                );
                // Once visible, finish verification even on cancellation. The
                // transaction owner can then compensate only the confirmed version.
                const file = io.stat(fd);
                const verifySignal = new AbortController().signal;
                const { baseline: confirmed } = await readPinnedBytes(
                  parent,
                  name,
                  path,
                  limit,
                  true,
                  verifySignal,
                  queryCheckpoint(verifySignal),
                  discard,
                );
                if (
                  confirmed.device !== String(file.dev) ||
                  confirmed.inode !== String(file.ino) ||
                  confirmed.hash !== expected.hash ||
                  confirmed.size !== expected.size
                )
                  fail('file_changed');
                check();
                return confirmed;
              } finally {
                try {
                  io.closeHandle(fd);
                } finally {
                  if (linked) io.unlinkAt(parent, temp);
                }
              }
            },
            true,
          ),
        );
      } catch (error) {
        if (published) throw new AgentError('file_publish_outcome_unknown');
        throw error;
      }
    },
    async readSiblings(directory, names, signal, remaining) {
      signal.throwIfAborted();
      if (!Number.isSafeInteger(remaining) || remaining < 0 || names.length > 200)
        fail('file_limit_invalid');
      const leaves = [...names];
      if (!leaves.length) return [];
      const paths = leaves.map((name) => {
        const path = directory + '/' + name;
        if (segments(name).length !== 1 || segments(path).join('/') !== path)
          fail('file_path_invalid');
        if (isProtected(path)) fail('file_path_protected');
        return path;
      });
      return trackRead(() =>
        withReadParent(
          paths[0]!,
          async (parent, _name, verifyParents) => {
            const snapshots: FileByteSnapshot[] = [];
            const checkpoint = queryCheckpoint(signal);
            if (cursor && io.readProjectSiblings) {
              const chain = pinned.map((entry) => entry.fd);
              while (snapshots.length < leaves.length) {
                signal.throwIfAborted();
                const start = snapshots.length;
                const names = leaves.slice(start, start + 32);
                const batch = io.readProjectSiblings(
                  chain,
                  names,
                  Math.min(remaining, 128 * 1024 * 1024),
                  snapshot &&
                    names.map((name, i) =>
                      name.endsWith('.node') ? '' : snapshot.stamp(paths[start + i]!),
                    ),
                );
                if (!batch.length || batch.length > names.length) fail('file_io_failed');
                for (const leaf of batch) {
                  const path = paths[snapshots.length]!;
                  const { device, inode, stamp = '' } = leaf;
                  const length = leaf.length ?? leaf.bytes.length;
                  if (length > Math.min(remaining, 12 * 1024 * 1024)) fail('file_too_large');
                  const cached = leaf.reused ? snapshot?.reuse(path, stamp, length) : undefined;
                  if (leaf.reused && !cached) fail('file_changed');
                  const bytes = cached?.bytes ?? leaf.bytes;
                  if (bytes.length !== length) fail('file_changed');
                  const hash = cached?.hash ?? createHash('sha256').update(bytes).digest('hex');
                  if (!cached)
                    snapshot?.record(path, path.endsWith('.node') ? '' : stamp, hash, bytes);
                  remaining -= length;
                  snapshots.push({ path, bytes, baseline: { hash, size: length, device, inode } });
                }
                const pause = checkpoint();
                if (pause) await pause;
              }
              signal.throwIfAborted();
              verifyParents();
              return snapshots;
            }
            for (const [i, path] of paths.entries()) {
              signal.throwIfAborted();
              if (i) verifyParents();
              const file = await readPinnedBytes(
                parent,
                leaves[i]!,
                path,
                Math.min(remaining, 12 * 1024 * 1024),
                true,
                signal,
                checkpoint,
              );
              remaining -= file.bytes.length;
              snapshots.push(file);
            }
            verifyParents();
            return snapshots;
          },
          true,
        ),
      );
    },
    relativePath(path) {
      if (
        typeof path !== 'string' ||
        Buffer.from(path).toString('utf8') !== path ||
        path.length > 4096 ||
        path.includes('\0')
      )
        fail('file_path_invalid');
      if (path === '.' || path === '') return '';
      const windows = process.platform === 'win32';
      const logical = windows ? path.replaceAll('\\', '/') : path;
      // Check before path.relative can erase traversal components.
      if (logical.split('/').some((part) => part === '.' || part === '..'))
        fail('file_path_invalid');
      if (isAbsolute(path)) {
        // The Windows engine supports local drive paths, never UNC/device or drive-relative paths.
        if (windows && !/^[a-z]:[\\/]/i.test(path)) fail('file_path_invalid');
        const selected = relative(root, path);
        return segments(windows ? selected.replaceAll('\\', '/') : selected).join('/');
      }
      if (windows && /^[a-z]:/i.test(path)) fail('file_path_invalid');
      return segments(logical).join('/');
    },
    async inspectRootIdentity(directory) {
      if (directory)
        return withParent(
          [...segments(directory), '.kite-list-sentinel'].join('/'),
          (parent) => {
            io.verifyOwner(parent);
            const info = io.stat(parent);
            return { device: String(info.dev), inode: String(info.ino) };
          },
          true,
        );
      check();
      io.verifyOwner(rootFd);
      const stat = io.stat(rootFd);
      return { device: String(stat.dev), inode: String(stat.ino) };
    },
    async inspectIdentity(path, includeVersion) {
      return withParent(
        path,
        (parent, name) => {
          let fd: number | undefined;
          try {
            fd = io.openAt(parent, name, 'read', true);
          } catch (error) {
            if (!missing(error)) throw error;
          }
          let file: FileIdentity | null = null;
          let version: { size: number; mtime: string; ctime: string } | undefined;
          if (fd !== undefined) {
            try {
              const stat = io.stat(fd);
              if (!stat.isFile()) fail('file_not_regular');
              io.verifyOwner(fd);
              if (stat.nlink !== 1n) fail('file_owner_invalid');
              if (!options.changedDuring || changedInWindow(stat, options.changedDuring)) {
                file = { device: String(stat.dev), inode: String(stat.ino) };
                if (includeVersion)
                  version = {
                    size: Number(stat.size),
                    mtime: String(stat.mtimeNs),
                    ctime: String(stat.ctimeNs),
                  };
              }
            } finally {
              io.closeHandle(fd);
            }
          }
          check();
          const stat = io.stat(parent);
          return {
            parent: { device: String(stat.dev), inode: String(stat.ino) },
            file,
            ...(version ? { version } : {}),
          };
        },
        true,
      );
    },
    async readBytes(path, options) {
      const limit = byteLimit(options.maxBytes);
      if (options.sharedRead !== undefined && typeof options.sharedRead !== 'boolean')
        fail('file_input_invalid');
      const strict = options.sharedRead !== true;
      if (options.signal) {
        const signal = options.signal;
        signal.throwIfAborted();
        return trackRead(() =>
          withReadParent(
            path,
            (parent, name) =>
              readPinnedBytes(parent, name, path, limit, strict, signal, queryCheckpoint(signal)),
            strict,
          ),
        );
      }
      return withParent(
        path,
        (parent, name) => {
          const snapshot = readBytesAt(parent, name, path, limit, strict);
          check();
          return snapshot;
        },
        strict,
      );
    },
    async restore(input) {
      return restore(input);
    },
    async remove(input) {
      return projectCapture ? trackRead(() => remove(input)) : remove(input);
    },
    async read(path, options = {}) {
      options.signal?.throwIfAborted();
      const offset = options.offset ?? 1;
      if (
        !Number.isSafeInteger(offset) ||
        offset < 1 ||
        (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1))
      )
        fail('file_read_range_invalid');
      return trackRead(() =>
        withReadParent(path, (parent, name) =>
          readAtAsync(parent, name, path, options.signal, { ...options, offset }),
        ),
      );
    },
    async glob(input, options) {
      options?.signal?.throwIfAborted();
      if (input.respectIgnore !== undefined && typeof input.respectIgnore !== 'boolean')
        fail('file_search_filter_invalid');
      const scope = segments(input.path ?? '').join('/');
      if (protectReads && scope && isProtected(scope)) fail('file_path_protected');
      const matcher = compileFileGlob(input.pattern);
      if (input.after !== undefined) {
        const cursor = segments(input.after).join('/');
        if (!cursor || cursor !== input.after || (scope && !cursor.startsWith(`${scope}/`)))
          fail('file_page_invalid');
      }
      const limit = pageLimit(input.limit);
      // Only complete literal directory components can exclude a subtree. Basename
      // patterns still match at every depth, and all wildcard semantics stay with Bun.
      const prefix: string[] = [];
      if (input.pattern.includes('/')) {
        for (const part of input.pattern.split('/').slice(0, -1)) {
          if (/[*?[\]{}()!+@]/.test(part)) break;
          prefix.push(part);
        }
      }
      const checkpoint = queryCheckpoint(options?.signal);
      const matches: string[] = [];
      const read = (path: string) =>
        trackRead(() =>
          withReadParent(path, (parent, name) => readAtAsync(parent, name, path, options?.signal)),
        );
      const unreadable = () => {};
      async function walk(path: string, parents: IgnoreScope[]): Promise<boolean> {
        // A directory's descendants begin with "name/", not "name". This order
        // makes DFS equal complete-path order (including a.ts before a/child.ts).
        const ordered = entries(path).sort((a, b) => {
          const ak = a.name + (a.kind === 'directory' ? '/' : ''),
            bk = b.name + (b.kind === 'directory' ? '/' : '');
          return ak < bk ? -1 : ak > bk ? 1 : 0;
        });
        const rules = input.respectIgnore
          ? await ignoreScope(path, ordered, parents, read, unreadable)
          : parents;
        for (const entry of ordered) {
          await checkpoint();
          const child = path ? `${path}/${entry.name}` : entry.name;
          const local = scope ? child.slice(scope.length + 1) : child;
          if (ignored(child, entry.kind === 'directory', rules)) continue;
          if (entry.kind === 'directory') {
            const parts = local.split('/');
            if (prefix.some((part, index) => index < parts.length && parts[index] !== part))
              continue;
            if (await walk(child, rules)) return true;
          } else if (entry.kind === 'file') {
            if (
              matcher.match(input.pattern.includes('/') ? local : entry.name) &&
              (input.after === undefined || child > input.after)
            ) {
              matches.push(child);
              if (matches.length > limit) return true;
            }
          }
        }
        return false;
      }
      const inherited = input.respectIgnore
        ? await ancestorIgnoreScopes(scope, read, unreadable)
        : { rules: [], excluded: false };
      if (!inherited.excluded) await walk(scope, inherited.rules);
      options?.signal?.throwIfAborted();
      check();
      return {
        paths: matches.slice(0, limit),
        next: matches.length > limit ? matches[limit - 1]! : null,
      };
    },
    async write(input) {
      return write(input);
    },
    async edit({ path, base, ...replacement }) {
      return editBatch({ path, base, replacements: [replacement] });
    },
    editBatch,
    async countEditBatch(input) {
      const budget = Math.min(max ?? Infinity, 2 * 1024 * 1024);
      if (input.base.size > budget) return;
      const original = withParent(input.path, (parent, name) => readAt(parent, name, input.path));
      const edit = composeEditBatch(input, budget, original);
      const total = exactFileLineCounts(edit.before, edit.after);
      if (!total) return undefined;
      // Bound total work for individual rows, reuse the exact same verified snapshot.
      if (
        Math.max(original.baseline.size, Buffer.byteLength(edit.after)) *
          input.replacements.length >
        budget
      )
        return total;
      const members = input.replacements.map((replacement) => {
        try {
          const single = composeEditBatch(
            { ...input, replacements: [replacement] },
            budget,
            original,
          );
          return exactFileLineCounts(single.before, single.after) ?? null;
        } catch {
          return null;
        }
      });
      return { ...total, members };
    },
    async list(input = {}) {
      if (
        input.afterName !== undefined &&
        (typeof input.afterName !== 'string' ||
          Buffer.byteLength(input.afterName) > 255 ||
          input.afterName.includes('/') ||
          input.afterName.includes('\0'))
      )
        fail('file_page_invalid');
      const limit = pageLimit(input.limit);
      const all = entries(input.path ?? '').filter(
        (entry) => !input.afterName || entry.name > input.afterName,
      );
      const selected = all.slice(0, limit);
      return { entries: selected, next: all.length > limit ? selected.at(-1)!.name : null };
    },
    async search(input, options) {
      options?.signal?.throwIfAborted();
      if (typeof input.text !== 'string' || !input.text || Buffer.byteLength(input.text) > 1024)
        fail('file_search_invalid');
      const scope = segments(input.path ?? '').join('/');
      const mode = input.mode ?? 'content';
      if (mode !== 'files' && mode !== 'content') fail('file_search_invalid');
      const binding = createHash('sha256')
        .update(
          JSON.stringify({
            ignoreVersion: 2,
            mode,
            path: scope,
            text: input.text,
            glob: input.glob ?? null,
            respectIgnore: input.respectIgnore === true,
          }),
        )
        .digest('hex');
      let after: string | undefined;
      if (input.after !== undefined) {
        try {
          if (typeof input.after !== 'string' || input.after.length > 32768)
            fail('file_page_invalid');
          const cursor = JSON.parse(Buffer.from(input.after, 'base64url').toString('utf8'));
          if (
            cursor.version !== 1 ||
            cursor.binding !== binding ||
            typeof cursor.path !== 'string' ||
            !Number.isSafeInteger(cursor.line) ||
            cursor.line < 1 ||
            cursor.line > 999999999999 ||
            segments(cursor.path).join('/') !== cursor.path ||
            !cursor.path ||
            (scope && cursor.path !== scope && !cursor.path.startsWith(`${scope}/`))
          )
            fail('file_page_invalid');
          after = `${cursor.path}\0${String(cursor.line).padStart(12, '0')}`;
        } catch {
          fail('file_page_invalid');
        }
      }
      const limit = input.limit === undefined ? undefined : pageLimit(input.limit);
      const contextLines = input.contextLines ?? 0;
      if (!Number.isSafeInteger(contextLines) || contextLines < 0 || contextLines > 10)
        fail('file_search_context_invalid');
      if (
        input.maxLineChars !== undefined &&
        (!Number.isSafeInteger(input.maxLineChars) || input.maxLineChars < 1)
      )
        fail('file_search_preview_invalid');
      if (input.respectIgnore !== undefined && typeof input.respectIgnore !== 'boolean')
        fail('file_search_filter_invalid');
      const matcher = input.glob === undefined ? undefined : compileFileGlob(input.glob);
      const matches: FileSearchMatch[] = [];
      const fileHits: { path: string; baseline: FileBaseline; firstMatchLine: number }[] = [];
      let checkedTextFiles = 0;
      const matchedBaselines = new Map<string, FileBaseline>();
      const skipped = { binary: 0, encoding: 0, ignored: 0, links: 0 };
      const samples: { path: string; reason: string }[] = [];
      const skip = (path: string, reason: keyof typeof skipped) => {
        skipped[reason]++;
        if (samples.length < 20) samples.push({ path, reason });
      };
      const checkpoint = queryCheckpoint(options?.signal);
      const key = (m: { path: string; line: number }) =>
        `${m.path}\0${String(m.line).padStart(12, '0')}`;
      const preview = (content: string) => {
        if (input.maxLineChars === undefined || content.length <= input.maxLineChars)
          return { content };
        // Do not split a UTF-16 surrogate pair in the preview.
        let end = input.maxLineChars;
        if (end > 0 && /[\uD800-\uDBFF]/.test(content[end - 1]!)) end--;
        return {
          content: content.slice(0, end),
          truncated: true as const,
          originalLength: content.length,
        };
      };
      const read = (path: string) =>
        trackRead(() =>
          withReadParent(path, (parent, name) => readAtAsync(parent, name, path, options?.signal)),
        );
      async function searchFile(path: string): Promise<boolean> {
        let snapshot: FileSnapshot;
        try {
          snapshot = await read(path);
        } catch (error) {
          if (
            error instanceof AgentError &&
            ['file_binary', 'file_encoding_invalid'].includes(error.code)
          ) {
            skip(path, error.code === 'file_binary' ? 'binary' : 'encoding');
            return false;
          }
          throw error;
        }
        checkedTextFiles++;
        // Keep at most the requested preceding lines, rather than a full-file line array.
        const preceding: {
          line: number;
          content: string;
          truncated?: true;
          originalLength?: number;
        }[] = [];
        let offset = 0;
        let index = 0;
        for (;;) {
          const pause = checkpoint();
          if (pause) await pause;
          const newline = snapshot.content.indexOf('\n', offset);
          const line = snapshot.content.slice(offset, newline === -1 ? undefined : newline);
          if (line.includes(input.text) && (!after || key({ path, line: index + 1 }) > after)) {
            if (mode === 'files') {
              matchedBaselines.set(path, snapshot.baseline);
              fileHits.push({ path, baseline: snapshot.baseline, firstMatchLine: index + 1 });
              return limit !== undefined && fileHits.length > limit;
            }
            const match: FileSearchMatch = { path, line: index + 1, ...preview(line) };
            if (contextLines) {
              match.before = [...preceding];
              match.after = [];
              let following = newline === -1 ? snapshot.content.length : newline + 1;
              for (let at = 0; at < contextLines && following < snapshot.content.length; at++) {
                const end = snapshot.content.indexOf('\n', following);
                match.after.push({
                  line: index + at + 2,
                  ...preview(snapshot.content.slice(following, end === -1 ? undefined : end)),
                });
                following = end === -1 ? snapshot.content.length : end + 1;
              }
            }
            matchedBaselines.set(path, snapshot.baseline);
            matches.push(match);
            if (limit !== undefined && matches.length > limit) return true;
          }
          if (mode === 'content' && contextLines) {
            preceding.push({ line: index + 1, ...preview(line) });
            if (preceding.length > contextLines) preceding.shift();
          }
          if (newline === -1) break;
          offset = newline + 1;
          index++;
        }
        return false;
      }
      async function walk(path: string, parents: IgnoreScope[]): Promise<boolean> {
        const all = entries(path);
        let unreadableIgnore = false;
        const rules = input.respectIgnore
          ? await ignoreScope(path, all, parents, read, (file, reason) => {
              skip(file, reason);
              unreadableIgnore = true;
            })
          : parents;
        const ordered = all.sort((a, b) => {
          const ak = a.name + (a.kind === 'directory' ? '/' : '');
          const bk = b.name + (b.kind === 'directory' ? '/' : '');
          return ak < bk ? -1 : ak > bk ? 1 : 0;
        });
        for (const entry of ordered) {
          await checkpoint();
          const child = path ? `${path}/${entry.name}` : entry.name;
          if (unreadableIgnore && entry.name === '.gitignore') continue;
          if (entry.kind === 'symlink' || entry.kind === 'other') {
            skip(child, 'links');
            continue;
          }
          if (ignored(child, entry.kind === 'directory', rules)) {
            skip(child, 'ignored');
            continue;
          }
          if (entry.kind === 'directory') {
            if (await walk(child, rules)) return true;
          } else {
            const local = scope ? child.slice(scope.length + 1) : child;
            if (matcher && !matcher.match(input.glob!.includes('/') ? local : entry.name)) continue;
            // Entire files before the continuation cannot contain a later result.
            if (
              after &&
              (child < after.split('\0')[0]! ||
                (mode === 'files' && child === after.split('\0')[0]!))
            )
              continue;
            if (await searchFile(child)) return true;
          }
        }
        return false;
      }
      if (!scope) await walk('', []);
      else {
        const kind = withParent(
          scope,
          (parent, name) =>
            io
              .listAt(parent)
              .find((entry) =>
                process.platform === 'win32'
                  ? entry.name.toLowerCase() === name.toLowerCase()
                  : entry.name === name,
              )?.kind,
        );
        if (!kind) fail('ENOENT');
        if (kind === 'directory') {
          const inherited = input.respectIgnore
            ? await ancestorIgnoreScopes(scope, read, skip)
            : { rules: [], excluded: false };
          if (inherited.excluded) skip(scope, 'ignored');
          else await walk(scope, inherited.rules);
        } else if (kind === 'file') {
          const name = scope.split('/').at(-1)!;
          if (
            (!after || mode !== 'files' || scope > after.split('\0')[0]!) &&
            (!matcher || matcher.match(name))
          )
            await searchFile(scope);
        } else fail('file_not_regular');
      }
      options?.signal?.throwIfAborted();
      check();
      const count = mode === 'files' ? fileHits.length : matches.length;
      const more = limit !== undefined && count > limit;
      const selected = more ? matches.slice(0, limit) : matches;
      const selectedFiles = more ? fileHits.slice(0, limit) : fileHits;
      const last =
        mode === 'files'
          ? selectedFiles.at(-1) && {
              path: selectedFiles.at(-1)!.path,
              line: selectedFiles.at(-1)!.firstMatchLine,
            }
          : selected.at(-1);
      const next = more
        ? Buffer.from(
            JSON.stringify({ version: 1, binding, path: last!.path, line: last!.line }),
          ).toString('base64url')
        : null;
      const incomplete = more || Object.values(skipped).some(Boolean);
      const feedback = [
        'This is literal text matching in the selected scope and filters. Even a complete scan does not prove call reachability, absence of other implementations, or absence of differently worded references.',
        ...(['|', '.*', '\\b'].some((marker) => input.text.includes(marker))
          ? [
              'The query contains pattern-like text (|, .* or \\b), but these characters are matched literally, not as OR, wildcards or word boundaries. Use separate literal queries when testing alternatives.',
            ]
          : []),
        ...(count === 0
          ? [
              'No literal match was found in the checked scope; this does not establish which implementation is active. Check the entry point/configuration or change the query or scope.',
            ]
          : []),
        ...(more
          ? [
              'More matches remain. Continue with next using the same query and filters; this page is not the complete search.',
            ]
          : []),
        ...(Object.values(skipped).some(Boolean)
          ? [
              'Some scope was not inspected; consult scope.skipped and samples before claiming absence.',
            ]
          : []),
      ].join(' ');
      return {
        query: {
          mode,
          path: scope,
          text: input.text,
          glob: input.glob ?? null,
          respectIgnore: input.respectIgnore === true,
          after: input.after ?? null,
          limit: limit ?? null,
          contextLines,
          maxLineChars: input.maxLineChars ?? null,
        },
        stats: {
          checkedTextFiles,
          matchedFiles: matchedBaselines.size,
          ...(mode === 'files'
            ? { returnedFiles: selectedFiles.length }
            : { matches: matches.length, returnedMatches: selected.length }),
        },
        files:
          mode === 'files'
            ? selectedFiles
            : [...new Set(selected.map((match) => match.path))].map((path) => ({
                path,
                baseline: matchedBaselines.get(path)!,
              })),
        ...(feedback ? { feedback } : {}),
        matches: selected,
        next,
        ...(more ||
        input.respectIgnore ||
        input.glob !== undefined ||
        Object.values(skipped).some(Boolean)
          ? {
              scope: {
                kind: 'current_page' as const,
                complete: !incomplete,
                skipped,
                samples,
                filters: { glob: input.glob ?? null, respectIgnore: input.respectIgnore === true },
              },
            }
          : {}),
      };
    },
    close() {
      if (!closing) {
        closed = true;
        closing = (async () => {
          await Promise.allSettled([...activeReads]);
          io.close();
        })();
      }
      return closing;
    },
  };
}
