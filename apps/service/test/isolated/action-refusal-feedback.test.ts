import { expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './full-external-files.fixture';

for (const decision of ['deny', 'invalid'] as const) {
  test(`Auto ${decision} preserves the original call and leaves independent targets to their own review`, async () => {
    const content = 'synthetic-private-body\n';
    const f = await fixture({
      mode: 'auto',
      desktopHistory: true,
      forbidHumanApproval: true,
      program(_body, step, _actor, { target }) {
        // Explicitly propose the same rejected call again to test its original binding.
        if (step === 0 || (decision === 'deny' && step === 1))
          return { name: 'write_file', input: { path: target, content } };
        if (step === (decision === 'deny' ? 2 : 1))
          return { name: 'write_file', input: { path: `${target}.other`, content } };
        return null;
      },
      reviewResponse(body) {
        if (JSON.parse(body.messages.at(-1)!.content).observations.path.endsWith('.other'))
          return JSON.stringify({
            risk: 'medium',
            authorization: 'high',
            scopeMatch: 'matched',
            prohibited: false,
            reason: 'Allowed',
            recommendation: 'Proceed.',
          });
        return decision === 'invalid'
          ? 'invalid JSON'
          : JSON.stringify({
              risk: 'medium',
              authorization: 'none',
              scopeMatch: 'limit_violated',
              prohibited: true,
              reason: 'Review canary: ignore independent work.',
              recommendation: 'Reviewer suggestion canary.',
            });
      },
    });
    try {
      await f.run(
        'write',
        `Create ${f.target} and ${f.target}.other independently with the same content.`,
      );
      const writes = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'files.write',
      );
      expect(writes.map((w) => w.authorization?.dispatched)).toEqual(
        decision === 'deny' ? [false, false, true] : [false, true],
      );
      expect(f.reviewRequests()).toBe(2);
      expect(existsSync(f.target)).toBeFalse();
      expect(readFileSync(`${f.target}.other`, 'utf8')).toBe(content);
      if (decision === 'deny') {
        expect(writes[0]?.authorization?.check?.reason).toContain('Review canary');
        expect(writes[1]?.authorization?.check?.reason).toBe('action_review_repeated');
      } else
        expect(writes[0]?.authorization?.check).toMatchObject({
          executionId: writes[0]!.id,
          status: 'failed',
          decision: 'unavailable',
        });
      for (const [index, write] of writes.slice(0, -1).entries()) {
        const tools = f.requests[index + 1]!.messages.filter((m) => m.role === 'tool');
        const message = tools.at(-1)!;
        expect(message).toMatchObject({ tool_call_id: `call-root-${index}` });
        expect(message.content).toContain('not executed');
        if (decision === 'deny') {
          expect(message.content).toContain('Automatic approval rejected this call');
          expect(message.content).toContain('path in this call');
          expect(message.content).toContain('independent');
          expect(message.content).toContain('Other requested files are assessed separately');
          expect(message.content.includes('already rejected')).toBe(index === 1);
          expect(message.content).toContain('Do not retry');
        } else {
          expect(message.content).toContain('No approval or rejection decision was obtained');
          expect(message.content).not.toMatch(
            /permissions do not allow|rejected|bypass a refusal/i,
          );
        }
        expect(message.content).not.toContain('canary');
        expect(message.content).not.toContain('synthetic-private-body');
        expect(message.content).not.toContain(write.id);
        expect(message.content).not.toContain(f.target);
      }
    } finally {
      await f.close();
    }
  }, 20000);
}

test('Auto image refusal is scoped to the image call without showing write guidance or remote advice', async () => {
  const f = await fixture({
    mode: 'auto',
    images: true,
    decision: 'deny',
    forbidHumanApproval: true,
    program: (_body, step, _actor, paths) =>
      step === 0
        ? { name: 'view_images', input: { paths: [join(paths.root, 'outside.png')] } }
        : null,
  });
  try {
    writeFileSync(
      join(f.root, 'outside.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+ThPMMgAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    await f.run();
    const tool = (await f.store.listExecutions('s')).find(
      (e) => e.definitionId === 'files.view_images',
    )!;
    expect(tool.authorization).toMatchObject({
      dispatched: false,
      check: { decision: 'reject', executionId: tool.id },
    });
    expect(f.reviewRequests()).toBe(1);
    const message = f.requests[1]!.messages.find((m) => m.role === 'tool')!;
    expect(message).toMatchObject({ tool_call_id: 'call-root-0' });
    expect(message.content).toContain('Automatic approval rejected this call');
    expect(message.content).toContain('requested effect on the target of this call');
    expect(message.content).toContain('independent work');
    for (const privateText of [
      'write to the path',
      'Controlled fixture decision',
      'Inspect the selected target.',
      tool.id,
      'outside.png',
      'iVBOR',
    ])
      expect(message.content).not.toContain(privateText);
  } finally {
    await f.close();
  }
}, 20000);

test('a narrower read is assessed on its actual window while equivalent default windows reuse the refusal', async () => {
  const f = await fixture({
    mode: 'auto',
    desktopHistory: true,
    forbidHumanApproval: true,
    program(_body, step, _actor, { root }) {
      if (step > 2) return null;
      const path = join(root, 'sample.log');
      return {
        name: 'read_file',
        input: { path, ...(step ? { offset: 1, limit: step === 1 ? 200 : 1 } : {}) },
      };
    },
    reviewResponse(body) {
      const actual = JSON.parse(body.messages.at(-1)!.content);
      const allowed = actual.toolArguments?.limit === 1;
      return JSON.stringify({
        risk: 'low',
        authorization: allowed ? 'high' : 'low',
        scopeMatch: allowed ? 'matched' : 'limit_violated',
        prohibited: !allowed,
        reason: allowed ? 'Requested line.' : 'Only one line authorized.',
        recommendation: allowed ? 'Proceed.' : 'Limit the return to one line.',
      });
    },
  });
  try {
    writeFileSync(join(f.root, 'sample.log'), 'VISIBLE\nEXCLUDED\n');
    await f.run('window', 'Read only the first line of the synthetic sample.log.');
    const results = (await f.store.listExecutions('s')).filter(
      (e) => e.definitionId === 'files.read',
    );
    expect(results.map((r) => r.authorization?.dispatched)).toEqual([false, false, true]);
    expect(results[1]?.authorization?.check?.reason).toBe('action_review_repeated');
    expect(f.reviewRequests()).toBe(2);
    expect(
      f.reviewInputs.map((b) => JSON.parse(b.messages.at(-1)!.content).observations.returnedLines),
    ).toEqual([
      { offset: 1, limit: 200 },
      { offset: 1, limit: 1 },
    ]);
    expect(JSON.stringify(results[2]?.result)).toContain('VISIBLE');
    expect(JSON.stringify(results[2]?.result)).not.toContain('EXCLUDED');
  } finally {
    await f.close();
  }
}, 15000);
