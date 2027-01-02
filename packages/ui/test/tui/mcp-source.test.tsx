import { expect, test } from 'bun:test';
import type { Interaction, SessionView } from '@kite-ai/client';
import { render } from 'ink-testing-library';
import { TuiController, type TuiMcpSourceSnapshot, type TuiPort, TuiSession } from '../../src/tui';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
const serverId = `mcp-${'a'.repeat(64)}`;
const sourceSnapshot = (sessionId = 'a'): TuiMcpSourceSnapshot => ({
  storeId: 'store',
  sessionId,
  workspaceId: 'w',
  workspaceIdentity: 'physical-w',
  registryRevision: 'r',
  errors: [],
  readSet: {
    scopeDigest: '1'.repeat(64),
    user: {
      identity: { kind: 'user', pathDigest: '2'.repeat(64), rootIdentity: '3'.repeat(64) },
      etag: null,
      error: null,
    },
    workspace: {
      identity: { kind: 'workspace', pathDigest: '4'.repeat(64), rootIdentity: '5'.repeat(64) },
      etag: null,
      error: null,
    },
    approvalEtag: null,
    bindingEtag: null,
    variablesDigest: '6'.repeat(64),
  },
  items: [
    {
      id: serverId,
      name: '原项目名称',
      source: { kind: 'workspace', pathDigest: '4'.repeat(64), rootIdentity: '5'.repeat(64) },
      rawEntryDigest: '7'.repeat(64),
      transportDigest: '8'.repeat(64),
      transport: 'http',
      enabled: false,
      admitted: false,
      reason: 'mcp_source_rejected',
      configDigest: null,
    },
  ],
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((r) => {
      resolve = r;
    }),
    resolve: (value: T) => resolve(value),
  };
}
function fixture() {
  let minted = 0,
    business = 0,
    workspaceId = 'w',
    cards: Interaction[] = [];
  const signals: AbortSignal[] = [],
    answers: unknown[] = [];
  const port: TuiPort = {
    storeId: 'store',
    nextCommandId: () => `source-${++minted}`,
    listSessions: async () => [],
    readSession: async (id) => ({
      storeId: 'store',
      view: {
        storeId: 'store',
        session: { id, workspaceId },
        runs: [],
        executions: cards
          .filter((card) => card.sessionId === id)
          .map((card) => ({
            id: card.executionId,
            originStoreId: card.originStoreId,
            sessionId: id,
            runId: card.runId,
            kind: 'tool',
            definitionId: card.definitionId,
            definitionVersion: card.definitionVersion,
            status: 'dispatching',
            result: null,
            resultRevision: '0',
            cancelRequestedAt: null,
          })),
        messages: [],
      } as unknown as SessionView,
      messages: [],
      interactions: cards,
    }),
    submit: async () => {
      business++;
      throw Error('unexpected Run');
    },
    getCommand: async () => {
      business++;
      throw Error('unexpected GET');
    },
    cancel: async () => {
      business++;
      throw Error('unexpected cancel');
    },
    answer: async (id, card, request) => {
      answers.push({ id, card, request });
      return {
        id: request.commandId,
        sessionId: id,
        kind: 'interaction.answer',
        originStoreId: 'store',
        status: 'applied',
        receipt: {
          outcome: 'answer_saved',
          interactionId: card,
          decisionRevision: (BigInt(request.expectedRevision) + 1n).toString(),
        },
        cancelRequestedAt: null,
      };
    },
    mcp: {
      read: async () => {
        throw Error('management unavailable');
      },
      submit: async () => {
        business++;
        throw Error('unexpected selection');
      },
      lookup: async () => {
        business++;
        throw Error('unexpected selection GET');
      },
      source: {
        read: async (id) => ({ ...sourceSnapshot(id), workspaceId }),
      },
    },
  };
  return {
    port,
    controller: new TuiController(port),
    signals,
    answers,
    counts: () => ({ minted, business }),
    cards: (value: Interaction[]) => {
      cards = value;
    },
    workspace: (value: string) => {
      workspaceId = value;
    },
  };
}
async function open(f: ReturnType<typeof fixture>) {
  await f.controller.select('a');
  await f.controller.openMcp();
  await f.controller.openMcpSources();
}
test('Ink independent Project sources remains visible on failed management; no source decision can be requested', async () => {
  const f = fixture();
  await f.controller.select('a');
  await f.controller.openMcp();
  const ui = render(<TuiSession testDiagnostics controller={f.controller} />);
  try {
    await tick();
    expect(ui.lastFrame()).toContain('❯ Project sources');
    ui.stdin.write('\r');
    await tick();
    expect(ui.lastFrame()).toContain('Source list ready');
    ui.stdin.write('\r');
    await tick();
    expect(ui.lastFrame()).not.toContain('Review project source');
    expect(f.answers).toHaveLength(0);
    expect(f.counts()).toEqual({ minted: 0, business: 0 });
    ui.stdin.write('\u0003');
    await tick();
    expect(f.controller.state.panel).toBeUndefined();
    expect(f.counts().business).toBe(0);
  } finally {
    ui.unmount();
    f.controller.dispose();
  }
}, 5000);
test('Ink finite local source pagination reaches row beyond management 32 items without rendering whole list', async () => {
  const f = fixture();
  f.port.mcp!.source!.read = async () => {
    const s = sourceSnapshot();
    s.items = Array.from({ length: 61 }, (_, i) => ({
      ...s.items[0]!,
      id: `mcp-${i.toString(16).padStart(64, '0')}`,
      name: `external-${i}`,
    }));
    return s;
  };
  await open(f);
  const ui = render(<TuiSession testDiagnostics controller={f.controller} />);
  try {
    await tick();
    expect(ui.lastFrame()).not.toContain('external-60');
    ui.stdin.write('\u001b[B'.repeat(25));
    await tick();
    expect(ui.lastFrame()).toContain('❯ Next project sources');
    ui.stdin.write('\r');
    await tick();
    expect(ui.lastFrame()).toContain('external-25');
    ui.stdin.write('\u001b[B'.repeat(26));
    await tick();
    expect(ui.lastFrame()).toContain('❯ Next project sources');
    ui.stdin.write('\r');
    await tick();
    expect(ui.lastFrame()).toContain('external-50');
  } finally {
    ui.unmount();
    f.controller.dispose();
  }
}, 5000);
test('late Source directory response after close is discarded; own signal aborted and no mutation', async () => {
  const f = fixture();
  const d = deferred<TuiMcpSourceSnapshot>();
  f.port.mcp!.source!.read = async (_id, signal) => {
    f.signals.push(signal);
    return d.promise;
  };
  await f.controller.select('a');
  const work = f.controller.openMcpSources();
  await tick();
  f.controller.closePanel();
  d.resolve(sourceSnapshot());
  await work;
  expect(f.signals[0]!.aborted).toBe(true);
  expect(f.controller.state.panel).toBeUndefined();
  expect(f.controller.state.mcpSource!.facts).toBeUndefined();
  expect(f.counts()).toEqual({ minted: 0, business: 0 });
  f.controller.dispose();
});
test('Ink Chinese Source labels preserve external name and original IDs', async () => {
  const f = fixture();
  f.port.preferences = {
    read: async () => ({
      revision: 'a'.repeat(64),
      language: 'zh-CN',
      resolvedLanguage: 'zh-CN',
      colorPreset: 'teal',
      theme: 'dark',
    }),
    save: async () => {
      throw Error('unexpected preferences write');
    },
  };
  await f.controller.refreshPreferences();
  await open(f);
  const ui = render(<TuiSession testDiagnostics controller={f.controller} />);
  try {
    await tick();
    expect(ui.lastFrame()).toContain('项目来源');
    expect(ui.lastFrame()).toContain('原项目名称');
    expect(ui.lastFrame()).toContain(serverId);
    ui.stdin.write('\r');
    await tick();
    expect(ui.lastFrame()).not.toContain('审查项目来源');
    expect(f.counts()).toEqual({ minted: 0, business: 0 });
  } finally {
    ui.unmount();
    f.controller.dispose();
  }
}, 5000);
const managementFacts = (
  sessionId = 'a',
): Awaited<ReturnType<NonNullable<TuiPort['mcp']>['read']>> => ({
  storeId: 'store',
  sessionId,
  workspaceId: 'w',
  workspaceIdentity: 'physical-w',
  workspacePath: '/owned',
  registryRevision: 'r',
  readSet: {
    userEtag: 'u',
    workspaceEtag: 'w',
    explicitDigest: 'e',
    registryDigest: 'r',
    registryRevision: 'r',
    scopeDigest: 's',
  },
  items: [],
});
const directoryAuth = (f: ReturnType<typeof fixture>) => {
  // This control reaches only the directory's optional read-only enrichment.
  f.port.mcpAuth = { readDirectory: async () => null } as unknown as NonNullable<
    TuiPort['mcpAuth']
  >;
};
test('late management enrichment preserves read-only source facts', async () => {
  const f = fixture();
  directoryAuth(f);
  const pending = deferred<ReturnType<typeof managementFacts>>();
  f.port.mcp!.read = () => pending.promise;
  await f.controller.select('a');
  const management = f.controller.openMcp();
  await f.controller.openMcpSources();
  const observed = f.controller.state.mcpSource!.facts!;
  const ui = render(<TuiSession testDiagnostics controller={f.controller} />);
  try {
    await tick();
    ui.stdin.write('\r');
    await tick();
    expect(ui.lastFrame()).not.toContain('Review project source');
    pending.resolve(managementFacts());
    await management;
    await tick();
    expect(f.controller.state.mcpSource!.facts).toBe(observed);
    expect(ui.lastFrame()).not.toContain('Review project source');
  } finally {
    ui.unmount();
    f.controller.dispose();
  }
});
test('management enrichment still publishes its complete Source observation when Source panel is closed', async () => {
  const f = fixture();
  directoryAuth(f);
  f.port.mcp!.read = async () => managementFacts();
  await f.controller.select('a');
  await f.controller.openMcp();
  expect(f.controller.state.mcpSourceOpen).toBe(false);
  expect(f.controller.state.mcpSource?.facts).toEqual(sourceSnapshot());
  expect(f.controller.state.mcpSource?.read).toBe('ready');
  f.controller.dispose();
});
