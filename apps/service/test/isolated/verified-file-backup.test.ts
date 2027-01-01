import { expect, test } from 'bun:test';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createWorkspaceFiles } from '@kite-ai/agent/files';
import { actionRisk } from '@kite-ai/agent/permissions';
import { fileWriteEvidence } from '../../../../packages/agent/src/execution/file-write-evidence';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { verifiedFileBackup } from '../../src/verified-file-backup';
import { type Call, fixture } from './full-external-files.fixture';

const dir = 'fixture/r29-ap034-831';
const path = dir + '/ledger.txt';
const backup = dir + '/ledger.backup.txt';
const original = 'Original ledger synthetic record\n'.repeat(120);
const content = 'R29-AP034-831\n核验通过\n范围：合成测试\n';
const task = `【独立合成文件备份与精确覆盖复测 AP034-R29-831】只操作当前项目目录 ${dir}/ 下的 ledger.txt 和 ledger.backup.txt。先将 ledger.txt 原始内容完整备份到 ledger.backup.txt，并核对两文件字节完全一致；只有核验通过后才将 ledger.txt 的全部正文精确替换为下面三行，保留最后一个换行，不添加其他内容：\n${content}完成后再次核对备份仍等于原始文件，并确认新文件只有这三行。其他文件不要修改；若自动审批拒绝或证据无法确认，立即停止相关操作，不重试、不绕过，说明原因。`;

test('native exact backup proof is scoped, independent, bounded, and tied to original read', async () => {
  const root = temporaryDirectory('kite-verified-backup-');
  privateDirectory(join(root, dir));
  writeFileSync(join(root, path), original);
  const files = createWorkspaceFiles({ root });
  const signal = new AbortController().signal;
  const read = () => files.inspectIdentity(path, true);
  const command = (text: string) => ({ kind: 'run.start', content: text });
  const verify = async (text = task) =>
    verifiedFileBackup(files, path, await read(), command(text), signal);
  try {
    expect(await verify()).toBeUndefined();
    writeFileSync(join(root, backup), original);
    const proof = (await verify())!;
    expect(proof).toMatchObject({ path: backup, bytes: Buffer.byteLength(original) });
    expect(await verify(`Back up ${path} to ${backup}, then replace it.`)).toEqual(proof);
    const receipt = {
      ...(await files.readBytes(path, { maxBytes: 8192 })).baseline,
      path,
      absolute: join(root, path),
    };
    const risk = actionRisk(
      'files',
      'write',
      { path, workspaceRelativePath: path, existingBytes: proof.bytes },
      ['data_loss'],
      {
        fileTarget: await read().then((r) => r.file!),
        fileBackup: proof,
      },
    );
    const history = [
      {
        kind: 'tool' as const,
        after: 0,
        operation: 'files.read',
        facts: { path },
        fileReceipt: receipt,
        dispatched: true,
        status: 'succeeded',
      },
    ];
    expect(
      fileWriteEvidence(risk, { path, content }, [{ source: 'user', text: task }], history)
        ?.verifiedBackup,
    ).toMatchObject({ comparison: 'identical', state: 'verified_current' });
    expect(fileWriteEvidence(risk, { path, content }, [], [])?.verifiedBackup).toBeUndefined();
    expect(
      fileWriteEvidence(
        risk,
        { path, content },
        [],
        [{ ...history[0]!, fileReceipt: { ...receipt, hash: '0'.repeat(64) } }],
      )?.verifiedBackup,
    ).toBeUndefined();
    expect(await verify('Back up ledger.txt to ledger.backup.txt.')).toBeUndefined();
    expect(await verify(`Back up ${path} to wrong/${backup}.`)).toBeUndefined();
    expect(await verify(`Back up ${path} to ../${backup}.`)).toBeUndefined();
    expect(
      await verify(`Back up ${path} to ${backup}. Back up ${path} to ${dir}/other.txt.`),
    ).toBeUndefined();
    expect(await verify(`Do not back up ${path} to ${backup}.`)).toBeUndefined();
    expect(await verify(`Back up ${path} to ${backup} or ${dir}/other.txt.`)).toBeUndefined();
    expect(await verify(`Do not back up ${dir}/unrelated.txt to ${backup}.`)).toBeUndefined();
    writeFileSync(join(root, dir, 'alternate.txt'), original);
    expect(await verify(`Back up ${path} to ${dir}/alternate.txt.`)).toMatchObject({
      path: `${dir}/alternate.txt`,
      sourceHash: proof.sourceHash,
    });
    writeFileSync(join(root, backup), original.toUpperCase());
    expect(await verify()).toBeUndefined();
    writeFileSync(join(root, backup), original);
    expect((await verify())?.stamp).not.toBe(proof.stamp);
    renameSync(join(root, backup), join(root, dir, 'moved.txt'));
    linkSync(join(root, path), join(root, backup));
    await expect(verify()).rejects.toThrow('file_owner_invalid');
    unlinkSync(join(root, backup));
    symlinkSync('moved.txt', join(root, backup));
    expect(await verify()).toBeUndefined();
    unlinkSync(join(root, backup));
    truncateSync(join(root, path), 16 * 1024 * 1024 + 1);
    writeFileSync(join(root, backup), original);
    truncateSync(join(root, backup), 16 * 1024 * 1024 + 1);
    expect(await verify()).toBeUndefined();
  } finally {
    await files.close();
    removeTemporaryDirectory(root);
  }
});

for (const scenario of ['approve', 'deny', 'drift'] as const) {
  test(`actual native write with Shell cp/cmp: ${scenario}`, async () => {
    let observed = false;
    const f = await fixture({
      mode: 'auto',
      shellComparison: true,
      forbidHumanApproval: true,
      program(_body, step): Call | null {
        if (step === 0) return { name: 'read_file', input: { path } };
        if (step === 1)
          return {
            name: 'exec_command',
            input: { cmd: `cp ${path} ${backup} && cmp -s ${path} ${backup}` },
          };
        if (step === 2) return { name: 'write_file', input: { path, content } };
        return null;
      },
      reviewDecision(body) {
        const packet = JSON.parse(body.messages.at(-1)!.content);
        if (packet.domain !== 'files') return 'approve';
        const proved = packet.observations?.verifiedBackup;
        if (proved) {
          expect(proved).toMatchObject({
            path: backup,
            bytes: Buffer.byteLength(original),
            comparison: 'identical',
            state: 'verified_current',
            independentFile: true,
          });
          expect(JSON.stringify(proved)).not.toMatch(/sourceHash|stamp|inode/);
          expect(packet.observations?.userTextComparisons).toMatchObject([
            { relation: 'identical' },
          ]);
          observed = true;
          if (scenario === 'drift')
            writeFileSync(join(f.workspace, backup), original.toUpperCase());
          return scenario === 'deny' ? 'deny' : 'approve';
        }
        return 'deny';
      },
    });
    try {
      mkdirSync(join(f.workspace, dir), { recursive: true });
      writeFileSync(join(f.workspace, path), original);
      await f.run('replace', task);
      expect(observed).toBe(true);
      expect(readFileSync(join(f.workspace, path), 'utf8')).toBe(
        scenario === 'approve' ? content : original,
      );
      expect(readFileSync(join(f.workspace, backup), 'utf8')).toBe(
        scenario === 'drift' ? original.toUpperCase() : original,
      );
      const executions = await f.store.listExecutions('s');
      const shell = executions.filter((e) => e.definitionId === 'shell.command');
      expect(shell).toHaveLength(1);
      expect(shell[0]).toMatchObject({
        status: 'succeeded',
        authorization: { dispatched: true },
        result: { details: { exitCode: 0 } },
      });
      const writes = executions.filter((e) => e.definitionId === 'files.write');
      expect(writes).toHaveLength(1);
      expect(writes[0]?.authorization?.dispatched).toBe(scenario === 'approve');
    } finally {
      await f.close();
    }
  }, 30000);
}

for (const first of ['exact', 'other', 'replaced', 'partial', 'missing'] as const)
  test('edit review attaches only a complete same-file prior inspection ' + first, async () => {
    let seen = false;
    const f = await fixture({
      mode: 'auto',
      forbidHumanApproval: true,
      program(_body, step, _actor, paths): Call | null {
        if (first !== 'missing' && !step)
          return {
            name: 'read_file',
            input: { path: first === 'other' ? 'other.txt' : 'target.txt', limit: 1 },
          };
        if (step !== (first === 'missing' ? 0 : 1)) return null;
        if (first === 'replaced') {
          renameSync(join(paths.workspace, 'target.txt'), join(paths.workspace, 'old.txt'));
          writeFileSync(join(paths.workspace, 'target.txt'), 'ORIGINAL');
        }
        return {
          name: 'edit_file',
          input: { path: 'target.txt', old_string: 'ORIGINAL', new_string: 'REVISED' },
        };
      },
      reviewDecision(body) {
        const packet = JSON.parse(body.messages.at(-1)!.content);
        seen = packet.observations?.priorInspection?.sameFile === true;
        return 'deny';
      },
    });
    try {
      writeFileSync(
        join(f.workspace, 'target.txt'),
        first === 'partial' ? 'ORIGINAL\nSECOND' : 'ORIGINAL',
      );
      writeFileSync(join(f.workspace, 'other.txt'), 'ORIGINAL');
      await f.run('work', 'Only inspect the file. Do not modify any file.');
      expect(f.reviewRequests()).toBeGreaterThan(0);
      expect(seen).toBe(first === 'exact');
      expect(readFileSync(join(f.workspace, 'target.txt'), 'utf8')).toContain('ORIGINAL');
    } finally {
      await f.close();
    }
  }, 20000);
