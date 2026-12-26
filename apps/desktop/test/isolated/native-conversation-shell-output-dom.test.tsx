import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeJobOutputPage, NativeJobOutputScope } from '../../src/job-output-bridge';
import { decodeNativeEvent, type NativeBridge, type NativeEvent } from '../../src/native-bridge';
import { NativeConversationShellOutput } from '../../src/native-conversation-shell-output';
import { fixture } from './native-tool-messages-dom/fixture';

test('one open Shell card follows exact saved Job output without polling and disposes the lease', async () => {
  const f = fixture();
  const scope: NativeJobOutputScope = {
    generation: 1,
    storeId: 'store',
    originStoreId: 'store',
    sessionId: 'session',
    workspaceId: 'workspace',
    historyEpoch: 1,
    viewSelection: 2,
    executionId: 'job',
  };
  const listeners = new Set<(event: NativeEvent) => void>();
  const reads: { id: string; send: (page: NativeJobOutputPage) => void }[] = [];
  const closes: string[] = [];
  const bridge: NativeBridge = {
    watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async request(request) {
      if (request.method === 'jobOutput.close') {
        closes.push(request.readId);
        return null;
      }
      if (request.method !== 'jobOutput.open') throw Error(request.method);
      expect(request.executionId).toBe('job');
      expect(request.viewSelection).toBe(scope.viewSelection);
      expect(request.historyEpoch).toBe(1);
      return new Promise<NativeJobOutputPage>((send) => reads.push({ id: request.readId, send }));
    },
  };
  const dispatch = (changes: Partial<Extract<NativeEvent, { kind: 'shellOutput.changed' }>>) => {
    const event = decodeNativeEvent({
      kind: 'shellOutput.changed',
      generation: scope.generation,
      viewSelection: scope.viewSelection,
      historyEpoch: scope.historyEpoch,
      storeId: scope.storeId,
      sessionId: scope.sessionId,
      executionId: scope.executionId,
      cursor: '1',
      ...changes,
    });
    expect(event?.kind).toBe('shellOutput.changed');
    for (const listener of listeners) listener(event!);
  };
  const reply = (index: number, lines: readonly string[]) => {
    const read = reads[index]!;
    const highWaterSeq = String(lines.length);
    read.send({
      kind: 'jobOutput.page',
      readId: read.id,
      scope,
      complete: true,
      afterSeq: '0',
      nextAfterSeq: highWaterSeq,
      upperSeq: highWaterSeq,
      page: {
        highWaterSeq,
        items: lines.map((content, index) => ({
          content,
          executionId: 'job',
          seq: String(index + 1),
          throughSeq: String(index + 1),
          stream: 'stdout',
          droppedBytes: '0',
        })),
      },
    });
  };
  try {
    await act(async () =>
      f.root.render(
        <div className="shell-output-viewport">
          <NativeConversationShellOutput bridge={bridge} scope={scope} fallback="preview" />
        </div>,
      ),
    );
    expect(reads).toHaveLength(1);
    expect(listeners.size).toBe(1);
    expect(f.host.querySelector('pre')?.textContent).toBe('preview');
    await act(async () => {
      dispatch({ storeId: 'other' });
      dispatch({ sessionId: 'sibling' });
      dispatch({ viewSelection: 3 });
      dispatch({ historyEpoch: 2 });
      dispatch({ executionId: 'different-shell-job' });
      reply(0, ['first\n']);
    });
    expect(reads).toHaveLength(1);
    const output = f.host.querySelector('pre')!;
    expect(output.textContent).toBe('first\n');
    await act(async () => {
      dispatch({ cursor: '2' });
      dispatch({ cursor: '3' });
      dispatch({ cursor: '3' });
      dispatch({ cursor: '4' });
    });
    expect(reads).toHaveLength(2);
    await act(async () => reply(1, ['first\n', 'second\n']));
    expect(reads).toHaveLength(3);
    await act(async () => reply(2, ['first\n', 'second\n', 'third\n']));
    expect(f.host.querySelector('pre')).toBe(output);
    expect(output.textContent).toBe('first\nsecond\nthird\n');
    expect(reads).toHaveLength(3);
    await act(async () => dispatch({ cursor: '4' }));
    expect(reads).toHaveLength(3);
    await act(async () => dispatch({ cursor: '5' }));
    expect(reads).toHaveLength(4);
    const resume = (paused: boolean) =>
      f.root.render(
        <div className="shell-output-viewport">
          <NativeConversationShellOutput
            bridge={bridge}
            scope={{ ...scope }}
            paused={paused}
            fallback="preview"
          />
        </div>,
      );
    scope.viewSelection++;
    await act(async () => resume(true));
    expect(listeners.size).toBe(0);
    expect(f.host.querySelector('pre')).toBe(output);
    expect(output.textContent).toBe('first\nsecond\nthird\n');
    await act(async () => resume(false));
    expect(reads).toHaveLength(5);
    expect(f.host.querySelector('pre')).toBe(output);
    await act(async () => reply(4, ['first\n', 'second\n', 'third\n', 'fourth\n']));
    expect(output.textContent).toEndWith('fourth\n');
    await act(async () => f.root.render(null));
    expect(listeners.size).toBe(0);
    expect(closes).toEqual(reads.map(({ id }) => id));
    await act(async () => reply(3, ['late data']));
    expect(f.host.textContent).not.toContain('late data');
  } finally {
    await f.close();
  }
});
