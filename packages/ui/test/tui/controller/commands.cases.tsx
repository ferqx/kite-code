import { expect, test } from 'bun:test';
import {
  ClientError,
  type Command,
  type Interaction,
  type ModelSettingsView,
  type SessionView,
} from '@kite-ai/client';
import { render } from 'ink-testing-library';
import {
  activity,
  interactionAnswer,
  TuiController,
  type TuiFilePage,
  TuiSession,
  type TuiSnapshot,
  terminalText,
} from '../../../src/tui';
import { card, command, fixture, snapshot } from './fixture';

export function registerCommandsTests() {
  test('the terminal provider diagnostic stays in the original TUI turn, including a partial reply', async () => {
    const f = fixture();
    const base = snapshot();
    const original = base.view.runs[0]!;
    const diagnostic = 'HTTP 422 · WORKER_LIMIT · This worker accepts up to 4096 tokens.';
    const current: TuiSnapshot = {
      ...base,
      messages: [
        { ...base.messages[0]!, role: 'user', content: 'Original request' },
        {
          ...base.messages[0]!,
          id: 'partial-reply',
          seq: '2',
          status: 'incomplete',
          content: 'Saved partial reply',
          sourceIds: ['final-attempt'],
        },
      ],
    };
    current.view.executions = [
      {
        id: 'final-attempt',
        originStoreId: 'store',
        sessionId: 'a',
        runId: original.id,
        kind: 'model',
        definitionId: 'private-worker',
        definitionVersion: '1',
        status: 'failed',
        resultRevision: '1',
        cancelRequestedAt: null,
        result: {
          code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:provider_unavailable',
          incomplete: true,
          modelFailure: { providerMessage: diagnostic },
        },
      },
    ];
    f.port.readSession = async (id) =>
      id === 'a' ? structuredClone(current) : snapshot(id, false);
    const controller = new TuiController(f.port);
    await controller.select('a');
    const app = render(<TuiSession controller={controller} />);
    try {
      await Bun.sleep(40);
      expect(app.lastFrame()).not.toContain('WORKER_LIMIT');
      current.view.runs = [
        { ...original, status: 'failed', isActive: false, reason: 'model_reconnect_exhausted' },
      ];
      await controller.refresh();
      await Bun.sleep(40);
      expect(app.lastFrame()).toContain('Saved partial reply');
      expect(app.lastFrame()).toContain(diagnostic);
      expect(app.lastFrame()?.match(/WORKER_LIMIT/g)).toHaveLength(1);
      await controller.select('b');
      await Bun.sleep(40);
      expect(app.lastFrame()).not.toContain('WORKER_LIMIT');
      expect(f.writes).toHaveLength(0);
    } finally {
      app.unmount();
      controller.dispose();
    }
  });

  test('completed parent and current unfinished Jobs stay separate through clear, stale reads and Session selection', async () => {
    const f = fixture();
    let current = snapshot('a', false);
    const job = (id: string, status: SessionView['executions'][number]['status']) => ({
      id,
      sessionId: 'a',
      originStoreId: 'store',
      runId: 'completed-parent',
      kind: 'job' as const,
      definitionId: 'shell.command',
      definitionVersion: '1',
      status,
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
    });
    current.view.runs = [{ ...snapshot().view.runs[0]!, status: 'completed', isActive: false }];
    current.view.executions = [
      job('running', 'running'),
      { ...job('stopping', 'running'), cancelRequestedAt: 1 },
      job('queued', 'planned'),
      job('unknown', 'outcome_unknown'),
      job('finished', 'succeeded'),
      { ...job('other-session', 'running'), sessionId: 'b' },
      { ...job('restored-history', 'running'), originStoreId: 'prior-store' },
      { ...job('tool', 'running'), kind: 'tool' },
    ];
    f.port.readSession = async (id) => (id === 'a' ? current : snapshot(id, false));
    const controller = new TuiController(f.port);
    await controller.select('a');
    const app = render(<TuiSession testDiagnostics controller={controller} />);
    const pause = () => new Promise((resolve) => setTimeout(resolve, 50));
    try {
      await pause();
      expect(app.lastFrame()).toContain('Background Jobs: 3 unfinished · 1 unknown');
      expect(app.lastFrame()).toContain('full正文尾部');
      controller.clearDisplay();
      await pause();
      expect(app.lastFrame()).toContain('Background Jobs: 3 unfinished · 1 unknown');
      current = { ...current, view: { ...current.view, executions: [job('running', 'running')] } };
      await controller.select('a');
      await pause();
      expect(app.lastFrame()).toContain('Session a · Idle');
      expect(app.lastFrame()).toContain('Background Jobs: 1 unfinished · 0 unknown');
      controller.observationUnavailable('lost-observer');
      await pause();
      expect(app.lastFrame()).toContain('Stale');
      expect(app.lastFrame()).toContain('Background Jobs: 1 unfinished · 0 unknown');
      await controller.select('b');
      await pause();
      expect(app.lastFrame()).not.toContain('Background Jobs:');
      expect(f.writes).toEqual([]);
      expect(f.cancels).toEqual([]);
    } finally {
      app.unmount();
      app.cleanup();
      controller.dispose();
    }
  });
  test('active exact steer, idle start, unknown original lookup and precise cancel do not rebind or resend', async () => {
    const f = fixture(),
      c = new TuiController(f.port);
    await c.select('a');
    c.setDraft('原正文');
    await c.send();
    expect(f.writes[0]).toMatchObject({
      id: 'a',
      intent: {
        kind: 'input.steer',
        targetRunId: 'run',
        contextSelectionId: 'selection',
        expectedStoreId: 'store',
        content: '原正文',
      },
    });
    await Promise.all([c.cancel(), c.cancel()]);
    expect(f.cancels).toHaveLength(1);
    expect(f.cancels[0]).toMatchObject({ id: 'a', intent: { targetCommandId: 'original' } });
    f.port.readSession = async (id) => snapshot(id, false);
    await c.select('b');
    c.setDraft('idle');
    await c.send();
    expect(f.writes[1]).toMatchObject({ id: 'b', intent: { kind: 'run.start' } });
    f.port.submit = async () => {
      throw new Error('response lost');
    };
    c.setDraft('unconfirmed');
    await c.send();
    const original = c.state.intent!;
    expect(original.phase).toBe('unknown');
    await c.send();
    expect(f.writes).toHaveLength(2);
    await c.select('a');
    await c.lookup();
    expect(c.state.intent).toMatchObject({
      sessionId: 'b',
      commandId: original.commandId,
      phase: 'accepted',
    });
    expect(f.reads()).toBe(1);
    c.dispose();
    expect(f.cancels).toHaveLength(1);
  });
  for (const scenario of [
    'read succeeds',
    'settings unavailable',
    'explicit model',
    'saved effort not applied',
    'saved effort already active',
    'saved effort cleared',
    'saved effort clear not active',
    'foreign settings identity',
  ] as const) {
    test(`steer model checkpoint respects ${scenario}`, async () => {
      const f = fixture();
      const modelId = 'original-model';
      const current = { ...snapshot(), environment: { modelId, workspacePath: 'w' } };
      const effort = scenario === 'saved effort already active' ? 'high' : 'low';
      const clearing = scenario.startsWith('saved effort clear');
      current.view.runs[0]!.configuration = {
        modelId,
        snapshot: {
          configuration: {
            models: [
              scenario === 'saved effort cleared'
                ? { id: modelId }
                : { id: modelId, options: { reasoningEffort: effort } },
            ],
          },
        },
      };
      f.port.readSession = async () => current;
      let ready = true;
      const readSet = {
        userEtag: 'user',
        workspaceEtag: null,
        explicitDigest: 'explicit',
        effectiveDigest: 'effective',
      };
      const settings: ModelSettingsView = {
        storeId: 'store',
        scope: 'user',
        readSet,
        errors: [],
        models: [
          {
            id: modelId,
            configured: true,
            enabled: true,
            diagnostics: [],
            reasoningEffort: clearing ? null : 'high',
            reasoningEffortSupport: 'compatible_wire',
            reasoningEffortChoices: ['low', 'high'],
          },
        ],
      };
      f.port.models = {
        async read() {
          if (ready || scenario === 'read succeeds') return settings;
          if (scenario === 'foreign settings identity') return { ...settings, storeId: 'foreign' };
          throw new ClientError('service_unavailable', 'settings temporarily unavailable', 503);
        },
        async submit(intent) {
          return { intent, status: 'applied' };
        },
        async lookup(intent) {
          return { intent, status: 'applied' };
        },
      };
      const c = new TuiController(f.port);
      try {
        await c.select('a');
        if (scenario === 'explicit model') c.selectSessionModel('a', modelId);
        if (scenario.startsWith('saved effort')) {
          await c.openModels('effort');
          await c.chooseModel({
            kind: 'effort',
            modelId,
            reasoningEffort: clearing ? null : 'high',
          });
          expect(c.state.modelOutcome?.status).toBe('applied');
          c.closePanel();
        }

        ready = false;
        c.setDraft('Same Run feedback');
        await c.send();

        if (
          scenario === 'explicit model' ||
          scenario === 'saved effort not applied' ||
          scenario === 'saved effort clear not active' ||
          scenario === 'foreign settings identity'
        ) {
          expect(f.writes).toHaveLength(0);
          expect(c.state.draft).toBe('Same Run feedback');
          expect(c.state.error).toBe(
            scenario === 'foreign settings identity'
              ? 'model_settings_scope_mismatch'
              : 'settings temporarily unavailable',
          );
        } else {
          expect(f.writes).toHaveLength(1);
          expect(f.writes[0]).toMatchObject({
            id: 'a',
            intent: { kind: 'input.steer', targetRunId: 'run', content: 'Same Run feedback' },
          });
          const { intent } = f.writes[0] as { intent: Record<string, unknown> };
          if (scenario === 'read succeeds') {
            expect(intent).toMatchObject({ modelId, reasoningEffort: 'high' });
          } else {
            expect(intent).not.toHaveProperty('modelId');
            expect(intent).not.toHaveProperty('reasoningEffort');
          }
          expect(c.state.draft).toBe('');
        }
      } finally {
        c.dispose();
      }
    });
  }
  for (const boundary of ['session return', 'reconnect'] as const) {
    test(`a pre-Run rejection missed during ${boundary} is recovered from the original receipt`, async () => {
      const f = fixture();
      f.port.readSession = async (id) => ({ ...snapshot(id, false), messages: [] });
      const reads: string[][] = [];
      let status: Command['status'] = 'accepted';
      f.port.getCommand = async (id, sessionId) => {
        reads.push([id, sessionId]);
        return {
          ...command(id, sessionId),
          kind: 'run.start',
          status,
          receipt: status === 'rejected' ? { reason: 'model_unavailable' } : null,
        };
      };
      const c = new TuiController(f.port);
      try {
        await c.select('a');
        c.observationReady('store');
        c.setDraft('original input');
        await c.send();
        expect(c.state.draft).toBe('');
        expect(c.startingRun).toBe(true);
        expect(reads).toEqual([]);
        if (boundary === 'session return') {
          await c.select('b');
          c.setDraft('other draft');
          status = 'rejected';
          c.changed({
            cursor: '2',
            sessionId: 'a',
            objectId: 'id1',
            type: 'command.rejected',
            revision: '1',
            payload: null,
          });
          expect(reads).toEqual([]);
          expect(c.state.draft).toBe('other draft');
          await c.select('a');
        } else {
          c.observationUnavailable('transport_lost');
          status = 'rejected';
          c.observationReady('store');
        }
        await Bun.sleep(0);
        expect(reads).toEqual([['id1', 'a']]);
        expect(c.startingRun).toBe(false);
        expect(c.pendingStartMessage).toBeUndefined();
        expect(c.state.intent).toMatchObject({ commandId: 'id1', phase: 'rejected' });
        expect(c.state.draft).toBe('original input');
        expect(c.visibleTranscript).toEqual([
          expect.objectContaining({
            content: 'original input',
            submissionFailure: { commandId: 'id1', reason: 'model_unavailable' },
          }),
        ]);
        expect(f.writes).toHaveLength(1);
        if (boundary === 'session return') {
          await c.select('b');
          expect(c.state.draft).toBe('other draft');
        }
      } finally {
        c.dispose();
      }
    });
  }

  test('a start disposition lookup ignores a later session and preserves a newer original draft', async () => {
    const f = fixture();
    f.port.readSession = async (id) => ({ ...snapshot(id, false), messages: [] });
    let complete!: (receipt: Command) => void;
    const receipt = new Promise<Command>((resolve) => {
      complete = resolve;
    });
    let reads = 0;
    f.port.getCommand = async (id, sessionId) => {
      reads++;
      return reads === 1
        ? receipt
        : { ...command(id, sessionId), kind: 'run.start', status: 'rejected' };
    };
    const c = new TuiController(f.port);
    try {
      await c.select('a');
      c.setDraft('original input');
      await c.send();
      await c.select('b');
      await c.select('a');
      c.setDraft('newer original draft');
      await c.select('b');
      c.setDraft('other draft');
      complete({ ...command('id1', 'a'), kind: 'run.start', status: 'rejected' });
      await Bun.sleep(0);
      expect(c.state.draft).toBe('other draft');
      expect(c.state.intent?.phase).toBe('accepted');
      expect(c.visibleTranscript).toEqual([]);
      await c.select('a');
      await Bun.sleep(0);
      expect(reads).toBe(2);
      expect(c.state.draft).toBe('newer original draft');
      expect(c.state.intent?.phase).toBe('rejected');
      expect(c.startingRun).toBe(false);
      expect(f.writes).toHaveLength(1);
    } finally {
      c.dispose();
    }
  });

  test('an accepted original keeps waiting and a late failure read cannot displace its observed Run', async () => {
    const f = fixture();
    let hasRun = false;
    f.port.readSession = async (id) => {
      const next = snapshot(id, hasRun);
      if (hasRun) next.view.runs[0]!.originCommandId = 'id1';
      return { ...next, messages: [] };
    };
    let complete!: (receipt: Command) => void;
    const late = new Promise<Command>((resolve) => {
      complete = resolve;
    });
    let reads = 0;
    f.port.getCommand = async (id, sessionId) =>
      ++reads === 1 ? { ...command(id, sessionId), kind: 'run.start' } : late;
    const c = new TuiController(f.port);
    try {
      await c.select('a');
      c.setDraft('original input');
      await c.send();
      await c.select('b');
      await c.select('a');
      await Bun.sleep(0);
      expect(c.startingRun).toBe(true);
      expect(c.state.intent?.phase).toBe('accepted');
      c.changed({
        cursor: '2',
        sessionId: 'a',
        objectId: 'id1',
        type: 'command.needs_review',
        revision: '1',
        payload: null,
      });
      hasRun = true;
      await c.refresh();
      expect(c.submittedRun?.id).toBe('run');
      complete({ ...command('id1', 'a'), kind: 'run.start', status: 'needs_review' });
      await Bun.sleep(0);
      expect(reads).toBe(2);
      expect(c.startOutcomeUnknown).toBe(false);
      expect(c.state.intent?.phase).toBe('accepted');
      expect(c.visibleTranscript).toEqual([]);
      expect(c.state.draft).toBe('');
      expect(f.writes).toHaveLength(1);
    } finally {
      c.dispose();
    }
  });

  test('input during original Run cancellation queues one exact follow-up and late acceptance preserves another Session draft', async () => {
    const f = fixture();
    f.port.readSession = async (id) => {
      const value = snapshot(id, id === 'a');
      if (id === 'a') value.view.runs[0]!.status = 'cancelling';
      return value;
    };
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.port.submit = async (sessionId, request) => {
      f.writes.push({ id: sessionId, intent: request });
      await held;
      return { ...command(request.commandId, sessionId), kind: request.kind };
    };
    const c = new TuiController(f.port);
    try {
      await c.select('a');
      const text = '原收尾之后的新工作\r\n完整🙂正文';
      c.setDraft(text);
      const pending = c.send();
      expect(f.writes).toEqual([
        {
          id: 'a',
          intent: {
            kind: 'input.follow_up',
            expectedStoreId: 'store',
            commandId: 'id1',
            afterRunId: 'run',
            contextSelectionId: 'selection',
            content: text,
          },
        },
      ]);
      await c.select('b');
      c.setDraft('B 的未提交正文');
      release();
      await pending;
      expect(c.state.intent).toMatchObject({
        sessionId: 'a',
        kind: 'input.follow_up',
        phase: 'accepted',
      });
      expect(c.state.draft).toBe('B 的未提交正文');
      await c.select('a');
      expect(c.state.draft).toBe('');
      await c.select('b');
      expect(c.state.draft).toBe('B 的未提交正文');
      expect(f.writes).toHaveLength(1);
    } finally {
      release();
      c.dispose();
    }
  });
  test('late selected history fails closed, preserves same target stale snapshot and drafts, dispose aborts only reads', async () => {
    const f = fixture(),
      c = new TuiController(f.port);
    let release!: (value: TuiSnapshot) => void;
    let signal!: AbortSignal;
    f.port.readSession = async (id, s) => {
      if (id === 'a') {
        signal = s;
        return new Promise((r) => {
          release = r;
        });
      }
      return snapshot(id);
    };
    const old = c.select('a');
    await c.select('b');
    release(snapshot('a'));
    await old;
    expect(c.state.sessionId).toBe('b');
    expect(c.state.snapshot?.view.session.id).toBe('b');
    expect(signal.aborted).toBe(true);
    c.setDraft('保留');
    f.port.readSession = async () => {
      throw new Error('offline');
    };
    await c.select('b');
    expect(c.state.stale).toBe(true);
    expect(c.state.snapshot?.view.session.id).toBe('b');
    expect(c.state.draft).toBe('保留');
    c.dispose();
    expect(f.cancels).toHaveLength(0);
  });
  test('lost SSE observation survives healthy snapshot reads and Session switches until original Store ready', async () => {
    const f = fixture(),
      c = new TuiController(f.port);
    await c.select('a');
    c.setDraft('original draft');
    c.observationUnavailable('invalid_sse_response');
    await c.select('a');
    expect(c.state).toMatchObject({
      stale: true,
      snapshotStale: false,
      draft: 'original draft',
      observationError: 'observation_unavailable:invalid_sse_response',
    });
    await c.select('b');
    expect(c.state.snapshot?.view.session.id).toBe('b');
    expect(c.state.stale).toBe(true);
    expect(c.state.error).toBe('observation_unavailable:invalid_sse_response');
    await c.select('a');
    await c.send();
    expect(f.writes).toHaveLength(0);
    expect(c.state.draft).toBe('original draft');
    c.observationReady('wrong-store');
    expect(c.state.stale).toBe(true);
    expect(c.state.observationError).toBe('observation_unavailable:store_changed');
    await c.select('a');
    expect(c.state.stale).toBe(true);
    c.observationReady('store');
    expect(c.state.stale).toBe(false);
    expect(c.state.observationError).toBeUndefined();
    c.dispose();
    expect(f.cancels).toHaveLength(0);
  });

  test('validated observation ready cannot conceal a failed selected snapshot', async () => {
    const f = fixture(),
      c = new TuiController(f.port);
    await c.select('a');
    c.observationUnavailable('server_reset');
    f.port.readSession = async () => {
      throw Error('snapshot_unavailable');
    };
    await c.select('a');
    c.observationReady('store');
    expect(c.state).toMatchObject({
      stale: true,
      snapshotStale: true,
      error: 'snapshot_unavailable',
    });
    expect(c.state.observationError).toBeUndefined();
    expect(c.state.snapshot?.view.session.id).toBe('a');
    c.dispose();
  });
  test('Ink ordinary text and Return in one native input block submit the exact current draft once', async () => {
    const f = fixture();
    f.port.readSession = async (id) => snapshot(id, false);
    const c = new TuiController(f.port);
    await c.select('a');
    const app = render(<TuiSession testDiagnostics controller={c} />);
    try {
      await Bun.sleep(20);
      app.stdin.write('owned task\r');
      await Bun.sleep(20);
      expect(f.writes).toHaveLength(1);
      expect(f.writes[0]).toMatchObject({
        id: 'a',
        intent: {
          kind: 'run.start',
          expectedStoreId: 'store',
          commandId: 'id1',
          content: 'owned task',
        },
      });
      expect(f.cancels).toHaveLength(0);
    } finally {
      app.unmount();
      app.cleanup();
      c.dispose();
    }
  });
  test('Ink text plus Return preserves slash completion and routes the complete export command once', async () => {
    const f = fixture();
    f.port.readSession = async (id) => snapshot(id, false);
    const exports: unknown[] = [];
    f.port.exportLoadedText = {
      write: async (original) => {
        exports.push(original);
        return { path: '/owned/conversation.txt' };
      },
    };
    const c = new TuiController(f.port);
    await c.select('a');
    const app = render(<TuiSession testDiagnostics controller={c} />);
    try {
      await Bun.sleep(20);
      app.stdin.write('/exp\r');
      await Bun.sleep(20);
      expect(c.state.draft).toBe('');
      expect(exports).toHaveLength(1);
      expect(exports[0]).toMatchObject({ storeId: 'store', sessionId: 'a' });
      app.stdin.write('\r');
      await Bun.sleep(20);
      expect(exports).toHaveLength(1);
      expect(exports[0]).toMatchObject({ storeId: 'store', sessionId: 'a' });
      app.stdin.write('/export\r');
      await Bun.sleep(20);
      expect(exports).toHaveLength(2);
      expect(f.writes).toHaveLength(0);
      expect(f.cancels).toHaveLength(0);
    } finally {
      app.unmount();
      app.cleanup();
      c.dispose();
    }
  });
  test('Ink literal bracketed paste preserves CRLF and Ctrl bytes without submit or cancel until a separate Return', async () => {
    const f = fixture();
    f.port.readSession = async (id) => snapshot(id, false);
    const c = new TuiController(f.port);
    await c.select('a');
    const app = render(<TuiSession testDiagnostics controller={c} />);
    const original = '原文\r\nline\u0003';
    try {
      await Bun.sleep(20);
      app.stdin.write(`\u001b[200~${original}\u001b[201~`);
      await Bun.sleep(20);
      expect(c.state.draft).toBe(original);
      expect(f.writes).toHaveLength(0);
      expect(f.cancels).toHaveLength(0);
      app.stdin.write('\r');
      await Bun.sleep(20);
      expect(f.writes).toHaveLength(1);
      expect(f.writes[0]).toMatchObject({ id: 'a', intent: { content: original } });
      expect(f.cancels).toHaveLength(0);
    } finally {
      app.unmount();
      app.cleanup();
      c.dispose();
    }
  });
  test('Ink text plus Return uses the updated file token and submits its ready completion exactly once', async () => {
    const f = fixture();
    f.port.readSession = async (id) => snapshot(id, false);
    const reads: {
      scope: TuiFilePage['scope'];
      query: string;
      resolve(page: TuiFilePage): void;
    }[] = [];
    f.port.fileCandidates = {
      read: (scope, input) =>
        new Promise((resolve) => reads.push({ scope, query: input.query, resolve })),
    };
    const c = new TuiController(f.port);
    await c.select('a');
    const app = render(<TuiSession testDiagnostics controller={c} />);
    const finish = (index: number) => {
      const original = reads[index]!;
      original.resolve({
        scope: original.scope,
        query: original.query,
        snapshotId: 'original',
        paths: ['src/文件 空格.txt'],
        nextCursor: null,
        unavailable: [],
      });
    };
    try {
      await Bun.sleep(20);
      app.stdin.write('@s\r');
      await Bun.sleep(20);
      expect(c.state.draft).toBe('@s');
      expect(f.writes).toHaveLength(0);
      expect(reads).toHaveLength(1);
      expect(reads[0]).toMatchObject({
        query: 's',
        scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
      });
      finish(0);
      await Bun.sleep(20);
      app.stdin.write('r\r');
      await Bun.sleep(20);
      expect(c.state.draft).toBe('@sr');
      expect(f.writes).toHaveLength(0);
      expect(reads).toHaveLength(2);
      expect(reads[1]?.query).toBe('sr');
      finish(1);
      await Bun.sleep(20);
      app.stdin.write('\r');
      await Bun.sleep(20);
      expect(c.state.draft).toBe('');
      expect(f.writes).toHaveLength(1);
      expect(f.writes[0]).toMatchObject({ id: 'a', intent: { content: '@"src/文件 空格.txt"' } });
      app.stdin.write('\r');
      await Bun.sleep(20);
      expect(f.writes).toHaveLength(1);
      expect(f.writes[0]).toMatchObject({ id: 'a', intent: { content: '@"src/文件 空格.txt"' } });
      expect(f.cancels).toHaveLength(0);
    } finally {
      app.unmount();
      app.cleanup();
      c.dispose();
    }
  });
  for (const surface of ['approval', 'composer'] as const) {
    test(`native Ctrl+C batch cancels only the original work once on ${surface}; literal paste stays text`, async () => {
      const f = fixture();
      f.port.readSession = async (id) => ({
        ...snapshot(id),
        interactions: surface === 'approval' ? [card] : [],
      });
      const c = new TuiController(f.port);
      await c.select('a');
      c.setDraft('kept main');
      const app = render(<TuiSession testDiagnostics controller={c} />);
      try {
        await Bun.sleep(20);
        if (surface === 'approval') {
          app.stdin.write('\x02');
          await Bun.sleep(20);
          app.stdin.write('\r');
          await Bun.sleep(20);
        }
        app.stdin.write('\u001b[200~\u0003\u0003\u001b[201~');
        await Bun.sleep(20);
        expect(f.cancels).toHaveLength(0);
        expect(f.writes).toHaveLength(0);
        const pastedDraft = surface === 'composer' ? 'kept main\u0003\u0003' : 'kept main';
        expect(c.state.draft).toBe(pastedDraft);
        app.stdin.write('\u0003\u0003');
        await Bun.sleep(20);
        expect(f.cancels).toHaveLength(1);
        expect(f.cancels[0]).toMatchObject({ id: 'a', intent: { targetCommandId: 'original' } });
        expect(c.state.draft).toBe(pastedDraft);
        expect(app.lastFrame()).not.toContain('\\u0003\\u0003\\u0003\\u0003');
        app.stdin.write('\u0003');
        await Bun.sleep(20);
        expect(f.cancels).toHaveLength(1);
        expect(f.writes).toHaveLength(0);
      } finally {
        app.unmount();
        app.cleanup();
        c.dispose();
      }
    });
  }
  test('rapid native approval selection and Enter deny the offered execution rather than using a stale approve default', async () => {
    const f = fixture();
    f.port.readSession = async () => ({ ...snapshot(), interactions: [card] });
    const c = new TuiController(f.port);
    await c.select('a');
    const app = render(<TuiSession testDiagnostics controller={c} />);
    try {
      await Bun.sleep(20);
      app.stdin.write('\x02');
      await Bun.sleep(20);
      app.stdin.write('\r');
      await Bun.sleep(20);
      expect(app.lastFrame()).toContain('本 Session 相同命令');
      expect(f.writes).toHaveLength(0);
      // The frozen once option is selected by default. Two Down keys select deny;
      // consecutive input must not submit the stale once selection.
      app.stdin.write('\u001b[B');
      app.stdin.write('\u001b[B');
      app.stdin.write('\r');
      await Bun.sleep(30);
      expect(f.writes).toHaveLength(1);
      expect(f.writes[0]).toMatchObject({
        card: 'card',
        intent: { answer: { kind: 'approval', decision: 'deny' } },
      });
      expect(f.cancels).toHaveLength(0);
    } finally {
      app.unmount();
      app.cleanup();
      c.dispose();
    }
  });
  test('ordinary selected child approval Escape denies only the exact card, preserves its sibling and keeps global Ctrl+C', async () => {
    const f = fixture();
    let cards: Interaction[] = [
      {
        ...card,
        id: 'first',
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
          input: { path: '/synthetic/first.txt' },
        },
      },
      {
        ...card,
        id: 'second',
        sessionId: 'sibling',
        ancestry: ['a', 'sibling'],
        runId: 'siblingrun',
        executionId: 'sibling-effect',
        request: {
          options: [
            { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
          ],
          input: { path: '/synthetic/second.txt' },
        },
      },
    ];
    f.port.readSession = async () => ({ ...snapshot(), interactions: cards });
    const savedAnswer = f.port.answer;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.port.answer = async (session, id, request) => {
      const receipt = await savedAnswer(session, id, request);
      if (id === 'first') await pending;
      cards = cards.map((current) =>
        current.id === id
          ? {
              ...current,
              state: 'cancelled',
              answer: request.answer,
              acceptedDecisionRevision: null,
              revision: '8',
            }
          : current,
      );
      return receipt;
    };
    const c = new TuiController(f.port);
    await c.select('a');
    c.setDraft('keep parent draft');
    const app = render(<TuiSession controller={c} />);
    const key = async (value: string) => {
      app.stdin.write(value);
      await Bun.sleep(25);
    };
    try {
      await Bun.sleep(25);
      await key('\x02');
      expect(app.lastFrame()).toContain('Pending cards · 2');
      await key('\r');
      expect(app.lastFrame()).toContain('/synthetic/first.txt');
      expect(app.lastFrame()).toContain('本 Session 相同命令');
      await key('\x1b');
      await key('\x1b');
      expect(f.writes).toEqual([
        {
          id: 'a',
          card: 'first',
          intent: {
            commandId: 'id1',
            expectedStoreId: 'store',
            expectedRevision: '7',
            answer: { kind: 'approval', decision: 'deny' },
          },
        },
      ]);
      expect(f.cancels).toHaveLength(0);
      expect(cards[1]).toMatchObject({
        id: 'second',
        state: 'pending',
        answer: null,
        revision: '7',
      });
      expect(c.state.snapshot?.view.runs[0]).toMatchObject({
        isActive: true,
        originCommandId: 'original',
      });
      expect(c.state.draft).toBe('keep parent draft');
      release();
      await Bun.sleep(50);
      await c.select('a');
      await key('\x02');
      expect(app.lastFrame()).toContain('Pending cards · 1');
      await key('\r');
      expect(app.lastFrame()).toContain('/synthetic/second.txt');
      await key('\x1b[B');
      await key('\r');
      expect(f.writes).toHaveLength(2);
      expect(f.writes[1]).toMatchObject({
        id: 'a',
        card: 'second',
        intent: {
          expectedStoreId: 'store',
          expectedRevision: '7',
          answer: { kind: 'approval', decision: 'deny' },
        },
      });
      expect(f.cancels).toHaveLength(0);
      expect(c.state.snapshot?.view.runs[0]?.isActive).toBe(true);
      await key('\x03');
      expect(f.cancels).toHaveLength(1);
      expect(f.cancels[0]).toMatchObject({ id: 'a', intent: { targetCommandId: 'original' } });
      expect(f.writes).toHaveLength(2);
    } finally {
      release();
      app.unmount();
      app.cleanup();
      c.dispose();
    }
  });
  test('actual latest Run cancellation remains visible alongside historical unknown, while active work is not labelled cancelled', async () => {
    const f = fixture();
    let current = snapshot('a', false);
    const original = snapshot().view.runs[0]!;
    current.view.runs = [
      { ...original, id: 'historical', status: 'interrupted', isActive: false, finishedAt: 2 },
      { ...original, id: 'latest', status: 'cancelled', isActive: false, finishedAt: 3 },
    ];
    f.port.readSession = async () => current;
    const c = new TuiController(f.port);
    await c.select('a');
    const app = render(<TuiSession testDiagnostics controller={c} />);
    try {
      await Bun.sleep(20);
      expect(app.lastFrame()).toContain('Unknown — verify original work');
      expect(app.lastFrame()).toContain('Current task · Cancelled');
      current = {
        ...current,
        view: {
          ...current.view,
          runs: [
            current.view.runs[0]!,
            { ...original, id: 'current-active', status: 'running', isActive: true },
          ],
        },
      };
      await c.select('a');
      await Bun.sleep(20);
      expect(app.lastFrame()).toContain('Unknown — verify original work');
      expect(app.lastFrame()).not.toContain('Current task · Cancelled');
    } finally {
      app.unmount();
      app.cleanup();
      c.dispose();
    }
  });
  test('only original offered approval grants, EOF/blank and question never default approve; saved receipt is not success', async () => {
    expect(interactionAnswer(card, '')).toBeUndefined();
    expect(interactionAnswer(card, 'approve')).toEqual({
      kind: 'approval',
      decision: 'approve',
      optionId: 'once',
    });
    expect(interactionAnswer(card, 'approve scope-example')).toMatchObject({
      optionId: 'scope-example',
    });
    expect(interactionAnswer({ ...card, request: {} }, 'approve scope-example')).toBeUndefined();
    expect(
      interactionAnswer(
        { ...card, kind: 'question', request: { schema: { type: 'object' } } },
        'approve',
      ),
    ).toBeUndefined();
    const f = fixture();
    f.port.readSession = async () => ({ ...snapshot(), interactions: [card] });
    const c = new TuiController(f.port);
    await c.select('a');
    await c.answer(card, 'approve scope-example');
    expect(f.writes[0]).toMatchObject({
      id: 'a',
      card: 'card',
      intent: {
        expectedStoreId: 'store',
        expectedRevision: '7',
        answer: { optionId: 'scope-example' },
      },
    });
    expect(c.state.intent?.phase).toBe('applied');
    expect(activity(c.state.snapshot)).toBe('Waiting for required result');
    c.dispose();
  });
  test('Ink actual keyboard session selection and full terminal-safe history preserves complete text without control execution', async () => {
    const f = fixture(),
      c = new TuiController(f.port);
    await c.select('a');
    const rendered = render(<TuiSession testDiagnostics controller={c} />);
    await Bun.sleep(40);
    expect(rendered.lastFrame()).toContain('full正文尾部\\u001b[2J');
    expect(rendered.lastFrame()).toContain('Waiting for required result');
    rendered.stdin.write('\u0012');
    await Bun.sleep(20);
    expect(rendered.lastFrame()).toContain('Select Session');
    rendered.stdin.write('\u001b[B');
    await Bun.sleep(20);
    rendered.stdin.write('\r');
    await Bun.sleep(50);
    expect(c.state.sessionId).toBe('b');
    expect(terminalText('\u0000x\u202e')).toBe('\\u0000x\\u202e');
    rendered.unmount();
    c.dispose();
  });

  test('complete 201-message history and verified giant Fork output preserve restored origin; unsupported and wrong current Store show no guessed body', async () => {
    const f = fixture();
    const base = snapshot('fork', false);
    const body = `${'x'.repeat(17 * 1024 * 1024)}完整尾部`;
    const contentBytes = String(Buffer.byteLength(body));
    const original = {
      ...base.messages[0]!,
      id: 'fork-message',
      sessionId: 'fork',
      runId: 'forkrun',
      originMessage: {
        storeId: 'store',
        sessionId: 'original',
        messageId: 'original-message',
        runId: 'originalrun',
      },
      outputBody: {
        kind: 'model_output' as const,
        executionId: 'original-exec',
        complete: true,
        contentBytes,
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    };
    const messages = Array.from({ length: 201 }, (_, i) => ({
      ...original,
      id: i === 200 ? 'fork-message' : `message-${i}`,
      seq: String(i + 1),
      content: `message ${i} original full text`,
    }));
    f.port.readSession = async () => ({ ...base, messages });
    const reads: { sessionId: string; executionId: string }[] = [];
    f.port.readModelOutput = async (sessionId, executionId) => {
      reads.push({ sessionId, executionId });
      return {
        storeId: 'store',
        sessionId,
        rootSessionId: 'original',
        runId: 'originalrun',
        executionId,
        originCommandId: 'work',
        rootWorkCommandId: 'work',
        rootWorkSeq: '1',
        attempt: 1,
        status: 'succeeded',
        bodyHash: 'verified-by-host',
        bodyBytes: String(
          Buffer.byteLength(
            JSON.stringify({ content: body, reasoning: '', toolCalls: [], complete: true }),
          ),
        ),
        contentBytes,
        reasoningBytes: '0',
        snapshotCursor: '1',
        output: { content: body, reasoning: '', toolCalls: [], complete: true },
      };
    };
    const c = new TuiController(f.port);
    await c.select('fork');
    expect(c.state.snapshot?.messages).toHaveLength(201);
    await c.loadOutput(messages[200]!);
    expect(reads).toEqual([{ sessionId: 'original', executionId: 'original-exec' }]);
    expect(c.state.fullOutputs.get('fork-message')).toBe(body);
    f.port.readSession = async () => ({
      ...base,
      messages: [
        { ...original, outputBody: { ...original.outputBody, readAvailability: 'unsupported' } },
      ],
    });
    await c.select('fork');
    await c.loadOutput(original);
    expect(reads).toHaveLength(1);
    expect(c.state.fullOutputs.size).toBe(0);
    const foreign = {
      ...original,
      originMessage: { ...original.originMessage, storeId: 'foreign' },
    };
    const reader = f.port.readModelOutput;
    f.port.readSession = async () => ({ ...base, messages: [foreign] });
    f.port.readModelOutput = async (...args) => ({
      ...(await reader(...args)),
      storeId: 'foreign',
    });
    await c.select('fork');
    await c.loadOutput(foreign);
    expect(reads).toHaveLength(2);
    expect(c.state.error).toBe('tui_output_identity_mismatch');
    expect(c.state.fullOutputs.size).toBe(0);
    f.port.readModelOutput = reader;
    await c.select('fork');
    await c.loadOutput(foreign);
    expect(reads).toHaveLength(3);
    expect(c.state.fullOutputs.get('fork-message')).toBe(body);
    expect(c.state.snapshot?.messages[0]?.originMessage).toEqual(foreign.originMessage);
    expect(c.state.error).toBeUndefined();
    c.dispose();
  });
}
