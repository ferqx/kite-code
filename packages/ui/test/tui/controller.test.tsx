import { expect, test } from 'bun:test';
import type { Command, Interaction, SessionView } from '@kite-ai/client';
import { render } from 'ink-testing-library';
import { activity, TuiController, type TuiPort, TuiSession } from '../../src/tui';
import { TuiExecutionPanel } from '../../src/tui/execution-panel';
import { TuiPresentationProvider } from '../../src/tui/presentation';
import { registerCommandsTests } from './controller/commands.cases';
import { card, command, fixture, snapshot } from './controller/fixture';

registerCommandsTests();

test('late output and disposed observer cannot publish or reopen reads, failed attachments keep original card waiting', async () => {
  const f = fixture(),
    c = new TuiController(f.port);
  const reviewedCard = {
    ...card,
    request: {
      options: [
        { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
        {
          optionId: 'scope-example',
          kind: 'scope',
          presentation: {
            label: '本 Session 相同命令',
            details: ['仅限此会话的完整相同命令、环境与执行范围'],
          },
        },
      ],
      policy: {
        review: {
          kind: 'artifact',
          complete: true,
          reference: {
            id: 'original-review',
            mediaType: 'text/plain',
            size: '1',
            scope: { kind: 'execution', id: card.executionId! },
          },
        },
      },
    },
  };
  const message = {
    ...snapshot().messages[0]!,
    outputBody: {
      kind: 'model_output' as const,
      executionId: 'output',
      complete: true,
      contentBytes: '1',
      reasoningBytes: '0',
      toolCallCount: 0,
    },
  };
  f.port.readSession = async (id) => ({
    ...snapshot(id),
    messages: [{ ...message, sessionId: id }],
    interactions: [{ ...reviewedCard, presentationSessionId: id }],
  });
  let release!: (value: import('@kite-ai/client').ModelOutputSnapshot) => void,
    signal!: AbortSignal;
  f.port.readModelOutput = async (_id, _execution, s) => {
    signal = s;
    return new Promise((r) => {
      release = r;
    });
  };
  await c.select('a');
  const reading = c.loadOutput(message);
  await c.select('b');
  release({
    storeId: 'store',
    sessionId: 'a',
    rootSessionId: 'a',
    runId: 'run',
    executionId: 'output',
    originCommandId: 'original',
    rootWorkCommandId: 'original',
    rootWorkSeq: '1',
    attempt: 1,
    status: 'succeeded',
    bodyHash: 'hostverified',
    bodyBytes: '1',
    contentBytes: '1',
    reasoningBytes: '0',
    snapshotCursor: '1',
    output: { content: 'x', reasoning: '', toolCalls: [], complete: true },
  });
  await reading;
  expect(signal.aborted).toBe(true);
  expect(c.state.fullOutputs.size).toBe(0);
  f.port.readAttachment = async () => {
    throw new Error('scope_denied');
  };
  await c.loadAttachment({ ...card, presentationSessionId: 'b' });
  expect(c.state.error).toBe('scope_denied');
  expect(c.state.attachment).toBeUndefined();
  await c.answer({ ...reviewedCard, presentationSessionId: 'b' }, 'approve');
  expect(f.writes).toHaveLength(0);
  c.dispose();
  let reads = 0;
  f.port.readSession = async () => {
    reads++;
    return snapshot();
  };
  await c.select('a');
  expect(reads).toBe(0);
  expect(f.cancels).toHaveLength(0);
});

test('independent Markdown AST renders structures and keeps HTML, media, relative paths and control protocols as full safe text', async () => {
  const { TerminalMarkdown } = await import('../../src/tui');
  const content =
    '# Title\n\nParagraph **bold** and `code`.\n\n- item\n\n> quote\n\n```ts\nconst x=1;\n```\n\n| A | B |\n|---|---|\n| left | right |\n\n<script>unsafe()</script>\n\n![alt](https://invalid.example/image) [file](./relative.ts)\n\n\u001b]8;;https://invalid.example\u0007full tail';
  const terminal = render(<TerminalMarkdown content={content} />);
  await Bun.sleep(30);
  const frame = terminal.lastFrame()!;
  expect(frame).toContain('Title');
  expect(frame).toContain('const x=1;');
  expect(frame).toContain('│ left │ right │');
  expect(frame).toContain('<script>unsafe()</script>');
  expect(frame).toContain('./relative.ts');
  expect(frame).toContain('!alt (https://invalid.example/image)');
  expect(frame).toContain('\\u001b]8;;https://invalid.example\\u0007full tail');
  terminal.unmount();
});

for (const mismatch of [
  'kind',
  'store',
  'session',
  'id',
  'interaction',
  'revision',
  'outcome',
  'status',
]) {
  test(`unknown original answer rejects ${mismatch} receipt after terminal work, switching and cancel`, async () => {
    const f = fixture();
    f.port.readSession = async (id) => ({
      ...snapshot(id),
      interactions: id === 'a' ? [card] : [],
    });
    let posts = 0;
    let frozen!: Parameters<TuiPort['answer']>[2];
    f.port.answer = async (_session, _interaction, request) => {
      posts++;
      frozen = request;
      throw new Error('answer POST response lost');
    };
    const c = new TuiController(f.port);
    await c.select('a');
    await c.answer(card, 'approve');
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.answer)).toBe(true);
    const original = c.state.intent!;
    await c.cancel();
    expect(f.cancels).toHaveLength(1);
    expect(f.cancels[0]).toMatchObject({ id: 'a', intent: { targetCommandId: 'original' } });
    expect(c.state.intent).toEqual(original);
    f.port.readSession = async (id) => snapshot(id, false);
    await c.select('b');
    let gets = 0;
    const valid: Command = {
      ...command(original.commandId, 'a'),
      kind: 'interaction.answer',
      status: 'applied',
      receipt: { outcome: 'answer_saved', interactionId: 'card', decisionRevision: '8' },
    };
    const invalid = structuredClone(valid);
    if (mismatch === 'kind') invalid.kind = 'run.start';
    if (mismatch === 'store') invalid.originStoreId = 'other';
    if (mismatch === 'session') invalid.sessionId = 'b';
    if (mismatch === 'id') invalid.id = 'another';
    if (mismatch === 'status') invalid.status = 'accepted';
    if (['interaction', 'revision', 'outcome'].includes(mismatch))
      invalid.receipt = {
        outcome: mismatch === 'outcome' ? 'other' : 'answer_saved',
        interactionId: mismatch === 'interaction' ? 'other' : 'card',
        decisionRevision: mismatch === 'revision' ? '9' : '8',
      };
    f.port.getCommand = async (id, session) => {
      expect(id).toBe(original.commandId);
      expect(session).toBe('a');
      return ++gets === 1 ? invalid : valid;
    };
    await c.lookup();
    expect(c.state.intent?.phase).toBe('unknown');
    await c.answer(card, 'approve');
    await c.send();
    expect(posts).toBe(1);
    await c.lookup();
    expect(c.state.intent).toMatchObject({
      sessionId: 'a',
      commandId: original.commandId,
      phase: 'applied',
    });
    await c.select('a');
    f.port.readSession = async () => ({ ...snapshot(), interactions: [card] });
    await c.select('a');
    await c.answer(card, 'approve');
    expect(posts).toBe(1);
    expect(gets).toBe(2);
    c.dispose();
  });
}

test('Ink Ctrl+L does nothing; explicit /clear changes only display and preserves the unknown original answer', async () => {
  const f = fixture();
  let terminal = false;
  const events: string[] = [];
  f.port.reconcileSession = async (id) => {
    events.push(`reconcile:${id}`);
  };
  f.port.readSession = async (id) => {
    events.push(`read:${id}`);
    return { ...snapshot(id, !terminal), interactions: terminal ? [] : [card] };
  };
  f.port.answer = async () => {
    throw new Error('lost answer response');
  };
  const c = new TuiController(f.port);
  await c.select('a');
  await c.answer(card, 'approve');
  terminal = true;
  await c.select('b');
  expect(events).toContain('reconcile:a');
  expect(events).toContain('reconcile:b');
  events.length = 0;
  f.port.getCommand = async (id, session) => {
    events.push(`get:${session}:${id}`);
    return {
      ...command(id, session),
      kind: 'interaction.answer',
      status: 'applied',
      receipt: { outcome: 'answer_saved', interactionId: 'card', decisionRevision: '8' },
    };
  };
  const rendered = render(<TuiSession testDiagnostics controller={c} />);
  await Bun.sleep(25);
  rendered.stdin.write('\u000c');
  await Bun.sleep(40);
  expect(events).toEqual([]);
  expect(c.state.sessionId).toBe('b');
  expect(c.state.intent).toMatchObject({ sessionId: 'a', phase: 'unknown' });
  expect(c.state.snapshot?.messages).toHaveLength(1);
  expect(c.visibleMessages).toHaveLength(1);
  expect(rendered.lastFrame()).toContain('full正文尾部');
  expect(f.writes).toEqual([]);
  expect(f.cancels).toEqual([]);
  rendered.stdin.write('/clear\r');
  await Bun.sleep(40);
  expect(events).toEqual([]);
  expect(c.state.sessionId).toBe('b');
  expect(c.state.intent).toMatchObject({ sessionId: 'a', phase: 'unknown' });
  expect(c.state.snapshot?.messages).toHaveLength(1);
  expect(c.visibleMessages).toHaveLength(0);
  expect(rendered.lastFrame()).not.toContain('full正文尾部');
  expect(f.writes).toEqual([]);
  expect(f.cancels).toEqual([]);
  rendered.unmount();
  c.dispose();
});

test('clear preserves the full history, pending approval, draft and active work while new display facts remain visible', async () => {
  const f = fixture();
  let current = {
    ...snapshot(),
    interactions: [card],
    view: {
      ...snapshot().view,
      executions: [
        {
          id: 'done',
          kind: 'tool',
          status: 'succeeded',
          resultRevision: '1',
        },
        {
          id: 'uncertain',
          kind: 'tool',
          status: 'outcome_unknown',
          resultRevision: null,
        },
      ] as SessionView['executions'],
    },
  };
  f.port.readSession = async (id) => (id === 'a' ? current : snapshot(id));
  const c = new TuiController(f.port);
  await c.select('a');
  c.setDraft('retained text');
  const original = c.state.snapshot;
  const originalActivity = activity(original);
  c.clearDisplay();
  expect(c.state.snapshot).toBe(original);
  expect(c.state.draft).toBe('retained text');
  expect(c.state.snapshot?.interactions).toEqual([card]);
  expect(activity(c.state.snapshot)).toBe(originalActivity);
  expect(c.visibleMessages).toHaveLength(0);
  expect(c.visibleExecutions.map((execution) => execution.id)).toEqual(['uncertain']);
  await c.select('a');
  expect(c.visibleMessages).toHaveLength(0);
  // Even a port that updates its original DTO cannot change the captured display baseline.
  current.messages[0]!.content = 'new actual content';
  await c.select('a');
  expect(c.visibleMessages.map((message) => message.content)).toEqual(['new actual content']);
  current = {
    ...current,
    messages: [...current.messages, { ...current.messages[0]!, id: 'next', seq: '2' }],
  };
  await c.select('a');
  expect(c.visibleMessages.map((message) => message.id)).toEqual(['message', 'next']);
  await c.select('b');
  expect(c.visibleMessages).toHaveLength(1);
  await c.select('a');
  expect(c.visibleMessages).toHaveLength(2);
  expect(f.writes).toEqual([]);
  expect(f.cancels).toEqual([]);
  c.dispose();
});

test('lost cancel receipt retains its own original GET after the unknown answer is recovered', async () => {
  const f = fixture();
  f.port.readSession = async () => ({ ...snapshot(), interactions: [card] });
  f.port.answer = async () => {
    throw new Error('lost answer');
  };
  f.port.cancel = async () => {
    throw new Error('lost cancel');
  };
  const c = new TuiController(f.port);
  await c.select('a');
  await c.answer(card, 'approve');
  const answerId = c.state.intent!.commandId;
  await c.cancel();
  const gets: string[] = [];
  f.port.getCommand = async (id, session) => {
    gets.push(`${session}/${id}`);
    return id === answerId
      ? {
          ...command(id, session),
          kind: 'interaction.answer',
          status: 'applied',
          receipt: { outcome: 'answer_saved', interactionId: 'card', decisionRevision: '8' },
        }
      : { ...command(id, session), kind: 'command.cancel', status: 'applied' };
  };
  await c.lookup();
  await c.lookup();
  expect(gets).toEqual(['a/id1', 'a/id2']);
  expect(c.state.intent).toMatchObject({
    kind: 'command.cancel',
    phase: 'applied',
    sessionId: 'a',
  });
  c.dispose();
});

for (const blocked of ['stale', 'unknown'] as const)
  test(`Ink composer editing preserves ${blocked} guard and emits zero new task POST`, async () => {
    const f = fixture(),
      c = new TuiController(f.port);
    await c.select('a');
    if (blocked === 'stale') c.observationUnavailable('owned_negative');
    else {
      f.port.submit = async (id, intent) => {
        f.writes.push({ id, intent });
        throw Error('original response lost');
      };
      c.setDraft('original unknown');
      await c.send();
      expect(c.state.intent?.phase).toBe('unknown');
    }
    const before = f.writes.length,
      app = render(<TuiSession testDiagnostics controller={c} />);
    try {
      await Bun.sleep(20);
      app.stdin.write('编辑🙂');
      await Bun.sleep(20);
      app.stdin.write('\r');
      await Bun.sleep(20);
      expect(c.state.draft).toContain('编辑🙂');
      expect(f.writes).toHaveLength(before);
      expect(f.cancels).toHaveLength(0);
    } finally {
      app.unmount();
      c.dispose();
    }
  });

test('pending chooser preserves independent original card drafts and clears only changed revisions without POST', async () => {
  const f = fixture();
  let cards = [
    { ...card, id: 'sibling-a', kind: 'question' as const },
    { ...card, id: 'sibling-b', sessionId: 'child-b', kind: 'question' as const },
    { ...card, id: 'root-card', sessionId: 'a', kind: 'question' as const },
  ];
  f.port.readSession = async () => ({ ...snapshot(), interactions: cards });
  const c = new TuiController(f.port);
  await c.select('a');
  const app = render(<TuiSession testDiagnostics controller={c} />);
  const key = async (input: string) => {
    app.stdin.write(input);
    await Bun.sleep(20);
  };
  try {
    await Bun.sleep(20);
    await key('\x02');
    await key('\r');
    await key('A独立草稿');
    await key('\x02');
    expect(app.lastFrame()).toContain('Pending cards · 3');
    await key('\x1b[B');
    await key('\r');
    await key('B独立草稿');
    await key('\x02');
    await key('\x1b[A');
    await key('\r');
    expect(app.lastFrame()).toContain('A独立草稿');
    expect(app.lastFrame()).not.toContain('B独立草稿');
    cards = cards.map((item) => (item.id === 'sibling-a' ? { ...item, revision: '8' } : item));
    await c.select('a');
    await Bun.sleep(20);
    expect(app.lastFrame()).not.toContain('A独立草稿');
    await key('\x02');
    await key('\x1b[B');
    await key('\r');
    expect(app.lastFrame()).toContain('B独立草稿');
    expect(f.writes).toHaveLength(0);
    expect(f.cancels).toHaveLength(0);
  } finally {
    app.unmount();
    c.dispose();
  }
});

test('independent complete attachments retain original scopes across selection; revised card cannot borrow earlier review', async () => {
  const f = fixture();
  const attached = (id: string, source: string): Interaction => ({
    ...card,
    id,
    sessionId: source,
    request: {
      options: [{ optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } }],
      policy: {
        review: {
          kind: 'artifact',
          complete: true,
          reference: {
            id: `body-${id}`,
            mediaType: 'text/plain',
            size: '100001',
            scope: { kind: 'execution', id: `effect-${id}` },
          },
        },
      },
    },
  });
  let cards = [attached('one', 'child-one'), attached('two', 'child-two')];
  f.port.readSession = async (id) => ({ ...snapshot(id), interactions: id === 'a' ? cards : [] });
  const bodies = new Map(
    cards.map((item) => [
      item.id,
      `${item.sessionId} ${'完整正文'.repeat(25000)} EXACT_${item.id}`,
    ]),
  );
  const reads: string[] = [];
  f.port.readAttachment = async (item) => {
    reads.push(
      `${item.originStoreId}/${item.sessionId}/${item.presentationSessionId}/${item.id}/${item.revision}`,
    );
    return bodies.get(item.id)!;
  };
  const c = new TuiController(f.port);
  await c.select('a');
  await c.loadAttachment(cards[0]!);
  await c.loadAttachment(cards[1]!);
  expect(c.state.attachments.size).toBe(2);
  expect([...c.state.attachments.values()]).toEqual([...bodies.values()]);
  await c.select('b');
  await c.select('a');
  expect(c.state.attachments.size).toBe(2);
  cards = cards.map((item) => (item.id === 'one' ? { ...item, revision: '8' } : item));
  await c.select('a');
  expect(c.state.attachments.size).toBe(1);
  await c.answer(cards[0]!, 'approve');
  expect(f.writes).toHaveLength(0);
  await c.loadAttachment(cards[0]!);
  expect(c.state.attachments.size).toBe(2);
  expect(reads).toEqual([
    'store/child-one/a/one/7',
    'store/child-two/a/two/7',
    'store/child-one/a/one/8',
  ]);
  c.dispose();
});

test('open pending chooser freezes exact original rows when the paged directory changes', async () => {
  const f = fixture();
  let cards = [
    { ...card, id: 'one' },
    { ...card, id: 'two', sessionId: 'other-child' },
  ];
  f.port.readSession = async () => ({ ...snapshot(), interactions: cards });
  const c = new TuiController(f.port);
  await c.select('a');
  const app = render(<TuiSession testDiagnostics controller={c} />);
  const key = async (input: string) => {
    app.stdin.write(input);
    await Bun.sleep(20);
  };
  try {
    await Bun.sleep(20);
    await key('\x02');
    await key('\r');
    await key('\x02');
    await key('\x1b[B');
    cards = [{ ...cards[0]! }, { ...cards[1]!, revision: '8' }, { ...card, id: 'new-card' }];
    await c.select('a');
    await Bun.sleep(20);
    expect(app.lastFrame()!.replace(/\s+/g, ' ')).toContain('changed; reopen to select');
    await key('\r');
    expect(app.lastFrame()).toContain('approval [one]');
    expect(app.lastFrame()).not.toContain('approval [new-card]');
    expect(f.writes).toHaveLength(0);
    expect(f.cancels).toHaveLength(0);
  } finally {
    app.unmount();
    c.dispose();
  }
});

for (const blocked of ['unknown-observation', 'preparation-close', 'preparation-switch'] as const)
  test(`single Job stop ${blocked} emits zero POST and never cancels parent`, async () => {
    const f = fixture();
    const actual = {
      id: 'job-one',
      originStoreId: 'store',
      sessionId: 'a',
      runId: null,
      kind: 'job' as const,
      definitionId: 'ordinary',
      definitionVersion: '1',
      status: 'running' as const,
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
      parentExecutionId: 'parent',
      childSessionId: null,
    };
    f.port.readSession = async (id) => ({
      ...snapshot(id, false),
      interactions: [],
      view: { ...snapshot(id, false).view, executions: id === 'a' ? [actual] : [] },
    });
    let post = 0,
      finish!: (value: typeof actual) => void;
    f.port.executions = {
      getRun: async () => {
        throw Error('unused');
      },
      getExecution: async () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      output: async () => {
        throw Error('unused');
      },
      getView: async () => {
        throw Error('unused');
      },
      messages: async () => {
        throw Error('unused');
      },
      modelOutput: async () => {
        throw Error('unused');
      },
      stop: async () => {
        post++;
        throw Error('forbidden');
      },
      getCommand: async () => {
        throw Error('unused');
      },
    };
    const c = new TuiController(f.port);
    await c.select('a');
    c.openExecutions();
    if (blocked === 'unknown-observation') {
      c.observationUnavailable('SSE lost');
      await c.stopJob('job-one');
    } else {
      const pending = c.stopJob('job-one');
      await Bun.sleep(0);
      if (blocked === 'preparation-close') c.closePanel();
      else await c.select('b');
      finish(actual);
      await pending;
    }
    expect(post).toBe(0);
    expect(f.cancels).toHaveLength(0);
    expect(c.state.jobStops.size).toBe(0);
    c.dispose();
  });

test('single Job lost response survives Session switch and close; lookup keeps original scope and zero new POST', async () => {
  const f = fixture(),
    job = {
      id: 'job-one',
      originStoreId: 'store',
      sessionId: 'a',
      runId: null,
      kind: 'job' as const,
      definitionId: 'one',
      definitionVersion: '1',
      status: 'running' as const,
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
      parentExecutionId: 'parent',
      childSessionId: null,
    };
  f.port.readSession = async (id) => ({
    ...snapshot(id, false),
    view: {
      ...snapshot(id, false).view,
      executions: id === 'a' ? [job] : [{ ...job, id: 'job-two', sessionId: id }],
    },
  });
  const posts: unknown[] = [],
    gets: string[] = [];
  f.port.executions = {
    getRun: async () => {
      throw Error('unused');
    },
    getExecution: async () => job,
    output: async () => {
      throw Error('unused');
    },
    getView: async () => {
      throw Error('unused');
    },
    messages: async () => {
      throw Error('unused');
    },
    modelOutput: async () => {
      throw Error('unused');
    },
    stop: async (session, request) => {
      posts.push({ session, request });
      throw Error('physical response lost');
    },
    getCommand: async (id) => {
      gets.push(id);
      return {
        ...command(id, 'a'),
        kind: 'execution.cancel',
        status: 'applied',
        receipt: {
          kind: 'execution.cancel',
          executionId: 'job-two',
          outcome: 'cancel_requested',
          affectedCount: 1,
        },
      };
    },
  };
  const c = new TuiController(f.port);
  await c.select('a');
  c.openExecutions();
  await c.stopJob('job-one');
  const intent = [...c.state.jobStops.values()][0]!;
  expect(intent.phase).toBe('unknown');
  c.closePanel();
  await c.select('b');
  c.openExecutions();
  await c.stopJob('job-two');
  await c.lookup();
  expect([...c.state.jobStops.values()][0]!.phase).toBe('unknown');
  expect(posts).toEqual([
    {
      session: 'a',
      request: {
        kind: 'execution.cancel',
        expectedStoreId: 'store',
        commandId: intent.request.commandId,
        executionId: 'job-one',
      },
    },
  ]);
  expect(gets).toEqual([intent.request.commandId]);
  expect(f.cancels).toHaveLength(0);
  c.dispose();
});

test('cold caller GET cannot clear later draft or single-use Plan mode; reader cancellation and wrong full identity keep original unknown', async () => {
  const f = fixture();
  f.port.readSession = async (id) => snapshot(id, false);
  const intent = {
    scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
    request: {
      kind: 'run.start' as const,
      expectedStoreId: 'store',
      commandId: 'cold-original',
      content: 'old request',
      extensionInputs: [
        { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'plan' } },
      ],
    },
    target: { kind: 'session' as const, id: 'a' },
    subjectId: 'original-subject',
    bodyDigest: 'a'.repeat(64),
    requestDigest: 'b'.repeat(64),
    draft: { id: 'c'.repeat(64), revision: '1', textDigest: 'd'.repeat(64) },
  };
  let reads = 0;
  f.port.callers = {
    list: async () => [{ intent, phase: 'unknown' }],
    prepare: async () => {
      throw Error('unexpected prepare');
    },
    submit: async () => {
      throw Error('unexpected POST');
    },
    clear: async () => {
      throw Error('unknown cannot clear');
    },
    lookup: async (original) => {
      reads++;
      return {
        intent: original,
        phase: 'applied',
        command: {
          ...command('cold-original', 'a'),
          kind: 'run.start',
          status: 'applied',
          receipt: { runId: 'original-run' },
        },
      };
    },
  };
  const c = new TuiController(f.port);
  await c.restoreCallers();
  await c.select('a');
  c.setDraft('NEW DRAFT🙂');
  c.togglePlanning();
  await c.openRecovery();
  expect(c.state.panel).toBe('recovery');
  const key = [...c.state.callers.keys()][0]!;
  await c.lookupCaller(key);
  expect(reads).toBe(1);
  expect(c.state.draft).toBe('NEW DRAFT🙂');
  expect(c.state.planning).toBe(true);
  expect(f.writes).toHaveLength(0);
  f.port.callers.list = async () => [
    { intent: { ...intent, scope: { ...intent.scope, workspaceId: 'wrong-w' } }, phase: 'unknown' },
  ];
  await c.restoreCallers();
  expect(c.state.callerUnavailable).toBe('caller_restore_conflict');
  expect(c.state.callers.get(key)?.intent.scope.workspaceId).toBe('w');
  f.port.callers.list = async () => [{ intent, phase: 'unknown' }];
  c.dispose();
  f.port.callers.lookup = async (original) => ({
    intent: { ...original, subjectId: 'wrong-subject' },
    phase: 'applied',
  });
  const cold = new TuiController(f.port);
  await cold.restoreCallers();
  await cold.select('a');
  await cold.lookupCaller(key);
  expect(cold.state.callers.get(key)?.phase).toBe('unknown');
  let aborted = false;
  f.port.callers.lookup = (original, signal) =>
    new Promise((resolve) =>
      signal.addEventListener(
        'abort',
        () => {
          aborted = true;
          resolve({ intent: original, phase: 'unknown' });
        },
        { once: true },
      ),
    );
  const waiting = cold.lookupCaller(key);
  cold.cancelCallerRead();
  await waiting;
  expect(aborted).toBe(true);
  expect(cold.state.callers.get(key)?.phase).toBe('unknown');
  expect(f.writes).toHaveLength(0);
  cold.dispose();
});

test('prepare refusal is zero POST and retains original draft; a later explicit retry may use a new Command', async () => {
  const f = fixture();
  f.port.readSession = async (id) => snapshot(id, false);
  let prepares = 0,
    posts = 0;
  f.port.callers = {
    list: async () => [],
    prepare: async () => {
      prepares++;
      throw Error('caller_intent_limit');
    },
    submit: async () => {
      posts++;
      throw Error('unexpected');
    },
    lookup: async () => {
      throw Error('unexpected');
    },
    clear: async () => {
      throw Error('unexpected');
    },
  };
  const c = new TuiController(f.port);
  await c.select('a');
  c.setDraft('原完整正文');
  await c.send();
  expect(c.state.intent?.phase).toBe('rejected');
  expect(c.state.error).toBe('caller_intent_limit');
  expect(c.state.draft).toBe('原完整正文');
  await c.send();
  expect(prepares).toBe(2);
  expect(posts).toBe(0);
  c.dispose();
});

test('capacity refusal never strands a cancellation or exact Job stop as unknown before any POST', async () => {
  const f = fixture();
  let prepares = 0,
    posts = 0;
  f.port.callers = {
    list: async () => [],
    prepare: async () => {
      prepares++;
      throw Error('caller_capacity_exceeded');
    },
    submit: async () => {
      posts++;
      throw Error('unexpected');
    },
    lookup: async () => {
      throw Error('unexpected');
    },
    clear: async () => {
      throw Error('unexpected');
    },
  };
  const c = new TuiController(f.port);
  await c.select('a');
  await c.cancel();
  await c.cancel();
  expect(prepares).toBe(2);
  expect(posts).toBe(0);
  expect(c.state.intent?.phase).toBe('rejected');
  c.dispose();
  const job = {
    id: 'job-one',
    originStoreId: 'store',
    sessionId: 'a',
    runId: null,
    kind: 'job' as const,
    definitionId: 'one',
    definitionVersion: '1',
    status: 'running' as const,
    result: null,
    resultRevision: '0',
    cancelRequestedAt: null,
    parentExecutionId: null,
    childSessionId: null,
  };
  f.port.readSession = async (id) => {
    const s = snapshot(id, false);
    s.view.executions = [job];
    return s;
  };
  const unused = async (): Promise<never> => {
    throw Error('unexpected execution mutation or reader');
  };
  f.port.executions = {
    getRun: async () => {
      throw Error('unused');
    },
    getExecution: async () => job,
    output: unused,
    getView: unused,
    messages: unused,
    modelOutput: unused,
    stop: unused,
    getCommand: unused,
  };
  const j = new TuiController(f.port);
  await j.select('a');
  await j.stopJob('job-one');
  await j.stopJob('job-one');
  expect(prepares).toBe(4);
  expect(posts).toBe(0);
  expect([...j.state.jobStops.values()].map((i) => i.phase)).toEqual(['rejected', 'rejected']);
  expect(j.state.error).toBe('caller_capacity_exceeded');
  j.dispose();
});

test('restored background Job remains readable without preparing a historical stop', async () => {
  const f = fixture(),
    job = {
      id: 'saved-job',
      originStoreId: 'original-store',
      sessionId: 'a',
      runId: null,
      kind: 'job' as const,
      definitionId: 'saved',
      definitionVersion: '1',
      status: 'running' as const,
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
      parentExecutionId: null,
      childSessionId: null,
    };
  f.port.readSession = async (id) => ({
    ...snapshot(id, false),
    interactions: [],
    view: { ...snapshot(id, false).view, executions: [job] },
  });
  let stops = 0,
    reads = 0;
  const unused = async (): Promise<never> => {
    throw Error('unused');
  };
  f.port.executions = {
    getExecution: async () => job,
    getRun: unused,
    output: async () => {
      reads++;
      return { items: [], highWaterSeq: '0' };
    },
    getView: unused,
    messages: unused,
    modelOutput: unused,
    getCommand: unused,
    stop: async () => {
      stops++;
      throw Error('historical stop');
    },
  };
  const c = new TuiController(f.port);
  try {
    await c.select('a');
    await c.readExecution(job.id, false);
    expect(c.state.executionReading?.phase).toBe('ready');
    expect(c.state.executionReading?.target).toEqual({
      storeId: 'store',
      originStoreId: 'original-store',
      sessionId: 'a',
      executionId: job.id,
      definitionId: 'saved',
      definitionVersion: '1',
    });
    expect(reads).toBe(1);
    await c.stopJob(job.id);
    expect(stops).toBe(0);
    expect(c.state.jobStops.size).toBe(0);
    const ui = render(
      <TuiPresentationProvider value={{ preferences: c.state.preferences, testDiagnostics: true }}>
        <TuiExecutionPanel controller={c} />
      </TuiPresentationProvider>,
    );
    try {
      expect(ui.lastFrame()).toContain('saved [saved-job] running · restored history; read only');
      ui.stdin.write('s');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ui.lastFrame()).not.toContain('Confirm stop original Job');
      ui.stdin.write('\r');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(stops).toBe(0);
      expect(c.state.jobStops.size).toBe(0);
    } finally {
      ui.unmount();
    }
  } finally {
    c.dispose();
  }
});

test('TUI guidance freezes the latest session model and effort when the user sends it', async () => {
  const f = fixture();
  f.port.readSession = async () => snapshot('a', true);
  f.port.models = {
    read: async () => ({
      storeId: 'store',
      scope: 'user',
      defaultModelId: 'next',
      readSet: null,
      errors: [],
      models: [
        {
          id: 'next',
          configured: true,
          enabled: true,
          reasoningEffort: 'xhigh',
          diagnostics: [],
        },
      ],
    }),
    async submit() {
      throw Error('Unexpected model settings write');
    },
    async lookup() {
      throw Error('Unexpected model settings lookup');
    },
  };
  const controller = new TuiController(f.port);
  try {
    await controller.select('a');
    controller.selectSessionModel('a', 'next');
    controller.setDraft('continue with the current settings');
    await controller.send();
    expect(f.writes).toEqual([
      {
        id: 'a',
        intent: {
          kind: 'input.steer',
          expectedStoreId: 'store',
          commandId: 'id1',
          targetRunId: 'run',
          contextSelectionId: 'selection',
          content: 'continue with the current settings',
          modelId: 'next',
          reasoningEffort: 'xhigh',
        },
      },
    ]);
  } finally {
    controller.dispose();
  }
});

for (const owner of ['current-owner', 'previous-owner', null]) {
  test(`ordinary input with active owner ${owner ?? 'unconfirmed'} preserves the exact predecessor and uses the correct admission path`, async () => {
    const f = fixture();
    const source = {
      ...snapshot('a', true),
      connectionInstanceId: 'current-owner',
      activityOwner: { instanceId: owner, generation: '1' },
    };
    f.port.readSession = async () => source;
    const controller = new TuiController(f.port);
    try {
      await controller.select('a');
      controller.setDraft('continue the original task');
      await controller.send();
      expect(f.writes).toEqual([
        {
          id: 'a',
          intent: {
            kind: owner === 'current-owner' ? 'input.steer' : 'input.follow_up',
            expectedStoreId: 'store',
            commandId: 'id1',
            ...(owner === 'current-owner' ? { targetRunId: 'run' } : { afterRunId: 'run' }),
            contextSelectionId: 'selection',
            content: 'continue the original task',
          },
        },
      ]);
      expect(source.view.runs[0]?.status).toBe('waiting_execution');
      expect(source.view.runs[0]?.isActive).toBe(true);
      expect(f.cancels).toHaveLength(0);
      expect(f.reads()).toBe(0);
    } finally {
      controller.dispose();
    }
  });
}

test('a proven stopped-target steer rejection keeps the original input and refreshes read-only before the next user send', async () => {
  const f = fixture();
  let active = true,
    reconciliations = 0,
    commandReads = 0;
  const submitted: import('../../src/tui').TuiCallerIntent[] = [];
  f.port.reconcileSession = async () => {
    reconciliations++;
  };
  f.port.readSession = async () => snapshot('a', active);
  f.port.callers = {
    list: async () => [],
    prepare: async (scope, request) => ({
      scope,
      request,
      target: {
        kind: request.kind === 'input.steer' ? 'run' : 'session',
        id: request.kind === 'input.steer' ? request.targetRunId : scope.sessionId,
      },
      subjectId: 'local-user',
      bodyDigest: 'a'.repeat(64),
      requestDigest: 'b'.repeat(64),
    }),
    submit: async (intent) => {
      submitted.push(intent);
      if (intent.request.kind === 'input.steer') {
        active = false;
        return { intent, phase: 'rejected', error: 'input_target_stopped' };
      }
      return {
        intent,
        phase: 'accepted',
        command: {
          ...command(intent.request.commandId, intent.scope.sessionId),
          kind: intent.request.kind,
        },
      };
    },
    lookup: async (intent) => {
      commandReads++;
      return { intent, phase: 'unknown' };
    },
    clear: async () => {},
  };
  const c = new TuiController(f.port);
  let ui: ReturnType<typeof render> | undefined;
  try {
    await c.select('a');
    c.setDraft('original rejected input');
    await c.send();
    expect(c.state.intent).toMatchObject({
      commandId: 'id1',
      kind: 'input.steer',
      phase: 'rejected',
    });
    expect(c.state.draft).toBe('original rejected input');
    expect(c.state.localMessages[0]).toMatchObject({
      role: 'user',
      content: 'original rejected input',
      submissionFailure: { commandId: 'id1', reason: 'input_target_stopped' },
    });
    ui = render(<TuiSession controller={c} />);
    await Bun.sleep(30);
    expect(ui.lastFrame()).toContain('This input was not applied; the original Run has ended.');
    expect(ui.lastFrame()).not.toContain('input_target_stopped');
    expect(c.state.snapshot?.view.runs).toHaveLength(0);
    expect(reconciliations).toBe(1);
    expect(submitted).toHaveLength(1);
    await Bun.sleep(550);
    expect(commandReads).toBe(0);
    c.setDraft('next explicit user input');
    await c.send();
    expect(submitted.map((intent) => [intent.request.commandId, intent.request.kind])).toEqual([
      ['id1', 'input.steer'],
      ['id2', 'run.start'],
    ]);
    expect(c.state.intent?.phase).toBe('accepted');
  } finally {
    ui?.unmount();
    c.dispose();
  }
});
