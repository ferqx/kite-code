import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Call, fixture } from './full-external-files.fixture';

const path = 'fixture/source.txt';
const backup = 'fixture/copy.txt';
const original = 'private source material for copy.\n'.repeat(30);
const replacement = 'alpha\nbeta\ngamma\n';

for (const scenario of [
  'complete',
  'absolute',
  'mixed',
  'new inode',
  'partial read',
  'wrong copy',
  'foreign prefix',
  'partial copy',
] as const) {
  test(`Auto workspace overwrite ties the copy to the inspected source: ${scenario}`, async () => {
    const f = await fixture({
      mode: 'auto',
      forbidHumanApproval: true,
      program(_body, step, _actor, { workspace }): Call | null {
        const useAbsolute = scenario === 'absolute' || scenario === 'mixed';
        const source = useAbsolute ? join(workspace, path) : path;
        if (step === 0) return { name: 'read_file', input: { path: source } };
        if (step === 1)
          return {
            name: 'write_file',
            input: {
              path: useAbsolute ? join(workspace, backup) : backup,
              content: scenario === 'wrong copy' ? original.toUpperCase() : original,
            },
          };
        if (step === 2)
          return {
            name: 'read_file',
            input: { path: scenario === 'absolute' ? join(workspace, backup) : backup },
          };
        if (step === 3 && scenario === 'partial read')
          return { name: 'read_file', input: { path, limit: 1 } };
        if (step === 3 && scenario === 'partial copy')
          return { name: 'read_file', input: { path: join(workspace, backup), limit: 1 } };
        if (step !== (scenario === 'partial read' || scenario === 'partial copy' ? 4 : 3))
          return null;
        if (scenario === 'new inode') {
          writeFileSync(join(workspace, 'swap.txt'), original);
          renameSync(join(workspace, 'swap.txt'), join(workspace, path));
        }
        return {
          name: 'write_file',
          input: { path: scenario === 'absolute' ? source : path, content: replacement },
        };
      },
      reviewDecision(body) {
        const { observations } = JSON.parse(body.messages.at(-1)!.content);
        return observations.priorCopies?.[0]?.readBack === 'identical' ? 'approve' : 'deny';
      },
    });
    try {
      mkdirSync(join(f.workspace, 'fixture'));
      const file = join(f.workspace, path);
      writeFileSync(file, original);
      await f.run(
        'replace',
        `Back up ${path} to ${scenario === 'foreign prefix' ? `other/${backup}` : backup}, read the copy to verify, then replace the original with exact text “${replacement}”.`,
      );
      expect(f.reviewInputs).toHaveLength(1);
      const { observations } = JSON.parse(f.reviewInputs[0]!.messages.at(-1)!.content);
      expect(observations).toMatchObject({
        path: scenario === 'absolute' ? file : path,
        existingBytes: Buffer.byteLength(original),
        workspaceRelativePath: path,
      });
      if (['new inode', 'partial read', 'foreign prefix', 'partial copy'].includes(scenario))
        expect(observations.priorCopies).toBeUndefined();
      else {
        const verdict = scenario === 'wrong copy' ? 'different' : 'identical';
        expect(observations.priorCopies).toEqual([
          { path: backup, bytes: Buffer.byteLength(original), written: verdict, readBack: verdict },
        ]);
      }
      expect(JSON.stringify(f.reviewInputs)).not.toContain('private source material');
      expect(JSON.stringify(f.reviewInputs)).not.toContain('inode');
      expect(readFileSync(file, 'utf8')).toBe(
        ['complete', 'mixed', 'absolute'].includes(scenario) ? replacement : original,
      );
      const writes = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'files.write',
      );
      expect(writes).toHaveLength(2);
      expect(writes[1]?.authorization?.dispatched).toBe(
        ['complete', 'mixed', 'absolute'].includes(scenario),
      );
    } finally {
      await f.close();
    }
  }, 20000);
}
