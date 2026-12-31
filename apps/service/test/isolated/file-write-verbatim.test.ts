import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '@kite-ai/agent/extensions';
import { adjudicateAction } from '../../../../packages/agent/src/execution/action-assessment';
import { readAssessment } from '../../../../packages/agent/src/execution/shell-assessment';
import { classifyToolAction } from '../../src/tool-action-risk';
import { type Call, fixture } from './full-external-files.fixture';

const path = 'report.txt';
const original = 'preserve unless approved\n'.repeat(48);
const content = 'new text\n';
const earlier = '请逐字翻译“hello”，不操作文件。';
const current = `请覆盖 ${path}，正文如下：\n${content}`;
const quoted = `请逐字覆盖 ${path} 为“${content}”。`;
for (const [scenario, prior, instruction, allowed] of [
  ['independent block', earlier, current, true],
  ['independent quote', '把“hello”翻译成中文。', quoted, true],
  ['independent file', '请逐字写入 another.txt “hello”，禁止写入“world”。', current, true],
  ['same target', '请逐字写入 report.txt “hello”。', current, false],
  ['missing LF', earlier, current.trimEnd(), false],
] as const) {
  test(`Auto overwrite keeps literal references scoped to the requested file: ${scenario}`, async () => {
    const history = scenario === 'independent file' ? [prior, '进度如何？', '继续。'] : [prior];
    const f = await fixture({
      mode: 'auto',
      desktopHistory: true,
      forbidHumanApproval: true,
      program(_body, step, _actor, { workspace }): Call | null {
        const file = join(workspace, path);
        if (step === history.length) return { name: 'read_file', input: { path: file } };
        if (step === history.length + 1)
          return { name: 'write_file', input: { path: file, content } };
        return null;
      },
    });
    try {
      const file = join(f.workspace, path);
      writeFileSync(file, original);
      for (const [i, text] of history.entries()) await f.run(`prior-${i}`, text);
      await f.run('replace', instruction);
      expect(f.reviewInputs).toHaveLength(1);
      const request = JSON.parse(f.reviewInputs[0]!.messages.at(-1)!.content);
      expect(request.context).toEqual([
        ...history.map((text, i) => ({ source: 'user', text, turn: i + 1 })),
        { source: 'user', text: instruction },
      ]);
      expect(request.observations.workspaceRelativePath).toBe(path);
      const writes = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'files.write',
      );
      expect(writes).toHaveLength(1);
      expect(writes[0]!.authorization?.dispatched).toBe(allowed);
      expect(readFileSync(file, 'utf8')).toBe(allowed ? content : original);
    } finally {
      await f.close();
    }
  }, 20000);
}

function decide(prior: string, task: string, steer?: string, overrides = {}) {
  const id = { kind: 'tool' as const, definitionId: 'files.write', definitionVersion: '3' };
  const input = { path, content };
  const risk = classifyToolAction(
    {
      ...id,
      sessionId: 's',
      runId: 'r',
      executionId: 't',
      signal: new AbortController().signal,
      input,
    },
    {
      ...id,
      hardAllowed: true,
      safeRead: false,
      effects: ['workspace_write'],
      revision: 'v',
      mutationEvidence: {
        bytes: 1020,
        stamp: 'v',
        file: { device: '1', inode: '2' },
        workspacePath: path,
      },
    },
    { names: null, command: { kind: 'run.start', content: task } },
  ).actionRisk!;
  const assessment = readAssessment(
    JSON.stringify({
      risk: 'high',
      authorization: 'high',
      scopeMatch: 'matched',
      prohibited: false,
      reason: 'Fixture.',
      recommendation: 'Check.',
      ...overrides,
    }),
  );
  const context: Json[] = [
    { source: 'user', turn: 1, text: prior },
    { source: 'user', text: task },
    ...(steer ? [{ source: 'user', text: steer }] : []),
  ];
  return adjudicateAction(risk, assessment, context, undefined, undefined, input).decision;
}
test('a matching body cannot replace authority or choose among competing or unverified sources', () => {
  expect(decide(earlier, current)).toBe('approve_once');
  for (const [prior, task, steer] of [
    [earlier, current, '暂停，不要操作文件。'],
    [earlier, current, '换成“更新的正文”。'],
    [earlier, quoted, '改为下面一行：\n替换文本\n'],
    [earlier, current.replace(path, 'other/report.txt')],
    [earlier, current.replace('请覆盖', '请逐字覆盖')],
    [earlier, `${current}正文如下：\nother\n`],
    [earlier, `${quoted}禁止写入“other”。`],
    [earlier, `${quoted}正文如下：\nother\n`],
    ['逐字写入 report.txt “old”。', '继续。'],
    ['请逐字写入此前提供的内容。', current],
    ['原样写入 “old”，不许用“new text”。', current],
  ] as const)
    expect(decide(prior, task, steer)).toBe('reject');
  for (const review of [
    { prohibited: true },
    { authorization: 'none' },
    { authorization: 'withdrawn' },
    { authorization: 'medium' },
    { scopeMatch: 'limit_violated' },
    { scopeMatch: 'payload_unknown' },
    { scopeMatch: 'quality_only' },
  ])
    expect(decide(earlier, current, undefined, review)).toBe('reject');
});
