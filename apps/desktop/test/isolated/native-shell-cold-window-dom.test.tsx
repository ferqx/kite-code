import { expect, test } from 'bun:test';
import { act } from 'react';
import { sessionShellEnvironment } from '../../src/desktop/session-execution-environment';
import type { NativeBridge, NativeRequest } from '../../src/native-bridge';
import type { NativeToolMessageFact } from '../../src/tool-messages-bridge';
import {
  fixture,
  message,
  pageFor,
  selection,
  useNativeToolMessages,
} from './native-tool-messages-dom/fixture';

for (const kind of ['clean-shell', 'changed-file', 'stale-binding'] as const) {
  test(`cold ${kind} requires current checkout verification and skips a later undispatched denial`, async () => {
    const f = fixture();
    const requests: NativeRequest[] = [];
    const messages = [
      message('successful', 'original receipt'),
      { ...message('denied', 'denied receipt'), seq: '2' },
    ];
    const bare: NativeToolMessageFact = {
      messageId: 'successful',
      executionId: 'e-successful',
      definitionId: kind === 'changed-file' ? 'files.edit' : 'shell.execute',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
      shellExecutionEnvironment: { cwd: '/owned/linked' },
    };
    const denied: NativeToolMessageFact = {
      messageId: 'denied',
      executionId: 'e-denied',
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: 'failed',
      resultRevision: '1',
    };
    const binding = (branch: string, marker: string) => ({
      cwd: '/owned/linked',
      branch,
      checkout: `activity-${marker.repeat(64)}` as const,
      rootUri: 'file:///owned/linked',
    });
    const exact = { ...bare, shellExecutionEnvironment: binding('fix/linked', 'a') };
    const gate = Promise.withResolvers<void>();
    const window = {
      messages,
      runs: [],
      reviews: [],
      executions: [],
      tools: [
        kind === 'stale-binding'
          ? { ...bare, shellExecutionEnvironment: binding('obsolete', 'b') }
          : bare,
        denied,
      ],
    };
    const selected = selection();
    const bridge = {
      request: async (request: NativeRequest) => {
        requests.push(request);
        if (request.method !== 'toolMessages.list') return null;
        await gate.promise;
        return {
          ...pageFor(request, 's'),
          entries: [exact, denied].filter((fact) => request.messageIds?.includes(fact.messageId)),
        };
      },
    } as NativeBridge;
    let result: ReturnType<typeof useNativeToolMessages>;
    let present: ReturnType<typeof sessionShellEnvironment>;
    function Probe() {
      result = useNativeToolMessages({
        bridge,
        generation: 1,
        selection: selected,
        historyEpoch: 0,
        messages,
        window,
        observationRevision: 1,
      });
      present = sessionShellEnvironment('s', messages, result.entries);
      return <output>{JSON.stringify(present)}</output>;
    }
    try {
      await act(async () => f.root.render(<Probe />));
      const count = (id: string) =>
        requests.filter((r) => r.method === 'toolMessages.list' && r.messageIds?.includes(id))
          .length;
      expect(count('successful')).toBe(1);
      expect(count('denied')).toBe(0);
      expect(result!.pendingMessageIds.has('successful')).toBe(true);
      expect(present).toBeUndefined(); // never reuse stale current-view binding
      await act(async () => gate.resolve());
      await act(async () => f.root.render(<Probe />));
      expect(present).toMatchObject(binding('fix/linked', 'a'));
      expect(result!.pendingMessageIds.has('successful')).toBe(false);
      expect(count('successful')).toBe(1); // no repeated hot read
    } finally {
      gate.resolve();
      await f.close();
    }
  });
}

test('an obsolete View reply cannot overwrite the current checkout after switching scope', async () => {
  const f = fixture();
  const messages = [message('shell', 'original receipt')];
  const bare: NativeToolMessageFact = {
    messageId: 'shell',
    executionId: 'e-shell',
    definitionId: 'shell.execute',
    definitionVersion: '1',
    status: 'succeeded',
    resultRevision: '1',
    shellExecutionEnvironment: { cwd: '/owned/linked' },
  };
  const gate = Promise.withResolvers<void>();
  const window = { messages, runs: [], reviews: [], executions: [], tools: [bare] };
  let selected = selection('s', 2);
  const requests: NativeRequest[] = [];
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method !== 'toolMessages.list') return null;
      if (request.viewSelection === 2) await gate.promise;
      const current = request.viewSelection === 3;
      return {
        ...pageFor(request, 's'),
        entries: [
          {
            ...bare,
            shellExecutionEnvironment: {
              cwd: '/owned/linked',
              branch: current ? 'fix/new' : 'old',
              checkout: `activity-${(current ? 'c' : 'd').repeat(64)}` as const,
              rootUri: 'file:///owned/linked',
            },
          },
        ],
      };
    },
  } as NativeBridge;
  let present: ReturnType<typeof sessionShellEnvironment>;
  function Probe() {
    const result = useNativeToolMessages({
      bridge,
      generation: 1,
      selection: selected,
      historyEpoch: 0,
      messages,
      window,
      observationRevision: 1,
    });
    present = sessionShellEnvironment('s', messages, result.entries);
    return <output>{JSON.stringify(present)}</output>;
  }
  try {
    await act(async () => f.root.render(<Probe />));
    expect(present).toBeUndefined();
    selected = selection('s', 3);
    await act(async () => f.root.render(<Probe />));
    expect(present?.branch).toBe('fix/new');
    await act(async () => gate.resolve());
    expect(present?.branch).toBe('fix/new');
    expect(
      requests.filter((r) => r.method === 'toolMessages.list').map((r) => r.viewSelection),
    ).toEqual([2, 3]);
  } finally {
    gate.resolve();
    await f.close();
  }
});

for (const newest of ['linked', 'main', 'foreign'] as const) {
  test(`only newest of 65 cold Shell receipts is rebound (${newest}); late denied and poll do not hijack`, async () => {
    const f = fixture();
    const shellRows = Array.from({ length: 65 }, (_, i) => ({
      ...message(`shell-${i}`, 'original receipt'),
      seq: String(i + 1),
    }));
    const messages = [
      ...shellRows,
      { ...message('late-poll', 'prior background receipt'), seq: '66' },
      { ...message('denied', 'not dispatched'), seq: '67' },
    ];
    const latest = 'shell-64';
    const raw = (id: string, cwd: string): NativeToolMessageFact => ({
      messageId: id,
      executionId: `e-${id}`,
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
      shellExecutionEnvironment: { cwd },
    });
    const window = {
      messages,
      runs: [],
      reviews: [],
      executions: [],
      tools: [
        ...shellRows.map((m) => raw(m.id, m.id === latest ? `/owned/${newest}` : '/owned/older')),
        {
          ...raw('late-poll', '/owned/older'),
          definitionId: 'shell.read',
          shellSession: {
            sessionId: 1,
            jobExecutionId: 'job-old',
            starterExecutionId: 'e-shell-0',
            terminal: true,
            end: { afterSeq: '0', offset: 0 },
          },
        },
        {
          ...raw('denied', '/not-used'),
          status: 'failed' as const,
          shellExecutionEnvironment: undefined,
        },
      ],
    };
    const queries: string[][] = [];
    const bridge = {
      request: async (request: NativeRequest) => {
        if (request.method !== 'toolMessages.list') return null;
        queries.push(request.messageIds);
        const p = raw(latest, `/owned/${newest}`);
        return {
          ...pageFor(request, 's'),
          entries: [
            {
              ...p,
              shellExecutionEnvironment:
                newest === 'foreign'
                  ? undefined
                  : newest === 'main'
                    ? { cwd: '/owned/main', branch: 'main' }
                    : {
                        cwd: '/owned/linked',
                        branch: 'fix/linked',
                        checkout: `activity-${'a'.repeat(64)}`,
                        rootUri: 'file:///owned/linked',
                      },
              ...(newest === 'foreign' && { shellExecutionEnvironmentReset: true }),
            },
          ],
        };
      },
    } as NativeBridge;
    const selected = selection();
    let environment: ReturnType<typeof sessionShellEnvironment>;
    function Probe() {
      const data = useNativeToolMessages({
        bridge,
        generation: 1,
        selection: selected,
        historyEpoch: 0,
        messages,
        window,
        observationRevision: 1,
      });
      environment = sessionShellEnvironment('s', messages, data.entries);
      return null;
    }
    try {
      await act(async () => f.root.render(<Probe />));
      await act(async () => f.root.render(<Probe />));
      expect(queries).toEqual([[latest]]);
      if (newest === 'foreign') expect(environment).toBeUndefined();
      else expect(environment?.branch).toBe(newest === 'main' ? 'main' : 'fix/linked');
    } finally {
      await f.close();
    }
  });
}
