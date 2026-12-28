import { expect } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentClient, CallerCommandRequest, Command, Run } from '@kite-ai/client';
import { canonicalCallerCommandRequest } from '@kite-ai/client';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { callerTextDigest, NativeCallerJournal } from '../../electron/caller-journal';
import type { NativeCaller } from '../../electron/native-caller';
import type { NativeState } from '../../src/native-bridge';
import type { NativeBrowserRestoreScope } from '../../src/native-browser-bridge';
import { memoryPrivateData } from '../private-data.fixture';
import { getSelectionPermissions } from '../selection-permissions.fixture';

export function emptyWorkspacePage(snapshotCursor: string) {
  return {
    storeId: 'store',
    snapshotCursor,
    highWaterSeq: '0',
    upperSeq: '0',
    nextAfterSeq: null,
    items: [],
  };
}

export function client() {
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    serverInfo: { storeId: 'store', subjectId: 'local-user', capabilities: [] },
    getSelectionPermissions,
    connect: async () => ({}),
    verifyConnection: async () => ({ dataAvailability: 'available' }),
    async observe({ signal }: { signal: AbortSignal }) {
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
    },
    async getView(id: string) {
      return {
        storeId: 'store',
        snapshotCursor: '0',
        session: {
          id,
          workspaceId: 'w',
          rootSessionId: id,
          parentSessionId: null,
          title: id,
          nextSeq: '0',
          contextSelectionId: 'selection',
          controlRevision: '0',
          deletedAt: null,
        },
        runs: [],
        executions: [],
        messages: [],
      };
    },
    listWorkspaces: async () => [],
    listWorkspaceDirectory: async () => emptyWorkspacePage('0'),
    listAllWorkspaces: async () => [],
    listAllSessions: async () => [],
    listSessions: async () => [],
    disposeNetwork() {},
    startRun: async () => {
      writes++;
    },
  } as unknown as AgentClient & { writes: number };
}
export async function waitForCallerState(
  caller: NativeCaller,
  predicate: (state: NativeState) => boolean,
) {
  const deadline = Date.now() + 1000;
  while (!predicate(caller.state())) {
    if (Date.now() >= deadline) throw Error('native_state_observation_deadline');
    await Bun.sleep(1);
  }
}

export async function attachAndSelectSession(caller: NativeCaller, sessionId: string) {
  await caller.invoke({ method: 'attach' });
  const { generation } = caller.state();
  await caller.invoke({ method: 'select', generation, sessionId });
  // A recent-history preview may be returned before Main permits reads and input.
  await waitForCallerState(
    caller,
    (state) =>
      state.generation === generation &&
      state.selection?.session.id === sessionId &&
      !state.selection.viewLoading &&
      !state.selection.permissionUnavailable,
  );
  return caller.state();
}

// The original Main predicates are the authority baseline for the narrow accessor.
export function legacyBrowserScope(
  state: NativeState,
  kind: 'presentation' | 'input',
): NativeBrowserRestoreScope | undefined {
  const view = state.selection;
  if (
    !view ||
    view.session.parentSessionId ||
    (kind === 'presentation'
      ? state.backgroundUnavailable ||
        view.session.deletedAt !== null ||
        (view.permissionUnavailable && view.viewLoading !== true)
      : view.permissionUnavailable || view.viewLoading)
  )
    return undefined;
  return {
    storeId: view.storeId,
    sessionId: view.session.id,
    generation: state.generation,
    viewSelection: view.viewSelection ?? view.viewGeneration,
  };
}
export function expectLegacyBrowserScope(caller: NativeCaller) {
  const state = caller.state();
  for (const kind of ['presentation', 'input'] as const)
    expect(caller.browserScope(kind)).toEqual(legacyBrowserScope(state, kind));
}

export function authority() {
  const frame = { url: pathToFileURL(join(tmpdir(), 'native', 'index.html')).href };
  const contents = { mainFrame: frame };
  return {
    window: { isDestroyed: () => false, webContents: contents } as unknown as BrowserWindow,
    event: { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent,
    frame,
  };
}

export async function ordinaryJournal(
  kind: 'run.start' | 'input.steer' | 'input.follow_up' = 'run.start',
) {
  const port = client();
  const common = {
    kind,
    commandId: 'public-input',
    expectedStoreId: 'store',
    content: 'New task: 完整🙂e\r\n原输入',
  };
  const request: CallerCommandRequest =
    kind === 'input.steer'
      ? { ...common, kind, targetRunId: 'original-run', contextSelectionId: 'selection' }
      : kind === 'input.follow_up'
        ? { ...common, kind, afterRunId: 'original-run', contextSelectionId: 'selection' }
        : { ...common, kind };
  const command = {
    id: request.commandId,
    kind,
    sessionId: 's',
    originStoreId: 'store',
    subjectId: 'local-user',
    requestDigest: callerTextDigest(canonicalCallerCommandRequest(request)),
    status: 'applied',
    cancelRequestedAt: null,
    receipt: {
      outcome: 'human_input_applied',
      businessCommandId: 'business',
      sourceCommandId: 'business',
      runId: 'business-run',
    },
  } as Command;
  const business = {
    ...command,
    id: 'business',
    kind: 'input.follow_up',
    receipt: { runId: 'business-run' },
  } as Command;
  const run = {
    id: 'business-run',
    sessionId: 's',
    originStoreId: 'store',
    originCommandId: 'business',
    rootWorkCommandId: 'business',
    status: 'completed',
    isActive: false,
  } as Run;
  const reads: string[] = [];
  port.getCommand = async (id) => {
    reads.push(`command:${id}`);
    if (id === request.commandId) return structuredClone(command);
    if (id === business.id) return structuredClone(business);
    throw Error('unexpected_command_read');
  };
  port.getRun = async (id) => {
    reads.push(`run:${id}`);
    if (id === 'original-run') return { ...run, id, originCommandId: 'earlier-business' };
    if (id === run.id) return structuredClone(run);
    throw Error('unexpected_run_read');
  };
  port.getExecution = async (id) => {
    reads.push(`execution:${id}`);
    if (id !== 'processing-model') throw Error('unexpected_execution_read');
    return {
      id,
      kind: 'model',
      status: 'succeeded',
      sessionId: 's',
      originStoreId: 'store',
      runId: run.id,
    } as Awaited<ReturnType<AgentClient['getExecution']>>;
  };
  let writes = 0;
  for (const method of ['startRun', 'steer', 'followUp', 'cancelCommand', 'cancelExecution'])
    Object.assign(port, {
      [method]: async () => {
        writes++;
        throw Error('lookup_must_not_write');
      },
    });
  const data = memoryPrivateData();
  const prepared = await new NativeCallerJournal(port, data).prepare('s', request);
  reads.length = 0;
  return {
    port,
    request,
    command,
    business,
    run,
    reads,
    data,
    prepared,
    // Reopen the journal: the saved original request grants no first POST authority.
    journal: new NativeCallerJournal(port, data),
    writes: () => writes,
  };
}
export async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return 'success';
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).message;
  }
}
