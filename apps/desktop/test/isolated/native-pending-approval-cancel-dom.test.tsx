import { expect, test } from 'bun:test';
import type { Interaction, Run } from '@kite-ai/client';
import { act } from 'react';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeRequest,
  NativeState,
} from '../../src/native-bridge';
import {
  chatRunConfiguration,
  fixture,
  NativeDesktop,
} from './native-new-conversation-dom/fixture';

for (const sessionId of ['a', 'child']) {
  test(`NativeDesktop restores the pending ${sessionId} approval only on proven stop rejection`, async () => {
    const run = {
      id: 'original-run',
      configuration: {
        ...chatRunConfiguration(),
        tools: [{ id: 'web.search', version: '1', extensionId: 'builtin.web-search' }],
      },
      sessionId: 'a',
      originStoreId: 'store',
      originCommandId: 'original-command',
      status: 'waiting_interaction',
      isActive: true,
      createdAt: 1,
      finishedAt: null,
      reason: null,
    } satisfies Run;
    const card = {
      id: 'original-approval',
      originStoreId: 'store',
      sessionId,
      presentationSessionId: 'a',
      ancestry: sessionId === 'a' ? ['a'] : ['a', sessionId],
      runId: sessionId === 'a' ? run.id : 'child-run',
      executionId: 'waiting-tool',
      attempt: 1,
      kind: 'approval',
      definitionId: 'web.search',
      definitionVersion: '1',
      inputDigest: 'digest',
      policyRevision: 'policy',
      requiredRefs: [],
      request: {
        definitionId: 'web.search',
        definitionVersion: '1',
        input: { query: 'original query' },
        options: [
          { optionId: 'once', kind: 'once', presentation: { label: '允许一次', details: [] } },
        ],
      },
      answer: null,
      revision: '3',
      acceptedDecisionRevision: null,
      state: 'pending',
    } as Interaction;
    const f = fixture(true, true, 'accept_edits', {
      runs: [run],
      interactions: [card],
      messages: [
        {
          id: 'before-approval',
          sessionId: 'a',
          runId: run.id,
          sourceIds: [run.originCommandId],
          seq: '1',
          status: 'complete',
          role: 'user',
          content: '原任务等待审批',
        },
      ],
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const prepares: Extract<NativeRequest, { method: 'caller.prepare' }>[] = [];
    const submits: string[] = [];
    const lookups: string[] = [];
    const rows = new Map<string, NativeCallerMetadata>();
    const settle = (id: string, phase: NativeCallerMetadata['phase']) => {
      const next = { ...rows.get(id)!, phase };
      rows.set(id, next);
      return next;
    };
    let release: (() => void) | undefined;
    let receipt: 'rejected' | 'accepted' | 'applied' | 'unknown' = 'unknown';
    bridge.request = async (input) => {
      if (input.method === 'caller.prepare') {
        prepares.push(input);
        const { commandId } = input.intent;
        const row: NativeCallerMetadata = {
          request: { kind: 'execution.cancel', commandId, expectedStoreId: 'store' },
          target: { kind: 'execution', id: card.executionId },
          scope: { storeId: 'store', workspaceId: 'w', sessionId },
          subjectId: 'local-user',
          bodyDigest: 'body',
          requestDigest: 'request',
          phase: 'unknown',
        };
        rows.set(commandId, row);
        return row;
      }
      if (input.method === 'caller.submit') {
        submits.push(input.commandId);
        if (submits.length === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return settle(input.commandId, 'rejected');
        }
        return settle(input.commandId, 'unknown');
      }
      if (input.method === 'caller.lookup') {
        lookups.push(input.commandId);
        return settle(input.commandId, receipt);
      }
      const result = await request(input);
      if (input.method === 'state' || input.method === 'attach' || input.method === 'select')
        return { ...(result as NativeState), callerSubmissions: [...rows.values()] };
      return result;
    };
    const approve = () =>
      f.host.querySelector<HTMLButtonElement>('.tool-approval-form button.primary');
    const stop = () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('.approval-actions button')].find(
        (button) => button.textContent === '停止此操作',
      );
    const status = () => f.host.querySelector('.approval-submission')?.textContent;
    const ready = () => approve()?.disabled === false && stop()?.disabled === false && !status();
    const assertLocked = () => {
      expect(approve()?.disabled).toBe(true);
      expect(stop()).toBeUndefined();
      expect(f.host.querySelectorAll('.tool-approval-form')).toHaveLength(1);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.until(ready);
      await act(async () => {
        const button = stop()!;
        button.click();
        button.click();
        approve()!.click();
      });
      expect(status()).toContain('正在停止');
      assertLocked();
      await f.refreshFacts();
      expect(status()).toContain('正在停止');
      assertLocked();
      expect(submits).toHaveLength(1);
      await act(async () => release!());
      await f.until(ready);
      expect(lookups).toEqual([]);
      expect(f.host.body.textContent).toContain('停止请求失败');
      await f.remount();
      await f.click('Original A');
      await f.until(ready);

      // An older rejected attempt must not unlock a new unconfirmed command.
      await act(async () => stop()!.click());
      await f.until(() => status() === '停止结果未知');
      assertLocked();
      await f.until(() => lookups.length > 0);
      expect(lookups).toEqual([submits[1]!]);
      expect(status()).toBe('停止结果未知');
      assertLocked();
      receipt = 'rejected';
      await f.until(ready);
      expect(lookups).toEqual([submits[1]!, submits[1]!]);

      // Restart while the reply is lost. Applied only confirms the stop request.
      receipt = 'unknown';
      await act(async () => stop()!.click());
      await f.until(() => status() === '停止结果未知');
      await f.remount();
      await f.click('Original A');
      await f.until(() => status() === '停止结果未知');
      assertLocked();
      receipt = 'accepted';
      await f.until(() => status()?.includes('正在停止') === true);
      assertLocked();
      receipt = 'applied';
      await f.until(() => rows.get(submits[2]!)?.phase === 'applied');
      expect(status()).toContain('正在停止');
      assertLocked();
      expect(lookups.at(-1)).toBe(submits[2]!);
      expect(new Set(submits).size).toBe(3);
      expect(submits).toEqual(prepares.map((input) => input.intent.commandId));
      expect(f.calls.some((input) => input.method === 'interaction.answer')).toBe(false);
      for (const input of prepares)
        expect(input).toMatchObject({
          sessionId: 'a',
          approval: { interactionId: card.id, revision: card.revision },
          intent: { kind: 'execution.cancel', executionId: card.executionId },
        });
    } finally {
      await f.close();
    }
  }, 15000);
}
