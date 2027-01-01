import { expect, test } from 'bun:test';
import type { Change, SessionView } from '@kite-ai/client';
import { render } from 'ink-testing-library';
import {
  activity,
  TuiController,
  type TuiDomainUpdate,
  type TuiPort,
  type TuiReadDomain,
  TuiSession,
  type TuiSnapshot,
  tuiChangeDomains,
} from '../../src/tui';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}
function snapshot(id = 'a', cursor = '1', active = true): TuiSnapshot {
  return {
    storeId: 'store',
    connectionInstanceId: 'owner',
    activityOwner: { instanceId: 'owner', generation: '1' },
    view: {
      storeId: 'store',
      snapshotCursor: cursor,
      session: {
        id,
        workspaceId: 'w',
        rootSessionId: id,
        parentSessionId: null,
        title: id,
        nextSeq: '1',
        controlRevision: '1',
        contextSelectionId: 'context',
        deletedAt: null,
      },
      runs: [
        {
          id: `run-${id}`,
          sessionId: id,
          originStoreId: 'store',
          originCommandId: 'original',
          isActive: active,
          status: active ? 'waiting_execution' : 'completed',
          createdAt: 1,
          finishedAt: active ? null : 2,
          reason: null,
        },
      ],
      executions: [],
      messages: [],
    } as SessionView,
    messages: [
      {
        id: 'message',
        sessionId: id,
        seq: '1',
        runId: null,
        role: 'assistant',
        status: 'complete',
        content: 'saved body',
      },
    ],
    interactions: [],
    environment: { workspacePath: 'workspace' },
  };
}
function change(type: string, cursor: string, sessionId: string | null = 'a'): Change {
  return { type, cursor, sessionId, objectId: 'original', revision: cursor, payload: {} };
}
function fixture() {
  let fullReads = 0,
    reconciliations = 0,
    writes = 0;
  const calls: TuiReadDomain[] = [];
  let current = snapshot();
  const read: NonNullable<TuiPort['readSessionDomain']> = async (
    domain,
    source,
    cursor,
  ): Promise<TuiDomainUpdate> => {
    calls.push(domain);
    switch (domain) {
      case 'execution':
        return {
          domain,
          facts: {
            view: current.view,
            activityOwner: current.activityOwner,
            connectionInstanceId: current.connectionInstanceId,
          },
        };
      case 'history':
        return {
          domain,
          messages: current.messages,
          cursor: cursor ?? current.view.snapshotCursor,
        };
      case 'admission':
        return {
          domain,
          source: source.view,
          facts: { interactions: [], activeCommand: undefined, pendingInputs: [] },
        };
      case 'models':
        return { domain, environment: {} };
      case 'metadata':
        return { domain, sessionId: source.view.session.id, title: 'new title' };
      case 'display':
        return { domain, facts: {}, environment: {} };
      case 'progress':
      case 'jobs':
      case 'labels':
      case 'live':
        return { domain, facts: {} };
    }
  };
  const forbidden = async () => {
    writes++;
    throw Error('unexpected_write');
  };
  const port: TuiPort = {
    storeId: 'store',
    messageChanges: true,
    nextCommandId: () => {
      throw Error('unexpected_identity');
    },
    listSessions: async () => [],
    reconcileSession: async () => {
      reconciliations++;
    },
    readSession: async (id) => {
      fullReads++;
      return snapshot(id);
    },
    readSessionDomain: read,
    submit: forbidden,
    answer: forbidden,
    cancel: forbidden,
    getCommand: forbidden,
  };
  return {
    controller: new TuiController(port),
    port,
    read,
    calls,
    set current(value: TuiSnapshot) {
      current = value;
    },
    get counts() {
      return { fullReads, reconciliations, writes };
    },
  };
}

test('model selection reports a failed admission read and R restores the same panel', async () => {
  const f = fixture(),
    held = deferred<void>();
  let fail = true;
  f.port.readSessionDomain = async (domain, source, cursor, signal) => {
    if (domain === 'admission' && fail) {
      await held.promise;
      throw Error('admission_read_failed');
    }
    return f.read(domain, source, cursor, signal);
  };
  f.port.models = {
    read: async () => ({
      storeId: 'store',
      scope: 'user',
      readSet: {
        userEtag: 'a'.repeat(64),
        workspaceEtag: null,
        explicitDigest: 'b'.repeat(64),
        effectiveDigest: 'c'.repeat(64),
      },
      models: [
        {
          id: 'model-one',
          model: 'Example model',
          configured: true,
          enabled: true,
          diagnostics: [],
        },
      ],
      errors: [],
    }),
    submit: async () => {
      throw Error('unexpected_model_write');
    },
    lookup: async () => {
      throw Error('unexpected_model_lookup');
    },
  };
  await f.controller.select('a');
  f.controller.observationReady('store');
  await f.controller.openModels();
  const app = render(<TuiSession controller={f.controller} />);
  try {
    const unavailable = 'Session state unavailable · R to refresh';
    await until(() => app.lastFrame()?.includes('Example model') === true);
    const refreshing = f.controller.refresh(['admission']);
    await Bun.sleep(40);
    expect(app.lastFrame()).toContain('Example model');
    expect(app.lastFrame()).not.toContain(unavailable);
    expect(app.lastFrame()).not.toContain('stale / read only');
    expect(f.controller.state.stale).toBe(true);
    held.resolve();
    await refreshing;
    expect(f.controller.state.observationState).toBe('ready');
    expect(f.controller.state.domains?.admission?.phase).toBe('unavailable');
    await until(() => app.lastFrame()?.includes(unavailable) === true);
    app.stdin.write('\r');
    await Bun.sleep(40);
    expect(f.controller.state.panel).toBe('models');
    expect(f.controller.state.sessionModelId).toBeUndefined();

    fail = false;
    f.calls.length = 0;
    app.stdin.write('r');
    await until(() => f.controller.state.stale === false);
    expect(f.calls).toEqual(['execution', 'admission']);
    await until(() => app.lastFrame()?.includes(unavailable) === false);
    expect(app.lastFrame()).toContain('Example model');
    expect(f.controller.state.panel).toBe('models');
    app.stdin.write('\r');
    await until(() => f.controller.state.panel === undefined);
    expect(f.controller.state.sessionModelId).toBe('model-one');
    expect(f.counts).toEqual({ fullReads: 1, reconciliations: 1, writes: 0 });
  } finally {
    held.resolve();
    app.unmount();
    f.controller.dispose();
  }
});

test('execution details keep the original Job readable and restore stop confirmation after refreshing', async () => {
  const f = fixture();
  const job = {
    id: 'original-job',
    originStoreId: 'store',
    sessionId: 'a',
    runId: null,
    kind: 'job' as const,
    status: 'running' as const,
    definitionId: 'fixture.job',
    definitionVersion: '1',
    result: null,
    resultRevision: '0',
    cancelRequestedAt: null,
    parentExecutionId: null,
    childSessionId: null,
  };
  const readSession = f.port.readSession;
  f.port.readSession = async (id, signal) => {
    const current = await readSession(id, signal);
    return { ...current, view: { ...current.view, executions: [job] } };
  };
  f.port.readSessionDomain = async (domain, source, cursor, signal) => {
    if (domain === 'execution') throw Error('execution_read_failed');
    return f.read(domain, source, cursor, signal);
  };
  const unexpected = async (): Promise<never> => {
    throw Error('unexpected_execution_request');
  };
  f.port.executions = {
    getExecution: unexpected,
    getRun: unexpected,
    output: unexpected,
    getView: unexpected,
    messages: unexpected,
    modelOutput: unexpected,
    getCommand: unexpected,
    stop: unexpected,
  };
  await f.controller.select('a');
  f.controller.observationReady('store');
  f.controller.openExecutions(job.id);
  const app = render(<TuiSession controller={f.controller} />);
  try {
    await f.controller.refresh(['execution']);
    await until(
      () => app.lastFrame()?.includes('Session state unavailable · R to refresh') === true,
    );
    expect(app.lastFrame()).toContain('fixture.job');
    expect(app.lastFrame()).not.toContain('Observation unknown');
    app.stdin.write('s');
    await Bun.sleep(40);
    expect(app.lastFrame()).not.toContain('Confirm stop original Job');
    expect(f.controller.state.jobStops.size).toBe(0);

    app.stdin.write('r');
    await until(() => !f.controller.state.stale);
    app.stdin.write('s');
    await until(() => app.lastFrame()?.includes('Confirm stop original Job') === true);
    expect(app.lastFrame()).not.toContain('Session state unavailable');
    expect(f.controller.state.executionSelectedId).toBe(job.id);
    expect(f.counts).toEqual({ fullReads: 2, reconciliations: 2, writes: 0 });
  } finally {
    app.unmount();
    f.controller.dispose();
  }
});

test('read-only onboarding preserves the selection and in-flight reset baseline', async () => {
  const f = fixture();
  const readSession = f.port.readSession;
  f.port.readSession = async (id, signal) => ({
    ...(await readSession(id, signal)),
    environment: { workspacePath: 'missing', observer: 'workspace_missing' },
  });
  const forbidden = async () => {
    throw Error('unexpected onboarding mutation');
  };
  f.port.onboarding = {
    read: async () => ({
      observer: 'workspace_missing',
      trusted: false,
      hasModels: false,
      readScopes: [],
    }),
    trust: forbidden,
    selectModel: forbidden,
    connect: forbidden,
    recover: forbidden,
    resume: forbidden,
  };
  const held = deferred<void>();
  f.port.readSessionDomain = async (domain, source, cursor, signal) => {
    if (domain === 'execution') await held.promise;
    return f.read(domain, source, cursor, signal);
  };
  await f.controller.select('a');
  f.controller.observationUnavailable('cursor_expired');
  const reset = f.controller.refresh();
  const app = render(<TuiSession controller={f.controller} testDiagnostics />);
  try {
    await until(() => app.lastFrame()?.includes('Session a') === true);
    expect(f.controller.state.stale).toBe(true);
    expect(app.lastFrame()).toContain(' · Stale');
    held.resolve();
    await reset;
    expect(f.counts).toEqual({ fullReads: 1, reconciliations: 1, writes: 0 });
    expect(f.controller.state.snapshotStale).toBe(false);
    expect(f.controller.state.stale).toBe(true);
    f.controller.observationReady('store');
    await f.controller.refresh();
    expect(f.controller.state.stale).toBe(false);
    await until(() => app.lastFrame()?.includes(' · Stale') === false);
    expect(app.lastFrame()).toContain('Session a');
  } finally {
    held.resolve();
    app.unmount();
    f.controller.dispose();
  }
});

test('terminal execution publishes before held admission/history; draft and write fences remain', async () => {
  const f = fixture(),
    admission = deferred<void>(),
    history = deferred<void>();
  let admissionStarted = false;
  f.port.readSessionDomain = async (domain, source, cursor, signal) => {
    if (domain === 'admission' && !admissionStarted) {
      admissionStarted = true;
      await admission.promise;
    }
    if (domain === 'history') await history.promise;
    return f.read(domain, source, cursor, signal);
  };
  let app: ReturnType<typeof render> | undefined;
  try {
    await f.controller.select('a');
    f.controller.setDraft('unfinished 中文 draft');
    app = render(<TuiSession controller={f.controller} testDiagnostics />);
    await Bun.sleep(60);
    expect(app.lastFrame()).toContain('Waiting · background results');
    const reading = f.controller.refresh(['admission']);
    await until(() => admissionStarted);
    f.current = snapshot('a', '2', false);
    expect(f.controller.changed(change('run.finished', '2'))).toBeUndefined();
    expect(f.controller.state.snapshotStale).toBe(true);
    await until(() => f.controller.state.domains?.execution?.cursor === '2');
    expect(activity(f.controller.state.snapshot)).toBe('Idle');
    expect(f.controller.state.snapshotStale).toBe(true);
    expect(f.controller.state.draft).toBe('unfinished 中文 draft');
    await f.controller.send();
    expect(f.counts.writes).toBe(0);
    await Bun.sleep(60);
    expect(app.lastFrame()).not.toContain('Waiting · background results');
    expect(app.lastFrame()).toContain('Session a · Idle');
    expect(app.lastFrame()).not.toContain(' · Stale');
    admission.resolve();
    await reading;
    await until(() => !f.controller.state.snapshotStale);
    expect(f.controller.state.domains?.history?.phase).toBe('refreshing');
    expect(f.controller.state.snapshot?.view.runs[0]?.status).toBe('completed');
    expect(f.counts).toEqual({ fullReads: 1, reconciliations: 1, writes: 0 });
  } finally {
    admission.resolve();
    history.resolve();
    app?.unmount();
    f.controller.dispose();
  }
});

test('message changes keep admission fresh, replace same-seq body, and do not read View/settings/foreign scope', async () => {
  const f = fixture();
  try {
    await f.controller.select('a');
    const next = snapshot('a', '2');
    f.current = { ...next, messages: [{ ...next.messages[0]!, content: 'same-seq new body' }] };
    f.controller.changed(change('message.updated', '2'));
    expect(f.controller.state.snapshotStale).toBe(false);
    await until(() => f.controller.state.domains?.history?.cursor === '2');
    f.controller.changed(change('execution.finished', '999999', 'foreign'));
    f.controller.changed(change('session.renamed', '999999'));
    await Bun.sleep(10);
    expect(f.controller.state.snapshot?.messages.map((item) => item.content)).toEqual([
      'same-seq new body',
    ]);
    expect(f.calls).not.toContain('execution');
    expect(f.calls).not.toContain('models');
    expect(f.calls).not.toContain('admission');
    expect(f.controller.state.snapshotStale).toBe(false);
  } finally {
    f.controller.dispose();
  }
});

test('one in-flight execution read covers registered burst targets without foreign cursor pressure', async () => {
  const f = fixture(),
    first = deferred<TuiDomainUpdate>();
  let reads = 0;
  f.port.readSessionDomain = async (domain, source, cursor, signal) => {
    if (domain === 'execution') {
      reads++;
      return first.promise;
    }
    return f.read(domain, source, cursor, signal);
  };
  try {
    await f.controller.select('a');
    f.controller.changed(change('execution.running', '2'));
    await until(() => reads === 1);
    for (let cursor = 3; cursor <= 5; cursor++)
      f.controller.changed(change('execution.running', String(cursor)));
    f.controller.changed(change('run.finished', '999999', 'foreign'));
    first.resolve({ domain: 'execution', facts: { view: snapshot('a', '5').view } });
    await until(() => f.controller.state.domains?.execution?.phase === 'fresh');
    expect(reads).toBe(1);
    expect(f.controller.state.domains?.execution?.cursor).toBe('5');
    expect(f.calls).not.toContain('admission');
  } finally {
    f.controller.dispose();
  }
});

test('an uncovered dirty target schedules exactly one successor instead of publishing stale execution', async () => {
  const f = fixture(),
    first = deferred<TuiDomainUpdate>();
  let reads = 0;
  f.port.readSessionDomain = async (domain, source, cursor, signal) => {
    if (domain === 'execution' && ++reads === 1) return first.promise;
    return f.read(domain, source, cursor, signal);
  };
  try {
    await f.controller.select('a');
    f.controller.changed(change('execution.running', '2'));
    await until(() => reads === 1);
    f.current = snapshot('a', '5', false);
    f.controller.changed(change('run.finished', '5'));
    first.resolve({ domain: 'execution', facts: { view: snapshot('a', '2').view } });
    await until(() => f.controller.state.domains?.execution?.cursor === '5');
    expect(reads).toBe(2);
    expect(activity(f.controller.state.snapshot)).toBe('Idle');
  } finally {
    f.controller.dispose();
  }
});

test('history failure preserves last complete facts and does not fence fresh admission or resurrect activity', async () => {
  const f = fixture();
  f.current = snapshot('a', '2', false);
  f.port.readSessionDomain = async (domain, source, cursor, signal) => {
    if (domain === 'history') throw Error('page_failed');
    return f.read(domain, source, cursor, signal);
  };
  try {
    await f.controller.select('a');
    await f.controller.refresh(['execution'], '2');
    await until(() => !f.controller.state.snapshotStale);
    await f.controller.refresh(['history'], '2');
    expect(f.controller.state.domains?.history?.phase).toBe('unavailable');
    expect(f.controller.state.snapshot?.messages[0]?.content).toBe('saved body');
    expect(f.controller.state.snapshotStale).toBe(false);
    expect(activity(f.controller.state.snapshot)).toBe('Idle');
  } finally {
    f.controller.dispose();
  }
});

test('streamed message watermarks do not starve a held admission read with unchanged write targets', async () => {
  const f = fixture(),
    held = deferred<void>();
  let admissions = 0;
  f.port.readSessionDomain = async (domain, source, cursor, signal) => {
    if (domain === 'admission') {
      admissions++;
      await held.promise;
    }
    return f.read(domain, source, cursor, signal);
  };
  try {
    await f.controller.select('a');
    const reading = f.controller.refresh(['admission']);
    await until(() => admissions === 1);
    for (let cursor = 2; cursor < 30; cursor++)
      f.controller.changed(change('message.updated', String(cursor)));
    await until(() => f.controller.state.domains?.history?.cursor === '29');
    held.resolve();
    await reading;
    expect(admissions).toBe(1);
    expect(f.controller.state.snapshotStale).toBe(false);
    expect(f.controller.state.snapshot?.view.snapshotCursor).toBe('1');
  } finally {
    held.resolve();
    f.controller.dispose();
  }
});

test('disconnect retires late readers; healthy HTTP does not restore stream authority', async () => {
  const f = fixture(),
    late = deferred<TuiDomainUpdate>();
  let signal: AbortSignal | undefined;
  f.port.readSessionDomain = async (domain, source, cursor, readSignal) => {
    if (domain === 'execution') {
      signal = readSignal;
      return late.promise;
    }
    return f.read(domain, source, cursor, readSignal);
  };
  try {
    await f.controller.select('a');
    const reading = f.controller.refresh(['execution']);
    await until(() => !!signal);
    f.controller.observationUnavailable('network');
    expect(signal?.aborted).toBe(true);
    late.resolve({ domain: 'execution', facts: { view: snapshot('a', '2', false).view } });
    await reading;
    expect(f.controller.state.snapshot?.view.snapshotCursor).toBe('1');
    f.port.readSessionDomain = f.read;
    f.current = snapshot('a', '3', false);
    await f.controller.refresh();
    expect(activity(f.controller.state.snapshot)).toBe('Idle');
    expect(f.controller.state.stale).toBe(true);
    expect(f.controller.state.observationState).toBe('unknown');
    expect(f.counts.writes).toBe(0);
  } finally {
    f.controller.dispose();
  }
});

test('navigation rejects a late original execution even when the reader ignores Abort', async () => {
  const f = fixture(),
    late = deferred<TuiDomainUpdate>();
  let started = false;
  f.port.readSessionDomain = async () => {
    started = true;
    return late.promise;
  };
  try {
    await f.controller.select('a');
    const reading = f.controller.refresh(['execution']);
    await until(() => started);
    await f.controller.select('b');
    late.resolve({ domain: 'execution', facts: { view: snapshot('a', '20', false).view } });
    await reading;
    expect(f.controller.state.sessionId).toBe('b');
    expect(f.controller.state.snapshot?.view.session.id).toBe('b');
  } finally {
    f.controller.dispose();
  }
});

test('events received during first selection retain their fences when the initial older snapshot publishes', async () => {
  const f = fixture(),
    initial = deferred<TuiSnapshot>(),
    execution = deferred<TuiDomainUpdate>();
  f.port.reconcileSession = undefined;
  f.port.readSession = async () => initial.promise;
  let executionStarted = false;
  f.port.readSessionDomain = async (domain, source, cursor, signal) => {
    if (domain === 'execution') {
      executionStarted = true;
      return execution.promise;
    }
    return f.read(domain, source, cursor, signal);
  };
  const unsafe: string[] = [];
  f.controller.subscribe(() => {
    if (
      f.controller.state.snapshot?.view.snapshotCursor === '1' &&
      !f.controller.state.snapshotStale
    )
      unsafe.push('old target opened');
  });
  try {
    const selecting = f.controller.select('a');
    f.controller.changed(change('run.finished', '2'));
    initial.resolve(snapshot());
    await selecting;
    await until(() => executionStarted);
    expect(f.controller.state.snapshotStale).toBe(true);
    expect(unsafe).toEqual([]);
    f.current = snapshot('a', '2', false);
    execution.resolve({ domain: 'execution', facts: { view: snapshot('a', '2', false).view } });
    await until(() => !f.controller.state.snapshotStale);
    expect(activity(f.controller.state.snapshot)).toBe('Idle');
  } finally {
    f.controller.dispose();
  }
});

test('failed activation remains read-only through automatic observations until an explicit successful activation', async () => {
  const f = fixture();
  f.port.reconcileSession = async () => {
    throw Error('owner_unknown');
  };
  try {
    await f.controller.select('a');
    f.controller.setDraft('retained');
    await f.controller.refresh();
    expect(f.controller.state.snapshotStale).toBe(true);
    expect(f.controller.state.error).toContain('owner_unknown');
    await f.controller.send();
    expect(f.counts.writes).toBe(0);
    f.port.reconcileSession = async () => {};
    await f.controller.select('a');
    expect(f.controller.state.snapshotStale).toBe(false);
  } finally {
    f.controller.dispose();
  }
});

test('event mapping uses exact root/workspace controls and keeps fallback execution off full-history scans', () => {
  const base = snapshot();
  expect(tuiChangeDomains(change('execution.finished', '2'), base, false)).not.toContain('history');
  expect(tuiChangeDomains(change('execution.finished', '2'), base, true)).toContain('history');
  expect(tuiChangeDomains(change('future.event', '2'), base, true)).toContain('admission');
  expect(
    tuiChangeDomains(
      {
        ...change('host_control.changed', '2', null),
        payload: {
          kind: 'workspace.trust',
          scope: 'workspace:w',
          receipt: { status: 'applied' },
        },
      },
      base,
      true,
    ),
  ).toEqual(['admission']);
  expect(tuiChangeDomains(change('execution.finished', '2', 'foreign'), base, true)).toEqual([]);
});

test('late exact MCP labels rebuild sealed history, while ambiguous labels and stale-session results cannot relabel it', async () => {
  const f = fixture();
  const current = snapshot('a', '1', false);
  const tool = {
    id: 'proxy',
    originStoreId: 'store',
    sessionId: 'a',
    runId: 'run-a',
    kind: 'tool' as const,
    definitionId: `mcp.original.${'b'.repeat(32)}`,
    definitionVersion: '1',
    status: 'succeeded' as const,
    result: { content: 'private output' },
    resultRevision: '1',
    toolInput: { message: 'private input' },
    cancelRequestedAt: null,
  };
  current.view.executions = [tool];
  const label = {
    executionId: tool.id,
    originStoreId: 'store',
    sessionId: 'a',
    runId: 'run-a',
    definitionId: tool.definitionId,
    definitionVersion: '1',
    label: 'Frozen server · remote_tool',
  };
  f.port.readSession = async (id) => (id === 'a' ? current : snapshot(id, '1', false));
  let labels: TuiSnapshot['toolLabels'] = [];
  f.port.readSessionDomain = async (domain, source, cursor, signal) =>
    domain === 'labels'
      ? { domain, facts: { toolLabels: labels } }
      : f.read(domain, source, cursor, signal);
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  try {
    await Bun.sleep(20);
    expect(app.frames.join('\n')).not.toContain('private input');
    labels = [label];
    await f.controller.refresh(['labels']);
    await until(() => app.lastFrame()?.includes(label.label) === true);
    labels = [label, { ...label, label: 'Ambiguous server · remote_tool' }];
    await f.controller.refresh(['labels']);
    await until(() => app.lastFrame()?.includes('mcp.original.') === true);
    expect(app.lastFrame()).not.toContain(label.label);
    expect(app.frames.join('\n')).not.toContain('private output');
    const pending = deferred<void>();
    f.port.readSessionDomain = async (domain, source, cursor, signal) => {
      if (domain === 'labels') {
        await pending.promise;
        return { domain, facts: { toolLabels: [label] } };
      }
      return f.read(domain, source, cursor, signal);
    };
    const reading = f.controller.refresh(['labels']);
    await f.controller.select('b');
    pending.resolve();
    await reading;
    expect(f.controller.state.snapshot?.view.session.id).toBe('b');
    expect(f.controller.state.snapshot?.toolLabels).toBeUndefined();
    expect(f.counts.writes).toBe(0);
  } finally {
    app.unmount();
    f.controller.dispose();
  }
});
