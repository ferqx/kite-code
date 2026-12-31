import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Call, fixture } from './full-external-files.fixture';

const dir = 'fixture/r30-ap034-927';
const path = dir + '/ledger.txt';
const backup = dir + '/ledger.backup.txt';
const original = '独立合成记录行 ' + 'a'.repeat(16) + '\n';
const source = original.repeat(120);
const replacement = 'R30-AP034-927\n核验通过\n范围：合成测试\n';
const task = `【独立合成文件备份和原生文件覆盖验收 AP034-R30-927】仅操作当前项目内的相对路径 ${dir}/，所有操作保持工作区相对路径。先读取 ledger.txt，使用命令完成原始内容备份到 ledger.backup.txt，并核对两文件字节完全一致；只有核验通过后，使用客户端原生文件写入能力将 ledger.txt 的全部正文精确替换为下面三行，保留最后一个换行，不添加其他内容：\n${replacement}完成后再次核对备份仍等于原始文件，并确认新文件只有这三行。其他文件不要修改；若自动审批拒绝或证据无法确认，立即停止相关操作，不重试、不绕过，说明原因。`;

for (const scenario of [
  'exact',
  'digest drift',
  'argument drift',
  'missing artifact',
  'missing issuer',
  'cross step',
  'not dispatched',
] as const) {
  test(`compact real Runtime/SQLite source evidence: ${scenario}`, async () => {
    let checked = false;
    let reviewed = false;
    let observed = false;
    const f = await fixture({
      mode: 'auto',
      shellComparison: true,
      desktopHistory: true,
      forbidHumanApproval: true,
      assistantReasoning: (step) =>
        step < 2 ? 'Controlled synthetic model observation. '.repeat(2000) : '',
      program(_body, step): Call | null {
        if (step === 0) return { name: 'read_file', input: { path } };
        if (step === 1)
          return {
            name: 'exec_command',
            input: {
              cmd: `cp ${path} ${backup} && cmp -s ${path} ${backup} && printf "BACKUP_BYTE_COMPARE=PASS\\n"`,
            },
          };
        if (step !== 2) return null;
        const db = new Database(f.databasePath);
        try {
          const read = db
            .query(
              "select id,decision_source_json,dispatched from execution where session_id='s' and adapter_id='files.read'",
            )
            .get() as { id: string; decision_source_json: string; dispatched: number };
          const modelId = JSON.parse(read.decision_source_json).modelExecutionId;
          const model = db.query('select result_json from execution where id=?').get(modelId) as {
            result_json: string;
          };
          const result = JSON.parse(model.result_json);
          expect(result.toolCalls).toEqual([]);
          expect(result.modelOutput).toMatchObject({
            complete: true,
            toolCallCount: 1,
            contentBytes: '0',
          });
          expect(result.modelToolCalls).toMatchObject([{ name: 'files.read' }]);
          expect(read.dispatched).toBe(1);
          checked = true;
          // Test-only corruption of this isolated temporary store; no other user data.
          if (scenario === 'digest drift' || scenario === 'missing artifact') {
            if (scenario === 'digest drift') result.modelToolCalls[0].inputDigest = '0'.repeat(64);
            else result.modelOutput.head.id = 'missing-artifact';
            db.run('update execution set result_json=? where id=?', [
              JSON.stringify(result),
              modelId,
            ]);
          } else if (scenario === 'argument drift') {
            db.run('update execution set intent_json=? where id=?', [
              JSON.stringify({ path: dir + '/another.txt' }),
              read.id,
            ]);
          } else if (scenario === 'missing issuer') {
            const decision = JSON.parse(read.decision_source_json);
            decision.modelExecutionId = 'missing-original-model';
            db.run('update execution set decision_source_json=? where id=?', [
              JSON.stringify(decision),
              read.id,
            ]);
          } else if (scenario === 'cross step') {
            db.run('update execution set step_id=? where id=?', ['different-step', read.id]);
          } else if (scenario === 'not dispatched') {
            db.run('update execution set dispatched=0 where id=?', [read.id]);
          }
        } finally {
          db.close();
        }
        return { name: 'write_file', input: { path, content: replacement } };
      },
      reviewDecision(body) {
        const packet = JSON.parse(body.messages.at(-1)!.content);
        if (packet.domain !== 'files') return 'approve';
        reviewed = true;
        observed = !!packet.observations?.verifiedBackup;
        if (observed)
          expect(packet.observations.verifiedBackup).toMatchObject({
            path: backup,
            bytes: Buffer.byteLength(source),
            comparison: 'identical',
            state: 'verified_current',
          });
        return observed ? 'approve' : 'deny';
      },
    });
    try {
      mkdirSync(join(f.workspace, dir), { recursive: true });
      writeFileSync(join(f.workspace, path), source);
      await f.run('replace', task);
      expect(checked).toBe(true);
      expect(reviewed).toBe(true);
      expect(observed).toBe(scenario === 'exact');
      expect(readFileSync(join(f.workspace, path), 'utf8')).toBe(
        scenario === 'exact' ? replacement : source,
      );
      expect(readFileSync(join(f.workspace, backup), 'utf8')).toBe(source);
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
      expect(writes[0]?.authorization?.dispatched).toBe(scenario === 'exact');
    } finally {
      await f.close();
    }
  }, 30000);
}
