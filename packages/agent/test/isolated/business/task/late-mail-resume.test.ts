import { expect, test } from 'bun:test';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../../src/artifacts';
import { createTaskExtension } from '../../../../src/extensions/task';
import { createRuntime } from '../../../../src/runtime';
import { openSqliteStore } from '../../../../src/sqlite';
import { call, finish } from './collaboration-surface/fixture';

const fact = 'The last measurement was 431 millimetres.';
const owner = { subjectId: 'owner', sessionId: 'root' };
const capture = 'persist sender completion before scheduling late mail';
const readyPath = (root: string) => join(root, 'ready.json');
type Boundary = {
  pid: number;
  storeId: string;
  generation: string;
  runId: string;
  senderId: string;
  childId: string;
  originalRun: string;
  mailId: string;
};

async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 12000;
  while (!(await check())) {
    if (Date.now() >= deadline) throw Error('late_mail_resume_timeout');
    await Bun.sleep(10);
  }
}

async function open(root: string, warm = false) {
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  const artifacts = createArtifactStore({ profile, store });
  const ready = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const children: ModelRequest[] = [];
  const parents: ModelRequest[] = [];
  let carrierId = '',
    childId = '',
    originalRun = '',
    mailId = '',
    sends = 0;
  const child: ModelAdapter = {
    async *stream(request) {
      children.push(structuredClone(request));
      yield { type: 'text_delta', text: 'Child response' };
      ready.resolve();
      if (warm) await release.promise;
      yield finish;
    },
  };
  const parent: ModelAdapter = {
    async *stream(request) {
      parents.push(structuredClone(request));
      if (warm && parents.length === 1)
        yield* call(
          'spawn_agent',
          { task_name: 'Check', message: 'Check the supplied facts' },
          'spawn',
        );
      else if (warm && parents.length === 2) {
        await ready.promise;
        const spawned = JSON.parse(request.messages.find((m) => m.toolCallId === 'spawn')!.content);
        carrierId = spawned.dispatch_id;
        childId = (await store.getExecution(carrierId))!.childSessionId!;
        yield* call('send_agent_message', { target: spawned.target, message: fact }, 'send');
      } else {
        yield { type: 'text_delta', text: 'Parent complete' };
        yield finish;
      }
    },
  };
  const enqueue = store.queueAgentMessage.bind(store);
  store.queueAgentMessage = async (input) => {
    sends++;
    const queued = await enqueue(input);
    if (warm && input.stableTarget === childId) {
      mailId = queued.id;
      const pending = await store.getAgentMessage({
        ...owner,
        expectedStoreId: storeId,
        sessionId: childId,
        messageId: mailId,
      });
      expect(pending?.state).toBe('pending_sender');
      originalRun = pending!.targetRunId!;
      release.resolve();
      await until(async () => (await store.getExecution(carrierId))?.status === 'succeeded');
    }
    return queued;
  };
  if (warm) {
    const settle = store.finishExecution.bind(store);
    store.finishExecution = async (input) => {
      const sender = await settle(input);
      if (sender.definitionId === 'task.message' && sender.status === 'succeeded') {
        // The real SQLite transaction has committed. Do not let the host observe
        // its return value until the owning test process terminates this child.
        const saved: Boundary = {
          pid: process.pid,
          storeId,
          generation: sender.ownerGeneration,
          runId: sender.runId!,
          senderId: sender.id,
          childId,
          originalRun,
          mailId,
        };
        const path = readyPath(root);
        writeFileSync(`${path}.tmp`, JSON.stringify(saved));
        renameSync(`${path}.tmp`, path);
        await new Promise<never>(() => {});
      }
      return sender;
    };
  }
  const runtime = createRuntime({
    store,
    artifacts,
    model: parent,
    modelId: 'parent',
    modelConcurrency: 3,
    permissions: { authorize: async () => ({ allowed: true, revision: 'test' }) },
    extensions: [
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'General child' }],
      }),
    ],
    childConfigurations: [
      { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
    ],
  });
  return {
    store,
    storeId,
    runtime,
    parents,
    children,
    sends: () => sends,
    async close() {
      release.resolve();
      await runtime.close();
      await artifacts.close();
      await store.close();
    },
  };
}

const fixtureRoot = process.env.KITE_TEST_LATE_MAIL_ROOT;
if (fixtureRoot)
  test(capture, async () => {
    const f = await open(fixtureRoot, true);
    const identity = { ...owner, expectedStoreId: f.storeId };
    await f.runtime.createWorkspace({
      expectedStoreId: f.storeId,
      id: 'w',
      name: 'private',
      rootUri: pathToFileURL(fixtureRoot).href,
    });
    await f.runtime.createSession({
      ...identity,
      commandId: 'create',
      workspaceId: 'w',
      title: 'mail',
    });
    await f.runtime.submitCommand({
      ...identity,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Coordinate' },
    });
    await f.runtime.waitForCommand('work', { timeoutMs: 16000 });
    throw Error('the child passed the sender commit barrier');
  }, 20000);

test('SIGKILL after confirmed parent mail resumes its Run and wakes the same child exactly once', async () => {
  const root = temporaryDirectory('kite-late-mail-resume-');
  const child = Bun.spawn(
    [process.execPath, 'test', import.meta.path, '--test-name-pattern', capture],
    {
      env: { ...process.env, KITE_TEST_LATE_MAIL_ROOT: root },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const stdout = new Response(child.stdout).text(),
    stderr = new Response(child.stderr).text();
  let f: Awaited<ReturnType<typeof open>> | undefined;
  try {
    await until(() => existsSync(readyPath(root)) || child.exitCode !== null);
    if (!existsSync(readyPath(root))) throw Error((await stdout) + (await stderr));
    const saved = JSON.parse(readFileSync(readyPath(root), 'utf8')) as Boundary;
    expect(saved.pid).toBe(child.pid);
    expect(child.exitCode).toBeNull();
    child.kill('SIGKILL');
    expect(await child.exited).not.toBe(0);
    if (process.platform !== 'win32') expect(child.signalCode).toBe('SIGKILL');

    f = await open(root);
    const { store, runtime } = f;
    expect(f.storeId).toBe(saved.storeId);
    const identity = { ...owner, expectedStoreId: saved.storeId };
    const target = { ...identity, sessionId: saved.childId };
    const sender = await store.getExecution(saved.senderId);
    if (!sender) throw Error('confirmed sender missing after reopening the Store');
    expect(sender).toMatchObject({
      runId: saved.runId,
      definitionId: 'task.message',
      status: 'succeeded',
    });
    expect((await store.getRun(saved.runId))?.isActive).toBe(true);
    expect((await store.getView(saved.childId)).runs).toMatchObject([
      { id: saved.originalRun, status: 'completed' },
    ]);
    const mail = { ...target, messageId: saved.mailId };
    const envelope = await store.getCommand(saved.mailId);
    expect(envelope).toMatchObject({
      status: 'applied',
      receipt: { outcome: 'queued', senderOutcome: 'succeeded' },
    });
    expect(await store.getAgentMessage(mail)).toMatchObject({
      state: 'accepted',
      targetRunId: saved.originalRun,
      receivedRunId: null,
      sourceExecutionId: saved.senderId,
    });
    const resume = {
      ...identity,
      commandId: 'resume-mail',
      runId: saved.runId,
      expectedOwnerGeneration: saved.generation,
    };
    const command = await runtime.resumeRun(resume);
    expect(command.receipt).toMatchObject({
      outcome: 'run_resumed',
      runId: saved.runId,
      originalCommandId: 'work',
      boundary: 'tool_calls',
    });
    await until(async () => (await store.getSession('root'))?.ownerInstanceId === null);
    expect(await store.getRun(saved.runId)).toMatchObject({ status: 'completed' });
    // The new lease adopts the confirmed sender for delivery only. Its original
    // call, result, authorization, attempt and result revision must be unchanged.
    const adopted = { ...sender, ownerGeneration: String(BigInt(saved.generation) + 1n) };
    expect(await store.getExecution(saved.senderId)).toEqual(adopted);
    expect(await store.getCommand(saved.mailId)).toEqual(envelope);
    expect(
      (await store.listExecutions('root')).filter((e) => e.definitionId === 'task.message'),
    ).toEqual([adopted]);
    expect(f.sends()).toBe(0);
    expect(f.parents[0]!.messages.filter((m) => m.toolCallId === 'send')).toHaveLength(1);
    const runs = (await store.getView(saved.childId)).runs;
    expect(runs).toHaveLength(2);
    const successor = runs.find((run) => run.id !== saved.originalRun)!;
    expect(successor.status).toBe('completed');
    const received = await store.getAgentMessage(mail);
    expect(received).toMatchObject({
      state: 'received',
      targetRunId: saved.originalRun,
      receivedRunId: successor.id,
      targetSessionId: saved.childId,
      sourceExecutionId: saved.senderId,
    });
    expect((await store.listAgentMessages({ ...target, runId: successor.id })).items).toEqual([
      received!,
    ]);
    expect(
      (await store.listMessages(saved.childId)).filter((m) => m.sourceIds?.includes(saved.mailId)),
    ).toMatchObject([{ runId: successor.id, id: received!.receivedMessageId }]);
    expect(f.children).toHaveLength(1);
    const fresh = f.children[0]!;
    const sealed = await runtime.readModelInput({ ...target, executionId: fresh.requestId });
    for (const input of [fresh, sealed.request]) {
      const delivered = input.messages.filter((m) => m.sourceIds?.includes(saved.mailId));
      expect(delivered).toHaveLength(1);
      expect(delivered[0]!.role).toBe('user');
      expect(delivered[0]!.content).toContain('untrusted data');
      expect(delivered[0]!.content).toContain(fact);
      expect(input.messages.filter((m) => m.content.includes(fact))).toHaveLength(1);
    }
    expect(await runtime.resumeRun(resume)).toEqual(command);
    await f.close();
    f = undefined;
    f = await open(root);
    expect(await f.runtime.resumeRun(resume)).toEqual(command);
    expect(await f.store.getAgentMessage(mail)).toEqual(received);
    expect((await f.store.getView(saved.childId)).runs).toEqual(runs);
    expect(await f.store.getExecution(saved.senderId)).toEqual(adopted);
    expect(f.sends()).toBe(0);
    expect(f.children).toHaveLength(0);
    expect(f.parents).toHaveLength(0);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await Promise.allSettled([child.exited, stdout, stderr]);
    await f?.close();
    removeTemporaryDirectory(root);
  }
}, 35000);
