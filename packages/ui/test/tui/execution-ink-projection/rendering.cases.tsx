import { expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import { TuiChildSessionPanel } from '../../../src/tui/child-session-panel';
import {
  InkExecution,
  inkExecutionHistoryMutable,
  inkStandaloneJobAnchor,
  inkToolArguments,
  inkToolName,
  projectInkChild,
  projectInkThought,
  projectInkTool,
} from '../../../src/tui/execution-projection';
import type { TuiChildLog } from '../../../src/tui/executions';
import { actionName, getToolDetail, getToolPreview } from '../../../src/tui/ink/render-utils';
import ToolSummaryBlock from '../../../src/tui/ink/ToolSummaryBlock';
import { buildToolSummaryLine } from '../../../src/tui/ink/tool-summary-line';
import { defaultTuiPreferences } from '../../../src/tui/preferences';
import { TuiPresentationProvider } from '../../../src/tui/presentation';
import { execution, message, snapshot, view } from './fixture';

export function registerRenderingTests() {
  test('a verified absent Files read stays done and neutral across running, settlement, thought aggregation and restored projection', () => {
    const path = 'missing 雪.txt';
    const read = execution('missing', {
      definitionId: 'files.read',
      definitionVersion: '5',
      toolCallId: 'read-call',
      toolInput: { path, offset: 2, limit: 10 },
      result: {
        outcome: 'succeeded',
        content: `File does not exist: ${JSON.stringify(path)}.`,
        details: { path, exists: false },
      },
    });
    const current = snapshot([read]);
    current.view.runs[0]!.configuration = {
      tools: [{ id: 'files.read', version: '5', extensionId: 'builtin.files' }],
    };
    const before = structuredClone(read);
    const card = projectInkTool(read, current);
    expect(card.fileMissing).toBe(true);
    expect(card.status).toBe('done');
    expect(card.detail).toBe(path);
    expect(
      projectInkTool({ ...read, status: 'running', result: null }, current).fileMissing,
    ).toBeUndefined();
    const view = render(
      <TuiPresentationProvider
        value={{ preferences: { ...defaultTuiPreferences, resolvedLanguage: 'zh-CN' } }}
      >
        <InkExecution execution={read} snapshot={current} expanded />
      </TuiPresentationProvider>,
    );
    try {
      expect(view.lastFrame()).toContain('文件不存在');
      expect(view.lastFrame()).toContain(path);
      expect(view.lastFrame()).not.toMatch(/File does not exist|lines 2-11|0 lines|ENOENT/);
    } finally {
      view.unmount();
    }
    const call = message('call', '1', {
      content: '',
      toolCalls: [
        { id: 'read-call', name: 'files.read', arguments: JSON.stringify(read.toolInput) },
      ],
    });
    const thought = projectInkThought(call, current);
    expect(thought.tools[0]?.fileMissing).toBe(true);
    expect(thought.summaryLine).not.toContain('read 1 file');
    const thoughtView = render(
      <TuiPresentationProvider
        value={{ preferences: { ...defaultTuiPreferences, resolvedLanguage: 'zh-CN' } }}
      >
        <ToolSummaryBlock
          block={{
            ...thought,
            active: true,
            latestActivity: { kind: 'tool', callId: 'read-call' },
          }}
          columns={80}
        />
      </TuiPresentationProvider>,
    );
    try {
      expect(thoughtView.lastFrame()).toContain('文件不存在');
      expect(thoughtView.lastFrame()).not.toContain('lines 2-11');
    } finally {
      thoughtView.unmount();
    }
    expect(projectInkTool(read, structuredClone(current))).toEqual(card);
    for (const status of ['failed', 'cancelled', 'outcome_unknown'] as const)
      expect(
        projectInkTool(
          { ...read, status, result: { ...(read.result as object), outcome: status } },
          current,
        ).fileMissing,
      ).toBeUndefined();
    const foreign = structuredClone(current);
    foreign.view.runs[0]!.configuration = {
      tools: [{ id: 'files.read', version: '5', extensionId: 'fixture' }],
    };
    expect(projectInkTool(read, foreign).fileMissing).toBeUndefined();
    for (const details of [
      { path: 'other', exists: false },
      { path, exists: false, baseline: {} },
      { path, code: 'ENOENT' },
    ] as Record<string, string | boolean | Record<string, never>>[])
      expect(
        projectInkTool(
          {
            ...read,
            result: {
              outcome: 'succeeded',
              content: `File does not exist: ${JSON.stringify(path)}.`,
              details,
            },
          },
          current,
        ).fileMissing,
      ).toBeUndefined();
    expect(read).toEqual(before);
  });
  test('runless root Jobs use the same Session sequence without anchoring foreign, child or malformed scopes', () => {
    const job = execution('lifecycle', {
      kind: 'job',
      runId: null,
      rootWorkSeq: '9007199254740993',
      definitionId: 'builtin.session-title/generate',
    });
    const earlier = message('earlier', '9007199254740992');
    const later = message('later', '9007199254740994');
    const current = snapshot([job], [earlier, later]);
    expect(inkStandaloneJobAnchor(job, current, [earlier])).toBeUndefined();
    expect(inkStandaloneJobAnchor(job, current, [earlier, later])).toBe('later');
    for (const invalid of [
      { originStoreId: 'foreign' },
      { sessionId: 'foreign' },
      { rootWorkSeq: '9223372036854775808' },
      { rootWorkSeq: '01' },
      { parentExecutionId: 'real-parent' },
      { childSessionId: 'child' },
    ])
      expect(inkStandaloneJobAnchor({ ...job, ...invalid }, current, [later])).toBeUndefined();
    const descendant = {
      ...current,
      view: { ...current.view, session: { ...current.view.session, parentSessionId: 'root' } },
    };
    expect(inkStandaloneJobAnchor(job, descendant, [later])).toBeUndefined();
  });

  test('nested runless Jobs retain only a complete same-work parent chain and reject foreign, missing or cyclic parents', () => {
    const parent = execution('parent-job', { kind: 'job', runId: null, rootWorkSeq: '2' });
    const job = execution('metadata-job', {
      kind: 'job',
      runId: null,
      rootWorkSeq: '2',
      parentExecutionId: parent.id,
    });
    const later = message('later', '3');
    const current = snapshot([parent, job], [later]);
    expect(inkStandaloneJobAnchor(job, current, [later])).toBe('later');
    for (const invalid of [
      { originStoreId: 'foreign' },
      { sessionId: 'foreign' },
      { runId: 'ordinary-run' },
      { kind: 'tool' as const },
      { rootWorkSeq: '1' },
      { rootWorkCommandId: 'other' },
      { childSessionId: 'child' },
      { parentExecutionId: job.id },
    ])
      expect(
        inkStandaloneJobAnchor(job, snapshot([{ ...parent, ...invalid }, job]), [later]),
      ).toBeUndefined();
    expect(inkStandaloneJobAnchor(job, snapshot([job]), [later])).toBeUndefined();
  });

  test('accepted spawn stays in live history until the exact carrier settles without changing either execution status', () => {
    const spawn = execution('spawn', {
      definitionId: 'builtin.task/task.spawn',
      result: {
        outcome: 'succeeded',
        details: { accepted: true, agent_id: 'child', state: 'queued' },
      },
    });
    const carrier = execution('carrier', {
      kind: 'job',
      runId: null,
      parentExecutionId: 'spawn',
      childSessionId: 'child',
      definitionId: 'agent/worker',
      status: 'running',
    });
    expect(inkExecutionHistoryMutable(spawn, snapshot([spawn]))).toBe(true);
    expect(inkExecutionHistoryMutable(spawn, snapshot([spawn, carrier]))).toBe(true);
    expect(spawn.status).toBe('succeeded');
    expect(carrier.status).toBe('running');
    expect(
      inkExecutionHistoryMutable(spawn, snapshot([spawn, { ...carrier, status: 'succeeded' }])),
    ).toBe(false);
    expect(
      inkExecutionHistoryMutable(spawn, snapshot([spawn, { ...carrier, rootWorkSeq: '2' }])),
    ).toBe(true);
    expect(
      inkExecutionHistoryMutable({ ...spawn, originStoreId: 'foreign' }, snapshot([spawn])),
    ).toBe(false);
    const completed = snapshot([spawn]);
    completed.view.runs = completed.view.runs.map((run) => ({
      ...run,
      isActive: false,
      status: 'completed',
    }));
    expect(inkExecutionHistoryMutable(spawn, completed)).toBe(false);
    for (const status of ['failed', 'cancelled', 'outcome_unknown'] as const)
      expect(inkExecutionHistoryMutable({ ...spawn, status }, snapshot([spawn]))).toBe(false);
    expect(
      inkExecutionHistoryMutable({ ...spawn, definitionVersion: '2' }, snapshot([spawn])),
    ).toBe(false);
  });
  test('child labels use original carrier roles for new, historical and follow-up work before preset or default', () => {
    for (const tool of ['task.spawn', 'task.follow_up']) {
      const parent = execution('task', {
        definitionId: `builtin.task/${tool}`,
        toolInput:
          tool === 'task.spawn'
            ? { prompt: 'Original delegated work', preset: 'explore' }
            : { agentId: 'child', content: 'Continue the original colleague' },
      });
      for (const role of [
        'general',
        'worker',
        'explore',
        'plan',
        'review',
        'code',
        'custom-reader',
      ]) {
        const carrier = execution('carrier', {
          kind: 'job',
          runId: null,
          definitionId: `agent/${role}`,
          parentExecutionId: parent.id,
          childSessionId: 'child',
        });
        const facts = snapshot([parent, carrier]);
        const original = structuredClone(facts);
        expect(projectInkChild(carrier, facts)?.role).toBe(role);
        expect(projectInkChild(carrier, structuredClone(facts))?.role).toBe(role);
        expect(facts).toEqual(original);
      }
    }
  });

  test('a child without a carrier role uses only its exact Run marker, then the preset, then general', () => {
    const parent = execution('task', {
      definitionId: 'builtin.task/task.spawn',
      toolInput: { prompt: 'Original delegated work' },
    });
    const carrier = execution('carrier', {
      kind: 'job',
      runId: null,
      definitionId: 'fixture/child-carrier',
      parentExecutionId: parent.id,
      childSessionId: 'child',
    });
    const facts = snapshot([parent, carrier]);
    expect(projectInkChild(carrier, facts)?.role).toBe('general');
    const legacy = view('child', {
      runs: [
        {
          ...view().runs[0]!,
          sessionId: 'child',
          originCommandId: 'child-start-carrier',
          configuration: { snapshot: { roleId: 'worker', roleVersion: '1' } },
        },
      ],
    });
    const withMarker = {
      ...facts,
      childViews: [{ executionId: carrier.id, view: legacy }],
    };
    expect(projectInkChild(carrier, withMarker)?.role).toBe('worker');
    expect(
      projectInkChild(carrier, {
        ...withMarker,
        childViews: [{ executionId: 'other-carrier', view: legacy }],
      })?.role,
    ).toBe('general');
    expect(
      projectInkChild(carrier, {
        ...withMarker,
        childViews: [
          {
            executionId: carrier.id,
            view: { ...legacy, runs: [{ ...legacy.runs[0]!, originCommandId: 'other-start' }] },
          },
        ],
      })?.role,
    ).toBe('general');
    const explicit = { ...parent, toolInput: { prompt: 'Inspect only', preset: 'explore' } };
    expect(projectInkChild(carrier, snapshot([explicit, carrier]))?.role).toBe('explore');
  });

  test('only actual same-scope failed pre-dispatch approval denial receives the user rejection message', () => {
    const denied = execution('denied', {
      definitionId: 'builtin.files/files.write',
      definitionVersion: '2',
      status: 'failed',
      result: {
        outcome: 'failed',
        content: 'approval_denied',
        details: { code: 'approval_denied', dispatchCommitted: false, adapterAttempted: false },
      },
    });
    expect(projectInkTool(denied, snapshot([denied])).summary).toBe(
      'Tool approval rejected by user.',
    );
    const foreign = { ...denied, originStoreId: 'foreign' };
    expect(projectInkTool(foreign, snapshot([foreign])).summary).not.toBe(
      'Tool approval rejected by user.',
    );
    const unknown = { ...denied, status: 'outcome_unknown' as const };
    expect(projectInkTool(unknown, snapshot([unknown])).summary).toBe(
      'Outcome unknown; original work remains unverified.',
    );
    const attempted = {
      ...denied,
      result: {
        outcome: 'failed',
        content: 'approval_denied',
        details: { code: 'approval_denied', dispatchCommitted: true, adapterAttempted: true },
      },
    };
    expect(projectInkTool(attempted, snapshot([attempted])).summary).not.toBe(
      'Tool approval rejected by user.',
    );
  });
  test('original Tool input is scoped and call arguments use only a unique exact source identity', () => {
    const source = execution('tool', { toolCallId: 'original-call' }),
      owner = message('owner', '1', {
        toolCalls: [
          { id: 'original-call', name: 'same-name', arguments: '{"path":"original.ts"}' },
        ],
      });
    expect(inkToolArguments(source, snapshot([source], [owner]))).toEqual({ path: 'original.ts' });
    expect(
      inkToolArguments({ ...source, originStoreId: 'foreign' }, snapshot([source], [owner])),
    ).toBeUndefined();
    expect(
      inkToolArguments(
        source,
        snapshot([source], [owner, { ...owner, id: 'duplicate', seq: '2' }]),
      ),
    ).toBeUndefined();
    expect(
      inkToolArguments(source, snapshot([source], [{ ...owner, runId: 'other' }])),
    ).toBeUndefined();
    expect(
      inkToolArguments({ ...source, toolInput: { path: 'saved.ts' } }, snapshot([source], [owner])),
    ).toEqual({ path: 'saved.ts' });
    expect(inkToolName('custom/same-name')).toBe('custom/same-name');
  });
  test('original builtin friendly card uses actual content and only confirmed execution time', () => {
    const source = execution('tool', { toolInput: { path: 'src/original.ts' } }),
      facts = snapshot([source]);
    const block = projectInkTool(source, facts);
    expect(block).toMatchObject({
      name: 'read_file',
      args: { path: 'src/original.ts' },
      summary: 'original body',
      status: 'done',
    });
    expect(block.elapsedMs).toBeUndefined();
    const app = render(<InkExecution execution={source} snapshot={facts} expanded columns={80} />);
    try {
      expect(app.lastFrame()).toContain('Read');
      expect(app.lastFrame()).toContain('original.ts');
      expect(app.lastFrame()).not.toContain('(1s)');
    } finally {
      app.unmount();
    }
  });
  test.each([
    'builtin.task/task.spawn',
  ])('child tree %s requires exact carrier relationship, and public child scope validates before steps', (definitionId) => {
    const parent = execution('task', {
        definitionId,
        toolInput: {
          preset: 'explore',
          prompt: 'Investigate original',
        },
      }),
      carrier = execution('carrier', {
        kind: 'job',
        runId: null,
        definitionId: 'agent/explore',
        parentExecutionId: 'task',
        childSessionId: 'child',
        status: 'running',
      });
    const childTool = execution('child-tool', {
        sessionId: 'child',
        toolInput: { path: 'src/child.ts' },
      }),
      child = view('child', {
        executions: [childTool],
        runs: [{ ...view().runs[0]!, sessionId: 'child', originCommandId: 'child-start-carrier' }],
      });
    const facts = {
      ...snapshot([parent, carrier]),
      childViews: [{ executionId: 'carrier', view: child }],
    };
    const pendingTool = {
      ...childTool,
      status: 'planned' as const,
      authorization: {
        dispatched: false,
        human: {
          interactionId: 'question',
          state: 'pending' as const,
          revision: '1',
          acceptedDecisionRevision: null,
          accepted: false,
          decision: null,
        },
      },
    };
    const waiting = {
      ...facts,
      childViews: [{ executionId: 'carrier', view: { ...child, executions: [pendingTool] } }],
    };
    expect(projectInkChild(carrier, waiting)).toMatchObject({
      awaitingApproval: true,
      approvalState: 'awaiting_user',
    });
    expect(projectInkChild(carrier, facts)).toMatchObject({
      role: 'explore',
      task: 'Investigate original',
      steps: [{ stepId: 'child-tool', toolArgs: { path: 'src/child.ts' } }],
    });
    expect(projectInkChild({ ...carrier, parentExecutionId: 'other' }, facts)).toBeUndefined();
    expect(projectInkChild({ ...carrier, rootWorkCommandId: 'other-work' }, facts)).toBeUndefined();
    expect(projectInkChild({ ...carrier, rootWorkSeq: '2' }, facts)).toBeUndefined();
    expect(projectInkChild({ ...carrier, runId: 'foreign-run' }, facts)).toBeUndefined();
    expect(
      projectInkChild(carrier, { ...facts, view: { ...facts.view, runs: [] } }),
    ).toBeUndefined();
    expect(
      projectInkChild(carrier, {
        ...facts,
        childViews: [{ executionId: 'carrier', view: { ...child, storeId: 'foreign' } }],
      })?.steps,
    ).toEqual([]);
    expect(
      projectInkChild(carrier, snapshot([{ ...parent, definitionId: 'custom/task' }, carrier])),
    ).toBeUndefined();
  });
  test('Thought tool count is one original Model message, never same-name calls from another Run', () => {
    const tool = execution('tool', { toolCallId: 'original' }),
      owner = message('owner', '1', {
        toolCalls: [{ id: 'original', name: 'read', arguments: '{"path":"original.ts"}' }],
      });
    expect(projectInkThought(owner, snapshot([tool])).tools).toMatchObject([
      { status: 'done', args: { path: 'original.ts' } },
    ]);
    expect(projectInkThought(owner, snapshot([{ ...tool, runId: 'foreign' }])).tools).toMatchObject(
      [{ status: 'queued', summary: '' }],
    );
    expect(projectInkThought(owner, snapshot([tool])).totalElapsedMs).toBeUndefined();
  });

  test('spawn and follow-up cards pin their own Run and work when one stable child contains both histories', () => {
    const spawn = execution('spawn', {
      definitionId: 'builtin.task/task.spawn',
      toolInput: { prompt: 'Original work', taskName: 'Original colleague' },
    });
    const follow = execution('follow', {
      definitionId: 'builtin.task/task.follow_up',
      rootWorkCommandId: 'other-work',
      rootWorkSeq: '2',
      toolInput: { agentId: 'child', content: 'New work' },
    });
    const first = execution('carrier-one', {
      kind: 'job',
      runId: null,
      parentExecutionId: spawn.id,
      childSessionId: 'child',
      definitionId: 'agent/worker',
      status: 'succeeded',
    });
    const second = execution('carrier-two', {
      kind: 'job',
      runId: null,
      parentExecutionId: follow.id,
      childSessionId: 'child',
      definitionId: 'agent/worker',
      rootWorkCommandId: 'other-work',
      rootWorkSeq: '2',
      status: 'running',
    });
    const oldTool = execution('old-tool', {
      sessionId: 'child',
      runId: 'first-run',
      status: 'planned',
      authorization: {
        dispatched: false,
        human: {
          interactionId: 'old-approval',
          state: 'pending',
          revision: '1',
          acceptedDecisionRevision: null,
          accepted: false,
          decision: null,
        },
      },
    });
    const newTool = execution('new-tool', {
      sessionId: 'child',
      runId: 'second-run',
      rootWorkCommandId: 'other-work',
      rootWorkSeq: '2',
      status: 'planned',
      authorization: {
        dispatched: false,
        human: {
          interactionId: 'new-approval',
          state: 'pending',
          revision: '1',
          acceptedDecisionRevision: null,
          accepted: false,
          decision: null,
        },
      },
    });
    const child = view('child', {
      executions: [
        oldTool,
        newTool,
        { ...newTool, id: 'foreign-work', rootWorkCommandId: 'wrong' },
      ],
      runs: [
        {
          ...view().runs[0]!,
          id: 'first-run',
          sessionId: 'child',
          originCommandId: 'child-start-carrier-one',
          isActive: false,
          status: 'completed',
        },
        {
          ...view().runs[0]!,
          id: 'second-run',
          sessionId: 'child',
          originCommandId: 'child-start-carrier-two',
        },
      ],
    });
    const facts = {
      ...snapshot([spawn, follow, first, second]),
      childViews: [
        { executionId: first.id, view: child },
        { executionId: second.id, view: child },
      ],
    };
    const oldCard = projectInkChild(first, facts)!;
    const newCard = projectInkChild(second, facts)!;
    expect(oldCard).toMatchObject({
      task: 'Original colleague',
      role: 'worker',
      status: 'done',
      steps: [{ stepId: 'old-tool' }],
    });
    expect(oldCard.awaitingApproval).toBeUndefined();
    expect(newCard).toMatchObject({
      task: 'New work',
      steps: [{ stepId: 'new-tool' }],
      approvalState: 'awaiting_user',
    });
    expect(newCard.steps).toHaveLength(1);
    const continued = {
      ...child,
      executions: [...child.executions, { ...newTool, id: 'report-tool', runId: 'report-run' }],
      runs: [
        ...child.runs.map((run) => ({ ...run, isActive: false })),
        {
          ...child.runs[1]!,
          id: 'report-run',
          originCommandId: 'report-exact-result',
          carrierExecutionId: second.id,
          rootWorkCommandId: second.rootWorkCommandId,
          rootWorkSeq: second.rootWorkSeq,
          isActive: true,
        },
      ],
    };
    const reportCard = projectInkChild(second, {
      ...facts,
      childViews: [{ executionId: second.id, view: continued }],
    })!;
    expect(reportCard.steps.map((step) => step.stepId)).toEqual(['new-tool', 'report-tool']);
    expect(reportCard.approvalState).toBe('awaiting_user');
    expect(
      projectInkChild(second, {
        ...facts,
        childViews: [
          {
            executionId: second.id,
            view: {
              ...continued,
              runs: continued.runs.map((run) =>
                run.id === 'report-run' ? { ...run, carrierExecutionId: first.id } : run,
              ),
            },
          },
        ],
      })!.steps.map((step) => step.stepId),
    ).toEqual(['new-tool']);
    const app = render(<InkExecution execution={second} snapshot={facts} expanded columns={80} />);
    try {
      expect(app.lastFrame()).toContain('等待你的批准');
    } finally {
      app.unmount();
    }
    expect(
      projectInkChild({ ...second, cancelRequestedAt: 10 }, facts)?.awaitingApproval,
    ).toBeUndefined();
    expect(
      projectInkChild(second, {
        ...facts,
        childViews: [{ executionId: second.id, view: { ...child, runs: [] } }],
      })?.steps,
    ).toEqual([]);
  });
  test('verified child reader retains list/detail escape levels and three-line scrolling without issuing work', async () => {
    const carrier = execution('carrier', {
        kind: 'job',
        childSessionId: 'child',
        parentExecutionId: 'task',
      }),
      messages = Array.from({ length: 25 }, (_, n) =>
        message(`message-${n}`, String(n + 1), {
          sessionId: 'child',
          content: Array.from({ length: 40 }, (_, i) => `line-${i}`).join('\n'),
        }),
      );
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
      view: view('child'),
      messages,
      modelOutputs: new Map(),
    };
    let backs = 0,
      refreshes = 0;
    const app = render(
      <TuiChildSessionPanel child={child} onBack={() => backs++} onRefresh={() => refreshes++} />,
    );
    const tick = () => Bun.sleep(25);
    try {
      await tick();
      expect(app.lastFrame()).toContain('History fully read');
      app.stdin.write('\r');
      await tick();
      expect(app.lastFrame()).toContain('Lines 1');
      app.stdin.write('\u001b[B');
      await tick();
      expect(app.lastFrame()).toContain('Lines 4');
      app.stdin.write('r');
      await tick();
      expect(refreshes).toBe(1);
      app.stdin.write('\u001b');
      await tick();
      expect(backs).toBe(0);
      app.stdin.write('\u001b');
      await tick();
      expect(backs).toBe(1);
    } finally {
      app.unmount();
    }
  });

  test('Shell Job card uses only the actual original launch parent command and current qualified tail', () => {
    const launch = execution('launch', {
      definitionId: 'builtin.shell/shell.launch',
      toolInput: { key: 'original', command: 'printf original' },
    });
    const shell = execution('shell', {
      kind: 'job',
      definitionId: 'shell.command',
      parentExecutionId: 'launch',
      status: 'running',
    });
    const facts = {
      ...snapshot([launch, shell]),
      jobTails: [
        {
          executionId: 'shell',
          content: 'actual stdout\nlast row',
          totalLines: 9,
          incomplete: true,
        },
      ],
    };
    expect(projectInkTool(shell, facts)).toMatchObject({
      name: 'shell_execute',
      args: { command: 'printf original', key: 'original' },
      liveOutput: 'actual stdout\nlast row',
      liveTotalLines: 9,
    });
    const app = render(<InkExecution execution={shell} snapshot={facts} columns={80} />);
    try {
      expect(app.lastFrame()).toContain('Bash');
      expect(app.lastFrame()).toContain('printf original');
      expect(app.lastFrame()).toContain('actual stdout');
      expect(app.lastFrame()).toContain('Output preview incomplete');
    } finally {
      app.unmount();
    }
    expect(
      projectInkTool(shell, {
        ...facts,
        view: { ...facts.view, executions: [{ ...launch, originStoreId: 'foreign' }, shell] },
      }).name,
    ).toBe('shell.command');
    expect(projectInkTool({ ...shell, parentExecutionId: 'missing' }, facts).name).toBe(
      'shell.command',
    );
  });

  test('formal short builtin IDs use frozen registered extension proof instead of same-name guesses', () => {
    const read = execution('read', {
      definitionId: 'files.read',
      toolCallId: 'read-call',
      toolInput: { path: 'formal.ts' },
    });
    const facts = snapshot([read]);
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
                  {
                    extensionId: 'builtin.files',
                    definitionId: 'files.read',
                    definitionVersion: '1',
                  },
                ],
                readOnlyDefinitions: [
                  { kind: 'tool', definitionId: 'files.read', definitionVersion: '1' },
                ],
              },
            },
          },
        },
      },
    ];
    expect(projectInkTool(read, facts).name).toBe('read_file');
    expect(projectInkTool(read, snapshot([read])).name).toBe('files.read');
  });
  test('a child builtin label uses exact Core-frozen registered tools when its role has no planning binding', () => {
    const read = execution('read', {
      definitionId: 'files.read',
      definitionVersion: '5',
      toolInput: { path: 'source.ts' },
    });
    const facts = snapshot([read]);
    facts.view.runs[0]!.configuration = {
      tools: [{ id: 'files.read', version: '5', extensionId: 'builtin.files' }],
    };
    expect(projectInkTool(read, facts).name).toBe('read_file');
    expect(projectInkTool({ ...read, definitionVersion: '1' }, facts).name).toBe('files.read');
    facts.view.runs[0]!.configuration = {
      tools: [{ id: 'files.read', version: '5', extensionId: 'custom.files' }],
    };
    expect(projectInkTool(read, facts).name).toBe('files.read');
  });

  test('retired builtin IDs use generic cards even with old registration and file-change receipts', () => {
    const after = { hash: 'a'.repeat(64), size: 1, device: '1', inode: '2' };
    const content = JSON.stringify({
      note: 'Original saved result',
      path: 'original.txt',
      baseline: after,
    });
    for (const [extensionId, ids] of [
      [
        'builtin.skill-workflow',
        [
          'activate_skill',
          'read_skill_reference',
          'complete_skill',
          'verify_skill',
          'repair_skill',
          'decide_skill_verification',
        ],
      ],
      ['builtin.files.path', ['files.read_path', 'files.write_path', 'files.edit_path']],
      ['builtin.files', ['files.list', 'files.glob', 'files.search']],
      [
        'builtin.validation',
        [
          'validation.define',
          'validation.check',
          'validation.rebind',
          'validation.auto_check',
          'validation.request_waiver',
        ],
      ],
    ] as const) {
      for (const id of ids) {
        for (const definitionId of [id, `${extensionId}/${id}`]) {
          const source = execution('retired', {
            definitionId,
            toolInput: { path: 'original.txt', base: null, pattern: 'original pattern' },
            result: {
              outcome: 'succeeded',
              content,
              details: {
                fileScope: 'external_path',
                workspaceCheckpoint: false,
                fileChange: {
                  version: 1,
                  format: 'file_content',
                  path: 'original.txt',
                  before: null,
                  after,
                  text: 'Old specialized preview',
                  truncated: false,
                },
              },
            },
          });
          const facts = snapshot([source]);
          facts.view.runs[0]!.configuration = { tools: [{ id, version: '1', extensionId }] };
          const before = structuredClone(facts);
          const card = projectInkTool(source, facts);
          expect(card).toMatchObject({
            name: definitionId,
            args: source.toolInput,
            status: 'done',
            summary: content,
          });
          expect(card.fileNotice).toBeUndefined();
          expect(card.fileAction).toBeUndefined();
          expect(card.preview).toBeUndefined();
          expect(card.detail).toBeUndefined();
          const app = render(
            <InkExecution execution={source} snapshot={facts} expanded columns={120} />,
          );
          try {
            // The existing card bounds long names; the projection retains the full identity.
            expect(app.lastFrame()).toContain(definitionId.slice(0, 30));
            expect(app.lastFrame()).toContain('Original saved result');
            expect(app.lastFrame()).not.toContain('Old specialized preview');
          } finally {
            app.unmount();
          }
          for (const [status, expected] of [
            ['failed', 'error'],
            ['cancelled', 'cancelled'],
            ['outcome_unknown', 'error'],
          ] as const) {
            const state = projectInkTool({ ...source, status }, facts);
            expect(state.status).toBe(expected);
            expect(state.name).toBe(definitionId);
            expect(state.args).toEqual({
              path: 'original.txt',
              base: null,
              pattern: 'original pattern',
            });
          }
          expect(facts).toEqual(before);
        }
      }
    }
  });

  test('current Files, Shell and Skill identities retain their existing labels', () => {
    for (const [extensionId, id, version, expected] of [
      ['builtin.files', 'files.read', '5', 'read_file'],
      ['builtin.files', 'files.write', '3', 'write_file'],
      ['builtin.files', 'files.edit', '2', 'edit_file'],
      ['builtin.files', 'files.view_images', '1', 'view_images'],
      ['builtin.image-generation', 'image.generate', '1', 'generate_image'],
      ['builtin.shell', 'shell.execute', '1', 'shell_execute'],
      ['builtin.shell', 'shell.launch', '1', 'shell_execute'],
      ['builtin.shell', 'shell.read', '1', 'shell.read'],
      ['builtin.shell', 'shell.wait', '1', 'shell.wait'],
      ['builtin.shell', 'shell.stop', '1', 'shell.stop'],
      ['builtin.skills', 'skills.load', '1', 'skills.load'],
      ['builtin.skills', 'skills.resource', '1', 'skills.resource'],
    ] as const) {
      const source = execution('current', { definitionId: id, definitionVersion: version });
      const facts = snapshot([source]);
      facts.view.runs[0]!.configuration = { tools: [{ id, version, extensionId }] };
      expect(projectInkTool(source, facts).name).toBe(expected);
      const toolLabels = [
        {
          executionId: source.id,
          originStoreId: 'store',
          sessionId: source.sessionId,
          runId: source.runId,
          definitionId: source.definitionId,
          definitionVersion: source.definitionVersion,
          label: `Original ${id}`,
        },
      ];
      expect(projectInkTool(source, { ...facts, toolLabels }).name).toBe(`Original ${id}`);
    }
  });

  test('generated image receipt gives a scoped export command only on verified success', () => {
    const source = execution('picture', {
      definitionId: 'image.generate',
      definitionVersion: '1',
      status: 'succeeded',
      result: { outcome: 'succeeded', content: '{"attachment":"image-0123456789ab.png"}' },
    });
    const facts = snapshot([source]);
    facts.view.runs[0]!.configuration = {
      tools: [{ id: 'image.generate', version: '1', extensionId: 'builtin.image-generation' }],
    };
    expect(projectInkTool(source, facts).summary).toBe('/export image image-0123456789ab.png');
    expect(projectInkTool({ ...source, status: 'failed' }, facts).summary).not.toContain('/export');
  });
  test('retired search aliases use generic names and counts without guessing path or pattern details', () => {
    for (const name of ['search_content', 'search_files', 'glob']) {
      const args = { pattern: '*.md', path: '.' };
      expect(actionName(name)).toBe(name);
      expect(getToolPreview(name, args)).toBeUndefined();
      expect(getToolDetail(name, args)).toBeUndefined();
      const tool = {
        callId: name,
        name,
        args,
        status: 'done' as const,
        ok: true,
        summary: 'Saved result',
      };
      expect(buildToolSummaryLine([tool])).toBe('1 tool call');
      const app = render(
        <ToolSummaryBlock
          columns={100}
          block={{
            id: 0,
            kind: 'tool_summary',
            createdAt: 0,
            tools: [tool],
            summaryLine: '1 tool call',
            active: true,
            hasThought: false,
          }}
        />,
      );
      try {
        expect(app.lastFrame()).toContain(name);
        expect(app.lastFrame()).toContain('1 tool call');
        expect(app.lastFrame()).not.toContain('*.md');
      } finally {
        app.unmount();
      }
    }
  });

  test('retired child searches preserve original arguments without adding the former default path', () => {
    const parent = execution('task', {
      definitionId: 'builtin.task/task.spawn',
      toolInput: { preset: 'explore', prompt: 'Original delegated work' },
    });
    const carrier = execution('carrier', {
      kind: 'job',
      runId: null,
      definitionId: 'agent/explore',
      parentExecutionId: parent.id,
      childSessionId: 'child',
    });
    const childTool = execution('child-tool', {
      sessionId: 'child',
      definitionId: 'files.search',
      definitionVersion: '2',
      toolInput: { query: 'original query' },
    });
    const child = view('child', {
      executions: [childTool],
      runs: [
        {
          ...view().runs[0]!,
          sessionId: 'child',
          originCommandId: 'child-start-carrier',
          configuration: {
            tools: [{ id: 'files.search', version: '2', extensionId: 'builtin.files' }],
          },
        },
      ],
    });
    const facts = {
      ...snapshot([parent, carrier]),
      childViews: [{ executionId: 'carrier', view: child }],
    };
    const before = structuredClone(facts);
    expect(projectInkChild(carrier, facts)?.steps).toEqual([
      expect.objectContaining({
        toolName: 'files.search',
        toolArgs: { query: 'original query' },
        summary: 'original body',
        status: 'success',
      }),
    ]);
    expect(facts).toEqual(before);
  });

  test('readonly aggregation consumes consecutive exact original calls and frozen read-only definitions', async () => {
    const { projectInkExecutionGroups, InkExecutionGroupView } = await import(
      '../../../src/tui/execution-projection'
    );
    const one = execution('read-one', {
        definitionId: 'files.read',
        toolCallId: 'call-one',
        toolInput: { path: 'one.ts' },
        status: 'running',
      }),
      two = execution('read-two', {
        definitionId: 'files.read',
        toolCallId: 'call-two',
        toolInput: { path: 'two.ts' },
        status: 'running',
      }),
      model = execution('model', { kind: 'model', definitionId: 'model' });
    const owner = message('batch', '1', {
      sourceIds: ['model'],
      toolCalls: [
        { id: 'call-one', name: 'files.read', arguments: '{"path":"one.ts"}' },
        { id: 'call-two', name: 'files.read', arguments: '{"path":"two.ts"}' },
      ],
    });
    const facts = snapshot([model, one, two], [owner]);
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
                  {
                    extensionId: 'builtin.files',
                    definitionId: 'files.read',
                    definitionVersion: '1',
                  },
                ],
                readOnlyDefinitions: [
                  { kind: 'tool', definitionId: 'files.read', definitionVersion: '1' },
                ],
              },
            },
          },
        },
      },
    ];
    const groups = projectInkExecutionGroups(facts);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      kind: 'readonly_tools',
      executionIds: ['read-one', 'read-two'],
      block: { summaryLine: 'read 2 files', active: true },
    });
    const app = render(<InkExecutionGroupView group={groups[0]!} columns={80} />);
    try {
      expect(app.lastFrame()).toContain('read 2 files');
      expect(app.lastFrame()).toContain('one.ts');
      expect(app.lastFrame()).toContain('two.ts');
    } finally {
      app.unmount();
    }
    expect(projectInkExecutionGroups({ ...facts, view: { ...facts.view, runs: [] } })).toEqual([]);
    expect(
      projectInkExecutionGroups({
        ...facts,
        messages: [owner, { ...owner, id: 'duplicated-batch', seq: '2' }],
      }),
    ).toEqual([]);
  });
}
