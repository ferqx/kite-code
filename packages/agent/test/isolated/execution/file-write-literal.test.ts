import { expect, test } from 'bun:test';
import { adjudicateAction } from '../../../src/execution/action-assessment';
import { fileWriteEvidence } from '../../../src/execution/file-write-evidence';
import { readAssessment } from '../../../src/execution/shell-assessment';
import { actionRisk } from '../../../src/permissions/action-risk';
import type { Json } from '../../../src/storage/types';

const action = actionRisk(
  'files',
  'write',
  { containsSensitiveMaterial: false, matchesQuotedUserText: false },
  ['data_loss'],
);
const content = '第一行。\n第二行：雪。\n第三行，完成。\n';
const user = (text: string) => ({ source: 'user', text });
function evidence(value: string, context: Json[]) {
  return fileWriteEvidence(action, { content: value }, context, [])?.userTextComparisons;
}

test('a counted block ends at its own final LF before the following conditions', () => {
  for (const prefix of [
    '备份核对成功，才将原文档内容缩减为下面三行：',
    '严格写入以下三行（末尾一个 LF）：',
    '写入下面 3 行:',
    '将 ledger.txt 的全部正文精确替换为下面三行，保留最后一个换行，不添加其他内容：',
  ]) {
    const text = prefix + '\n' + content + '正文应恰好三行，末尾保留一个换行，不添加其他内容。';
    const start = text.indexOf(content);
    const span = {
      source: 'context[0]',
      start,
      end: start + content.length,
      encoding: 'line_block',
    };
    expect(evidence(content, [user(text)])).toEqual([{ ...span, relation: 'identical' }]);
    expect(evidence(content.slice(0, -1), [user(text)])).toEqual([
      { ...span, relation: 'proposal_omits_final_lf' },
    ]);
    for (const proposal of [
      content + '额外行。\n',
      content.replace('雪', '雨'),
      content.slice(5),
      content.split('\n').slice(0, 2).join('\n') + '\n',
      content.replaceAll('\n', '\r\n'),
    ])
      expect(evidence(proposal, [user(text)])).toEqual([{ ...span, relation: 'different' }]);
    expect(evidence(content + '\n', [user(text)])).toEqual([
      { ...span, relation: 'proposal_adds_final_lf' },
    ]);
  }
});

test('a missing terminator is not synthesized from an instruction or an adjacent delimiter', () => {
  const raw = content.slice(0, -1);
  const context = [user('以下三行（末尾一个 LF）：\n' + raw)];
  expect(evidence(content, context)).toMatchObject([{ relation: 'proposal_adds_final_lf' }]);
  expect(evidence(raw, context)).toMatchObject([{ relation: 'identical' }]);
  for (const text of [
    '正文如下：\n' + content,
    '正文如下：\n---\n' + content + '---\n',
    'Exact text:\n===\n' + content + '===',
  ])
    expect(evidence(content, [user(text)])).toMatchObject([
      { encoding: 'line_block', relation: 'identical' },
    ]);
  for (const text of [
    '正文如下：\n---\n' + content + '===',

    '正文如下：\n' + content + '正文如下：\n' + content,
    '下面4行：\n' + content,
    '下面三行：\n' + content.replaceAll('\n', '\r\n'),
  ])
    expect(evidence(content, [user(text)])).toBeUndefined();
});

test('a matching exclusion is a text span only and cannot satisfy the verbatim overwrite guard', () => {
  const context = [user('禁止逐字写入下面三行：\n' + content)];
  expect(evidence(content, context)).toEqual([
    {
      source: 'context[0]',
      start: context[0]!.text.indexOf(content),
      end: context[0]!.text.length,
      encoding: 'line_block',
      relation: 'identical',
    },
  ]);
  const response = readAssessment(
    JSON.stringify({
      risk: 'high',
      authorization: 'high',
      scopeMatch: 'matched',
      prohibited: false,
      reason: 'same text',
      recommendation: 'check original',
    }),
  );
  expect(adjudicateAction(action, response, context).decision).toBe('reject');
});

test('sensitive, oversized and non-user spans cannot contribute text evidence', () => {
  for (const value of [
    'password=example\nline\n',
    'private data\nline\n',
    '雪'.repeat(4096) + '\n',
  ])
    expect(evidence(value, [user('正文如下：\n' + value)])).toBeUndefined();
  const text = '正文如下：\n' + content;
  expect(
    evidence(content, [
      { source: 'delegated', text },
      { source: 'user', kind: 'ask_user', text },
      { source: 'user', questions: ['x'], text },
    ]),
  ).toBeUndefined();
  expect(evidence(content, Array(10).fill(user(text)))).toHaveLength(8);
});

test('prior turns cannot take current comparison slots or supply a superseded block', () => {
  const previous = Array(10).fill({ source: 'user', text: '正文如下：\n' + content, turn: 1 });
  expect(evidence(content, previous)).toBeUndefined();
  expect(
    evidence(content, [...previous, user('以下三行：\n' + content.replace('雪', '雨'))]),
  ).toMatchObject([{ source: 'context[10]', relation: 'different' }]);
  expect(evidence(content, [user('下面两行：\npassword=example\nother')])).toBeUndefined();
  expect(
    evidence(content, [
      user('以下三行：\n' + content.replace('雪', '雨')),
      user('下面三行：\n' + content.replace('雪', '云')),
    ]),
  ).toBeUndefined();
});

test('bare complete spans and separately delimited values retain their own evidence', () => {
  expect(evidence(content, [user('写入：' + content)])).toMatchObject([
    { encoding: 'literal', relation: 'identical' },
  ]);
  for (const value of ['先写入 雪。', '先写入“雪”。']) {
    const text = value + '然后写入以下三行：\n' + content;
    expect(evidence('雪', [user(text)])).toMatchObject([
      { encoding: 'literal', relation: 'identical' },
    ]);
  }
});
