import { expect, test } from 'bun:test';
import type { Execution } from '@kite-ai/client';
import { render } from 'ink-testing-library';
import { TuiChildSessionPanel } from '../../src/tui/child-session-panel';
import {
  InkExecution,
  inkShellCarrier,
  projectInkChild,
  projectInkThought,
  projectInkTool,
} from '../../src/tui/execution-projection';
import type { TuiChildLog } from '../../src/tui/executions';
import { execution, message, snapshot, view } from './execution-ink-projection/fixture';
import { registerRenderingTests } from './execution-ink-projection/rendering.cases';

registerRenderingTests();

test('ConcurrentSubAgent groups only one actual Model call batch with overlapping original child lifetimes', async () => {
  const { projectInkExecutionGroups, InkExecutionGroupView } = await import(
    '../../src/tui/execution-projection'
  );
  const model = execution('model', { kind: 'model', definitionId: 'model' }),
    first = execution('task-one', {
      definitionId: 'task.spawn',
      toolCallId: 'one',
      toolInput: { preset: 'explore', prompt: 'first child' },
    }),
    second = execution('task-two', {
      definitionId: 'task.spawn',
      toolCallId: 'two',
      toolInput: { preset: 'code', prompt: 'second child' },
    }),
    a = execution('a', {
      kind: 'job',
      definitionId: 'agent/explore',
      parentExecutionId: 'task-one',
      childSessionId: 'a-child',
      status: 'running',
    }),
    b = execution('b', {
      kind: 'job',
      definitionId: 'agent/code',
      parentExecutionId: 'task-two',
      childSessionId: 'b-child',
      status: 'running',
    });
  const owner = message('actual-batch', '1', {
    sourceIds: ['model'],
    toolCalls: [
      { id: 'one', name: 'task.spawn', arguments: '{}' },
      { id: 'two', name: 'task.spawn', arguments: '{}' },
    ],
  });
  const facts = snapshot([model, first, second, a, b], [owner]);
  facts.view.runs = [
    {
      id: 'run',
      sessionId: 'parent',
      originStoreId: 'store',
      originCommandId: 'work',
      status: 'running',
      isActive: true,
      createdAt: 1,
      finishedAt: null,
      reason: null,
      configuration: {
        snapshot: {
          planning: {
            binding: {
              tools: [
                { extensionId: 'builtin.task', definitionId: 'task.spawn', definitionVersion: '1' },
              ],
              readOnlyDefinitions: [],
            },
          },
        },
      },
    },
  ];
  const groups = projectInkExecutionGroups(facts, new Map(), true);
  expect(groups).toHaveLength(1);
  expect(groups[0]).toMatchObject({
    kind: 'concurrent_subagents',
    executionIds: ['task-one', 'a', 'task-two', 'b'],
  });
  const app = render(<InkExecutionGroupView group={groups[0]!} columns={80} />);
  try {
    expect(app.lastFrame()).toContain('2 agents');
    expect(app.lastFrame()).toContain('first child');
    expect(app.lastFrame()).toContain('second child');
  } finally {
    app.unmount();
  }
  const separate = {
    ...facts,
    messages: [
      { ...owner, toolCalls: [owner.toolCalls![0]!] },
      { ...owner, id: 'second-batch', seq: '2', toolCalls: [owner.toolCalls![1]!] },
    ],
  };
  expect(projectInkExecutionGroups(separate)).toEqual([]);
  const settled = {
    ...facts,
    view: {
      ...facts.view,
      executions: [
        model,
        first,
        second,
        { ...a, status: 'succeeded' as const },
        { ...b, status: 'succeeded' as const },
      ],
    },
    executionTimings: {
      a: { availability: 'recorded_dispatch' as const, startedAt: 1, finishedAt: 2 },
      b: { availability: 'recorded_dispatch' as const, startedAt: 3, finishedAt: 4 },
    },
  };
  expect(projectInkExecutionGroups(settled)).toEqual([]);
  expect(
    projectInkExecutionGroups({
      ...settled,
      executionTimings: {
        ...settled.executionTimings,
        b: { availability: 'recorded_dispatch', startedAt: 1, finishedAt: 4 },
      },
    }),
  ).toHaveLength(1);
});

test('actual active Model with null result keeps live reasoning and only verified Model phase time', () => {
  const model = execution('active-model', {
    kind: 'model',
    definitionId: 'provider-model',
    status: 'dispatching',
    result: null,
  });
  const owner = message('partial-model', '1', {
      sourceIds: ['active-model'],
      status: 'incomplete',
    }),
    facts = snapshot([model], [owner]);
  const loaded = new Map([
    [
      owner.id,
      { content: '', reasoning: 'actual small live reasoning', toolCalls: [], complete: false },
    ],
  ]);
  expect(projectInkThought(owner, facts, loaded)).toMatchObject({
    active: true,
    latestActivity: { kind: 'thinking', text: 'actual small live reasoning' },
  });
  expect(projectInkThought(owner, facts, loaded).totalElapsedMs).toBeUndefined();
  expect(projectInkThought(owner, facts, loaded).liveModelStartedAt).toBeUndefined();
  const timed = {
    ...facts,
    executionTimings: {
      'active-model': { availability: 'recorded_dispatch' as const, startedAt: 1000 },
    },
  };
  expect(projectInkThought(owner, timed, loaded).liveModelStartedAt).toBe(1000);
  const settled = {
    ...timed,
    view: { ...timed.view, executions: [{ ...model, status: 'succeeded' as const }] },
    executionTimings: {
      'active-model': {
        availability: 'recorded_dispatch' as const,
        startedAt: 1000,
        finishedAt: 2500,
      },
    },
  };
  expect(projectInkThought(owner, settled, loaded)).toMatchObject({
    active: false,
    totalElapsedMs: 1500,
  });
});

test('MCP friendly names require all original Execution label identities; missing proof preserves the exact proxy ID', () => {
  const source = execution('mcp', {
      definitionId: 'mcp.server.hash',
      definitionVersion: 'version',
    }),
    facts = {
      ...snapshot([source]),
      toolLabels: [
        {
          executionId: 'mcp',
          originStoreId: 'store',
          sessionId: 'parent',
          runId: 'run',
          definitionId: 'mcp.server.hash',
          definitionVersion: 'version',
          label: 'Actual server · Actual tool',
        },
      ],
    };
  expect(projectInkTool(source, facts).name).toBe('Actual server · Actual tool');
  expect(
    projectInkTool(source, {
      ...facts,
      toolLabels: [{ ...facts.toolLabels[0]!, definitionVersion: 'other' }],
    }).name,
  ).toBe(source.definitionId);
});
test('actual MCP proxy cards retain verified provider and tool names through live, settled and cold views without exposing call bodies', () => {
  const id = `mcp.mcp-${'a'.repeat(64)}.${'b'.repeat(32)}`;
  const tool = execution('proxy', {
    definitionId: id,
    toolCallId: 'call',
    toolInput: { message: 'private input' },
    result: { content: 'private remote body' },
  });
  const label = {
    executionId: tool.id,
    originStoreId: 'store',
    sessionId: 'parent',
    runId: 'run',
    definitionId: id,
    definitionVersion: '1',
    label: 'Actual server · search documentation',
  };
  const facts = { ...snapshot([tool]), toolLabels: [label] };
  const app = render(
    <InkExecution
      execution={{ ...tool, status: 'running', result: null }}
      snapshot={facts}
      expanded
      columns={100}
    />,
  );
  for (const status of [
    'running',
    'succeeded',
    'failed',
    'cancelled',
    'outcome_unknown',
  ] as const) {
    const current = { ...tool, status };
    expect(projectInkTool(current, facts)).toMatchObject({
      name: label.label,
      args: {},
      summary:
        status === 'failed'
          ? 'MCP call failed.'
          : status === 'outcome_unknown'
            ? 'Outcome unknown; original work remains unverified.'
            : '',
    });
    app.rerender(<InkExecution execution={current} snapshot={facts} expanded columns={100} />);
    expect(app.lastFrame()).toContain(label.label);
    expect(app.lastFrame()).not.toContain('private input');
    expect(app.lastFrame()).not.toContain('private remote body');
  }
  app.unmount();
  const cold = render(
    <InkExecution execution={tool} snapshot={structuredClone(facts)} expanded columns={100} />,
  );
  expect(cold.lastFrame()).toContain(label.label);
  cold.unmount();
  const legacyLookingLabel = { ...label, label: 'mcp__docs__prod · search' };
  for (const status of ['planned', 'running', 'succeeded', 'failed'] as const) {
    const literal = render(
      <InkExecution
        execution={{ ...tool, status }}
        snapshot={{ ...facts, toolLabels: [legacyLookingLabel] }}
        expanded
        columns={100}
      />,
    );
    expect(literal.lastFrame()).toContain(legacyLookingLabel.label);
    expect(literal.lastFrame()).not.toContain('docs · prod · search');
    literal.unmount();
  }
  const owner = message('owner', '1', {
    toolCalls: [{ id: 'call', name: id, arguments: JSON.stringify(tool.toolInput) }],
  });
  expect(projectInkThought(owner, facts).tools).toMatchObject([
    { name: label.label, args: {}, summary: '' },
  ]);
  const pendingName = 'mcp_docs_search_12345678';
  const pending = {
    ...owner,
    toolCalls: [
      { id: 'pending-call', name: pendingName, arguments: JSON.stringify(tool.toolInput) },
    ],
  };
  expect(projectInkThought(pending, snapshot([])).tools).toMatchObject([
    { name: pendingName, args: {}, summary: '', status: 'queued' },
  ]);
  for (const name of ['mcp__docs__search', `mcp.mcp-${'a'.repeat(64)}.${'b'.repeat(32)}`])
    expect(
      projectInkThought(
        { ...pending, toolCalls: [{ ...pending.toolCalls[0]!, name }] },
        snapshot([]),
      ).tools[0]?.args,
    ).toEqual({});
  for (const name of ['ordinary_tool', 'mcp_status'])
    expect(
      projectInkThought(
        { ...pending, toolCalls: [{ ...pending.toolCalls[0]!, name }] },
        snapshot([]),
      ).tools[0]?.args,
    ).toEqual({ message: 'private input' });
  const formatControls = { ...label, label: 'server\u200f\u061c · tool\u200e\u200d\u{e0001}' };
  expect(projectInkTool(tool, { ...facts, toolLabels: [formatControls] }).name).toBe(
    'server\\u200f\\u061c · tool\\u200e\\u200d\\u{e0001}',
  );
  const discovery = execution('search', {
    definitionId: 'mcp.tools.search',
    result: {
      content: JSON.stringify({
        source: 'frozen_selected_mcp_catalogue',
        items: [
          {
            serverId: `mcp-${'a'.repeat(64)}`,
            definitionId: id,
            definitionVersion: '1',
            remoteName: 'unrelated discovery',
          },
        ],
      }),
    },
  });
  expect(
    projectInkTool(tool, { ...facts, view: { ...facts.view, executions: [discovery, tool] } }),
  ).toMatchObject({ name: label.label, preview: undefined, detail: undefined });
  for (const invalid of [
    { ...label, originStoreId: 'foreign' },
    { ...label, sessionId: 'foreign' },
    { ...label, runId: 'other' },
    { ...label, definitionVersion: '2' },
    { ...label, executionId: 'other' },
  ])
    expect(projectInkTool(tool, { ...facts, toolLabels: [invalid] }).name).toBe(id);
  expect(projectInkTool(tool, { ...facts, storeId: 'foreign' }).name).toBe(id);
  expect(projectInkTool(tool, { ...facts, toolLabels: [label, label] }).name).toBe(id);
  const unsafe = { ...label, label: 'Provider\n\t\x1b[31m\u202e · tool\r\u2028\u2066' };
  expect(projectInkTool(tool, { ...facts, toolLabels: [unsafe] }).name).toBe(
    'Provider\\u000a\\u0009\\u001b[31m\\u202e · tool\\u000d\\u2028\\u2066',
  );
});

test('child MCP steps use only their own verified labels and preserve call-body privacy', () => {
  const parent = execution('task', {
    definitionId: 'builtin.task/task.spawn',
    toolInput: { preset: 'explore', prompt: 'Investigate original' },
  });
  const carrier = execution('carrier', {
    kind: 'job',
    runId: null,
    definitionId: 'agent/explore',
    parentExecutionId: parent.id,
    childSessionId: 'child',
    status: 'running',
  });
  const tool = execution('child-tool', {
    sessionId: 'child',
    definitionId: `mcp.original.${'b'.repeat(32)}`,
    toolInput: { message: 'private child input' },
    result: { content: 'private child output' },
  });
  const child = view('child', {
    executions: [tool],
    runs: [{ ...view().runs[0]!, sessionId: 'child', originCommandId: 'child-start-carrier' }],
  });
  const label = {
    executionId: tool.id,
    originStoreId: 'store',
    sessionId: 'child',
    runId: 'run',
    definitionId: tool.definitionId,
    definitionVersion: '1',
    label: 'Child server · child_tool',
  };
  const facts = {
    ...snapshot([parent, carrier]),
    toolLabels: [{ ...label, label: 'Wrong parent label' }],
    childViews: [{ executionId: carrier.id, view: child, toolLabels: [label] }],
  };
  expect(projectInkChild(carrier, facts)?.steps).toMatchObject([
    { toolName: label.label, toolArgs: {}, summary: '' },
  ]);
  expect(projectInkChild(carrier, structuredClone(facts))?.steps).toMatchObject([
    { toolName: label.label, toolArgs: {}, summary: '' },
  ]);
  const absent = { ...facts, childViews: [{ executionId: carrier.id, view: child }] };
  expect(projectInkChild(carrier, absent)?.steps[0]?.toolName).toBe(tool.definitionId);
  const wrong = {
    ...facts,
    childViews: [
      { executionId: carrier.id, view: child, toolLabels: [{ ...label, runId: 'other' }] },
    ],
  };
  expect(projectInkChild(carrier, wrong)?.steps[0]?.toolName).toBe(tool.definitionId);
  const app = render(<InkExecution execution={carrier} snapshot={facts} expanded columns={100} />);
  expect(app.lastFrame()).toContain(label.label);
  expect(app.lastFrame()).not.toContain('private child input');
  expect(app.lastFrame()).not.toContain('private child output');
  app.unmount();
});
test('MCP resource references require the exact source receipt while resource contents remain private', () => {
  const binding = {
    executionId: 'resources',
    connectionExecutionId: 'connection-job',
    runId: 'run',
    originalStoreId: 'store',
    sessionId: 'parent',
    definitionId: 'mcp.resources.list',
    definitionVersion: '1',
    inputDigest: 'a'.repeat(64),
    serverId: 'actual-server',
    connectionKey: 'connection',
    configDigest: 'b'.repeat(64),
    generation: 1,
  };
  const connection = execution('connect', {
    definitionId: 'mcp.connect',
    result: { details: { connection_ref: 'mc_fixture', modelBinding: binding } },
  });
  const tool = execution('resources', {
    definitionId: binding.definitionId,
    toolInput: { connectionRef: 'mc_fixture' },
    result: {
      content: 'private resource contents',
      details: {
        binding,
        recordKey: 'resources/resources',
        descriptors: [{ descriptor: { uri: 'docs://overview' }, descriptorDigest: 'digest' }],
      },
    },
  });
  const facts = snapshot([connection, tool]);
  expect(projectInkTool(tool, snapshot([tool]))).toMatchObject({ summary: '', args: {} });
  expect(
    projectInkTool({ ...tool, toolInput: { connectionRef: 'mc_foreign' } }, facts)
      .resourceReferences,
  ).toBeUndefined();
  expect(projectInkTool(tool, facts)).toMatchObject({
    name: 'list_mcp_resources',
    summary: '',
    resourceReferences: ['docs://overview'],
  });
  const app = render(<InkExecution execution={tool} snapshot={facts} columns={100} />);
  expect(app.lastFrame()).toContain('docs://overview');
  expect(app.lastFrame()).not.toContain('private resource contents');
  app.unmount();
  expect(
    projectInkTool(
      {
        ...tool,
        result: {
          details: {
            binding: { ...binding, originalStoreId: 'foreign' },
            descriptors: [{ descriptor: { uri: 'docs://overview' } }],
          },
        },
      },
      facts,
    ).resourceReferences,
  ).toBeUndefined();
});
for (const field of ['check'] as const)
  for (const status of ['planned', 'dispatching', 'running'] as const)
    test(`child projection reads ${field} ${status} as an automatic check without adding a child`, () => {
      const parent = execution('task', {
        definitionId: 'builtin.task/task.spawn',
        toolInput: { preset: 'review', prompt: 'Inspect the actual change' },
      });
      const carrier = execution('carrier', {
        kind: 'job',
        runId: null,
        definitionId: 'agent/review',
        parentExecutionId: parent.id,
        childSessionId: 'child',
        status: 'running',
      });
      const childTool = execution('child-tool', {
        sessionId: 'child',
        status: 'planned',
        authorization: {
          dispatched: false,
          [field]: {
            executionId: 'internal-check',
            status,
            decision: 'unavailable',
            reason: 'exact operation',
            requireApproval: false,
          },
        },
      });
      const internalCheck = execution('internal-check', {
        sessionId: 'child',
        runId: null,
        kind: 'model',
        definitionId: 'checker-model',
        status,
        parentExecutionId: childTool.id,
      });
      const child = view('child', {
        executions: [childTool, internalCheck],
        runs: [{ ...view().runs[0]!, sessionId: 'child', originCommandId: 'child-start-carrier' }],
      });
      const facts = {
        ...snapshot([parent, carrier]),
        childViews: [{ executionId: carrier.id, view: child }],
      };
      expect(projectInkChild(carrier, facts)).toMatchObject({
        role: 'review',
        awaitingApproval: true,
        approvalState: status === 'planned' ? 'queued_auto_check' : 'auto_checking',
        steps: [{ stepId: childTool.id }],
      });
      expect(projectInkChild(internalCheck, facts)).toBeUndefined();
      expect(projectInkChild(carrier, facts)?.steps).toHaveLength(1);
    });

test('child display uses its actual input name and dispatch duration without fabricating missing timing', () => {
  const parent = execution('named-task', {
    definitionId: 'builtin.task/task.spawn',
    toolInput: {
      preset: 'explore',
      taskName: 'Same-name tool child',
      prompt: 'Read the original file',
    },
  });
  const child = execution('named-carrier', {
    kind: 'job',
    definitionId: 'agent/explore',
    parentExecutionId: parent.id,
    childSessionId: 'named-child',
  });
  const facts = snapshot([parent, child]);
  expect(projectInkChild(child, facts)).toMatchObject({ task: 'Same-name tool child' });
  expect(projectInkChild(child, facts)?.durationMs).toBeUndefined();
  const timed = {
    ...facts,
    executionTimings: {
      [child.id]: { availability: 'recorded_dispatch' as const, startedAt: 100, finishedAt: 350 },
    },
  };
  expect(projectInkChild(child, timed)).toMatchObject({ startedAt: 100, durationMs: 250 });
  expect(
    projectInkChild(child, {
      ...timed,
      executionTimings: { [child.id]: { availability: 'unavailable' } },
    })?.startedAt,
  ).toBeUndefined();
});

test('Shell foreground carrier uses a unique exact saved reference and rejects foreign or ambiguous producers', () => {
  const ref = {
    executionId: 'carrier',
    originStoreId: 'store',
    sessionId: 'parent',
    extensionId: 'builtin.shell',
    commandId: 'command',
    key: 'original',
  };
  const producer = execution('producer', {
    definitionId: 'builtin.shell/shell.execute',
    toolInput: { command: 'printf original' },
    result: { details: { ref } },
  });
  const carrier = execution('carrier', {
    kind: 'job',
    definitionId: 'shell.command',
    result: { content: 'original stdout' },
  });
  const original = snapshot([producer, carrier]);
  expect(projectInkTool(carrier, original).name).toBe('shell_execute');
  expect(projectInkTool(carrier, original).args.command).toBe('printf original');
  expect(projectInkTool(producer, original).name).toBe('shell_execute');
  const nestedCarrier = { ...carrier, runId: null, parentExecutionId: producer.id };
  expect(inkShellCarrier(producer, snapshot([producer, nestedCarrier]))?.id).toBe('carrier');
  expect(projectInkTool(nestedCarrier, snapshot([producer, nestedCarrier])).summary).toBe(
    'original stdout',
  );
  expect(
    inkShellCarrier(
      producer,
      snapshot([producer, { ...nestedCarrier, rootWorkCommandId: 'foreign' }]),
    ),
  ).toBeUndefined();
  expect(
    inkShellCarrier(
      producer,
      snapshot([producer, nestedCarrier, { ...nestedCarrier, id: 'second-carrier' }]),
    ),
  ).toBeUndefined();
  const foreign = execution('producer', {
    ...producer,
    result: { details: { ref: { ...ref, originStoreId: 'foreign' } } },
  });
  expect(projectInkTool(carrier, snapshot([foreign, carrier])).name).toBe('shell.command');
  const duplicate = execution('duplicate', { ...producer, id: 'duplicate' });
  expect(projectInkTool(carrier, snapshot([producer, duplicate, carrier])).name).toBe(
    'shell.command',
  );
});

test('file changed display requires a successful scoped builtin receipt and both exact input/output baselines', () => {
  const after = { hash: 'a'.repeat(64), size: 1, device: '1', inode: '2' };
  const source = execution('write', {
    definitionId: 'builtin.files/files.write',
    definitionVersion: '2',
    toolInput: { path: 'original.txt', base: null },
    result: {
      outcome: 'succeeded',
      content: JSON.stringify({ path: 'original.txt', baseline: after }),
      details: {
        fileChange: {
          version: 1,
          format: 'file_content',
          path: 'original.txt',
          before: null,
          after,
          text: 'original text',
          truncated: false,
        },
      },
    },
  });
  expect(projectInkTool(source, snapshot([source])).fileNotice).toBe('Workspace file changed.');
  const currentWrite = { ...source, definitionVersion: '3' };
  expect(projectInkTool(currentWrite, snapshot([currentWrite]))).toMatchObject({
    fileNotice: 'Workspace file changed.',
    fileAction: 'Create',
    summary: 'original text',
  });
  for (const unsupported of [
    { ...source, definitionVersion: '4' },
    { ...source, definitionId: 'builtin.files/files.edit', definitionVersion: '3' },
  ])
    expect(projectInkTool(unsupported, snapshot([unsupported])).fileNotice).toBeUndefined();
  expect(
    projectInkTool(source, {
      ...snapshot([source]),
      environment: { workspacePath: 'file:///original%20workspace' },
    }).fileNotice,
  ).toBe('Workspace file changed.');
  expect(
    projectInkTool(source, {
      ...snapshot([source]),
      environment: { workspacePath: 'file:///C:/original%20workspace' },
    }).fileNotice,
  ).toBe('Workspace file changed.');
  for (const expanded of [false, true]) {
    const app = render(
      <InkExecution
        execution={source}
        snapshot={snapshot([source])}
        expanded={expanded}
        columns={80}
      />,
    );
    try {
      expect(app.lastFrame()?.split('Workspace file changed.')).toHaveLength(2);
    } finally {
      app.unmount();
    }
  }
  expect(projectInkTool(source, snapshot([source])).summary).toBe('original text');
  const unknown = execution('write', { ...source, status: 'outcome_unknown' });
  expect(projectInkTool(unknown, snapshot([unknown])).summary).not.toBe('Workspace file changed.');
  const foreign = execution('write', { ...source, originStoreId: 'foreign' });
  expect(projectInkTool(foreign, snapshot([foreign])).summary).not.toBe('Workspace file changed.');
  const mismatched = execution('write', {
    ...source,
    result: {
      ...(source.result as object),
      content: JSON.stringify({
        path: 'original.txt',
        baseline: { ...after, hash: 'b'.repeat(64) },
      }),
    },
  });
  expect(projectInkTool(mismatched, snapshot([mismatched])).summary).not.toBe(
    'Workspace file changed.',
  );
  const path = 'C:\\external\\original.txt';
  const external = execution('external', {
    ...source,
    id: 'external',
    toolInput: { path, base: null },
    result: {
      outcome: 'succeeded',
      content: JSON.stringify({ path, baseline: after }),
      details: {
        fileChange: {
          version: 1,
          format: 'file_content',
          path,
          before: null,
          after,
          text: 'original text',
          truncated: false,
        },
      },
    },
  });
  expect(
    projectInkTool(external, {
      ...snapshot([external]),
      environment: { workspacePath: 'C:\\workspace' },
    }).fileNotice,
  ).toBe('External file changed.');
  const noOp = execution('unchanged', {
    ...source,
    id: 'unchanged',
    toolInput: { path: 'original.txt', base: after },
    result: {
      outcome: 'succeeded',
      content: JSON.stringify({
        path: 'original.txt',
        baseline: after,
        summary: 'Wrote 1 lines to original.txt (content unchanged)',
      }),
      details: {
        fileChange: {
          version: 1,
          format: 'line_diff',
          path: 'original.txt',
          before: after,
          after,
          text: '',
          truncated: false,
        },
      },
    },
  });
  expect(projectInkTool(noOp, snapshot([noOp]))).toMatchObject({
    summary: 'File content unchanged.',
    fileNotice: 'File content unchanged.',
    fileAction: 'Write',
  });
  const noOpApp = render(<InkExecution execution={noOp} snapshot={snapshot([noOp])} />);
  try {
    expect(noOpApp.lastFrame()).toContain('File content unchanged.');
    expect(noOpApp.lastFrame()).toContain('Write');
    expect(noOpApp.lastFrame()).not.toContain('(content unchanged)');
    expect(noOpApp.lastFrame()).not.toContain('"baseline"');
    expect(noOpApp.lastFrame()).not.toContain('Workspace file changed.');
  } finally {
    noOpApp.unmount();
  }
  for (const invalid of [
    { ...noOp, originStoreId: 'foreign' },
    { ...noOp, status: 'outcome_unknown' as const },
    { ...noOp, toolInput: { path: 'other.txt', base: after } },
    { ...noOp, toolInput: { path: 'original.txt', base: null } },
    {
      ...noOp,
      result: {
        ...(noOp.result as object),
        content: JSON.stringify({ path: 'original.txt', baseline: { ...after, inode: '99' } }),
      },
    },
  ]) {
    expect(projectInkTool(invalid, snapshot([invalid])).fileNotice).toBeUndefined();
  }
});

test('current file creation without an input baseline uses only the verified original creation receipt', () => {
  const after = { hash: 'a'.repeat(64), size: 8, device: '1', inode: '2' };
  const result = {
    outcome: 'succeeded',
    content: JSON.stringify({ path: 'created.txt', baseline: after }),
    details: {
      fileChange: {
        version: 1,
        format: 'file_content',
        path: 'created.txt',
        before: null,
        after,
        text: 'created\n',
        truncated: false,
      },
    },
  };
  const source = execution('current-create', {
    definitionId: 'builtin.files/files.write',
    definitionVersion: '3',
    toolInput: { path: 'created.txt', content: 'created\n' },
    result,
  });
  expect(projectInkTool(source, snapshot([source]))).toMatchObject({
    fileAction: 'Create',
    fileNotice: 'Workspace file changed.',
    summary: 'created\n',
  });
  const app = render(<InkExecution execution={source} snapshot={snapshot([source])} />);
  try {
    expect(app.lastFrame()).toContain('Create');
    expect(app.lastFrame()).toContain('created.txt');
    expect(app.lastFrame()).toContain('created');
  } finally {
    app.unmount();
  }
  const change = result.details.fileChange;
  const invalidCases: Execution[] = [
    { ...source, status: 'failed' as const },
    { ...source, status: 'cancelled' as const },
    { ...source, status: 'outcome_unknown' as const },
    { ...source, originStoreId: 'foreign' },
    { ...source, sessionId: 'foreign' },
    { ...source, resultRevision: '0' },
    { ...source, definitionVersion: '2' },
    { ...source, definitionVersion: '4' },
    { ...source, definitionId: 'unrelated.write' },
    { ...source, toolInput: { path: 'other.txt', content: 'created\n' } },
    { ...source, toolInput: { path: 'created.txt', content: 'created\n', baseRef: 'file.ref' } },
    { ...source, toolInput: { path: 'created.txt', content: 'created\n', base_ref: 'file.ref' } },
    { ...source, result: { outcome: 'succeeded', content: result.content } },
    { ...source, result: { ...result, details: { fileChange: { ...change, before: after } } } },
    { ...source, result: { ...result, details: { fileChange: { ...change, version: 2 } } } },
    {
      ...source,
      result: {
        ...result,
        content: JSON.stringify({ path: 'created.txt', baseline: { ...after, inode: '99' } }),
      },
    },
  ];
  for (const invalid of invalidCases) {
    const projected = projectInkTool(invalid, snapshot([invalid]));
    expect(projected.fileAction).toBeUndefined();
    expect(projected.fileNotice).toBeUndefined();
  }
  expect(source.toolInput).toEqual({ path: 'created.txt', content: 'created\n' });
  expect(source.result).toEqual(result);
});

test('qualified file previews reach the original diff renderer, with bounded UTF-8 and explicit truncation', () => {
  const before = { hash: 'a'.repeat(64), size: 10, device: '1', inode: '2' };
  const after = { ...before, hash: 'b'.repeat(64), size: 14 };
  const text = 'Added 1 lines, removed 1 lines\n 1 -old value\n 1 +新的🙂 value\n';
  const source = execution('edit', {
    definitionId: 'builtin.files/files.edit',
    definitionVersion: '2',
    toolInput: { path: 'original.ts', base: before },
    result: {
      outcome: 'succeeded',
      content: JSON.stringify({ path: 'original.ts', baseline: after }),
      details: {
        fileChange: {
          version: 1,
          format: 'line_diff',
          path: 'original.ts',
          before,
          after,
          text,
          truncated: true,
        },
      },
    },
  });
  const facts = snapshot([source]);
  expect(projectInkTool(source, facts)).toMatchObject({
    name: 'edit_file',
    summary: text,
    fileNotice: 'Workspace file changed.',
    filePreviewTruncated: true,
  });
  const app = render(<InkExecution execution={source} snapshot={facts} columns={80} />);
  try {
    expect(app.lastFrame()).toContain('Added 1 lines, removed 1 lines');
    expect(app.lastFrame()).toContain('-old value');
    expect(app.lastFrame()).toContain('+新的🙂 value');
    expect(app.lastFrame()).toContain('File change preview truncated');
    expect(app.lastFrame()).not.toContain('"baseline"');
  } finally {
    app.unmount();
  }
  const result = source.result as { details: { fileChange: Record<string, unknown> } };
  for (const change of [
    { ...result.details.fileChange, text: '\ud800' },
    { ...result.details.fileChange, text: '界'.repeat(21846) },
    { ...result.details.fileChange, path: 'foreign.ts' },
    { ...result.details.fileChange, before: { ...before, hash: 'c'.repeat(64) } },
    { ...result.details.fileChange, after: { ...after, inode: '99' } },
  ]) {
    const invalid = {
      ...source,
      result: { ...(source.result as object), details: { fileChange: change } },
    };
    const projected = projectInkTool(invalid, snapshot([invalid]));
    expect(projected.fileNotice).toBeUndefined();
    expect(projected.filePreviewTruncated).toBeUndefined();
  }
});

test('long child Markdown stays rendered through scrolling and width changes, independently of Tool records', async () => {
  const carrier = execution('carrier', {
    kind: 'job',
    childSessionId: 'child',
    parentExecutionId: 'task',
  });
  const body = [
    '```ts',
    ...Array.from({ length: 30 }, (_, i) => `const line${i} = ${i};`),
    '```',
    '',
    '| 名称 | Value |',
    '| --- | --- |',
    '| 尾部 | **COMPLETE_CHILD_TAIL** |',
  ].join('\n');
  const tool = execution('child-tool', {
    sessionId: 'child',
    toolInput: { path: 'original.ts' },
    result: { content: 'actual child Tool output' },
  });
  const child: TuiChildLog = {
    target: {
      storeId: 'store',
      originStoreId: 'store',
      sessionId: 'parent',
      executionId: 'carrier',
      definitionId: carrier.definitionId,
      definitionVersion: '1',
    },
    carrier,
    view: view('child', { executions: [tool] }),
    messages: [message('child-message', '1', { sessionId: 'child', content: body })],
    modelOutputs: new Map(),
  };
  let refreshes = 0;
  const app = render(
    <TuiChildSessionPanel child={child} onBack={() => {}} onRefresh={() => refreshes++} />,
  );
  const tick = () => Bun.sleep(25);
  try {
    Object.defineProperty(app.stdout, 'columns', { configurable: true, get: () => 60 });
    app.stdout.emit('resize');
    await tick();
    app.stdin.write('\r');
    await tick();
    expect(app.lastFrame()).toContain('┌─ ts');
    expect(app.lastFrame()).toContain('const line0 = 0;');
    expect(app.lastFrame()).not.toContain('```ts');
    app.stdin.write('\u001b[F');
    await tick();
    expect(app.lastFrame()).toContain('COMPLETE_CHILD_TAIL');
    expect(app.lastFrame()).toContain('┼');
    expect(app.lastFrame()).not.toContain('**COMPLETE_CHILD_TAIL**');
    Object.defineProperty(app.stdout, 'columns', { configurable: true, get: () => 46 });
    app.stdout.emit('resize');
    await tick();
    app.stdin.write('\u001b[H');
    await tick();
    expect(app.lastFrame()).toContain('┌─ ts');
    app.stdin.write('\u001b[B');
    await tick();
    expect(app.lastFrame()).not.toContain('```');
    app.stdin.write('\t');
    await tick();
    app.stdin.write('\r');
    await tick();
    expect(app.lastFrame()).toContain('Read');
    expect(app.lastFrame()).toContain('actual child Tool output');
    app.stdin.write('r');
    await tick();
    expect(refreshes).toBe(1);
    expect(child.messages[0]!.content).toBe(body);
    expect(child.target.sessionId).toBe('parent');
    expect(child.view.session.nextSeq).toBe('30');
  } finally {
    app.unmount();
  }
});

test('a cancelled Shell call keeps its exact command without claiming it ran', () => {
  const original = execution('cancelled-before-dispatch', {
    definitionId: 'builtin.shell/shell.execute',
    status: 'cancelled',
    toolInput: { command: 'printf never-started' },
    result: { outcome: 'cancelled', content: 'cancel_requested' },
  });
  const card = projectInkTool(original, snapshot([original]));
  expect(card.status).toBe('cancelled');
  expect(card.detail).toBe('printf never-started');
  expect(card.detail).not.toContain('Ran');
  expect(card.summary).toBe('cancel_requested');
});
