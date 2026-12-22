import { parentPort, workerData } from 'node:worker_threads';
import type {
  NativeWorkspaceChangeScope,
  NativeWorkspaceChangeTarget,
} from '../src/workspace-changes-bridge';
import { githubFileUrl, listBranches, queryBranch, switchBranch } from './git';
import type {
  ExecutionRoot,
  GitWorkerInput,
  GitWorkerOutput,
  GitWorkspace,
} from './git-thread-protocol';
import { NativeProcessOwner } from './native-processes';
import { NativeWorkspaceChanges } from './workspace-changes';

const port = parentPort;
if (!port) throw Error('native_git_worker_requires_parent');
const send = (message: GitWorkerOutput) => port.postMessage(message);
const processes = new NativeProcessOwner();
let scope: NativeWorkspaceChangeScope | undefined;
let relatedScope: NativeWorkspaceChangeScope | undefined;
let workspaces = new Map<string, GitWorkspace>();
let nextRootId = 0;
let rootObservation = 0;
let stopping = false;
const rootReads = new Map<number, ReturnType<typeof Promise.withResolvers<ExecutionRoot>>>();
const publishOverview = () =>
  send({ kind: 'overview', rootObservation, scope, overview: changes.selectedOverview() });

function createChanges(side?: NativeWorkspaceChangeTarget) {
  return new NativeWorkspaceChanges(
    () => (side ? relatedScope : scope),
    (id) => workspaces.get(id),
    workerData.protectedRoots,
    processes,
    (event) => send({ kind: 'event', event }),
    {},
    async (scope, signal) => {
      signal.throwIfAborted();
      const id = ++nextRootId;
      const result = Promise.withResolvers<ExecutionRoot>();
      rootReads.set(id, result);
      const cancel = () => {
        send({ kind: 'cancelExecutionRoot', id });
        result.reject(Error('workspace_changes_stale'));
      };
      signal.addEventListener('abort', cancel, { once: true });
      send({ kind: 'executionRoot', id, scope, side });
      try {
        return await result.promise;
      } finally {
        rootReads.delete(id);
        signal.removeEventListener('abort', cancel);
      }
    },
    side ? undefined : publishOverview,
  );
}

const changes = createChanges();
const related = new Map<NativeWorkspaceChangeTarget, NativeWorkspaceChanges>();
function changeReader(side?: NativeWorkspaceChangeTarget) {
  if (!side) return changes;
  let reader = related.get(side);
  if (!reader) {
    // Keep one activity reader alongside the two explicit startup checkouts.
    if (side.startsWith('activity-')) {
      for (const [key, previous] of related) {
        if (!key.startsWith('activity-')) continue;
        previous.releaseSelection();
        related.delete(key);
      }
    }
    reader = createChanges(side);
    related.set(side, reader);
  }
  return reader;
}

async function run({
  command,
  rootObservation: observation,
  scope: current,
  relatedScope: currentRelated,
}: Extract<GitWorkerInput, { kind: 'command' }>) {
  if (stopping) throw Error('native_git_worker_closed');
  rootObservation = observation;
  scope = current;
  relatedScope = currentRelated;
  switch (command.method) {
    case 'projects':
      workspaces = new Map(command.workspaces.map((workspace) => [workspace.id, workspace]));
      changes.initializeProjects(command.warm ? command.workspaces : []);
      return;
    case 'selection.release':
      changes.releaseSelection(command.keepWatch);
      for (const reader of related.values()) reader.releaseSelection();
      return;
    case 'selection.invalidate':
      changes.invalidateExecutionRoot();
      for (const reader of related.values()) reader.invalidateExecutionRoot();
      publishOverview();
      return;
    case 'selection.prepare':
      await changes.prepareSelectedBranch();
      publishOverview();
      return;
    case 'selection.observe':
      publishOverview();
      return;
    case 'workspaceChanges.list':
      return changeReader(command.side).list(command, true);
    case 'workspaceChanges.detail':
      if (command.side && !related.has(command.side)) throw Error('workspace_changes_stale');
      return changeReader(command.side).detail(
        command.readId,
        command.changeId,
        command.listReadId,
      );
    case 'workspaceChanges.lineStats':
      if (command.side && !related.has(command.side)) throw Error('workspace_changes_stale');
      return changeReader(command.side).lineStats(command.readId);
    case 'workspaceChanges.close':
      (command.side ? related.get(command.side) : changes)?.close(command.readId);
      return;
    case 'branch.list':
      return listBranches(command.path, processes);
    case 'branch.query':
      return queryBranch(command.path, processes);
    case 'branch.switch':
      return switchBranch(command.path, command.target, command.expected, processes);
    case 'github.url':
      return githubFileUrl(command.path, processes);
    case 'shutdown':
      stopping = true;
      changes.releaseSelection();
      changes.releaseProjects();
      for (const reader of related.values()) reader.releaseSelection();
      await processes.close();
      return;
  }
}

port.on('message', (message: GitWorkerInput) => {
  if (message.kind === 'executionRoot') {
    const pending = rootReads.get(message.id);
    if (message.root) pending?.resolve(message.root);
    else pending?.reject(Error(message.error ?? 'workspace_changes_unavailable'));
    return;
  }
  const { id } = message;
  void run(message).then(
    (result) => {
      if (id !== undefined) send({ kind: 'result', id, result });
      if (message.command.method === 'shutdown') port.close();
    },
    (error: unknown) => {
      if (id !== undefined)
        send({ kind: 'result', id, error: error instanceof Error ? error.message : String(error) });
    },
  );
});
