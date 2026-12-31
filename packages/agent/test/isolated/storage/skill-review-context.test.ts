import { expect, test } from 'bun:test';
import { skillKnowledgeSourceId } from '../../../src/context';
import { textHash } from '../../../src/execution/review-history';
import { projectSkillReview } from '../../../src/storage/sqlite/skill-review-context';

const version = 'a'.repeat(64);
const root = { sessionId: 's', identity: 'project' };
const id = 'ledger-sort';
const content = 'Run scripts/ledger.py to sort records. Preserve originals.';
const sourceId = skillKnowledgeSourceId(id);
const receipt = {
  messageId: 'm',
  seq: '4',
  executionId: 'e',
  skillId: id,
  version,
  recordedSourceId: sourceId,
  executionRoot: root,
  alreadyLoaded: false,
  content,
};
const model = {
  executionRoot: root,
  sourceIds: ['e'],
  sources: [{ id: sourceId, digest: textHash(content) }],
};
test('only selected successful receipt metadata or exact sealed source text is available', () => {
  expect(
    projectSkillReview([receipt], { ...model, sourceIds: [], sources: [] }, 'ledger.py'),
  ).toEqual([]);
  expect(projectSkillReview([receipt], { ...model, sources: [] }, 'ledger.py')).toEqual([
    { skillId: id, version, source: 'selected_skill_receipt' },
  ]);
  expect(
    projectSkillReview([receipt], { ...model, sourceIds: [] }, 'python scripts/ledger.py'),
  ).toEqual([{ skillId: id, version, source: 'verified_skill_source', guidance: content }]);
  expect(projectSkillReview([receipt], model, 'ls -la')).toEqual([
    { skillId: id, version, source: 'verified_skill_source' },
  ]);
});
test('wrong digest/root/source identity and private guidance do not become text evidence', () => {
  expect(
    projectSkillReview(
      [receipt],
      { ...model, sourceIds: [], sources: [{ id: sourceId, digest: 'bad' }] },
      'ledger.py',
    ),
  ).toEqual([]);
  expect(
    projectSkillReview([receipt], { ...model, executionRoot: { sessionId: 'other' } }, 'ledger.py'),
  ).toEqual([]);
  expect(
    projectSkillReview([{ ...receipt, recordedSourceId: 'fake' }], model, 'ledger.py'),
  ).toEqual([]);
  const secret = 'Run ledger.py using token: sample_private_token';
  expect(
    projectSkillReview(
      [{ ...receipt, content: secret }],
      { ...model, sources: [{ id: sourceId, digest: textHash(secret) }] },
      'ledger.py',
    ),
  ).toEqual([{ skillId: id, version, source: 'verified_skill_source' }]);
});
test('acknowledgement cannot stand in for complete guidance', () => {
  expect(
    projectSkillReview(
      [
        {
          ...receipt,
          alreadyLoaded: true,
          verifiedModelContentDigest: textHash(content),
          content: 'already_loaded',
        },
      ],
      model,
      'ledger.py',
    ),
  ).toEqual([{ skillId: id, version, source: 'verified_skill_source' }]);
});

test('long verified guides disclose a numbered relevant excerpt, not unrelated lines', () => {
  const long = [
    ...Array.from(
      { length: 110 },
      () => 'General reference information unrelated to the proposed command.',
    ),
    'Use ledger.py to sort records.',
    'Preserve originals.',
    'Validate the output.',
    ...Array.from({ length: 110 }, () => 'More unrelated reference material.'),
  ].join('\n');
  const result = projectSkillReview(
    [{ ...receipt, content: long }],
    {
      ...model,
      sources: [{ id: sourceId, digest: textHash(long) }],
    },
    'python scripts/ledger.py',
  );
  expect(result[0]?.guidance).toContain('Use ledger.py to sort records.');
  expect(result[0]?.guidanceExcerpt).toEqual({ startLine: 109, endLine: 113 });
  expect(result[0]?.guidance?.length).toBeLessThan(500);
  const secret = long + '\npassword: private_example';
  expect(
    projectSkillReview(
      [{ ...receipt, content: secret }],
      {
        ...model,
        sources: [{ id: sourceId, digest: textHash(secret) }],
      },
      'ledger.py',
    )[0]?.guidance,
  ).toBeUndefined();
});

test('ordinary fenced Shell skill guidance can supply a safe exact command line', () => {
  const fenced =
    'Use this command.\n```sh\npython scripts/ledger.py --dry-run\n```\nValidate output.';
  const result = projectSkillReview(
    [{ ...receipt, content: fenced }],
    { ...model, sources: [{ id: sourceId, digest: textHash(fenced) }] },
    'python scripts/ledger.py --dry-run',
  );
  expect(result[0]?.guidance).toBe('python scripts/ledger.py --dry-run');
  expect(result[0]?.guidanceExcerpt).toEqual({ startLine: 3, endLine: 3 });
  const secret = fenced + '\npassword: private_example';
  expect(
    projectSkillReview(
      [{ ...receipt, content: secret }],
      { ...model, sources: [{ id: sourceId, digest: textHash(secret) }] },
      'ledger.py',
    )[0]?.guidance,
  ).toBeUndefined();
});
