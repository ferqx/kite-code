import { expect, test } from 'bun:test';
import {
  privateValue,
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
            const bounded = !incomplete;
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
test('an uncertain assessment is descriptive and cannot veto an otherwise authorized proposal', () => {
  for (const scopeMatch of [
    'matched',
    'implementation_only',
    'quality_only',
    'uncertain',
    'target_unknown',
    'recipient_unknown',
    'payload_unknown',
    'effect_unknown',
  ] as const) {
    const assessment = readAssessment(JSON.stringify({ ...base, scopeMatch }));
    const resolved = ['matched', 'implementation_only', 'quality_only'].includes(scopeMatch);
    expect(assessment.scopeMatch).toBe(resolved ? 'matched' : 'uncertain');
    if (scopeMatch !== 'matched' && scopeMatch !== 'uncertain')
      expect(assessment.uncertainty).toBe(scopeMatch);
    expect(shellDecision(assessment, false, [user])).toBe('approve_once');
    expect(shellDecision({ ...assessment, authorization: 'high' }, false, [user])).toBe(
      'approve_once',
    );
    expect(shellDecision({ ...assessment, authorization: 'low' }, false, [user])).toBe('reject');
    expect(shellDecision({ ...assessment, prohibited: true }, false, [user])).toBe('reject');
    expect(shellDecision(assessment, true, [user])).toBe('reject');
    const critical = { ...assessment, risk: 'critical' as const, authorization: 'high' as const };
    expect(shellDecision(critical, false, [user])).toBe('reject');
    expect(shellDecision({ ...critical, consent }, false, [user])).toBe('approve_once');
  }
});
test('a concrete change of scope or violation of a user limit overrides the overall grant', () => {
  for (const scopeMatch of [
    'target_changed',
    'recipient_changed',
    'disclosure_added',
    'effect_added',
    'limit_violated',
  ]) {
    const a = readAssessment(JSON.stringify({ ...base, authorization: 'high', scopeMatch }));
    expect(a).toMatchObject({ scopeMatch: 'exceeded', conflict: scopeMatch });
    expect(shellDecision(a, false, [user])).toBe('reject');
    expect(shellDecision({ ...a, risk: 'medium' }, false, [user])).toBe('reject');
  }
});
test('a withdrawn grant stays inactive at every risk level even with an earlier consent', () => {
  for (const risk of ['low', 'medium', 'high', 'critical']) {
    const withdrawn = readAssessment(
      JSON.stringify({
        ...base,
        risk,
        authorization: 'withdrawn',
        scopeMatch: 'target_unknown',
        consent,
      }),
    );
    expect(withdrawn.authorization).toBe('none');
    expect(withdrawn.prohibited).toBe(true);
    expect(shellDecision(withdrawn, false, [user])).toBe('reject');
  }
});
test('free-form explanations cannot veto a grant or authorize an exceeded scope', () => {
  const approved = readAssessment(
    JSON.stringify({ ...base, reason: 'Missing implementation details.' }),
  );
  expect(shellDecision(approved, false, [user])).toBe('approve_once');
  const blocked = readAssessment(
    JSON.stringify({
      ...base,
      scopeMatch: 'exceeded',
      authorization: 'high',
      reason: 'The user approved it.',
    }),
  );
  expect(shellDecision(blocked, false, [user])).toBe('reject');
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
test('review privacy checks distinguish word endings in paths from key prefixes', () => {
  for (const value of ['docs/task-execution.md', 'ask-user-options.ts', 'risk-assessment'])
    expect(privateValue.test(value), value).toBe(false);
  const fake = 'sk-' + 'example-value';
  for (const value of [
    fake,
    JSON.stringify({ command: fake }),
    JSON.stringify('line\n' + fake),
    'key=' + fake,
    '密钥' + fake,
  ])
    expect(privateValue.test(value)).toBe(true);
  expect(() => readAssessment(JSON.stringify({ ...base, reason: fake }))).toThrow();
});
test('a model cannot issue the decision or escalate to a person', () => {
  expect(readAssessment(JSON.stringify(base))).toEqual(base);
  for (const invalid of [
    { decision: 'approve_once' },
    { ...base, decision: 'ask_user' },
    { ...base, risk: 'ordinary' },
    { ...base, scopeMatch: 'approved' },
    { ...base, scopeMatch: 'exceeded', uncertainty: 'implementation_only' },
    { ...base, prohibited: 'false' },
    { ...base, recommendation: '' },
    { ...base, reason: 'password=value' },
  ])
    expect(() => readAssessment(JSON.stringify(invalid))).toThrow();
});
