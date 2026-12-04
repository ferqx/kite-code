import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createTaskExtension } from '@kite-ai/agent/task';
import { createModelToolSurface } from '../../../packages/agent/src/model-tools';
import type { MockChatRequest, MockResponse } from './fixtures';
import { publicAgentResponses } from './public-agent-responses';
import { createTestWorkspace, type TestWorkspace } from './test-workspace';

const runtime = {
  role: 'user',
  content: '<runtime-state source="runtime.kernel">\nrun: current host-bound Run\n</runtime-state>',
};
const request = (messages: MockChatRequest['messages']): MockChatRequest => ({
  body: {},
  messages,
});
const spawn: MockResponse = {
  message: {
    tool_calls: [
      { id: 'spawn-a', name: 'spawn_agent', args: { prompt: 'Read A', preset: 'explore' } },
      { id: 'spawn-b', name: 'spawn_agent', args: { prompt: 'Read B', preset: 'general' } },
    ],
  },
};
const receipts = ['a', 'b'].map((id) => ({
  role: 'tool',
  tool_call_id: `spawn-${id}`,
  content: JSON.stringify({
    accepted: true,
    agent_id: `child-${id}`,
    work_ref: `aw_soriginal_${id}`,
  }),
}));

function seedParentRun(workspace: TestWorkspace) {
  using database = new Database(workspace.databasePath);
  database.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT);
    CREATE TABLE run (id TEXT PRIMARY KEY, session_id TEXT, origin_store_id TEXT, is_active INTEGER);
    CREATE TABLE execution (run_id TEXT, session_id TEXT, origin_store_id TEXT, kind TEXT, adapter_id TEXT, call_id TEXT);
    INSERT INTO session VALUES ('root',NULL);
    INSERT INTO run VALUES ('parent-run','root','store',1),('report-run','root','store',0);
    INSERT INTO execution VALUES
      ('parent-run','root','store','tool','task.spawn','spawn-a'),
      ('parent-run','root','store','tool','task.spawn','spawn-b');
  `);
}

test('public collaboration routes exact spawn receipts to their active parent without a model-visible Run ID', async () => {
  const workspace = createTestWorkspace();
  try {
    seedParentRun(workspace);
    const report = { message: { content: 'Parent summary of the original work' } };
    const responses = publicAgentResponses(workspace, [spawn, report]);
    await responses[0]!.response!(request([runtime]));
    const wait = await responses[1]!.response!(request([runtime, ...receipts]));
    const call = wait.message!.tool_calls![0]!;
    expect(call).toEqual({
      id: 'observe-spawn-a',
      name: 'wait_agent_events',
      args: { work_refs: ['aw_soriginal_a', 'aw_soriginal_b'], wait_ms: 30_000 },
    });
    expect(wait.toolContinuation).toBe('aborted');
    {
      using database = new Database(workspace.databasePath);
      database.exec("UPDATE run SET is_active=CASE id WHEN 'report-run' THEN 1 ELSE 0 END");
    }
    expect(await responses[2]!.response!(request([runtime, ...receipts]))).toEqual(report);
  } finally {
    workspace.cleanup();
  }
});

test('public collaboration wait tool decodes exactly the original admitted work references', () => {
  const tool = createTaskExtension({
    roles: [{ id: 'general', configurationId: 'fixture', description: 'Fixture metadata' }],
  }).tools!.find((candidate) => candidate.id === 'task.events')!;
  const surface = createModelToolSurface(
    {
      modelId: 'fixture',
      requestId: 'original',
      messages: [],
      tools: [{ id: tool.id, definitionVersion: tool.version, inputSchema: tool.inputSchema }],
    },
    new Map([[tool.id, tool]]),
  );
  const call = { id: 'observe-spawn-a', name: 'wait_agent_events' };
  const decoded = surface.decode({
    ...call,
    arguments: JSON.stringify({ work_refs: ['aw_soriginal_a', 'aw_soriginal_b'], wait_ms: 30_000 }),
  });
  expect(decoded.model?.error).toBeUndefined();
  expect(JSON.parse(decoded.arguments)).toEqual({
    workRefs: ['aw_soriginal_a', 'aw_soriginal_b'],
    waitMs: 30_000,
  });
  expect(
    surface.decode({
      ...call,
      arguments: JSON.stringify({ after_seq: '0', wait_ms: 30_000 }),
    }).model?.error,
  ).toBeDefined();
});

test('public collaboration rejects absent or duplicate original work references and invalid wait receipts', async () => {
  const workspace = createTestWorkspace();
  try {
    seedParentRun(workspace);
    for (const invalid of [
      { accepted: true, agent_id: 'child-a' },
      { accepted: true, agent_id: 'child-a', work_ref: 'aw_soriginal_b' },
    ]) {
      const responses = publicAgentResponses(workspace, [spawn]);
      await responses[0]!.response!(request([runtime]));
      await expect(
        responses[1]!.response!(
          request([runtime, { ...receipts[0]!, content: JSON.stringify(invalid) }, receipts[1]!]),
        ),
      ).rejects.toThrow(/public_agent_fixture_(spawn_not_accepted|duplicate_work_reference)/);
    }
    for (const content of ['The arguments do not match the tool schema.', '{}']) {
      const responses = publicAgentResponses(workspace, [spawn]);
      await responses[0]!.response!(request([runtime]));
      await expect(
        responses[1]!.response!(
          request([
            runtime,
            ...receipts,
            { role: 'tool', tool_call_id: 'observe-spawn-a', content },
          ]),
        ),
      ).rejects.toThrow();
    }
  } finally {
    workspace.cleanup();
  }
});
