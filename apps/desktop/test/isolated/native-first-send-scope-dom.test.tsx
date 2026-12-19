import { expect, test } from 'bun:test';
import { act } from 'react';
import type {
  NativeBridge,
  NativeConversationResult,
  NativeRequest,
} from '../../src/native-bridge';
import { promptValue } from '../native-page-dom.fixture';
import { fixture, NativeDesktop } from './native-new-conversation-dom/fixture';

for (const terminal of ['applied', 'rejected'] as const) {
  test(`an unknown first send only blocks its original workspace; late ${terminal} does not take over B`, async () => {
    const f = fixture(false, true, 'accept_edits', {
      provisionalFirst: true,
      workspaceIds: ['w', 'empty'],
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let old: Extract<NativeRequest, { method: 'conversation.send' }> | undefined;
    let oldLookups = 0;
    let settle = false;
    let delivered = false;
    bridge.request = (async (input: NativeRequest) => {
      if (input.method === 'conversation.send') old ??= input;
      if (input.method !== 'conversation.lookup' || old?.intent.commandId !== input.commandId)
        return request(input);
      oldLookups++;
      if (!settle) throw Error('fixture_exact_receipt_not_found');
      delivered = true;
      const failure = terminal === 'rejected' ? 'credential_unavailable' : undefined;
      return {
        kind: 'conversation',
        commandId: input.commandId,
        phase: failure ? 'failed' : 'accepted',
        stage: 'input',
        creation: {
          input: { ...old.creation, firstInputCommandId: old.intent.commandId },
          phase: 'created',
        },
        code: failure,
        input: {
          intent: old.intent,
          sessionId: old.creation.sessionId,
          phase: terminal,
          error: failure,
          command: {
            id: input.commandId,
            kind: 'run.start',
            originStoreId: old.intent.expectedStoreId,
            sessionId: old.creation.sessionId,
            status: terminal,
            cancelRequestedAt: null,
            receipt: failure ? { reason: failure } : null,
          },
        },
      } satisfies NativeConversationResult;
    }) as NativeBridge['request'];
    const sends = () => f.calls.filter((call) => call.method === 'conversation.send');
    const sendButton = () => f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]');
    const pickWorkspace = async (name: string) => {
      await f.click('项目');
      await act(async () => {
        const menu = f.host.querySelector('[role="dialog"][aria-label="项目"]')!;
        const target = [...menu.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
          (option) => option.textContent === name,
        );
        expect(target).toBeDefined();
        target!.click();
      });
      await f.until(() => f.host.querySelector('[aria-label="项目"]')?.textContent === name);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('original unknown input');
      await f.chooseModel();
      await f.click('发送首条消息');
      const original = await f.resolve('unknown', true, 'fixture_transport_outcome_unknown', false);
      await f.until(() => oldLookups > 0);
      expect(sendButton()?.disabled).toBe(true);
      await act(async () => sendButton()?.click());
      expect(sends()).toHaveLength(1);

      await f.click('Original A');
      await f.until(() => f.selected() === 'a');
      await f.click('Other B');
      await f.until(() => f.selected() === 'b');
      expect(sends()).toHaveLength(1);
      await f.click('在 Workspace 中新建对话');
      await pickWorkspace('Ordinary directory');
      expect(sends()).toHaveLength(1);

      await pickWorkspace('Workspace');
      await f.edit('edited draft in original workspace');
      expect(sendButton()?.disabled).toBe(true);
      await act(async () => sendButton()?.click());
      expect(sends()).toHaveLength(1);

      await pickWorkspace('Ordinary directory');
      await f.chooseModel();
      await f.edit('original unknown input');
      await f.until(() => sendButton()?.disabled === false);
      await f.click('发送首条消息');
      expect(sends()).toHaveLength(2);
      const next = await f.resolve('accepted');
      expect(next.creation.workspaceId).toBe('empty');
      expect(next.creation.sessionId).not.toBe(original.creation.sessionId);
      expect(next.intent.commandId).not.toBe(original.intent.commandId);
      expect(next.firstInputRetryToken).toBeUndefined();
      await f.until(() => f.selected() === next.creation.sessionId);
      await f.edit('unsent follow-up in B', '当前会话私有草稿');
      settle = true;
      await f.refreshFacts();
      await f.until(() => delivered);
      expect(f.selected()).toBe(next.creation.sessionId);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('unsent follow-up in B');
      expect(sends()).toHaveLength(2);
      expect(
        f.calls.filter(
          (call) => call.method === 'select' && call.sessionId === original.creation.sessionId,
        ),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
}

test('two held detached first-input reads do not block recovery of the current view', async () => {
  const f = fixture(false, true, 'accept_edits', {
    provisionalFirst: true,
    workspaceIds: ['w', 'empty'],
  });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let hold = false;
  let sawStateFailure = false;
  let recoveredState = false;
  const held = new Set<string>();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let failState = false;
  bridge.request = (async (input: NativeRequest) => {
    if (input.method === 'conversation.lookup') {
      if (!hold) throw Error('fixture_exact_receipt_not_found');
      held.add(input.commandId);
      await gate;
      throw Error('fixture_exact_receipt_not_found');
    }
    if (input.method === 'state') {
      if (failState) {
        failState = false;
        sawStateFailure = true;
        throw Error('fixture_current_state_lost');
      }
      if (sawStateFailure) recoveredState = true;
    }
    return request(input);
  }) as NativeBridge['request'];
  const pickWorkspace = async (name: string) => {
    await f.click('项目');
    await act(async () => {
      const menu = f.host.querySelector('[role="dialog"][aria-label="项目"]')!;
      const target = [...menu.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
        (option) => option.textContent === name,
      );
      expect(target).toBeDefined();
      target!.click();
    });
    await f.until(() => f.host.querySelector('[aria-label="项目"]')?.textContent === name);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('unknown A');
    await f.chooseModel();
    await f.click('发送首条消息');
    const a = await f.resolve('unknown', true);
    await pickWorkspace('Ordinary directory');
    await f.edit('unknown B');
    await f.chooseModel();
    await f.click('发送首条消息');
    const b = await f.resolve('unknown', true);
    await pickWorkspace('Workspace');
    await f.click('Original A');
    await f.until(() => f.selected() === 'a');
    hold = true;
    await f.until(() => held.has(a.intent.commandId) && held.has(b.intent.commandId));
    failState = true;
    await f.refreshFacts();
    await f.until(() => recoveredState);
    expect(sawStateFailure).toBe(true);
    expect(f.selected()).toBe('a');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
  } finally {
    await act(async () => release());
    await f.close();
  }
});

for (const samePreparation of [true, false]) {
  test(`a parked resumable first input ${samePreparation ? 'keeps exact IDs in its original preparation' : 'does not bind another new preparation'}`, async () => {
    const f = fixture(false, true, 'accept_edits', {
      provisionalFirst: true,
      workspaceIds: ['w', 'empty'],
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let old: Extract<NativeRequest, { method: 'conversation.send' }> | undefined;
    let oldLookups = 0;
    let settle = false;
    let receiptObserved = false;
    bridge.request = (async (input: NativeRequest) => {
      if (input.method === 'conversation.send') old ??= input;
      if (input.method !== 'conversation.lookup' || old?.intent.commandId !== input.commandId)
        return request(input);
      oldLookups++;
      if (!settle) throw Error('fixture_exact_receipt_not_found');
      receiptObserved = true;
      return {
        kind: 'conversation',
        commandId: input.commandId,
        phase: 'failed',
        stage: 'permission',
        creation: {
          input: { ...old.creation, firstInputCommandId: old.intent.commandId },
          phase: 'created',
        },
        firstInputRetryToken: 'honest-parked-main-proof',
        code: 'conversation_continue_explicit',
      } satisfies NativeConversationResult;
    }) as NativeBridge['request'];
    const choose = async (name: string) => {
      await f.click('项目');
      await act(async () => {
        const menu = f.host.querySelector('[role="dialog"][aria-label="项目"]')!;
        const row = [...menu.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
          (option) => option.textContent === name,
        );
        expect(row).toBeDefined();
        row!.click();
      });
      await f.until(() => f.host.querySelector('[aria-label="项目"]')?.textContent === name);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('Original task in A');
      await f.chooseModel();
      await f.click('发送首条消息');
      const original = await f.resolve(
        'unknown',
        true,
        'fixture_permission_outcome_unknown',
        false,
      );
      await f.until(() => oldLookups > 0);
      await choose('Ordinary directory');
      await f.edit('Independent draft in B');
      settle = true;
      await f.refreshFacts();
      await f.until(() => receiptObserved);
      expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Ordinary directory');
      expect(promptValue(f.input('新对话草稿'))).toBe('Independent draft in B');
      expect(f.calls.filter(({ method }) => method === 'conversation.send')).toHaveLength(1);
      if (!samePreparation) await f.click('在 Workspace 中新建对话');
      else await choose('Workspace');
      await f.chooseModel();
      await f.edit(samePreparation ? 'Corrected task in A' : 'Explicitly new task in A');
      await f.until(
        () =>
          f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled ===
          false,
      );
      await f.click('发送首条消息');
      const sent = await f.resolve('accepted');
      await f.until(() => f.selected() === sent.creation.sessionId);
      expect(sent.creation.workspaceId).toBe('w');
      if (samePreparation) {
        expect(sent.creation).toEqual(original.creation);
        expect(sent.intent.commandId).toBe(original.intent.commandId);
        expect(sent.intent.content).toBe('Corrected task in A');
        expect(sent.firstInputRetryToken).toBe('honest-parked-main-proof');
      } else {
        expect(sent.creation.sessionId).not.toBe(original.creation.sessionId);
        expect(sent.intent.commandId).not.toBe(original.intent.commandId);
        expect(sent.firstInputRetryToken).toBeUndefined();
      }
    } finally {
      await f.close();
    }
  });
}
