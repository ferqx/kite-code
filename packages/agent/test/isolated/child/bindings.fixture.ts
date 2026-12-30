import { expect } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelAdapter, type ModelEvent } from '@kite-ai/ai';
import { type ChildAgentConfiguration, createRuntime, type RuntimeOptions } from '../../../src';
import type { Extension, OperationRef, Permissions, ToolDefinition } from '../../../src/extensions';
import { selectProfile } from '../../../src/profile';
import { openSqliteStore } from '../../../src/sqlite';
import { AgentError } from '../../../src/storage';

export const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
export const call = (name: string): ModelEvent[] => [
  { type: 'tool_call', id: crypto.randomUUID(), name, arguments: '{}' },
  { ...finish, reason: 'tool_calls' },
];
export const allow: Permissions = {
  async authorize() {
    return { allowed: true, revision: 'full' };
  },
};
export function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
export async function fact<T>(read: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() >= end) throw new Error('missing_child_binding_fact');
    await Bun.sleep(5);
  }
}
export const tool = (
  id: string,
  execute: ToolDefinition['execute'],
  version = '1',
): ToolDefinition => ({
  id,
  version,
  description: `exact ${id} ${version}`,
  inputSchema: { type: 'object', additionalProperties: false },
  execute,
});
export const module = (tools: ToolDefinition[], version = '1'): Extension => ({
  id: 'extra',
  version,
  apiMajor: 1,
  tools,
  records: [
    { contentType: 'fixture.child', contentVersion: 1, schema: { type: 'object' } },
    { contentType: 'fixture.v2', contentVersion: 1, schema: { type: 'object' } },
  ],
});
export async function fixture(
  child: ChildAgentConfiguration,
  extra: Extension,
  options: Partial<RuntimeOptions> = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-child-binding-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  const store = await openSqliteStore(profile);
  const refs: OperationRef[] = [];
  const parent = createFixedModel([
    call('fixture.delegate'),
    [finish],
    call('fixture.delegate'),
    [finish],
  ]);
  const delegate = tool('fixture.delegate', async (_input, context) => {
    let ref: OperationRef;
    try {
      ref = await context.operations.ensure({
        key: `child-${context.executionId}`,
        request: { kind: 'agent', configurationId: 'child', input: { content: 'bounded child' } },
      });
    } catch (error) {
      if (!(error instanceof AgentError) || error.code !== 'child_tool_scope_exceeds_parent')
        throw error;
      return { outcome: 'failed', content: error.code };
    }
    const same = await context.operations.ensure({
      key: `child-${context.executionId}`,
      request: { kind: 'agent', configurationId: 'child', input: { content: 'bounded child' } },
    });
    expect(same).toEqual(ref);
    refs.push(ref);
    const result = await context.operations.wait(ref, { signal: context.signal, timeoutMs: 5000 });
    return { outcome: 'succeeded', content: JSON.stringify(result.result) };
  });
  const runtime = createRuntime({
    store,
    model: parent,
    modelId: 'parent',
    modelConcurrency: 1,
    permissions: allow,
    extensions: [{ id: 'fixture', version: '1', apiMajor: 1, tools: [delegate] }],
    resolveRunConfiguration: async () => ({
      model: parent,
      modelId: 'parent',
      extensions: [extra],
      snapshot: { selected: extra.version },
    }),
    childConfigurations: [child],
    ...options,
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'w',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'owner',
    title: 's',
  });
  return {
    store,
    runtime,
    refs,
    databasePath: profile.databasePath,
    expectedStoreId,
    parent,
    submit: () =>
      runtime.submitCommand({
        expectedStoreId,
        commandId: 'work',
        sessionId: 's',
        subjectId: 'owner',
        request: { kind: 'run.start', content: 'delegate' },
      }),
    done: () => runtime.waitForCommand('work', { timeoutMs: 7000 }),
    async close() {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
export function configuration(
  model: ModelAdapter,
  extra: Extension,
  additions: Partial<ChildAgentConfiguration> = {},
): ChildAgentConfiguration {
  return {
    id: 'child',
    version: '1',
    model,
    modelId: 'child',
    extensions: [extra],
    toolIds: extra.tools!.map((t) => t.id),
    snapshot: { child: true },
    ...additions,
  };
}
