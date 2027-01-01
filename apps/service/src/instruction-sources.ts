import { lstat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { AgentError } from '@kite-ai/agent';
import {
  type ContextSource,
  createKnowledgeReadScope,
  createProjectSources,
  type InstructionResume,
  instructionSnapshotKeys,
  instructionTarget,
  type SourceRequest,
} from '@kite-ai/agent/sources';
import type { Store } from '@kite-ai/agent/storage';

export type InstructionStore = (
  request: SourceRequest,
  capture: () => Promise<ContextSource[]>,
  snapshotKey: string,
  instructionRun?: Parameters<Store['sessionProjectInstructions']>[0]['instructionRun'],
) => Promise<ContextSource[]>;

async function exists(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new AgentError('context_source_unavailable');
  }
}

// Recovery uses the same lexical chain without observing the current filesystem.
function parentDirectories(root: string, target: string) {
  const local = relative(root, target);
  if (!local || isAbsolute(local) || local === '..' || local.startsWith('..' + sep)) return;
  let cursor = root;
  return local
    .split(sep)
    .slice(0, -1)
    .map((part) => {
      cursor = resolve(cursor, part);
      return cursor;
    });
}

export function instructionSources(options: {
  globalDirectory?: string;
  workspaceRoot?: string;
  rootIdentity?: string;
  epoch?: string;
  alternate?: boolean;
  store?: InstructionStore;
  tools: readonly string[];
}) {
  const root = options.workspaceRoot;
  const rootKey = instructionSnapshotKeys.root(root, options.rootIdentity);
  const knowledgeScope = createKnowledgeReadScope();
  const snapshots = new Map<string, Promise<ContextSource[]>>();
  const snapshot: InstructionStore = (request, capture, key) => {
    const id = JSON.stringify([request.sessionId, request.workspaceId, key]);
    let entry = snapshots.get(id);
    if (!entry) {
      entry = (options.store?.(request, capture, key) ?? capture()).catch((error) => {
        snapshots.delete(id);
        throw error;
      });
      snapshots.set(id, entry);
    }
    return entry;
  };
  const read = (request: SourceRequest, base: string, directory: string, global = false) =>
    createProjectSources({
      workspaceRoot: async () => base,
      knowledgeScope,
      directory,
      global,
      encodeInstructions: true,
    }).capture(request);

  // A binding owns the current Run window. Persistence is in the sealed
  // Model checkpoint and subsequent Tool receipts, not on every file snapshot.
  const runs = new Map<string, Map<string, ContextSource>>();
  const runKey = (r: SourceRequest) => JSON.stringify([r.sessionId, r.workspaceId, r.runId]);
  const directoryKey = (dir: string) =>
    instructionSnapshotKeys.directory(rootKey, relative(root!, dir));
  function confirm(request: SourceRequest, sources: readonly ContextSource[]) {
    const key = runKey(request);
    const current = runs.get(key) ?? new Map<string, ContextSource>();
    for (const item of sources) current.set(item.id, item);
    runs.set(key, current);
  }
  async function capture(
    request: SourceRequest,
    ids?: ReadonlySet<string>,
    resume?: InstructionResume,
  ) {
    const result: ContextSource[] = [];
    const global = options.globalDirectory;
    if (global)
      result.push(
        ...(await snapshot(
          request,
          async () => ((await exists(global)) ? read(request, global, global, true) : []),
          'global',
        )),
      );
    if (!root) return result;
    result.push(
      ...(await snapshot(
        request,
        () => read(request, root, root),
        instructionSnapshotKeys.workspace(rootKey, options.alternate),
      )),
    );
    if (result.some((item) => item.role === 'system')) return result;
    const key = runKey(request);
    if (
      !runs.has(key) &&
      resume &&
      request.runId &&
      options.store &&
      resume.epoch === (options.epoch ?? '0')
    ) {
      const dirs = new Set<string>();
      for (const { path, directory } of resume.targets) {
        const file = resolve(root, path);
        const parents = parentDirectories(root, file);
        if (!parents) continue;
        for (const parent of parents) dirs.add(directoryKey(parent));
        if (directory) dirs.add(directoryKey(file));
      }
      const saved = await options.store(request, async () => [], 'active', {
        id: request.runId,
        rootKey,
        epoch: resume.epoch,
        restore: resume.files,
        directories: [...dirs],
      });
      confirm(request, saved);
    }
    for (const source of runs.get(key)?.values() ?? []) {
      if (!ids || ids.has(source.id)) result.push(source);
    }
    return result;
  }

  // Called after schema checks and authorization, before the final dispatch fence.
  // No model request or historical tool input is a discovery capability.
  async function discover(request: SourceRequest, signal: AbortSignal) {
    const { definitionId, input, instructionEpoch } = request;
    signal.throwIfAborted();
    if (
      !root ||
      !request.runId ||
      (instructionEpoch !== undefined && instructionEpoch !== options.epoch) ||
      !options.tools.includes(definitionId)
    )
      return;
    const location = instructionTarget(definitionId, input);
    if (!location?.path || location.path.includes('\0')) return;
    const target = resolve(root, location.path);
    const directories = parentDirectories(root, target);
    if (!directories) return;
    for (const directory of directories) {
      const stat = await exists(directory);
      if (stat && !stat.isDirectory()) return;
    }
    if (location.kind !== 'write') {
      const stat = await exists(target);
      if (stat?.isSymbolicLink() || (location.kind === 'directory' && !stat?.isDirectory())) return;
      if (stat?.isDirectory()) directories.push(target);
    }
    if (!directories.length) return;
    const applicable: ContextSource[] = [];
    for (const dir of directories) {
      signal.throwIfAborted();
      applicable.push(
        ...(await snapshot(request, () => read(request, root, dir), directoryKey(dir))),
      );
    }
    signal.throwIfAborted();
    return { sources: applicable, activate: () => confirm(request, applicable) };
  }
  return { capture, discover, dispose: () => knowledgeScope.dispose() };
}
