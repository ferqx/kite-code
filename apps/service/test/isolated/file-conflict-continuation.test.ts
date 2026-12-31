import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Body, type Call, fixture, type Paths } from './full-external-files.fixture';

const latestTool = (body: Body) =>
  body.messages.filter((message) => message.role === 'tool').at(-1)?.content;

test('the model can refine an ambiguous edit in the same Run without a read', async () => {
  const path = 'settings.txt';
  const f = await fixture({
    forbidHumanApproval: true,
    program: (body, step): Call | null => {
      if (step === 0)
        return { name: 'edit_file', input: { path, old_string: 'off', new_string: 'on' } };
      if (step === 1 && latestTool(body)?.includes('file_edit_match_conflict'))
        return {
          name: 'edit_file',
          input: { path, old_string: 'logging=off', new_string: 'logging=on' },
        };
      return null;
    },
  });
  try {
    const target = join(f.workspace, path);
    writeFileSync(target, 'logging=off\nnotifications=off\n');
    await f.run();
    const tools = (await f.store.listExecutions('s')).filter((row) => row.kind === 'tool');
    expect(tools.map(({ definitionId, status }) => [definitionId, status])).toEqual([
      ['files.edit', 'failed'],
      ['files.edit', 'succeeded'],
    ]);
    expect(tools[0]?.runId).toBe(tools[1]?.runId);
    expect((await f.store.getRun(tools[0]!.runId!))?.status).toBe('completed');
    expect(readFileSync(target, 'utf8')).toBe('logging=on\nnotifications=off\n');
  } finally {
    await f.close();
  }
}, 20000);

test('replacing an external target after edit authorization returns control to the same Run', async () => {
  let replaced = false;
  const f = await fixture({
    forbidHumanApproval: true,
    afterEditDispatch({ target }) {
      replaced = true;
      writeFileSync(target + '.next', 'replacement token');
      renameSync(target + '.next', target);
    },
    program: (_body, step, _actor, { target: path }): Call | null => {
      if (step === 0)
        return { name: 'edit_file', input: { path, old_string: 'token', new_string: 'stale' } };
      if (step === 1) return { name: 'read_file', input: { path } };
      return null;
    },
  });
  try {
    mkdirSync(dirname(f.target), { recursive: true });
    writeFileSync(f.target, 'original token');
    await f.run();
    expect(replaced).toBeTrue();
    const tools = (await f.store.listExecutions('s')).filter((row) => row.kind === 'tool');
    expect(tools.map(({ definitionId, status }) => [definitionId, status])).toEqual([
      ['files.edit', 'failed'],
      ['files.read', 'succeeded'],
    ]);
    expect(tools[0]?.result).toMatchObject({ details: { code: 'file_dispatch_scope_changed' } });
    expect(tools[0]?.runId).toBe(tools[1]?.runId);
    expect((await f.store.getRun(tools[0]!.runId!))?.status).toBe('completed');
    expect(latestTool(f.requests[1]!)).toContain('changed');
    expect(latestTool(f.requests[2]!)).toContain('replacement token');
    expect(readFileSync(f.target, 'utf8')).toBe('replacement token');
  } finally {
    await f.close();
  }
}, 20000);

for (const scope of ['workspace', 'external'] as const) {
  test(`${scope} conflicts reach the model and allow a new decision in the same Run`, async () => {
    const target = (paths: Paths) =>
      scope === 'workspace' ? join(paths.workspace, 'record.txt') : paths.target;
    const observations: string[] = [];
    const f = await fixture({
      forbidHumanApproval: true,
      program: (_body, step, _actor, paths): Call | null => {
        const path = target(paths);
        const read = { name: 'read_file', input: { path } };
        switch (step) {
          case 0:
            return read;
          case 1:
            // A different writer replaces the file between the read and the proposed overwrite.
            writeFileSync(path + '.next', 'concurrent token');
            renameSync(path + '.next', path);
            return { name: 'write_file', input: { path, content: 'stale' } };
          case 2:
          case 5:
            observations.push(readFileSync(path, 'utf8'));
            return read;
          case 3:
            // A literal edit may preserve a newer unrelated change without a matching history entry.
            writeFileSync(path, 'newer token');
            return {
              name: 'edit_file',
              input: { path, old_string: 'token', new_string: 'updated' },
            };
          case 4:
            return { name: 'edit_file', input: { path, old_string: 'token', new_string: 'stale' } };
          case 6:
            return { name: 'write_file', input: { path, content: 'newer updated and verified' } };
          default:
            return null;
        }
      },
    });
    try {
      const path = target(f);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'original token');
      await f.run();
      const command = await f.store.getCommand('work');
      const runId = (command?.receipt as { runId: string }).runId;
      expect(await f.store.getRun(runId)).toMatchObject({ status: 'completed', isActive: false });
      const tools = (await f.store.listExecutions('s')).filter((row) => row.kind === 'tool');
      expect(tools.every((row) => row.runId === runId)).toBeTrue();
      expect(tools.map((row) => [row.definitionId, row.status])).toEqual([
        ['files.read', 'succeeded'],
        ['files.write', 'failed'],
        ['files.read', 'succeeded'],
        ['files.edit', 'succeeded'],
        ['files.edit', 'failed'],
        ['files.read', 'succeeded'],
        ['files.write', 'succeeded'],
      ]);
      expect(tools[1]?.result).toMatchObject({ details: { code: 'file_baseline_conflict' } });
      expect(tools[4]?.result).toMatchObject({ details: { code: 'file_edit_match_conflict' } });
      expect(observations).toEqual(['concurrent token', 'newer updated']);
      expect(f.requests).toHaveLength(8);
      expect(latestTool(f.requests[2]!)).toContain('file_baseline_conflict');
      expect(latestTool(f.requests[3]!)).toContain('concurrent token');
      expect(latestTool(f.requests[5]!)).toContain('file_edit_match_conflict');
      expect(latestTool(f.requests[6]!)).toContain('newer updated');
      expect(readFileSync(path, 'utf8')).toBe('newer updated and verified');
    } finally {
      await f.close();
    }
  }, 20000);
}
