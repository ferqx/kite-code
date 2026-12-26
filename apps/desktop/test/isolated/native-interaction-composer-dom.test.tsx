import { expect, test } from 'bun:test';
import type { Interaction } from '@kite-ai/client';
import { SessionPage } from '@kite-ai/ui/desktop';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { nativeRootInteractionBlocksComposer } from '../../src/native';
import { NativeApproval } from '../../src/native-approval';
import { hasPendingToolApproval } from '../../src/native-approval-priority';
import type { NativeSelection } from '../../src/native-bridge';
import {
  nativeAskUserAwaitingAnswer,
  nativePlanReviewAwaitingAnswer,
} from '../../src/native-input';
import { backgroundItem } from '../background-item.fixture';
import { prepareDesktopDom } from '../native-page-dom.fixture';

test('questions retain the prompt while tool approvals, plan reviews and MCP decisions hide it', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  const layout = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  const item = backgroundItem(1, true);
  const card: Interaction = {
    id: 'approval',
    originStoreId: 'store',
    sessionId: 'root',
    runId: 'parent-run',
    executionId: 'write',
    presentationSessionId: 'root',
    ancestry: ['root'],
    attempt: 1,
    kind: 'approval',
    definitionId: 'files.write',
    definitionVersion: '2',
    inputDigest: 'digest',
    policyRevision: 'policy',
    requiredRefs: [],
    request: {
      definitionId: 'files.write',
      definitionVersion: '2',
      input: { path: 'file.txt' },
      options: [{ optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } }],
    },
    answer: null,
    revision: '1',
    acceptedDecisionRevision: null,
    state: 'pending',
  };
  const selection: NativeSelection = {
    storeId: 'store',
    viewGeneration: 1,
    viewSelection: 1,
    session: item.rootSession,
    runs: [item.run!],
    executions: [
      {
        id: 'write',
        originStoreId: 'store',
        sessionId: 'root',
        runId: 'parent-run',
        kind: 'tool',
        definitionId: 'files.write',
        definitionVersion: '2',
        status: 'planned',
        result: null,
        resultRevision: '0',
        cancelRequestedAt: null,
      },
    ],
    interactions: [card],
    interactionsAfterId: null,
    canReadModelOutput: false,
  };
  const answers: string[] = [];
  const render = async (current: NativeSelection, interaction: Interaction) =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="root"
          readingKey="store/root"
          loading={false}
          connected
          connectionLabel="local"
          actions={{}}
          messages={[]}
          interaction={
            <NativeApproval
              interaction={interaction}
              disabled={false}
              onAnswer={(original) => {
                answers.push(original.id);
              }}
            />
          }
          interactionHidesPrompt={
            nativeRootInteractionBlocksComposer(current) ||
            hasPendingToolApproval(current.interactions)
          }
          composer={{
            draft: 'next parent work',
            promptHidden: nativePlanReviewAwaitingAnswer(current),
            onChange: () => {},
            onSend: () => {},
            active: false,
            stopping: false,
            disabled: false,
            inputLabel: 'parent input',
          }}
        />,
      ),
    );
  try {
    expect(nativeRootInteractionBlocksComposer(selection)).toBe(false);
    await render(selection, card);
    expect(host.querySelector('[aria-label="parent input"]')).toBeNull();
    const question = { ...card, kind: 'question' as const, definitionId: 'ask_user' };
    const waiting = { ...selection, interactions: [question] };
    expect(nativeRootInteractionBlocksComposer(waiting)).toBe(false);
    const historicallyBlockingQuestion: NativeSelection = {
      ...waiting,
      runs: [{ ...item.run!, status: 'waiting_interaction', isActive: true }],
      executions: [{ ...selection.executions[0]!, definitionId: 'ask_user', status: 'running' }],
    };
    expect(nativeAskUserAwaitingAnswer(historicallyBlockingQuestion)).toBe(true);
    const parkedAsyncQuestion: NativeSelection = {
      ...historicallyBlockingQuestion,
      executions: [{ ...historicallyBlockingQuestion.executions[0]!, status: 'succeeded' }],
    };
    expect(nativeAskUserAwaitingAnswer(parkedAsyncQuestion)).toBe(false);
    expect(
      nativeAskUserAwaitingAnswer({
        ...parkedAsyncQuestion,
        runs: [{ ...item.run!, status: 'running', isActive: true }],
      }),
    ).toBe(false);

    expect(nativeAskUserAwaitingAnswer({ ...parkedAsyncQuestion, executions: [] })).toBe(false);

    await render(waiting, question);
    expect(host.querySelector('[aria-label="parent input"]')).not.toBeNull();
    const plan = { ...card, kind: 'plan_review' as const };
    const reviewing = { ...selection, interactions: [plan] };
    expect(nativeRootInteractionBlocksComposer(reviewing)).toBe(false);
    await render(reviewing, plan);
    expect(host.querySelector('[aria-label="parent input"]')).toBeNull();
    for (const other of [
      { ...card, request: { kind: 'mcp_source_approval' } },
      { ...card, request: { kind: 'mcp_credential_binding' } },
      { ...question, definitionId: 'builtin.mcp.sources/mcp.source.approve' },
      { ...question, definitionId: 'builtin.mcp.sources/mcp.credential.bind' },
    ]) {
      const exclusive = { ...selection, interactions: [other] };
      expect(nativeRootInteractionBlocksComposer(exclusive)).toBe(true);
      await render(exclusive, other);
      expect(host.querySelector('[aria-label="parent input"]')).toBeNull();
    }
    const childCard = {
      ...card,
      id: 'child-approval',
      sessionId: 'child',
      runId: 'child-run',
      executionId: 'child-write',
      ancestry: ['child', 'root'],
    };
    const childSelection = { ...selection, interactions: [childCard] };
    expect(nativeRootInteractionBlocksComposer(childSelection)).toBe(false);
    await render(childSelection, childCard);
    expect(host.querySelector('[aria-label="parent input"]')).toBeNull();
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === '仅此次')!
        .click(),
    );
    expect(answers).toEqual(['child-approval']);
    expect(
      nativeRootInteractionBlocksComposer({
        ...selection,
        interactions: [{ ...card, runId: 'old-run' }],
      }),
    ).toBe(false);
    expect(
      nativeRootInteractionBlocksComposer({
        ...selection,
        interactions: [{ ...card, originStoreId: 'old-store' }],
      }),
    ).toBe(false);
    expect(
      nativeRootInteractionBlocksComposer({
        ...selection,
        runs: [{ ...item.run!, isActive: false, status: 'completed' }],
      }),
    ).toBe(false);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    layout();
    Object.assign(globalThis, previous);
  }
});
