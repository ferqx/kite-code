import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  canonicalModelBody,
  type Message,
  type ModelOutputSnapshot,
  type SessionView,
} from '@kite-ai/client';
import {
  parseTuiCommand,
  serializeLoadedText,
  TuiController,
  type TuiLoadedTextExport,
  type TuiPort,
} from '../../src/tui';

function setup() {
  let reads = 0;
  const saved: TuiLoadedTextExport[] = [];
  const content = `${'中'.repeat(3 * 1024 * 1024)}FULL_TAIL`;
  const reasoning = 'reason\nREASON_TAIL';
  const contentBytes = String(Buffer.byteLength(content));
  const reasoningBytes = String(Buffer.byteLength(reasoning));
  const message: Message = {
    id: 'assistant',
    sessionId: 'a',
    runId: 'run',
    seq: '2',
    role: 'assistant',
    status: 'complete',
    content: 'preview',
    outputBody: {
      kind: 'model_output',
      executionId: 'exec',
      complete: true,
      contentBytes,
      reasoningBytes,
      toolCallCount: 0,
    },
  };
  const port: TuiPort = {
    storeId: 'store',
    nextCommandId: () => 'never',
    listSessions: async () => [],
    readSession: async (id) => ({
      storeId: 'store',
      view: {
        storeId: 'store',
        session: { id, workspaceId: 'w' },
        runs: [],
        executions: [],
        messages: [],
      } as unknown as SessionView,
      messages:
        id === 'a'
          ? [
              {
                ...message,
                id: 'user',
                seq: '1',
                role: 'user',
                content: 'original task',
                outputBody: undefined,
              },
              message,
              {
                ...message,
                id: 'tool',
                seq: '3',
                role: 'tool',
                content: 'not exportable',
                outputBody: undefined,
              },
            ]
          : [],
      interactions: [],
    }),
    readModelOutput: async () => {
      reads++;
      const output: ModelOutputSnapshot['output'] = {
        content,
        reasoning,
        toolCalls: [],
        complete: true,
      };
      const body = Buffer.from(canonicalModelBody(output));
      return {
        storeId: 'store',
        sessionId: 'a',
        rootSessionId: 'a',
        runId: 'run',
        executionId: 'exec',
        originCommandId: 'original-work',
        rootWorkCommandId: 'original-work',
        rootWorkSeq: '1',
        attempt: 1,
        status: 'succeeded',
        bodyHash: createHash('sha256').update(body).digest('hex'),
        bodyBytes: String(body.byteLength),
        contentBytes,
        reasoningBytes,
        snapshotCursor: '1',
        output,
      };
    },
    submit: async () => {
      throw Error('no Model');
    },
    answer: async () => {
      throw Error('no answer');
    },
    cancel: async () => {
      throw Error('no cancel');
    },
    getCommand: async () => {
      throw Error('no command');
    },
    exportLoadedText: {
      write: async (value) => {
        saved.push(value);
        return { path: 'owned.md' };
      },
    },
  };
  return { controller: new TuiController(port), port, message, saved, reads: () => reads };
}
test('loaded-only export preserves full text and reasoning, marks unread preview and performs zero extra reads', async () => {
  const f = setup();
  await f.controller.select('a');
  await f.controller.routeCommand('/export');
  expect(f.reads()).toBe(0);
  expect(serializeLoadedText(f.saved[0]!)).toContain('Loaded preview only');
  expect(serializeLoadedText(f.saved[0]!)).not.toContain('not exportable');
  await f.controller.loadOutput(f.message);
  await f.controller.routeCommand('/export');
  expect(f.reads()).toBe(1);
  const text = serializeLoadedText(f.saved[1]!);
  expect(text).toContain('FULL_TAIL');
  expect(text).toContain('> reason\n> REASON_TAIL');
  expect(text.length).toBeGreaterThan(3 * 1024 * 1024);
  expect(text).not.toContain('preview only');
  expect(f.saved[1]!.sessionId).toBe('a');
  expect(Object.isFrozen(f.saved[1]!.messages)).toBe(true);
  f.controller.clearDisplay();
  expect(f.controller.visibleTranscript).toEqual([]);
  await f.controller.exportLoadedText();
  expect(serializeLoadedText(f.saved[2]!)).toBe(text);
  expect(f.reads()).toBe(1);
  // Original menu tails are ignored; they never select a different export target.
  expect(parseTuiCommand('/export other')).toEqual({ kind: 'export' });
});
test('explicit image export binds the selected session and ignores late results after switching', async () => {
  const f = setup();
  const command = '/export image image-0123456789ab.png';
  await f.controller.select('a');
  expect(() => parseTuiCommand('/export image ../a.png')).toThrow();
  let pendingSignal: AbortSignal | undefined;
  let resolve!: (value: { path: string }) => void;
  f.port.exportImage = async (session, name, signal) => {
    expect(session).toBe('a');
    expect(name).toBe('image-0123456789ab.png');
    pendingSignal = signal;
    return new Promise((done) => {
      resolve = done;
    });
  };
  const pending = f.controller.routeCommand(command);
  await f.controller.select('b');
  expect(pendingSignal?.aborted).toBe(true);
  resolve({ path: 'old.png' });
  await pending;
  expect(f.controller.state.notice).toBeUndefined();
  f.port.exportImage = async () => ({ path: 'new.png' });
  await f.controller.routeCommand(command);
  expect(f.controller.state.notice).toBe('Exported image: new.png');
  expect(f.saved).toEqual([]);
  expect(f.reads()).toBe(0);
});
test('late export, closed view and write failure never publish success into another selected Session', async () => {
  const f = setup();
  await f.controller.select('a');
  let finish!: (value: { path: string }) => void;
  let signal: AbortSignal | undefined;
  f.port.exportLoadedText = {
    write: async (_value, s) => {
      signal = s;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  };
  const pending = f.controller.routeCommand('/export');
  await f.controller.select('b');
  expect(signal?.aborted).toBe(true);
  finish({ path: 'late.md' });
  await pending;
  expect(f.controller.state.notice).toBeUndefined();
  f.port.exportLoadedText = {
    write: async () => {
      throw Error('disk full');
    },
  };
  await f.controller.routeCommand('/export');
  expect(f.controller.state.error).toBe('Export failed');
  expect(f.controller.state.notice).toBeUndefined();
});

test('clear preserves loaded conversation and local receipts for export without business I/O', async () => {
  const f = setup();
  let facts = {
    revision: 'a'.repeat(64),
    language: 'en-US' as const,
    resolvedLanguage: 'en-US' as const,
    colorPreset: 'teal' as 'teal' | 'purple',
    theme: 'dark' as const,
  };
  let saves = 0;
  f.port.preferences = {
    read: async () => facts,
    save: async (edit) => {
      expect(edit.expectedRevision).toBe(facts.revision);
      expect(edit).toMatchObject({ key: 'colorPreset', value: 'purple' });
      saves++;
      facts = { ...facts, revision: 'b'.repeat(64), colorPreset: 'purple' };
      return facts;
    },
  };
  await f.controller.refreshPreferences();
  await f.controller.select('a');
  const originalMessages = f.controller.state.snapshot!.messages;
  f.controller.clearDisplay();
  await f.controller.savePreference({
    key: 'colorPreset',
    value: 'purple',
    expectedRevision: facts.revision,
  });
  await f.controller.exportLoadedText();
  const text = serializeLoadedText(f.saved[0]!);
  expect(text).toContain('**You:** /theme purple');
  expect(text).toContain('Theme set to purple');
  expect(text).toContain('original task');
  expect(text).toContain('preview');
  expect(text).toContain('Loaded preview only');
  expect(
    f.controller.visibleTranscript.some((message) => message.content === 'original task'),
  ).toBe(false);
  f.controller.clearDisplay();
  expect(f.controller.visibleTranscript).toEqual([]);
  await f.controller.exportLoadedText();
  expect(serializeLoadedText(f.saved[1]!)).toBe(text);
  expect(f.controller.state.snapshot!.messages).toEqual(originalMessages);
  expect(f.reads()).toBe(0);
  await f.controller.savePreference({
    key: 'colorPreset',
    value: 'purple',
    expectedRevision: facts.revision,
  });
  expect(saves).toBe(1);
  expect(f.controller.state.localMessages).toHaveLength(2);
  await f.controller.select('b');
  expect(f.controller.state.localMessages).toEqual([]);
  await f.controller.exportLoadedText();
  expect(serializeLoadedText(f.saved[2]!)).not.toContain('/theme');
  f.controller.dispose();
});
