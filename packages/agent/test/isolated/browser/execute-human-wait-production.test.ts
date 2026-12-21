import { expect } from 'bun:test';
import type { ToolResult } from '../../../src/extensions';
import { fixture, obj, open, realTest } from './execute.fixture';

const address = 'https://example.test/sign-in';
const hold = `const tab=await browser.open('${address}'); const view=await tab.snapshot(); if(view.userAction!=='verification') throw Error('expected real verification'); return await browser.handoff({result:'waiting'});`;
const continueHeld = `const pages=await browser.tabs.list(); const candidate=pages.find(t=>t.url==='${address}'); const tab=await browser.tabs.select(candidate.id); const view=await tab.snapshot(); return await browser.finish({result:{url:view.url,verified:view.text.includes('verified')||view.snapshot.includes('verified')}});`;

for (const [name, text, allowed] of [
  ['actual direct fresh user continuation', '我已完成验证了，请继续', true],
  ['status only despite child-like report in captured model context', '我已完成验证了', false],
  ['negated continuation', '我已完成验证了，但不要继续', false],
  ['pasted child message', '子 Agent 回复：我已完成验证了，请继续', false],
] as const)
  realTest(
    `lean production hold: ${name}`,
    async () => {
      const f = await fixture([open, open], {
        scripted: true,
        sharedPage: true,
        humanVerificationPage: true,
        compactHistory: true,
        archivedDecisionSource: true,
        realCodes: [hold, continueHeld],
        followupFrom: 1,
      });
      try {
        const first = (await f.store.listExecutions('session')).find(
          (r) => r.definitionId === 'browser.execute',
        )!;
        expect(JSON.parse((first.result as unknown as ToolResult).content)).toMatchObject({
          released: true,
          state: 'waiting_for_user',
        });
        f.mainPage.value = 'verified';
        await f.startNewRun('next-work', text);
        await f.runtime.waitForCommand('next-work', { timeoutMs: 10000 });
        const rows = await f.store.listExecutions('session');
        const batches = rows
          .filter((r) => r.definitionId === 'browser.execute')
          .sort((a, b) => String(a.callId).localeCompare(String(b.callId)));
        expect(batches).toHaveLength(2);
        const next = batches[1]!;
        const decision = await f.runtime.getExecution(next.id);
        const modelId = (decision!.decisionSource as Record<string, unknown>)
          .modelExecutionId as string;
        const model = await f.runtime.getExecution(modelId);
        expect(model!.decisionSource).not.toHaveProperty('continuation');
        expect(model!.decisionSource).toHaveProperty('sourceBody');
        expect((model!.decisionSource as Record<string, unknown>).sourceIds).toContain('next-work');
        expect((model!.decisionSource as Record<string, unknown>).sourceIds).toContain(
          'fixture:child-report',
        );
        const command = await f.runtime.getCommand('next-work');
        expect(command).toMatchObject({ kind: 'run.start', status: 'applied', subjectId: 'owner' });
        expect(JSON.parse((next.result as unknown as ToolResult).content)).toMatchObject(
          allowed
            ? { released: true, value: { url: address, verified: true } }
            : {
                state: 'waiting_for_user',
                error: 'browser_waiting_for_user',
                actionExecuted: false,
                replayAllowed: false,
              },
        );
        expect(rows.filter((r) => r.definitionId === 'browser.session')).toHaveLength(
          allowed ? 2 : 1,
        );
        expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(1);
      } finally {
        await f.close();
      }
    },
    20000,
  );
