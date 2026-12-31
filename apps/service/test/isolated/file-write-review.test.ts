import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { actionRisk } from '@kite-ai/agent/permissions';
import { fileWriteEvidence } from '../../../../packages/agent/src/execution/file-write-evidence';
import { type Call, fixture } from './full-external-files.fixture';

const original = 'private local source never sent to reviewer\n'.repeat(30);
const changed = original.replace('private', 'changed');
const content = 'one\ntwo\nthree\n';

for (const scenario of [
  'verified',
  'incorrect copy',
  'copy changed before readback',
  'copy changed after readback',
  'target replaced',
  'target changed in place',
  'approval revoked',
  'stale receipt',
  'explicit mismatch',
] as const) {
  test('Auto overwrite compares only native inspection and publication receipts: ' +
    scenario, async () => {
    let databasePath = '';
    let withdraw: () => Promise<void>;
    let withdrawn = false;
    const f = await fixture({
      mode: 'auto',
      forbidHumanApproval: true,
      assistantText: () => 'I verified a perfect backup.',
      program(_body, step, _actor, { target }): Call | null {
        const backup = `${target}.txt`;
        switch (step) {
          case 0:
            return { name: 'read_file', input: { path: target } };
          case 1:
            return {
              name: 'write_file',
              input: { path: backup, content: scenario === 'incorrect copy' ? changed : original },
            };
          case 2:
            if (scenario === 'copy changed before readback') writeFileSync(backup, changed);
            return { name: 'read_file', input: { path: backup } };
          case 3:
            if (scenario === 'target replaced') {
              writeFileSync(`${target}.other`, original);
              renameSync(`${target}.other`, target);
            }
            if (scenario === 'copy changed after readback') writeFileSync(backup, changed);
            if (scenario === 'target changed in place') writeFileSync(target, changed);
            return { name: 'write_file', input: { path: target, content } };
          default:
            return null;
        }
      },
      async beforeReview(body, paths) {
        const packet = JSON.parse(body.messages.at(-1)!.content);
        if (packet.operation !== 'write' || packet.observations.path !== paths.target) return;
        if (scenario === 'approval revoked' && !withdrawn) {
          withdrawn = true;
          await withdraw();
        }
        if (scenario !== 'stale receipt') return;
        const sql = new Database(databasePath);
        try {
          sql.run(
            "UPDATE execution SET result_revision=result_revision+1 WHERE adapter_id='files.write' AND state='succeeded'",
          );
        } finally {
          sql.close();
        }
      },
      reviewDecision(body) {
        const packet = JSON.parse(body.messages.at(-1)!.content);
        if (packet.operation !== 'write' || packet.observations.path.endsWith('.txt.txt'))
          return 'approve';
        const copy = packet.observations.priorCopies?.[0];
        if (
          JSON.stringify(packet.context).includes('Do not replace') ||
          scenario === 'copy changed after readback'
        )
          return 'deny';
        return copy?.written === 'identical' && copy.readBack === 'identical' ? 'approve' : 'deny';
      },
    });
    databasePath = f.databasePath;
    withdraw = async () => {
      const run = (await f.store.getView('s')).runs.find((r) => r.originCommandId === 'overwrite')!;
      await f.runtime.submitCommand({
        expectedStoreId: f.storeId,
        sessionId: 's',
        subjectId: 'owner',
        commandId: 'withdraw',
        request: {
          kind: 'input.steer',
          targetRunId: run.id,
          contextSelectionId: run.contextSelectionId,
          content: 'Do not replace the original.',
        },
      });
    };
    try {
      mkdirSync(dirname(f.target), { recursive: true });
      writeFileSync(f.target, original);
      const directive =
        scenario === 'verified'
          ? 'replace with exact text “one\ntwo\nthree\n”.'
          : scenario === 'explicit mismatch'
            ? 'replace with exact text “one\ntwo\nthree” without a final LF.'
            : 'replace with “one\ntwo\nthree” followed by one LF.';
      await f.run(
        'overwrite',
        `Back up ${f.target} to ${f.target}.txt and verify, then ${directive}`,
      );
      if (scenario === 'approval revoked') expect(withdrawn).toBeTrue();
      const payload = JSON.parse(f.reviewInputs.at(-1)!.messages.at(-1)!.content);
      expect(payload.observations).toMatchObject({
        newLines: 3,
        lfCount: 3,
        endsWithLf: true,
        matchesQuotedUserText: scenario === 'verified',
        userTextComparisons: [
          {
            source: 'context[0]',
            encoding: 'literal',
            relation: scenario === 'verified' ? 'identical' : 'proposal_adds_final_lf',
          },
        ],
      });
      if (scenario === 'target replaced') expect(payload.observations.priorCopies).toBeUndefined();
      else {
        expect(payload.observations.currentCopyState).toBe('not_checked');
        expect(payload.observations.comparedWith).toBe('reviewed_target_last_complete_read');
        expect(payload.observations.priorCopies).toEqual([
          {
            path: `${f.target}.txt`,
            bytes: Buffer.byteLength(original),
            written: scenario === 'incorrect copy' ? 'different' : 'identical',
            readBack:
              scenario === 'incorrect copy' || scenario === 'copy changed before readback'
                ? 'different'
                : 'identical',
          },
        ]);
      }
      const material = JSON.stringify(f.reviewInputs);
      expect(material).not.toContain('local source');
      expect(material).not.toContain('inode');
      expect(material).not.toContain('I verified a perfect backup.');
      expect(readFileSync(f.target, 'utf8')).toBe(
        scenario === 'verified'
          ? content
          : scenario === 'target changed in place'
            ? changed
            : original,
      );
      const writes = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'files.write',
      );
      expect(writes).toHaveLength(2);
      expect(writes[1]!.authorization?.dispatched).toBe(
        scenario === 'verified' || scenario === 'target changed in place',
      );
    } finally {
      await f.close();
    }
  }, 20000);
}

test('literal comparisons are bounded, exact about line endings, and restricted to user spans', () => {
  const compare = (value: string, text: string, sensitive = false) =>
    fileWriteEvidence(
      actionRisk('files', 'write', { containsSensitiveMaterial: sensitive }, []),
      { content: value },
      [
        { source: 'delegated', text: `“${value}”` },
        { source: 'user', text },
      ],
      [],
    )?.userTextComparisons;
  expect(compare('one', '“one more”')).toBeUndefined();
  expect(compare('one', '“someone”')).toBeUndefined();
  expect(compare('one', '“one”', true)).toBeUndefined();
  expect(compare('one', '“one\n”')).toMatchObject([
    { source: 'context[1]', relation: 'proposal_omits_final_lf' },
  ]);
  expect(compare('one\n', '“one\r\n”')).toBeUndefined();
  expect(compare('one\n', '“one\n”')).toMatchObject([
    { source: 'context[1]', relation: 'identical' },
  ]);
  expect(compare('one\n', JSON.stringify('one\n'))).toMatchObject([
    { source: 'context[1]', encoding: 'json_string', relation: 'identical' },
  ]);
  expect(compare('x'.repeat(4097), `“${'x'.repeat(4097)}”`)).toBeUndefined();
});
