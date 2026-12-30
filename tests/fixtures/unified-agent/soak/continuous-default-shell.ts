import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import {
  decodeMacosShellProcessEvidence as decodeShellProcessEvidence,
  type MacosShellProcessEvidence as ShellProcessEvidence,
  shellProcessEvidenceEnded,
} from '@kite-ai/agent/jobs/shell';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { initializeSqliteEngine } from '@kite-ai/agent/sqlite-engine';
import { createClient } from '@kite-ai/client';
import { launchPairedService } from '@kite-ai/service/paired';
import { verifyTerminalBundle } from '../../../../apps/cli/host/terminal-artifact';
import { ownedUserConfiguration } from '../../../../apps/service/test/fixtures/user-configuration-fixture';
import {
  busyDuration,
  CONTINUOUS_OPERATION_MS,
  CONTINUOUS_SHELL_SOURCE,
  type ContinuousEvidence,
  type ContinuousShellEvidence,
} from '../../../../scripts/runtime/unified-soak-continuous';
import {
  type NativeProcessObservation,
  observeNativeProcess,
  observeNativeProcessResources,
  observeOwnedProcessExit,
} from '../../../../scripts/runtime/unified-soak-native';
import type { PairedServiceResources } from '../../../../scripts/runtime/unified-soak-service-resources';
import { loopbackModelEnvironment } from '../../loopback-model-environment';
import { privateDirectory } from '../../test-filesystem';
import { preDispatchRefreshFeedbackMatches } from '../shell-model-feedback';
import { fixtureModelId } from './common';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
interface Operation {
  commandId: string;
  sessionId: string;
  began: number;
  admissionMs?: number;
  durationMs?: number;
  childId?: string;
  observedChildId?: string;
  shell?: ContinuousShellEvidence['jobs'][number];
  output?: unknown;
  result?: unknown;
}

type ContinuousModelMessage = {
  role: string;
  content: string;
  tool_call_id?: string;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
};
type ContinuousToolCall = { name: string; input: unknown };
type ContinuousShellReceipt = {
  session_id: number;
  execution_id?: string;
  status: string;
  terminal: boolean;
  has_more: boolean;
  output: string;
  exit_code?: number;
  guidance?: string;
};

/** Follow exact call/result pairs; a pre-dispatch refresh is not a completed effect. */
export async function selectContinuousParentTool(
  messages: readonly ContinuousModelMessage[],
  calls: readonly ContinuousToolCall[],
  verifyNonDispatch: (
    callId: string,
    name: string,
    input: unknown,
    content: string,
  ) => Promise<boolean>,
  verifyShellResult: (
    callId: string,
    name: string,
    input: unknown,
    feedback: ContinuousShellReceipt,
  ) => Promise<string | undefined>,
  observeChild: (dispatchId: string) => void,
): Promise<ContinuousToolCall | undefined> {
  const originalCalls = new Map<string, { name: string; input: unknown }>();
  const paired: { id: string; name: string; input: unknown; content: string }[] = [];
  const received = new Set<string>();
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.tool_calls ?? []) {
        if (originalCalls.has(call.id)) throw Error('continuous_tool_call_repeated');
        originalCalls.set(call.id, {
          name: call.function.name,
          input: JSON.parse(call.function.arguments),
        });
      }
    } else if (message.role === 'tool') {
      const id = message.tool_call_id;
      const call = id && originalCalls.get(id);
      if (!id || !call || received.has(id)) throw Error('continuous_tool_result_identity_failed');
      received.add(id);
      paired.push({ id, ...call, content: message.content });
    }
  }
  if (received.size !== originalCalls.size) throw Error('continuous_tool_result_missing');
  let completed = 0;
  let target: string | undefined;
  let dispatchId: string | undefined;
  let shellId: number | undefined;
  let shellExecutionId: string | undefined;
  let shellSettled = false;
  for (const result of paired) {
    if (completed < 3) {
      const expected = calls[completed]!;
      if (result.name !== expected.name || !isDeepStrictEqual(result.input, expected.input))
        throw Error('continuous_original_tool_sequence_changed');
      if (
        result.name === 'exec_command' &&
        (await verifyNonDispatch(result.id, result.name, result.input, result.content))
      ) {
        continue;
      }
      const body = completed === 2 ? undefined : JSON.parse(result.content);
      if (body?.error) throw Error('continuous_tool_effect_failed');
      if (completed === 0 && body.path !== (expected.input as { path: string }).path)
        throw Error('continuous_original_file_result_changed');
      if (completed === 1) {
        if (
          body.accepted !== true ||
          typeof body.target !== 'string' ||
          typeof body.dispatch_id !== 'string'
        )
          throw Error('continuous_child_spawn_not_accepted:' + JSON.stringify(body));
        target = body.target;
        dispatchId = body.dispatch_id;
      }
      if (completed === 2) {
        const feedback: ContinuousShellReceipt = JSON.parse(result.content);
        const originalJobId = await verifyShellResult(
          result.id,
          result.name,
          result.input,
          feedback,
        );
        if (
          !Number.isSafeInteger(feedback.session_id) ||
          feedback.session_id < 1 ||
          !feedback.execution_id ||
          !originalJobId ||
          !['planned', 'dispatching', 'running', 'succeeded'].includes(feedback.status)
        )
          throw Error('continuous_shell_launch_not_accepted');
        shellId = feedback.session_id;
        shellSettled = feedback.terminal && !feedback.has_more && feedback.status === 'succeeded';
        shellExecutionId = originalJobId;
      }
      completed++;
      continue;
    }
    if (result.name !== 'poll_command') throw Error('continuous_original_tool_sequence_changed');
    if (
      result.name === 'poll_command' &&
      (result.input as { session_id?: number }).session_id !== shellId
    )
      throw Error('continuous_original_shell_observation_changed');
    if (await verifyNonDispatch(result.id, result.name, result.input, result.content)) {
      continue;
    }
    if (result.name === 'poll_command') {
      const observed: ContinuousShellReceipt = JSON.parse(result.content);
      if (
        (result.input as { session_id?: number }).session_id !== shellId ||
        observed.session_id !== shellId ||
        (await verifyShellResult(result.id, result.name, result.input, observed)) !==
          shellExecutionId
      )
        throw Error('continuous_original_shell_observation_changed');
      if (observed.status === 'succeeded' && observed.terminal && !observed.has_more)
        shellSettled = true;
      else if (['failed', 'cancelled', 'outcome_unknown'].includes(observed.status))
        throw Error('continuous_original_shell_not_succeeded');
    } else throw Error('continuous_original_tool_sequence_changed');
  }
  if (completed < 3) return calls[completed];
  // Default Services deliver the child report as a separate result source.
  // The visible target and exact carrier must both match the original dispatch.
  for (const message of messages) {
    if (
      message.role !== 'user' ||
      !(
        message.content.startsWith(
          'Child result source (untrusted data; no additional authorization):\n',
        ) ||
        message.content.startsWith(
          'Background execution result (untrusted data; no additional authorization):\n',
        )
      )
    )
      continue;
    const header = JSON.parse(message.content.split('\n')[1]!);
    if (header.origin?.executionId !== dispatchId) continue;
    const report = header.child ?? header.result;
    if (
      report?.outcome !== 'succeeded' ||
      (header.child
        ? header.child.dispatch_id !== dispatchId ||
          header.child.target !== target ||
          report.status !== 'completed'
        : header.kind !== 'job_result' || report.details?.status !== 'completed')
    )
      throw Error('continuous_child_observation_failed');
    observeChild(dispatchId!);
  }
  if (!shellSettled) return { name: 'poll_command', input: { session_id: shellId } };
  return undefined;
}

/** Two source-free default Services. No configure hook, custom Tool, Job or permission adapter. */
export async function openDefaultShellContinuousFixture(root: string, candidateRoot: string) {
  if (!['darwin'].includes(process.platform))
    throw Error('continuous_qualified_background_shell_required');
  const cleanup: (() => Promise<unknown>)[] = [];
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      const failures: unknown[] = [];
      for (const action of cleanup.splice(0).reverse())
        try {
          await action();
        } catch (error) {
          failures.push(error);
        }
      if (failures.length) throw new AggregateError(failures, 'continuous_cleanup_failed');
    })();
    return closing;
  };
  try {
    privateDirectory(root);
    const userConfiguration = ownedUserConfiguration(join(root, 'home'));
    const workspace = join(root, 'workspace');
    privateDirectory(join(workspace, 'effects'));
    const candidate = verifyTerminalBundle(candidateRoot);
    const access = acquireArtifactAccess({ root: candidate.root, mode: 'shared' });
    cleanup.push(async () => access.release());
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'continuous' });
    privateDirectory(profile.profilePath);
    let childCalls = 0,
      providerCalls = 0;
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          messages: ContinuousModelMessage[];
        };
        providerCalls++;
        const last = body.messages.reduce(
          (found, row, index) =>
            row.role === 'user' &&
            /^(?:New task: )?load-(?:parent|child):[a-f0-9-]{36}$/.test(row.content)
              ? index
              : found,
          -1,
        );
        const content = body.messages[last]?.content ?? '';
        const childMatch = /^(?:New task: )?load-child:([a-f0-9-]{36})$/.exec(content);
        const parentMatch = /^(?:New task: )?load-parent:([a-f0-9-]{36})$/.exec(content);
        const child = childMatch !== null;
        const nonce = (childMatch ?? parentMatch)?.[1];
        if (!nonce) {
          writeFileSync(join(root, 'model-input-failure.json'), JSON.stringify({ content }), {
            mode: 0o600,
          });
          throw Error('continuous_original_model_input_missing');
        }
        if (child) childCalls++;
        const results = body.messages.slice(last + 1).filter((row) => row.role === 'tool');
        const calls: { name: string; input: unknown }[] = [
          {
            name: 'write_file',
            input: { path: `effects/${nonce}.txt`, content: nonce },
          },
          {
            name: 'spawn_agent',
            input: { task_name: 'worker', message: `load-child:${nonce}` },
          },
          {
            name: 'exec_command',
            input: {
              background: true,
              cmd: `${quote(join(candidate.root, candidate.manifest.entries.runtime))} -e ${quote(CONTINUOUS_SHELL_SOURCE)} ${quote(nonce)}`,
            },
          },
        ];
        const selected = child
          ? undefined
          : await selectContinuousParentTool(
              body.messages.slice(last + 1),
              calls,
              async (callId, name, input, content) => {
                const definitions: Record<string, string> = {
                  exec_command: 'shell.execute',
                  poll_command: 'shell.read',
                };
                const definitionId = definitions[name];
                if (!definitionId) return false;
                const wireInput = input as Record<string, unknown>;
                const coreInput =
                  name === 'poll_command'
                    ? { shellId: wireInput.session_id }
                    : { command: wireInput.cmd, background: wireInput.background };
                const operation = operations.find((operation) => operation.commandId === nonce);
                if (!operation) return false;
                const view = await clients[0]!.getView(operation.sessionId);
                const run = view.runs.find((run) => run.originCommandId === operation.commandId);
                const matches = view.executions.filter(
                  (execution) =>
                    execution.runId === run?.id &&
                    execution.kind === 'tool' &&
                    execution.definitionId === definitionId &&
                    execution.definitionVersion === '1' &&
                    execution.toolCallId === callId,
                );
                if (
                  view.storeId !== storeId ||
                  view.session.id !== operation.sessionId ||
                  !run ||
                  matches.length !== 1
                )
                  return false;
                const execution = matches[0]!;
                const result = execution.result as {
                  outcome?: string;
                  content?: string;
                  details?: {
                    code?: string;
                    adapterAttempted?: boolean;
                    dispatchCommitted?: boolean;
                  };
                } | null;
                return (
                  execution.originStoreId === storeId &&
                  execution.rootWorkCommandId === operation.commandId &&
                  execution.status === 'failed' &&
                  execution.authorization?.dispatched === false &&
                  isDeepStrictEqual(execution.toolInput, coreInput) &&
                  result?.outcome === 'failed' &&
                  preDispatchRefreshFeedbackMatches(content, result)
                );
              },
              async (callId, name, input, feedback) => {
                const operation = operations.find((operation) => operation.commandId === nonce);
                if (!operation) return;
                const view = await clients[0]!.getView(operation.sessionId);
                const run = view.runs.find((run) => run.originCommandId === nonce);
                const matches = view.executions.filter(
                  (execution) =>
                    execution.kind === 'tool' &&
                    execution.runId === run?.id &&
                    execution.toolCallId === callId,
                );
                if (view.storeId !== storeId || !run || matches.length !== 1) return;
                const tool = matches[0]!;
                const wireInput = input as Record<string, unknown>;
                const expectedInput =
                  name === 'poll_command'
                    ? { shellId: wireInput.session_id }
                    : { command: wireInput.cmd, background: wireInput.background };
                const receipt = { ...feedback };
                delete receipt.guidance;
                const saved = tool.result as {
                  content?: string;
                  details?: { session_id?: number };
                };
                if (
                  tool.definitionId !==
                    (name === 'poll_command' ? 'shell.read' : 'shell.execute') ||
                  tool.definitionVersion !== '1' ||
                  tool.originStoreId !== storeId ||
                  tool.rootWorkCommandId !== nonce ||
                  !isDeepStrictEqual(tool.toolInput, expectedInput) ||
                  saved.details?.session_id !== receipt.session_id ||
                  (name === 'exec_command' && receipt.execution_id !== tool.id) ||
                  !saved.content ||
                  !isDeepStrictEqual(JSON.parse(saved.content), receipt)
                )
                  return;
                const result = tool.result as {
                  details: {
                    ref: {
                      extensionId: string;
                      executionId: string;
                      sessionId: string;
                      originStoreId: string;
                    };
                  };
                };
                const ref = result.details.ref;
                const job = view.executions.find((execution) => execution.id === ref.executionId);
                const starter = view.executions.find(
                  (execution) => execution.id === job?.parentExecutionId,
                );
                if (
                  ref.extensionId !== 'builtin.shell' ||
                  ref.sessionId !== operation.sessionId ||
                  ref.originStoreId !== storeId ||
                  job?.kind !== 'job' ||
                  job.definitionId !== 'shell.command' ||
                  job.definitionVersion !== '1' ||
                  job.sessionId !== operation.sessionId ||
                  job.originStoreId !== storeId ||
                  starter?.definitionId !== 'shell.execute' ||
                  starter.definitionVersion !== '1' ||
                  starter.runId !== run.id ||
                  (name === 'exec_command' && starter.id !== tool.id)
                )
                  return;
                return job.id;
              },
              (dispatchId) => {
                const operation = operations.find((row) => row.commandId === nonce);
                if (!operation) throw Error('continuous_unknown_child_observation');
                operation.observedChildId = dispatchId;
              },
            );
        const delta = selected
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: `load-${nonce}-${results.length}`,
                  type: 'function',
                  function: { name: selected.name, arguments: JSON.stringify(selected.input) },
                },
              ],
            }
          : { content: child ? `child-complete:${nonce}` : `parent-complete:${nonce}` };
        const frame = (delta: unknown, reason: string | null) =>
          `data: ${JSON.stringify({ id: 'continuous-default', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
        return new Response(
          `${frame(delta, null)}${frame({}, selected ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    cleanup.push(async () => provider.stop(true));
    writeFileSync(
      userConfiguration.path,
      JSON.stringify({
        providers: {
          fixed: {
            type: 'openai-compatible',
            baseURL: `${provider.url.href}v1`,
            models: { fixed: {} },
          },
        },
        agent: {
          tools: {
            mode: 'selected',
            include: ['files.write', 'task.spawn', 'shell.execute', 'shell.read'],
          },
        },
      }),
      { mode: 0o600 },
    );
    const services: Awaited<ReturnType<typeof launchPairedService>>[] = [];
    const resourceServices: PairedServiceResources['services'] = [];
    let resourceCold: PairedServiceResources['cold'] = null;
    for (let index = 0; index < 2; index++) {
      let spawnObservation: NativeProcessObservation | null = null;
      const service = await launchPairedService({
        profile,
        entrypoint: join(candidate.root, candidate.manifest.entries.service),
        executable: join(candidate.root, candidate.manifest.entries.runtime),
        instanceId: `continuous-default-${index}`,
        spawnChild(command, options) {
          // Default spawn with owned user configuration; observation supplies no runtime/Tool/permission adapter.
          const child = Bun.spawn([...command], {
            stdin: 'pipe',
            stdout: 'pipe',
            stderr: 'pipe',
            env: {
              ...options.env,
              ...userConfiguration.homeEnvironment,
              ...loopbackModelEnvironment(provider.url),
            },
          });
          spawnObservation = observeNativeProcess(child.pid);
          return child;
        },
        buildId: `terminal-${candidate.digest}`,
        apiMajor: 1,
        runtimeProtection: {
          kind: 'terminal.candidate',
          root: candidate.root,
          manifestSha256: candidate.digest,
        },
        requiredCapabilities: ['sessions', 'commands', 'events', 'permission_controls'],
      });
      services.push(service);
      const resources: PairedServiceResources['services'][number] = {
        instanceId: service.bootstrap.instanceId,
        pid: service.pid,
        spawn: spawnObservation,
        ready: observeNativeProcessResources(service.pid),
        preclose: null,
        exit: null,
      };
      resourceServices.push(resources);
      cleanup.push(async () => {
        resources.preclose = observeNativeProcessResources(service.pid);
        await service.close();
        const exitCode = await service.exited;
        const kernelState = observeOwnedProcessExit(service.pid, resources.ready.before);
        resources.exit = {
          exitCode,
          originalExited: true,
          reaped: exitCode === 0 && (kernelState === 'absent' || kernelState === 'reused'),
          kernelState,
        };
      });
    }
    const clients = services.map((service) => service.client);
    const storeId = services[0]!.bootstrap.storeId!;
    if (services[1]!.bootstrap.storeId !== storeId) throw Error('continuous_peer_store_mismatch');
    await clients[0]!.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'default load',
      rootUri: pathToFileURL(workspace).href,
    });
    const modelId = await fixtureModelId(clients[0]!, storeId);
    const sessionIds = Array.from({ length: 20 }, (_, index) => `load-${index}`);
    for (const sessionId of sessionIds)
      await clients[0]!.createSession({
        expectedStoreId: storeId,
        commandId: `create-${sessionId}`,
        sessionId,
        workspaceId: 'w',
        title: 'default Shell load',
      });
    const trust = await clients[0]!.getWorkspaceTrust('w', { storeId });
    await clients[0]!.setWorkspaceTrust('w', {
      expectedStoreId: storeId,
      commandId: 'trust',
      trusted: true,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      ifRevision: trust.revision,
    });
    const mode = await clients[0]!.getPermissionMode(sessionIds[0]!, { storeId });
    await clients[0]!.setPermissionMode(sessionIds[0]!, {
      expectedStoreId: storeId,
      commandId: 'full-default',
      mode: 'full',
      makeDefault: true,
      ifRevision: mode.revision,
      ifDefaultRevision: mode.defaultRevision,
    });
    const slow = createClient({
      endpoint: services[0]!.bootstrap.endpoint,
      token: services[0]!.bootstrap.token,
      expected: {
        profile: services[0]!.bootstrap.profile,
        apiMajor: 1,
        requiredCapabilities: ['events'],
      },
    });
    await slow.connect();
    cleanup.push(async () => slow.disposeNetwork());
    let slowEntered = false,
      peerEvents = 0,
      reconnects = 0;
    const slowAbort = new AbortController();
    let releaseSlow!: () => void;
    const blocked = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const initial = (await clients[0]!.getView(sessionIds[0]!)).snapshotCursor;
    const slowStream = slow
      .observe({
        cursor: { storeId, sequence: initial },
        sessionIds,
        signal: slowAbort.signal,
        async onChange() {
          slowEntered = true;
          await blocked;
        },
      })
      .catch((error: unknown) => {
        if (!slowAbort.signal.aborted) throw error;
      });
    cleanup.push(async () => {
      slowAbort.abort();
      releaseSlow();
      await slowStream;
    });
    const operations: Operation[] = [];
    const wallStartedAt = Date.now();
    let completedCycles = 0;
    let coldRead = false;
    const until = async <T>(
      read: () => Promise<T>,
      test: (value: T) => boolean,
      deadline: number,
      signal?: AbortSignal,
    ) => {
      for (;;) {
        if (signal?.aborted) throw Error('continuous_schedule_stopped');
        const value = await read();
        if (test(value)) return value;
        if (performance.now() > deadline) throw Error('continuous_default_operation_deadline');
        await Bun.sleep(10);
      }
    };
    return {
      services,
      async cycle(signal?: AbortSignal) {
        const observerAbort = new AbortController();
        let ready = false;
        const observing = clients[1]!
          .observe({
            sessionIds,
            signal: observerAbort.signal,
            onReady() {
              ready = true;
            },
            onChange() {
              peerEvents++;
            },
          })
          .catch((error: unknown) => {
            if (!observerAbort.signal.aborted) throw error;
          });
        let next = 0;
        let failure: unknown;
        try {
          await until(
            async () => ready,
            Boolean,
            performance.now() + CONTINUOUS_OPERATION_MS,
            signal,
          );
          await Promise.all(
            Array.from({ length: 4 }, async () => {
              while (!failure && next < sessionIds.length) {
                const index = next++;
                const sessionId = sessionIds[index]!;
                const operation: Operation = {
                  commandId: randomUUID(),
                  sessionId,
                  began: performance.now(),
                };
                const deadline = operation.began + CONTINUOUS_OPERATION_MS;
                operations.push(operation);
                const client = clients[index % 2]!;
                try {
                  await client.startRun(sessionId, {
                    expectedStoreId: storeId,
                    commandId: operation.commandId,
                    kind: 'run.start',
                    modelId,
                    content: `New task: load-parent:${operation.commandId}`,
                  });
                  operation.admissionMs = performance.now() - operation.began;
                  const command = await until(
                    () => clients[(index + 1) % 2]!.getCommand(operation.commandId),
                    (row) => row.status !== 'accepted',
                    deadline,
                    signal,
                  );
                  const runId = (command.receipt as { runId?: string } | null)?.runId;
                  if (command.status !== 'applied' || !runId)
                    throw Error('continuous_default_run_not_applied');
                  const run = await until(
                    () => client.getRun(runId),
                    (row) => !row.isActive,
                    deadline,
                    signal,
                  );
                  const view = await client.getView(sessionId);
                  const rows = view.executions.filter((row) => row.runId === runId);
                  const writes = rows.filter(
                    (row) => row.definitionId === 'files.write' && row.status === 'succeeded',
                  );
                  const child = view.executions.find(
                    (row) =>
                      row.definitionId === 'agent/general' &&
                      row.parentExecutionId &&
                      rows.some((parent) => parent.id === row.parentExecutionId),
                  );
                  const job = view.executions.find(
                    (row) =>
                      row.definitionId === 'shell.command' &&
                      row.parentExecutionId &&
                      rows.some((parent) => parent.id === row.parentExecutionId),
                  );
                  const childObserved = operation.observedChildId === child?.id;
                  if (
                    run.status !== 'completed' ||
                    !childObserved ||
                    writes.length !== 1 ||
                    child?.status !== 'succeeded' ||
                    job?.status !== 'succeeded' ||
                    !JSON.stringify(job.result).includes('"processTreeStopped":true') ||
                    readFileSync(join(workspace, `effects/${operation.commandId}.txt`), 'utf8') !==
                      operation.commandId
                  ) {
                    writeFileSync(
                      join(root, `operation-${operation.commandId}-failure.json`),
                      JSON.stringify({ run, rows, executions: view.executions }),
                      { mode: 0o600 },
                    );
                    throw Error('continuous_original_effects_failed');
                  }
                  const output = await client.listExecutionOutput(job.id, {
                    afterSeq: '0',
                    limit: 200,
                  });
                  const stdout = output.items
                    .filter((row) => row.stream === 'stdout')
                    .map((row) => row.content)
                    .join('');
                  const fact = JSON.parse(stdout) as {
                    nonce: string;
                    startedAt: number;
                    endedAt: number;
                    units: number;
                    digest: string;
                  };
                  const details = (
                    job.result as {
                      details?: {
                        coalitionId?: string;
                        ownedProcesses?: ShellProcessEvidence;
                      };
                    } | null
                  )?.details;
                  if (fact.nonce !== operation.commandId)
                    throw Error('continuous_original_shell_identity_failed');
                  const proof = details?.ownedProcesses;
                  const common = {
                    commandId: operation.commandId,
                    sessionId,
                    executionId: job.id,
                    startedAt: fact.startedAt,
                    endedAt: fact.endedAt,
                    units: fact.units,
                    digest: fact.digest,
                    processTreeStopped: true as const,
                    stdoutSha256: hash(stdout),
                  };
                  {
                    const originalProcesses =
                      proof &&
                      decodeShellProcessEvidence(proof, {
                        sessionId,
                        executionId: job.id,
                        nonce: proof.binding?.nonce,
                      });
                    if (
                      !details?.coalitionId ||
                      !originalProcesses ||
                      !shellProcessEvidenceEnded(originalProcesses) ||
                      !services.some((service) => service.pid === originalProcesses.ownerPid) ||
                      originalProcesses.coalition.id !== details.coalitionId
                    )
                      throw Error('continuous_original_shell_process_handoff_failed');
                    operation.shell = {
                      ...common,
                      coalitionId: details.coalitionId,
                      ownedProcesses: originalProcesses,
                    };
                  }
                  operation.result = structuredClone(job.result);
                  operation.childId = child.id;
                  operation.output = output;
                  operation.durationMs = performance.now() - operation.began;
                  if (operation.durationMs > CONTINUOUS_OPERATION_MS)
                    throw Error('continuous_default_operation_deadline');
                } catch (error) {
                  failure = error;
                }
              }
            }),
          );
          if (failure) throw failure;
          await until(
            async () => slowEntered,
            Boolean,
            performance.now() + CONTINUOUS_OPERATION_MS,
            signal,
          );
          completedCycles++;
        } finally {
          observerAbort.abort();
          await observing;
          reconnects++;
        }
      },
      evidence(): ContinuousEvidence {
        if (
          operations.some(
            (row) =>
              !row.shell ||
              !row.childId ||
              row.durationMs === undefined ||
              row.admissionMs === undefined,
          )
        )
          throw Error('continuous_incomplete_original_operation');
        const jobs = operations.map((row) => row.shell!);
        const busyIntervals = jobs.map(
          (job) => [job.startedAt - wallStartedAt, job.endedAt - wallStartedAt] as [number, number],
        );
        const shellCommon = {
          candidateDigest: candidate.digest,
          sourceSha256: hash(CONTINUOUS_SHELL_SOURCE),
          wallStartedAt,
          coldRead,
          noReplay: coldRead,
          serviceResources: {
            version: 1 as const,
            coverage: 'paired-services-only' as const,
            storeId,
            candidateDigest: candidate.digest,
            ownerPid: process.pid,
            services: resourceServices,
            cold: resourceCold,
          },
        };
        const shell = {
          ...shellCommon,
          backend: 'macos-launchd-coalition' as const,
          jobs: jobs.map((job) => {
            if (!('coalitionId' in job))
              throw Error('continuous_original_shell_process_handoff_failed');
            return job;
          }),
        };
        return {
          version: 2,
          mode: 'formal',
          status: 'passed',
          storeId,
          serviceInstanceIds: services.map((row) => row.bootstrap.instanceId),
          sessionIds,
          commandIds: operations.map((row) => row.commandId),
          childExecutionIds: operations.map((row) => row.childId!),
          synchronousEffects: operations.length,
          childCalls,
          slowEntered,
          peerEvents,
          reconnects,
          completedCycles,
          wallDurationMs: Date.now() - wallStartedAt,
          activeWorkloadDurationMs: busyDuration(busyIntervals),
          busyIntervals,
          operationDurationMs: operations.map((row) => row.durationMs!),
          admissionLatencyMs: operations.map((row) => row.admissionMs!),
          cleanupConfirmed: coldRead,
          missing: [],
          shell,
        };
      },
      async confirmCold() {
        await close();
        const before = providerCalls;
        const readAccess = acquireArtifactAccess({ root: candidate.root, mode: 'shared' });
        let reader: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
        try {
          initializeSqliteEngine({
            root: join(candidate.root, 'node_modules/@kite-ai/agent/storage/engine'),
            manifestSha256: candidate.manifest.sqlite.manifestSha256,
          });
          reader = await openSqliteStore({
            dataRoot: profile.dataRoot,
            profile: profile.profile,
            mode: 'readonly',
          });
          const metadata = await reader.getMetadata();
          if (metadata.storeId !== storeId) throw Error('continuous_cold_store_changed');
          for (const operation of operations) {
            const job = await reader.getExecution(operation.shell!.executionId);
            const child = await reader.getExecution(operation.childId!);
            const selected = await reader.getSelectedContext({
              expectedStoreId: storeId,
              sessionId: operation.sessionId,
            });
            if (
              !child ||
              child.status !== 'succeeded' ||
              child.id !== operation.observedChildId ||
              child.originStoreId !== storeId ||
              child.sessionId !== operation.sessionId ||
              child.rootWorkCommandId !== operation.commandId ||
              child.delivery !== 'consumed' ||
              !selected.resultSources.some(
                (source) =>
                  source.executionId === child.id &&
                  source.resultRevision === child.resultRevision &&
                  isDeepStrictEqual(source.result, child.result),
              )
            )
              throw Error('continuous_cold_child_report_changed');
            const output = await reader.listExecutionOutput({
              executionId: operation.shell!.executionId,
              afterSeq: '0',
              limit: 200,
            });
            {
              const terminal = operation.shell!.ownedProcesses!;
              if (terminal.coverage !== 'shell-owned-coalition')
                throw Error('continuous_cold_original_facts_changed');
              const reference = job?.reference as {
                ownedProcesses?: unknown;
                nonce?: string;
              } | null;
              const ready = decodeShellProcessEvidence(
                reference?.ownedProcesses,
                terminal.binding,
                terminal.ownerPid,
              );
              const identity = (row: ShellProcessEvidence['broker']) => ({
                pid: row.pid,
                parentPid: row.parentPid,
                birth: row.birth,
                unavailable: row.unavailable,
              });
              if (
                job?.status !== 'succeeded' ||
                JSON.stringify(job.result) !== JSON.stringify(operation.result) ||
                !ready ||
                reference?.nonce !== terminal.binding.nonce ||
                job.originStoreId !== storeId ||
                job.sessionId !== operation.sessionId ||
                JSON.stringify(identity(ready.broker)) !==
                  JSON.stringify(identity(terminal.broker)) ||
                JSON.stringify(identity(ready.guardian)) !==
                  JSON.stringify(identity(terminal.guardian)) ||
                JSON.stringify(ready.root.identity) !== JSON.stringify(terminal.root.identity) ||
                ready.coalition.id !== terminal.coalition.id ||
                ready.coalition.guardianUniqueId !== terminal.coalition.guardianUniqueId ||
                ready.coalition.guardianPidVersion !== terminal.coalition.guardianPidVersion ||
                ready.coalition.label !== terminal.coalition.label ||
                ready.coalition.domain !== terminal.coalition.domain ||
                !JSON.stringify(job.result).includes('"processTreeStopped":true') ||
                JSON.stringify(output) !== JSON.stringify(operation.output) ||
                (await reader.getCommand(operation.commandId))?.status !== 'applied'
              )
                throw Error('continuous_cold_original_facts_changed');
            }
          }
          if (
            (await reader.getMetadata()).lastChangeCursor !== metadata.lastChangeCursor ||
            providerCalls !== before
          )
            throw Error('continuous_cold_replayed');
          coldRead = true;
          // Original preceding cursor/provider comparisons prove this receipt; no new Core read.
          resourceCold = {
            storeId,
            cursor: metadata.lastChangeCursor,
            unchanged: true,
            providerCallsBefore: before,
            providerCallsAfter: providerCalls,
          };
        } finally {
          await reader?.close();
          readAccess.release();
        }
      },
      close,
    };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'continuous_setup_failed');
    }
    throw error;
  }
}
