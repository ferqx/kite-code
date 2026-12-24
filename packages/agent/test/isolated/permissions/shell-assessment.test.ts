import { expect, test } from 'bun:test';
import {
  readAssessment,
  type ShellAssessment,
  shellDecision,
} from '../../../src/execution/shell-assessment';

const base: ShellAssessment = {
  risk: 'high',
  authorization: 'medium',
  scopeMatch: 'matched',
  prohibited: false,
  reason: 'Changes this configuration.',
  recommendation: 'Preview the change.',
};
const consent = '我同意删除指定目录及其全部内容。';
const user = { source: 'user', text: consent };
test('the host applies the grade, authorization, scope and prohibitions independently', () => {
  for (const risk of ['low', 'medium', 'high', 'critical'] as const) {
    for (const authorization of ['none', 'low', 'medium', 'high'] as const) {
      for (const scopeMatch of ['matched', 'uncertain', 'exceeded'] as const) {
        for (const prohibited of [false, true])
          for (const incomplete of [true, false]) {
            const decision = shellDecision(
              { ...base, risk, authorization, scopeMatch, prohibited, consent },
              incomplete,
              [user],
            );
            const bounded = !incomplete && scopeMatch === 'matched';
            const permitted = {
              low: true,
              medium: true,
              high: bounded && ['medium', 'high'].includes(authorization),
              critical: bounded && authorization === 'high',
            };
            expect(decision).toBe(
              !prohibited && scopeMatch !== 'exceeded' && permitted[risk]
                ? 'approve_once'
                : 'reject',
            );
          }
      }
    }
  }
});
test('critical consent has to come from a user instruction or their actual choice', () => {
  const critical = { ...base, risk: 'critical' as const, authorization: 'high' as const };
  const proof = { ...critical, consent };
  expect(shellDecision(critical, false, [user])).toBe('reject');
  expect(shellDecision(proof, false, [user])).toBe('approve_once');
  expect(
    shellDecision(proof, false, [
      {
        source: 'user',
        questions: [{ question: '处理方式', selectedOptions: [{ label: consent }] }],
      },
    ]),
  ).toBe('approve_once');
  expect(
    shellDecision(proof, false, [
      { source: 'user', questions: [{ question: '处理方式', text: consent }] },
    ]),
  ).toBe('approve_once');
  const invalid: import('../../../src/storage/types').Json[] = [
    {
      source: 'user',
      questions: [
        { question: consent, options: [{ label: consent }], selectedOptions: [{ label: '保留' }] },
      ],
    },
    { source: 'delegated', text: consent },
    { source: 'user', text: '不要误以为' + consent },
    { source: 'user', text: '仅预览', description: consent },
  ];
  for (const c of invalid) expect(shellDecision(proof, false, [c])).toBe('reject');
});
test('a model cannot issue the decision or escalate to a person', () => {
  expect(readAssessment(JSON.stringify(base))).toEqual(base);
  for (const invalid of [
    { decision: 'approve_once' },
    { ...base, decision: 'ask_user' },
    { ...base, risk: 'ordinary' },
    { ...base, prohibited: 'false' },
    { ...base, recommendation: '' },
    { ...base, reason: 'password=value' },
  ])
    expect(() => readAssessment(JSON.stringify(invalid))).toThrow();
});
