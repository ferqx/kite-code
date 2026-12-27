import { expect, test } from 'bun:test';
import type { Interaction, SessionView } from '@kite-ai/client';
import { render } from 'ink-testing-library';
import {
  TuiController,
  type TuiPermissionIntent,
  type TuiPermissionSnapshot,
  type TuiPort,
  type TuiPreferences,
  TuiSession,
} from '../../src/tui';
import { questionForm } from '../../src/tui/question';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 30));

test('a closed questionnaire keeps Alt+Enter newline and offers its exact null alternative only through explicit Alt+A', async () => {
  const schema = {
    oneOf: [
      {
        type: 'object',
        properties: { q1: { type: 'string', pattern: '\\S' } },
        required: ['q1'],
        additionalProperties: false,
      },
      { const: null, title: 'Cancel answering', description: 'Keep the current Run.' },
    ],
  };
  const f = fixture(schema);
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  try {
    await tick();
    expect(app.lastFrame()).toContain('Alt+A: Cancel answering');
    app.stdin.write('\u001b\r');
    await tick();
    expect(f.answers).toHaveLength(0);
    app.stdin.write('original');
    await tick();
    app.stdin.write('\u001ba');
    app.stdin.write('\u001ba');
    await tick();
    expect(f.answers.map((answer) => answer.answer)).toEqual([{ kind: 'question', answers: null }]);
    expect(f.commandCount()).toBe(1);
  } finally {
    app.unmount();
  }
  for (const rejected of [
    { ...schema, maxProperties: 1 },
    { oneOf: [...schema.oneOf, { const: true }] },
    { oneOf: [{ type: 'object', properties: { q1: { type: 'string' } } }, schema.oneOf[1]] },
  ])
    expect(questionForm({ schema: rejected })).toBeUndefined();
});

function fixture(schema: Record<string, unknown>) {
  let cards = [question(schema)];
  const answers: Parameters<TuiPort['answer']>[2][] = [];
  const answerTargets: { sessionId: string; interactionId: string }[] = [];
  const reads: string[] = [];
  let unknown = false;
  let minted = 0;
  const saved = (sessionId: string, id: string, cardId: string, revision: string) => ({
    id,
    sessionId,
    kind: 'interaction.answer' as const,
    originStoreId: 'store',
    status: 'applied' as const,
    cancelRequestedAt: null,
    receipt: {
      outcome: 'answer_saved',
      interactionId: cardId,
      decisionRevision: String(BigInt(revision) + 1n),
    },
  });
  const port: TuiPort = {
    storeId: 'store',
    nextCommandId: () => `answer-${++minted}`,
    listSessions: async () => [
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
    ],
    readSession: async (id) => ({
      storeId: 'store',
      view: {
        storeId: 'store',
        session: { id, workspaceId: 'w' },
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
      interactions: cards.filter((c) => c.presentationSessionId === id),
    }),
    submit: async () => {
      throw Error('unexpected submit');
    },
    cancel: async () => {
      throw Error('unexpected cancel');
    },
    answer: async (sessionId, id, request) => {
      answerTargets.push({ sessionId, interactionId: id });
      answers.push(request);
      if (unknown) throw Error('lost receipt');
      return saved(sessionId, request.commandId, id, request.expectedRevision);
    },
    getCommand: async (id, sessionId) => {
      reads.push(id);
      return saved(sessionId, id, 'q', '1');
    },
  };
  return {
    port,
    controller: new TuiController(port),
    answers,
    answerTargets,
    reads,
    commandCount: () => minted,
    cards: (next: Interaction[]) => {
      cards = next;
    },
    unknown: () => {
      unknown = true;
    },
  };
}
function question(schema: Record<string, unknown>, id = 'q', revision = '1'): Interaction {
  return {
    id,
    originStoreId: 'store',
    sessionId: 'a',
    presentationSessionId: 'a',
    ancestry: ['a'],
    runId: null,
    executionId: `execution-${id}`,
    definitionId: 'ask_user',
    definitionVersion: '1',
    kind: 'question',
    state: 'pending',
    revision,
    request: { schema },
    answer: null,
  } as unknown as Interaction;
}

test('Ctrl+P changes permissions during a questionnaire and preserves its exact step, draft and answer identity', async () => {
  const f = fixture({
    type: 'object',
    additionalProperties: false,
    required: ['route', 'detail'],
    properties: {
      route: { enum: ['original-route', 'other-route'] },
      detail: { type: 'string' },
    },
  });
  let facts: TuiPermissionSnapshot = {
    mode: {
      storeId: 'store',
      sessionId: 'a',
      scopeSessionId: 'a',
      mode: 'accept_edits',
      revision: '1',
      defaultMode: 'auto',
      defaultRevision: '0',
    },
    trust: {
      storeId: 'store',
      workspaceId: 'w',
      status: 'trusted',
      trusted: true,
      revision: '2',
      canonicalIdentity: 'a'.repeat(64),
      externalReadScopeDigest: 'b'.repeat(64),
      readScopes: [],
    },
    grants: {
      storeId: 'store',
      sessionId: 'a',
      revision: '0',
      items: [],
      highWaterSeq: '0',
      upperSeq: '0',
      nextAfterSeq: null,
      snapshotCursor: '0',
    },
  };
  const permissions: TuiPermissionIntent[] = [];
  f.port.permissions = {
    read: async () => facts,
    submit: async (intent) => {
      permissions.push(intent);
      if (intent.kind === 'permission.mode')
        facts = { ...facts, mode: { ...facts.mode, mode: intent.request.mode, revision: '3' } };
      return { intent, status: 'applied' };
    },
    lookup: async () => {
      throw Error('unexpected permission lookup');
    },
  };
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  try {
    await tick();
    expect(app.lastFrame()).toContain('Ctrl+P');
    app.stdin.write('\u001b[B');
    await tick();
    app.stdin.write('\r');
    await tick();
    app.stdin.write('/permissions stays literal');
    await tick();
    app.stdin.write('\u0010');
    await tick();
    expect(f.controller.state.panel).toBe('permissions');
    expect(f.answers).toHaveLength(0);
    expect(f.commandCount()).toBe(0);
    app.stdin.write('\u001b[A');
    await tick();
    app.stdin.write('\r');
    await tick();
    app.stdin.write('\r');
    await tick();
    expect(permissions).toHaveLength(1);
    expect(permissions[0]).toMatchObject({
      kind: 'permission.mode',
      sessionId: 'a',
      request: { mode: 'full', ifRevision: '1' },
    });
    expect(f.controller.state.permissions?.mode.mode).toBe('full');
    app.stdin.write('\u001b');
    await tick();
    expect(f.controller.state.panel).toBeUndefined();
    expect(app.lastFrame()).toContain('/permissions stays literal');
    expect(f.answers).toHaveLength(0);
    app.stdin.write('\r');
    await tick();
    expect(f.answers).toHaveLength(1);
    expect(f.answerTargets).toEqual([{ sessionId: 'a', interactionId: 'q' }]);
    expect(f.answers[0]).toMatchObject({
      expectedRevision: '1',
      answer: {
        kind: 'question',
        answers: { route: 'original-route', detail: '/permissions stays literal' },
      },
    });
    expect(f.commandCount()).toBe(2);
  } finally {
    app.unmount();
    f.controller.dispose();
  }
});
test('ordinary questions ignore attachment shortcuts and direct reads without disturbing the original wizard draft', async () => {
  const f = fixture({
    type: 'object',
    additionalProperties: false,
    required: ['route', 'detail'],
    properties: {
      route: {
        title: 'Choose original route',
        anyOf: [{ const: 'route-id', title: 'Original route' }, { type: 'string' }],
      },
      detail: { type: 'string', title: 'Original detail', minLength: 1 },
    },
  });
  let reads = 0;
  f.port.readAttachment = async () => {
    reads++;
    throw Error('attachment_missing');
  };
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  try {
    await tick();
    app.stdin.write('\t');
    await tick();
    app.stdin.write('  自定义路线  ');
    await tick();
    app.stdin.write('\u0001');
    await tick();
    expect(reads).toBe(0);
    expect(f.controller.state.error).toBeUndefined();
    expect(app.lastFrame()).toContain('自定义路线');
    expect(f.answers).toHaveLength(0);
    await f.controller.loadAttachment(f.controller.state.snapshot!.interactions[0]!);
    expect(reads).toBe(0);
    expect(f.controller.state.attachments.size).toBe(0);
    expect(f.controller.state.error).toBeUndefined();
    app.stdin.write('\r');
    await tick();
    expect(app.lastFrame()).toContain('Original detail');
    expect(f.answers).toHaveLength(0);
    app.stdin.write('原始说明');
    await tick();
    app.stdin.write('\r');
    await tick();
    expect(f.answers).toHaveLength(1);
    expect(f.answers[0]!.answer).toEqual({
      kind: 'question',
      answers: { route: '  自定义路线  ', detail: '原始说明' },
    });
    expect(f.commandCount()).toBe(1);
  } finally {
    app.unmount();
    f.controller.dispose();
  }
});
test('ordinary schema enum answers via actual Ink selection keys, with no initial default', async () => {
  const f = fixture({
    type: 'string',
    title: 'Pick original option',
    enum: ['internal-id', 'other-id'],
  });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  expect(app.lastFrame()).not.toContain('Custom answer');
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(1);
  expect(f.answers[0]!.answer).toEqual({ kind: 'question', answers: 'internal-id' });
  app.unmount();
});

test('a multi-select question moves the cursor separately from checked answers', async () => {
  const f = fixture({
    type: 'object',
    additionalProperties: false,
    required: ['route'],
    properties: {
      route: {
        title: 'Pick routes',
        type: 'array',
        minItems: 1,
        maxItems: 3,
        uniqueItems: true,
        items: {
          type: 'string',
          oneOf: [
            { const: 'a', title: 'First route' },
            { const: 'b', title: 'Second route' },
            { const: 'c', title: 'Third route' },
          ],
        },
      },
    },
  });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  try {
    await tick();
    app.stdin.write('\u001b[B');
    await tick();
    expect(app.lastFrame()).toContain('[ ] 1. First route');
    app.stdin.write('\r');
    await tick();
    expect(f.answers).toHaveLength(0);
    for (const key of [' ', '\u001b[B', ' ', ' ', '\u001b[B', ' ']) {
      app.stdin.write(key);
      await tick();
    }
    expect(app.lastFrame()).toContain('[x] 1. First route');
    expect(app.lastFrame()).toContain('[ ] 2. Second route');
    expect(app.lastFrame()).toContain('[x] 3. Third route');
    app.stdin.write('\r');
    await tick();
    expect(f.answers.map((entry) => entry.answer)).toEqual([
      { kind: 'question', answers: { route: ['a', 'c'] } },
    ]);
  } finally {
    app.unmount();
    f.controller.dispose();
  }
});

test('a custom checkbox keeps existing selections while editing and can be toggled independently', async () => {
  const choices = {
    type: 'array',
    items: { type: 'string', enum: ['PDF', 'HTML', 'Word'] },
    minItems: 1,
    maxItems: 3,
    uniqueItems: true,
  };
  const f = fixture({
    anyOf: [
      choices,
      {
        type: 'object',
        properties: { choices, text: { type: 'string', minLength: 1, pattern: '\\S' } },
        required: ['text'],
        additionalProperties: false,
      },
    ],
  });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  try {
    await tick();
    async function press(...keys: string[]) {
      for (const key of keys) {
        app.stdin.write(key);
        await tick();
      }
    }
    const down = '\u001b[B';
    const up = '\u001b[A';
    await press(down, ' ', '\t', '\r');
    expect(f.answers).toHaveLength(0);
    expect(app.lastFrame()).toContain('[x] 1. PDF');
    expect(app.lastFrame()).toContain('[x] Custom answer >');
    await press('Markdown', '\t', down, ' ', up, up, ' ');
    expect(app.lastFrame()).toContain('[ ] Custom answer');
    expect(app.lastFrame()).toContain('[x] 1. PDF');
    expect(app.lastFrame()).toContain('[x] 2. HTML');
    await press(' ');
    expect(app.lastFrame()).toContain('[x] Custom answer > Markdown');
    await press('\r');
    expect(f.answers.map((entry) => entry.answer)).toEqual([
      { kind: 'question', answers: { choices: ['PDF', 'HTML'], text: 'Markdown' } },
    ]);
  } finally {
    app.unmount();
    f.controller.dispose();
  }
});

test('object wizard preserves exact keys, titles, text, later draft and grapheme cursor across Esc', async () => {
  const f = fixture({
    type: 'object',
    additionalProperties: false,
    required: ['route', 'detail', 'constructor'],
    properties: {
      route: {
        oneOf: [
          { const: 'wire-id', title: '原选项', description: '原说明' },
          { const: 'other-id', title: 'Second option' },
        ],
      },
      detail: { type: 'string', title: 'Original detail' },
      constructor: { enum: ['delivery-id', 'second-id'] },
    },
  });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  expect(app.lastFrame()).toContain('原选项');
  expect(app.lastFrame()).toContain('原说明');
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\r');
  await tick();
  app.stdin.write('  /recovery @path 👨e  ');
  await tick();
  app.stdin.write('\u001b[D');
  await tick();
  app.stdin.write('\u007f');
  await tick();
  app.stdin.write('\r');
  await tick();
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\u001b');
  await tick();
  expect(app.lastFrame()).toContain('/recovery @path');
  app.stdin.write('\u001b');
  await tick();
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\r');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(app.lastFrame()).toContain('delivery-id');
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(1);
  expect(f.answers[0]!.answer).toEqual({
    kind: 'question',
    answers: {
      route: 'other-id',
      detail: '  /recovery @path 👨e ',
      constructor: 'delivery-id',
    },
  });
  app.unmount();
});

test('text-only ask_user opens directly for input and submits the exact nonblank text', async () => {
  const f = fixture({
    oneOf: [
      {
        type: 'object',
        properties: {
          q1: {
            title: 'What happened?',
            type: 'object',
            properties: { text: { type: 'string', minLength: 1, pattern: '\\S' } },
            required: ['text'],
            additionalProperties: false,
          },
        },
        required: ['q1'],
        additionalProperties: false,
      },
      { const: null, title: 'Cancel answering' },
    ],
  });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  expect(app.lastFrame()).toContain('What happened?');
  expect(app.lastFrame()).not.toContain('No selection');
  app.stdin.write('   ');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  app.stdin.write('👨e');
  await tick();
  app.stdin.write('\u007f');
  await tick();
  app.stdin.write('原文  ');
  await tick();
  app.stdin.write('\u001b\r');
  await tick();
  app.stdin.write('第二行  ');
  await tick();
  expect(app.lastFrame()).toContain('第二行');
  expect(f.answers).toHaveLength(0);
  app.stdin.write('\r');
  await tick();
  expect(f.answers.map(({ answer }) => answer)).toEqual([
    { kind: 'question', answers: { q1: { text: '   👨原文  \n第二行  ' } } },
  ]);
  app.unmount();
});

test('question Home/End and vertical editing follow the visible 80-column wrap for ASCII and wide Unicode', async () => {
  for (const { text, boundary, language, narrow } of [
    { text: 'a'.repeat(150), boundary: 70, language: 'en-US', narrow: false },
    { text: '界'.repeat(80), boundary: 35, language: 'en-US', narrow: false },
    { text: 'b'.repeat(70), boundary: 32, language: 'zh-CN', narrow: true },
  ] as const) {
    const f = fixture({ type: 'string' });
    f.port.preferences = {
      read: async () => ({
        revision: 'a'.repeat(64),
        language,
        resolvedLanguage: language,
        colorPreset: 'teal',
        theme: 'dark',
      }),
      save: async () => {
        throw Error('unexpected preference write');
      },
    };
    await f.controller.refreshPreferences();
    await f.controller.select('a');
    const app = render(<TuiSession controller={f.controller} />);
    Object.defineProperty(app.stdout, 'columns', { value: 80, configurable: true });
    try {
      await tick();
      app.stdin.write(text);
      await tick();
      if (narrow) Object.defineProperty(app.stdout, 'columns', { value: 40, configurable: true });
      for (const key of ['\u001b[H', '\u001b[A', '\u001b[A', '\u001b[F']) {
        app.stdin.write(key);
        await tick();
      }
      app.stdin.write('X');
      await tick();
      app.stdin.write('\r');
      await tick();
      expect(f.answers).toHaveLength(1);
      expect(f.answers[0]!.answer).toEqual({
        kind: 'question',
        answers: `${text.slice(0, boundary)}X${text.slice(boundary)}`,
      });
    } finally {
      app.unmount();
      app.cleanup();
      f.controller.dispose();
    }
  }
});

test('drafts stay with card and revision, session switch preserves original draft', async () => {
  const schema = { type: 'string' };
  const f = fixture(schema);
  f.cards([question(schema), question(schema, 'other')]);
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  app.stdin.write('first draft');
  await tick();
  app.stdin.write('\u0002');
  await tick();
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\r');
  await tick();
  app.stdin.write('second draft');
  await tick();
  app.stdin.write('\u0002');
  await tick();
  app.stdin.write('\u001b[A');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(app.lastFrame()).toContain('first draft');
  await f.controller.select('b');
  await tick();
  await f.controller.select('a');
  await tick();
  expect(app.lastFrame()).toContain('first draft');
  f.cards([question(schema, 'q', '2'), question(schema, 'other')]);
  await f.controller.select('a');
  await tick();
  expect(app.lastFrame()).not.toContain('first draft');
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  app.unmount();
});

test('unknown answer remains frozen and Ctrl+L cannot query it from another session', async () => {
  const f = fixture({ enum: ['wire-id'] });
  f.unknown();
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\r');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(1);
  await f.controller.select('b');
  await tick();
  app.stdin.write('\u000c');
  await tick();
  expect(f.reads).toEqual([]);
  expect(f.answers).toHaveLength(1);
  app.unmount();
});

test('submitting and unknown answers freeze only their original question draft until the exact receipt', async () => {
  const schema = { type: 'string', title: 'Original question', minLength: 1 };
  const f = fixture(schema);
  let fail!: (error: Error) => void;
  const pending = new Promise<never>((_, reject) => {
    fail = reject;
  });
  f.port.answer = async (_sessionId, _id, request) => {
    f.answers.push(request);
    return pending;
  };
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  try {
    await tick();
    expect(app.lastFrame()).not.toContain('Answer needs at least');
    app.stdin.write('exact original 🙂');
    await tick();
    app.stdin.write('\r');
    app.stdin.write('must-not-change');
    app.stdin.write('\u001b[200~must-not-paste\u001b[201~');
    await tick();
    expect(app.lastFrame()).toContain('Submitting answer');
    expect(app.lastFrame()).toContain('exact original 🙂');
    expect(app.lastFrame()).not.toContain('must-not-');
    expect(app.lastFrame()).not.toContain('Enter Submit answer');
    expect(f.answers).toHaveLength(1);
    expect(f.answers[0]!.answer).toEqual({ kind: 'question', answers: 'exact original 🙂' });
    fail(Error('lost receipt'));
    await tick();
    app.stdin.write('\t');
    app.stdin.write('\u001b');
    app.stdin.write('must-not-change');
    app.stdin.write('\r');
    await tick();
    expect(app.lastFrame()).toContain('Answer receipt unknown');
    expect(app.lastFrame()).toContain('checking this original submission automatically');
    expect(app.lastFrame()).not.toContain('must-not-');
    expect(f.answers).toHaveLength(1);
    const other = { ...question(schema, 'other'), sessionId: 'b', presentationSessionId: 'b' };
    f.cards([question(schema), other]);
    await f.controller.select('b');
    await tick();
    app.stdin.write('other question draft');
    await tick();
    expect(app.lastFrame()).toContain('other question draft');
    expect(f.controller.answerPhase(other)).toBeUndefined();
    await f.controller.select('a');
    await tick();
    expect(app.lastFrame()).toContain('exact original 🙂');
    expect(app.lastFrame()).not.toContain('other question draft');
    const deadline = Date.now() + 1500;
    while (!f.reads.length && Date.now() < deadline) await tick();
    expect(f.reads).toEqual(['answer-1']);
    expect(app.lastFrame()).toContain('Answer submitted');
    app.stdin.write('must-not-change');
    app.stdin.write('\r');
    await tick();
    expect(app.lastFrame()).not.toContain('must-not-');
    expect(f.answers).toHaveLength(1);
    expect(f.commandCount()).toBe(1);
  } finally {
    app.unmount();
  }
});

test('an answer known not to have been submitted remains editable and permits one corrected submission', async () => {
  const f = fixture({ type: 'string', title: 'Original question', minLength: 1 });
  const answer = f.port.answer;
  let attempts = 0;
  f.port.answer = async (...args) => {
    if (++attempts === 1)
      throw Object.assign(Error('answer_not_submitted'), { notSubmitted: true });
    return answer(...args);
  };
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  try {
    await tick();
    app.stdin.write('original');
    await tick();
    app.stdin.write('\r');
    await tick();
    expect(f.controller.answerPhase(question({ type: 'string' }))).toBe('rejected');
    expect(app.lastFrame()).toContain('Answer was not accepted');
    expect(app.lastFrame()).toContain('Enter Submit answer');
    app.stdin.write(' corrected');
    await tick();
    app.stdin.write('\r');
    await tick();
    expect(attempts).toBe(2);
    expect(f.answers).toHaveLength(1);
    expect(f.answers[0]!.answer).toEqual({ kind: 'question', answers: 'original corrected' });
    expect(app.lastFrame()).toContain('Answer submitted');
  } finally {
    app.unmount();
  }
});

test('closed enum never offers custom; explicit anyOf string union allows original text', async () => {
  const f = fixture({ anyOf: [{ const: 'wire-id', title: 'Named option' }, { type: 'string' }] });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  app.stdin.write('unselected text');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('  custom 原文  ');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers[0]!.answer).toEqual({ kind: 'question', answers: '  custom 原文  ' });
  app.unmount();
});

test('arrows leave empty and filled custom answers, preserve the draft and submit only the explicitly selected option', async () => {
  const f = fixture({
    anyOf: [
      { const: 'first-id', title: 'First original option' },
      { const: 'second-id', title: 'Second original option' },
      { type: 'string' },
    ],
  });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  const key = async (value: string) => {
    app.stdin.write(value);
    await tick();
  };
  try {
    await tick();
    for (let n = 0; n < 3; n++) await key('\u001b[B');
    expect(app.lastFrame()).toContain('Answer >');
    await key('\u001b[A');
    expect(app.lastFrame()).toContain('❯ 2. Second original option');
    expect(f.answers).toHaveLength(0);
    await key('\u001b[B');
    await key('  自定义原文 é 🧭  ');
    await key('\u001b[A');
    expect(app.lastFrame()).toContain('❯ 2. Second original option');
    await key('\u001b[B');
    expect(app.lastFrame()).toContain('自定义原文 é 🧭');
    await key('\u001b[B');
    expect(app.lastFrame()).toContain('❯ 1. First original option');
    await key('\t');
    expect(app.lastFrame()).toContain('自定义原文 é 🧭');
    await key('\t');
    expect(app.lastFrame()).toContain('❯ 1. First original option');
    expect(f.answers).toHaveLength(0);
    await key('\r');
    expect(f.answers).toHaveLength(1);
    expect(f.answers[0]!.answer).toEqual({ kind: 'question', answers: 'first-id' });
    expect(f.commandCount()).toBe(1);
  } finally {
    app.unmount();
    f.controller.dispose();
  }
});

test('mixed questions retain multiline and wrapped Unicode editing while arrows can leave its first and last visual rows', async () => {
  for (const { first, second } of [
    { first: '第一行原文', second: '第二行 é 🧭' },
    { first: '界'.repeat(60), second: undefined },
  ]) {
    const f = fixture({
      anyOf: [
        { const: 'first-id', title: 'First original option' },
        { const: 'second-id', title: 'Second original option' },
        { type: 'string' },
      ],
    });
    await f.controller.select('a');
    const app = render(<TuiSession controller={f.controller} />);
    Object.defineProperty(app.stdout, 'columns', { value: 80, configurable: true });
    const key = async (value: string) => {
      app.stdin.write(value);
      await tick();
    };
    try {
      await tick();
      await key('\t');
      await key(first);
      if (second !== undefined) {
        await key('\u001b\r');
        await key(second);
      }
      await key('\u001b[A');
      expect(app.lastFrame()).toContain('Answer >');
      expect(app.lastFrame()).not.toContain('❯ 2. Second original option');
      await key('\u001b[A');
      expect(app.lastFrame()).toContain('❯ 2. Second original option');
      await key('\u001b[B');
      expect(app.lastFrame()).toContain('Answer >');
      await key('\u001b[B');
      expect(app.lastFrame()).toContain('Answer >');
      await key('\u001b[B');
      expect(app.lastFrame()).toContain('❯ 1. First original option');
      expect(f.answers).toHaveLength(0);
      await key('\t');
      await key('\r');
      expect(f.answers).toHaveLength(1);
      expect(f.answers[0]!.answer).toEqual({
        kind: 'question',
        answers: second === undefined ? first : `${first}\n${second}`,
      });
      expect(f.commandCount()).toBe(1);
    } finally {
      app.unmount();
      app.cleanup();
      f.controller.dispose();
    }
  }
});

test('closed text-object custom answers keep option-like text distinct from an original option ID', async () => {
  const f = fixture({
    type: 'object',
    additionalProperties: false,
    required: ['q1', 'q2'],
    properties: {
      q1: {
        title: '原问题一',
        anyOf: [
          { const: 'q1-o1', title: '原选项一', description: '保留原说明' },
          { const: 'q1-o2', title: '原选项二' },
          {
            type: 'object',
            properties: { text: { type: 'string', minLength: 1, pattern: '\\S' } },
            required: ['text'],
            additionalProperties: false,
          },
        ],
      },
      q2: {
        title: '原问题二',
        anyOf: [
          { const: 'q2-o1', title: '原选项三' },
          {
            type: 'object',
            properties: { text: { type: 'string', minLength: 1, maxLength: 30, pattern: '\\S' } },
            required: ['text'],
            additionalProperties: false,
          },
        ],
      },
    },
  });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  try {
    await tick();
    expect(app.lastFrame()).toContain('原问题一');
    expect(app.lastFrame()).toContain('原选项一');
    expect(app.lastFrame()).toContain('保留原说明');
    expect(app.lastFrame()).toContain('Other (custom input)');
    expect(app.lastFrame()).not.toContain('original-schema JSON');
    app.stdin.write('\u001b[B');
    await tick();
    app.stdin.write('\r');
    await tick();
    expect(f.answers).toHaveLength(0);
    app.stdin.write('\u001b[B');
    await tick();
    app.stdin.write('\u001b[B');
    await tick();
    app.stdin.write('\r');
    await tick();
    expect(f.answers).toHaveLength(0);
    app.stdin.write('   ');
    await tick();
    app.stdin.write('\r');
    await tick();
    expect(f.answers).toHaveLength(0);
    app.stdin.write('  q2-o1 é 🧭  ');
    await tick();
    app.stdin.write('\r');
    await tick();
    expect(f.answers).toHaveLength(1);
    expect(f.answers[0]!.answer).toEqual({
      kind: 'question',
      answers: { q1: 'q1-o1', q2: { text: '     q2-o1 é 🧭  ' } },
    });
  } finally {
    app.unmount();
  }
});

test('text-object presentation only accepts one required own string field and closed validation', () => {
  const custom = {
    type: 'object',
    properties: { text: { type: 'string', minLength: 1 } },
    required: ['text'],
    additionalProperties: false,
  };
  for (const branch of [
    { ...custom, additionalProperties: true },
    { ...custom, required: [] },
    { ...custom, required: ['text', 'text'] },
    { ...custom, properties: { text: { type: 'string' }, extra: { type: 'string' } } },
    { ...custom, properties: { text: { type: 'string', pattern: 'unhandled' } } },
    { ...custom, properties: { text: { type: 'object' } } },
    {
      ...custom,
      properties: JSON.parse('{"__proto__":{"type":"string"}}'),
      required: ['__proto__'],
    },
  ])
    expect(questionForm({ schema: { anyOf: [{ const: 'original-id' }, branch] } })).toBeUndefined();
  expect(
    questionForm({ schema: { type: 'string', anyOf: [{ const: 'original-id' }, custom] } }),
  ).toBeUndefined();
  expect(questionForm({ schema: { anyOf: [custom, custom] } })).toBeUndefined();
  expect(questionForm({ schema: { type: 'string', pattern: '\\S' } })).toBeDefined();
  expect(questionForm({ schema: { type: 'string', pattern: '\\S', const: '  ' } })).toBeUndefined();
});

test('unsupported schema retains explicit original-schema JSON input', async () => {
  const f = fixture({ type: 'array', items: { type: 'string' } });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  expect(app.lastFrame()).toContain('original-schema JSON');
  app.stdin.write('["exact"]');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers[0]!.answer).toEqual({ kind: 'question', answers: ['exact'] });
  app.unmount();
});

test('complex JSON paste retains the complete Unicode value and submits only the original card', async () => {
  const f = fixture({ type: 'array', items: { type: 'string' } });
  const original = Array.from({ length: 30 }, (_, i) => `  原文 ${i} / @ café é 🧭  `);
  const raw = JSON.stringify(original, null, 2);
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  app.stdin.write(`\u001b[200~${raw}\u001b[201~`);
  await tick();
  expect(app.lastFrame()).toContain(`[Pasted ${Array.from(raw).length} characters]`);
  expect(f.answers).toHaveLength(0);
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toEqual([
    {
      expectedStoreId: 'store',
      expectedRevision: '1',
      commandId: 'answer-1',
      answer: { kind: 'question', answers: original },
    },
  ]);
  expect(f.commandCount()).toBe(1);
  app.unmount();
});

test('complex JSON supports newline and grapheme cursor editing without an intermediate Answer', async () => {
  const f = fixture({ type: 'array', items: { type: 'string' } });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  for (const key of ['[', '\u001b[13;2u', '"🧭"]', '\u001b[D', '\u001b[D', '\u007f', '原文']) {
    app.stdin.write(key);
    await tick();
  }
  expect(f.answers).toHaveLength(0);
  expect(app.lastFrame()).toContain('原文');
  expect(app.lastFrame()).not.toContain('🧭');
  app.stdin.write('\r');
  await tick();
  expect(f.answers[0]?.answer).toEqual({ kind: 'question', answers: ['原文'] });
  app.unmount();
});

test('complex JSON drafts retain original card/session scope and a new revision starts empty', async () => {
  const schema = { type: 'array', items: { type: 'string' } };
  const f = fixture(schema);
  f.cards([question(schema), question(schema, 'other')]);
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  for (const key of [
    '["first original"]',
    '\u0002',
    '\u001b[B',
    '\r',
    '["second original"]',
    '\u0002',
    '\u001b[A',
    '\r',
  ]) {
    app.stdin.write(key);
    await tick();
  }
  expect(app.lastFrame()).toContain('first original');
  await f.controller.select('b');
  await tick();
  await f.controller.select('a');
  await tick();
  expect(app.lastFrame()).toContain('first original');
  f.cards([question(schema, 'q', '2'), question(schema, 'other')]);
  await f.controller.select('a');
  await tick();
  expect(app.lastFrame()).not.toContain('first original');
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  app.stdin.write('["fresh original"]');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers[0]?.expectedRevision).toBe('2');
  expect(f.answers[0]?.answer).toEqual({ kind: 'question', answers: ['fresh original'] });
  app.unmount();
});

test('required original attachment blocks question Answer until original verified reader finishes', async () => {
  const f = fixture({ enum: ['wire-id'] });
  const card = question({ enum: ['wire-id'] });
  card.request = {
    schema: { enum: ['wire-id'] },
    policy: {
      review: {
        kind: 'artifact',
        complete: true,
        reference: {
          id: 'body-q',
          mediaType: 'text/plain',
          size: '5',
          scope: { kind: 'execution', id: 'effect-q' },
        },
      },
    },
  };
  let release!: (body: string) => void;
  f.port.readAttachment = async () =>
    new Promise<string>((resolve) => {
      release = resolve;
    });
  f.cards([card]);
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  app.stdin.write('\u0001');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  release('proof');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(1);
  app.unmount();
});

test('question editing while observation is stale retains original text and emits zero Answer', async () => {
  const f = fixture({ type: 'string' });
  await f.controller.select('a');
  f.controller.observationUnavailable('lost original SSE');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  app.stdin.write('original pending draft');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  expect(app.lastFrame()).toContain('original pending draft');
  app.unmount();
});

test('schema presentation conservatively retains unsupported validators and overlapping oneOf as JSON', () => {
  for (const schema of [
    { type: 'string', pattern: 'complex' },
    { type: 'object', properties: { nested: { type: 'object' } } },
    { oneOf: [{ const: 'overlap' }, { type: 'string' }] },
    { type: 'number', enum: ['wrong type'] },
    { type: 'object', properties: { choice: { type: 'string' } }, required: ['missing'] },
    { type: 'string', const: 'one', enum: ['two'] },
  ])
    expect(questionForm({ schema })).toBeUndefined();
});

test('optional object field needs an explicit skip and preserves exact scalar null choice', async () => {
  const f = fixture({
    type: 'object',
    required: ['fixed'],
    properties: { optional: { type: 'string' }, fixed: { const: null, title: 'No value' } },
  });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(app.lastFrame()).toContain('1 / 2');
  app.stdin.write('\t');
  await tick();
  app.stdin.write('\r');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers[0]!.answer).toEqual({ kind: 'question', answers: { fixed: null } });
  app.unmount();
});

test('existing Workflow decision and bounded detail schema is a wizard with local empty answer feedback', async () => {
  const f = fixture({
    type: 'object',
    additionalProperties: false,
    required: ['decision', 'detail'],
    properties: {
      decision: { type: 'string', enum: ['replan', 'waive', 'compensate'] },
      detail: { type: 'string', minLength: 1 },
    },
  });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  expect(app.lastFrame()).not.toContain('Question: original-schema JSON');
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(app.lastFrame()).not.toContain('Answer needs at least 1 characters (0 entered).');
  app.stdin.write('\r');
  await tick();
  expect(app.lastFrame()).toContain('Answer needs at least 1 characters (0 entered).');
  expect(f.answers).toHaveLength(0);
  app.stdin.write(' 原原因 ');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers[0]!.answer).toEqual({
    kind: 'question',
    answers: { decision: 'replan', detail: ' 原原因 ' },
  });
  app.unmount();
});

test('string bounds count emoji and combining Unicode codepoints and never truncate overlong answers', async () => {
  const f = fixture({ type: 'string', minLength: 2, maxLength: 2 });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  app.stdin.write('😀');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  expect(app.lastFrame()).toContain('(1 entered)');
  app.stdin.write('é');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers).toHaveLength(0);
  expect(app.lastFrame()).toContain('at most 2 characters (3 entered)');
  app.stdin.write('\u001b[D');
  await tick();
  app.stdin.write('\u007f');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers[0]!.answer).toEqual({ kind: 'question', answers: 'é' });
  app.unmount();
});

test('ambiguous and nested choices, malformed enums, incompatible type and length branches remain explicit JSON', () => {
  for (const schema of [
    { oneOf: [{ const: 'same' }, { enum: ['same', 'other'] }] },
    { anyOf: [{ const: 'same' }, { const: 'same' }] },
    { oneOf: [{ anyOf: [{ const: 'a' }, { const: 'b' }] }, { const: 'c' }] },
    { enum: ['same', 'same'] },
    { type: 'string', enum: [] },
    { type: 'string', enum: false },
    { anyOf: [{ const: 'a' }, { type: 'string', minLength: 2 }] },
    { type: 'number', oneOf: [{ const: 'text' }, { const: 2 }] },
    { type: 'string', const: 'a', minLength: 2 },
    { enum: ['a', 'bb'], maxLength: 1 },
    { oneOf: [{ const: 'a' }, { const: 'bb' }], maxLength: 1 },
    { type: 'string', minLength: -1 },
    { type: 'string', maxLength: 1.5 },
    { type: 'string', minLength: 3, maxLength: 1 },
    { $schema: 'unaccepted', type: 'string' },
  ])
    expect(questionForm({ schema })).toBeUndefined();
});

test('required prototype keys must be actual own properties, while declared own keys remain valid', () => {
  for (const key of ['toString', 'constructor']) {
    expect(
      questionForm({
        schema: { type: 'object', properties: { choice: { type: 'string' } }, required: [key] },
      }),
    ).toBeUndefined();
    const form = questionForm({
      schema: { type: 'object', properties: { [key]: { type: 'string' } }, required: [key] },
    });
    expect(form?.fields).toHaveLength(1);
    expect(form?.fields[0]?.key).toBe(key);
    expect(form?.fields[0]?.required).toBe(true);
  }
});

test('Core unsupported own __proto__ property and required key stay in explicit JSON fallback', () => {
  expect(
    questionForm({ schema: { type: 'object', properties: { ['__proto__']: { type: 'string' } } } }),
  ).toBeUndefined();
  expect(
    questionForm({
      schema: {
        type: 'object',
        properties: { choice: { type: 'string' } },
        required: ['__proto__'],
      },
    }),
  ).toBeUndefined();
});

test('question language refresh translates owned labels and length hints while preserving original body and exact Answer', async () => {
  const f = fixture({
    type: 'object',
    required: ['detail'],
    properties: {
      route: {
        title: 'Question',
        anyOf: [
          {
            const: 'wire-id',
            title: 'Custom answer',
            description: 'No selection (Enter has no answer)',
          },
          { type: 'string' },
        ],
      },
      detail: {
        type: 'string',
        title: 'Answer',
        description: 'Custom answer',
        minLength: 2,
        maxLength: 6,
      },
    },
  });
  let language: 'en-US' | 'zh-CN' = 'en-US';
  f.port.preferences = {
    read: async (): Promise<TuiPreferences> => ({
      revision: 'a'.repeat(64),
      language,
      resolvedLanguage: language,
      colorPreset: 'teal',
      theme: 'dark',
    }),
    save: async () => {
      throw Error('unexpected preference write');
    },
  };
  const read = f.port.readSession;
  f.port.readSession = async (id, signal) => ({
    ...(await read(id, signal)),
    messages: [
      {
        id: 'model-original',
        sessionId: id,
        runId: null,
        seq: '1',
        status: 'complete',
        role: 'assistant',
        content: 'Question Answer Custom answer EXACT_MODEL_BODY',
      },
    ],
  });
  await f.controller.refreshPreferences();
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  await tick();
  expect(app.lastFrame()).toContain('Your answer is needed · Question');
  expect(app.lastFrame()).toContain('Alt+S: skip optional answer');
  language = 'zh-CN';
  await f.controller.refreshPreferences();
  await tick();
  expect(app.lastFrame()).toContain('需要你的回答 · Question');
  expect(app.lastFrame()).toContain('其他（自定义输入）');
  expect(app.lastFrame()).toContain('Alt+S：跳过可选回答');
  expect(app.lastFrame()).toContain('尚未选择（Enter 不提交回答）');
  expect(app.lastFrame()).toContain('导航');
  expect(app.lastFrame()).toContain('Custom answer');
  expect(app.lastFrame()).toContain('No selection (Enter has no answer)');
  expect(app.lastFrame()).toContain('Question Answer Custom answer EXACT_MODEL_BODY');
  expect(app.lastFrame()).toContain('Enter 下一题');
  expect(f.answers).toHaveLength(0);
  expect(f.commandCount()).toBe(0);
  app.stdin.write('\u001b[B');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(app.lastFrame()).toContain('需要你的回答 · Answer');
  expect(app.lastFrame()).not.toContain('回答至少需要 2 个字符 (0 已输入)');
  expect(app.lastFrame()).toContain('Enter 提交回答');
  app.stdin.write('\r');
  await tick();
  expect(app.lastFrame()).toContain('回答至少需要 2 个字符 (0 已输入)');
  language = 'en-US';
  await f.controller.refreshPreferences();
  await tick();
  expect(app.lastFrame()).toContain('Answer needs at least 2 characters (0 entered)');
  expect(f.answers).toHaveLength(0);
  expect(f.commandCount()).toBe(0);
  app.stdin.write('Answer!');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(app.lastFrame()).toContain('Answer allows at most 6 characters (7 entered)');
  expect(f.answers).toHaveLength(0);
  language = 'zh-CN';
  await f.controller.refreshPreferences();
  await tick();
  expect(app.lastFrame()).toContain('回答最多允许 6 个字符 (7 已输入)');
  expect(app.lastFrame()).toContain('Answer!');
  app.stdin.write('\u007f');
  await tick();
  app.stdin.write('\r');
  await tick();
  expect(f.answers[0]!.answer).toEqual({
    kind: 'question',
    answers: { route: 'wire-id', detail: 'Answer' },
  });
  expect(f.commandCount()).toBe(1);
  app.unmount();
});

test('an explicit async skip stays local until the last required question is answered', async () => {
  const custom = {
    type: 'object',
    properties: { text: { type: 'string', minLength: 1, pattern: '\\S' } },
    required: ['text'],
    additionalProperties: false,
  };
  const f = fixture({
    oneOf: [
      {
        type: 'object',
        properties: {
          q1: {
            title: 'Region?',
            anyOf: [{ const: 'q1-o1', title: 'West' }, custom, { const: null }],
          },
          q2: { title: 'Notes?', anyOf: [custom, { const: null }] },
        },
        required: ['q1', 'q2'],
        additionalProperties: false,
      },
      { const: null, title: 'Cancel answering' },
    ],
  });
  await f.controller.select('a');
  const app = render(<TuiSession controller={f.controller} />);
  const press = async (value: string) => {
    app.stdin.write(value);
    await tick();
  };
  try {
    await tick();
    expect(app.lastFrame()).toContain('Region?');
    await press('\r');
    expect(app.lastFrame()).toContain('Region?');
    await press('\u001bs');
    expect(app.lastFrame()).not.toContain('Enter has no answer');
    await press('\r');
    expect(app.lastFrame()).toContain('Notes?');
    await press('  Final notes  ');
    expect(f.commandCount()).toBe(0);
    await press('\r');
    expect(f.answers.map(({ answer }) => answer)).toEqual([
      { kind: 'question', answers: { q1: null, q2: { text: '  Final notes  ' } } },
    ]);
    expect(f.commandCount()).toBe(1);
  } finally {
    app.unmount();
  }
});
