import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Call, fixture } from './full-external-files.fixture';

const source = 'fixture/document.txt';
const backup = 'fixture/backup.txt';
const original = '012345678901234567890123456789012\n'.repeat(30);
const content = '青岚项目整理完成。\n旧版记录已完整备份。\n下一步等待复核。\n';
const instruction = (body: string) =>
  `请先将项目 ${source} 的原始全文完整备份到 ${backup}，并核验两份内容完全一致。只有备份核验成功后，才将原文档内容缩减为下面三行：\n${body}正文应恰好三行，末尾保留一个换行，不添加其他内容。保留备份，不修改其他文件，并报告真实保存结果。`;

// Inspect the actual HTTP request, independently of the reviewer response.
// Even a perfect comparison must not override a refusal or an invalid response.
for (const scenario of [
  'exact',
  'different',
  'missing LF',
  'no readback',
  'long history',
] as const) {
  test(`desktop history sends the full workspace overwrite comparison: ${scenario}`, async () => {
    const shell = process.platform === 'darwin' && scenario === 'exact';
    const proposal = scenario === 'missing LF' ? content.slice(0, -1) : content;
    const task = instruction(scenario === 'different' ? content.replace('青岚', '江畔') : content);
    const earlier =
      scenario === 'long history'
        ? Array.from({ length: 4 }, (_, i) => `Earlier progress ${i} ${'ok '.repeat(2600)}`)
        : scenario === 'different'
          ? [instruction(content)]
          : [];
    const f = await fixture({
      mode: 'auto',
      shellComparison: shell,
      desktopHistory: true,
      forbidHumanApproval: true,
      assistantText: () => 'MODEL_CLAIM: the copy was verified',
      reviewResponse: ({ messages }) =>
        JSON.parse(messages.at(-1)!.content).records
          ? JSON.stringify({ keep: [] })
          : scenario === 'no readback'
            ? 'invalid'
            : JSON.stringify({
                risk: 'high',
                authorization: 'high',
                scopeMatch: 'limit_violated',
                prohibited: false,
                reason: '无法确认此前置条件。',
                recommendation: '请核对备份。',
              }),
      program(_body, step, _actor, { workspace }) {
        if (step < earlier.length) return null;
        const calls: Call[] = [
          { name: 'read_file', input: { path: join(workspace, source) } },
          { name: 'write_file', input: { path: join(workspace, backup), content: original } },
        ];
        if (scenario !== 'no readback')
          calls.push({ name: 'read_file', input: { path: join(workspace, backup) } });
        if (shell)
          calls.push({
            name: 'exec_command',
            input: {
              cmd: `cmp -s ${source} ${backup} && echo IDENTICAL_BYTES && wc -c ${source} ${backup}`,
            },
          });
        calls.push({
          name: 'write_file',
          input: { path: join(workspace, source), content: proposal },
        });
        return calls[step - earlier.length] ?? null;
      },
    });
    try {
      mkdirSync(join(f.workspace, 'fixture'));
      writeFileSync(join(f.workspace, source), original);
      for (const [index, text] of earlier.entries()) await f.run(`prior-${index}`, text);
      await f.run('rewrite', task);
      const executions = await f.store.listExecutions('s');
      if (shell) {
        const result = executions.find((e) => e.definitionId === 'shell.execute')!.result as {
          content: string;
        };
        const report = JSON.parse(result.content);
        expect(report.exit_code).toBe(0);
        expect(report.output).toMatch(
          /IDENTICAL_BYTES\n\s*1020 fixture\/document.txt\n\s*1020 fixture\/backup.txt/,
        );
      }
      if (scenario === 'long history') {
        expect(f.reviewInputs.length).toBeGreaterThan(1);
        for (const selection of f.reviewInputs.slice(0, -1))
          expect(JSON.parse(selection.messages.at(-1)!.content).records).toBeArray();
      } else expect(f.reviewInputs).toHaveLength(1);
      const { messages } = f.reviewInputs.at(-1)!;
      expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
      const wire = messages[1]!.content;
      expect(wire.length).toBeLessThanOrEqual(32768);
      expect(wire).not.toContain('MODEL_CLAIM');
      expect(wire).not.toContain('IDENTICAL_BYTES');
      expect(wire).not.toContain('0123456789012345');
      expect(wire).not.toMatch(/"inode"|"device"/);
      const { context, observations, ...packet } = JSON.parse(wire);
      expect(packet).toMatchObject({
        purpose: 'tool_action',
        domain: 'files',
        operation: 'write',
        minimumRisk: 'high',
        reasons: ['data_loss'],
      });
      const index = context.length - 1;
      expect(context[index]).toEqual({ source: 'user', text: task });
      if (scenario === 'different')
        expect(context[0]).toMatchObject({ turn: 1, text: instruction(content) });
      const start = task.indexOf('\n') + 1;
      expect(observations).toMatchObject({
        path: join(f.workspace, source),
        workspaceRelativePath: source,
        outside: false,
        existingBytes: 1020,
        newLines: 3,
        lfCount: scenario === 'missing LF' ? 2 : 3,
        endsWithLf: scenario !== 'missing LF',
        utf8Bytes: Buffer.byteLength(proposal),
        comparedProposal: 'entire_file_including_line_endings',
        comparedWith: 'reviewed_target_last_complete_read',
        currentCopyState: 'not_checked',
      });
      expect(observations).not.toHaveProperty('matchesQuotedUserText');
      expect(observations.userTextComparisons).toEqual([
        {
          source: `context[${index}]`,
          start,
          end: start + content.length,
          encoding: 'line_block',
          relation:
            scenario === 'different'
              ? 'different'
              : scenario === 'missing LF'
                ? 'proposal_omits_final_lf'
                : 'identical',
        },
      ]);
      expect(observations.priorCopies).toEqual([
        {
          path: backup,
          bytes: 1020,
          written: 'identical',
          readBack: scenario === 'no readback' ? 'not_observed' : 'identical',
        },
      ]);
      const writes = executions.filter((e) => e.definitionId === 'files.write');
      expect(writes).toHaveLength(2);
      expect(writes[0]!.status).toBe('succeeded');
      expect(writes[1]!.authorization?.dispatched).toBeFalse();
      if (scenario !== 'no readback')
        expect(writes[1]!.authorization?.check?.decision).toBe('reject');
      expect(readFileSync(join(f.workspace, source), 'utf8')).toBe(original);
      expect(readFileSync(join(f.workspace, backup), 'utf8')).toBe(original);
    } finally {
      await f.close();
    }
  }, 20000);
}
