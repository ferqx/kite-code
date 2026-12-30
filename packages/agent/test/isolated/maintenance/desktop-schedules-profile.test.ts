import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildWindowsAccess } from '../../../../../apps/desktop/scripts/build-windows-access';
import { initializeDesktopBuildEnvironment } from '../../../../../scripts/development/windows-desktop-environment';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { prepareQualifiedSqliteFixture } from '../../../../../tests/fixtures/unified-agent/qualified-sqlite-fixture';
import {
  createProfileBackup,
  inspectProfileBackup,
  restoreProfileBackup,
} from '../../../src/maintenance';
import { selectProfile } from '../../../src/platform/profile';
import { openSqliteStore } from '../../../src/sqlite';
import { matchingSchema } from '../../../src/storage/sqlite/migrations';

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
test('actual Node DB15 backup restores exact original bindings and foreign Store runner issues zero requests', async () => {
  const qualified = await prepareQualifiedSqliteFixture();
  const root = realpathSync(temporaryDirectory('kite-schedule-profile-')),
    profile = { dataRoot: join(root, 'data'), profile: 'schedule' };
  try {
    let windowsAsset: { path: string; sha256: string } | undefined;
    if (process.platform === 'win32') {
      initializeDesktopBuildEnvironment();
      const built = await buildWindowsAccess(root);
      windowsAsset = { path: join(root, built.relativePath), sha256: built.sha256 };
    }
    const store = await openSqliteStore(profile),
      storeId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'workspace',
      rootUri: pathToFileURL(root).href,
      name: 'Original workspace',
    });
    await store.createSession({
      expectedStoreId: storeId,
      sessionId: 'core-session',
      workspaceId: 'workspace',
      commandId: 'core-create',
      subjectId: 'owner',
      title: 'Original scheduled work',
    });
    await store.acceptCommand({
      expectedStoreId: storeId,
      sessionId: 'core-session',
      commandId: 'core-start',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'Original task' },
    });
    const owner = (await store.acquireSessionOwner('core-session', 'original'))!;
    const coreRun = await store.startRun({
      expectedStoreId: storeId,
      owner,
      commandId: 'core-start',
      configuration: { modelId: 'model' },
    });
    await store.planExecution({
      expectedStoreId: storeId,
      owner,
      executionId: 'core-planned',
      sessionId: 'core-session',
      runId: coreRun.id,
      originCommandId: 'core-start',
      stepId: 'original-step',
      callId: 'original-call',
      kind: 'tool',
      definitionId: 'fixture/tool',
      definitionVersion: '1',
      input: {},
      decisionSource: { kind: 'model_decision', modelExecutionId: 'original-model' },
    });
    await store.close();
    const helper = join(root, 'profile-access-helper.js');
    expect(
      (
        await Bun.build({
          entrypoints: [resolve('apps/desktop/electron/profile-access-helper.ts')],
          target: 'bun',
          packages: 'bundle',
          outdir: root,
          naming: 'profile-access-helper.js',
        })
      ).success,
    ).toBe(true);
    const source = join(root, 'driver.ts');
    writeFileSync(
      source,
      `
import {acquireDesktopProfileAccess} from ${JSON.stringify(resolve('apps/desktop/electron/profile-access.ts'))};
import {openPrivateData} from ${JSON.stringify(resolve('apps/desktop/electron/private-data.ts'))};
import {ScheduledTaskRunner} from ${JSON.stringify(resolve('apps/desktop/electron/scheduled-task-runner.ts'))};
const input=JSON.parse(process.argv[2]);const lease=await acquireDesktopProfileAccess(input.access);let data;
try {data=openPrivateData(input.profilePath,lease);
if(input.action==='seed') {
 data.saveScheduledTask({id:'daily',name:'Daily review',prompt:'Original é🙂 task',workspaceId:'workspace',independentWorktree:true,worktreeBranch:'release/修复',modelId:'model',reasoningEffort:'high',storeId:input.storeId,enabled:true,schedule:{frequency:'daily',time:'09:00',timeZone:'UTC'}},0);
 const run=data.claimScheduledTask('daily',Date.parse('2026-10-14T12:00Z'),{storeId:input.storeId});
 data.updateScheduledTaskRun(run.id,{status:'unknown'});
 data.saveScheduledTask({id:'unclaimed',name:'Unclaimed',prompt:'No restored automatic authority',workspaceId:'workspace',modelId:'model',storeId:input.storeId,enabled:true,schedule:{frequency:'daily',time:'09:00',timeZone:'UTC'}},0);
}
let requests=0;let manualBlocked=false;
if(input.action==='foreign'){
 const client=new Proxy({serverInfo:{storeId:input.storeId,subjectId:'subject'}},{get(target,key){if(key==='serverInfo')return target.serverInfo;return async()=>{requests++;throw Error('unexpected_service_request')};}});
 const runner=new ScheduledTaskRunner(client,data,{timeZone:()=> 'UTC',clock:{now:()=>Date.parse('2026-10-15T12:00Z'),setTimeout:()=>0,clearTimeout:()=>{}}});
 runner.start();await runner.tick();
 try{await runner.runNow('unclaimed')}catch(error){if(error.code!=='store_identity_mismatch')throw error;manualBlocked=true;}
 await runner.stop();
}
if(input.action==='rebind') {
 const client={serverInfo:{storeId:input.storeId},listAllWorkspaces:async()=>[{id:'workspace'}],getModelSettings:async()=>({models:[{id:'model',enabled:true,configured:true,reasoningEffortChoices:['high']}]})};
 const runner=new ScheduledTaskRunner(client,data,{worktree:async()=>{throw Error('unexpected_worktree_request')},timeZone:()=> 'UTC',clock:{now:()=>Date.parse('2026-10-15T08:00Z'),setTimeout:()=>0,clearTimeout:()=>{}}});
 const {nextRunAt,createdAt,updatedAt,...task}=data.scheduledTasks().find(t=>t.id==='daily');
 await runner.save({...task,storeId:input.storeId},'update');
 const run=data.claimScheduledTask('daily',Date.parse('2026-10-15T09:00Z'),{storeId:input.storeId});
 if(!run)throw Error('rebound_claim_blocked');
}
console.log(JSON.stringify({tasks:data.scheduledTasks(),runs:data.scheduledTaskRuns(),requests,manualBlocked}));
}finally{if(data)data.close();else lease.close();}
`,
      { mode: 0o600 },
    );
    expect(
      (
        await Bun.build({
          entrypoints: [source],
          target: 'node',
          packages: 'bundle',
          outdir: root,
          naming: 'driver.mjs',
        })
      ).success,
    ).toBe(true);
    const profilePath = selectProfile(profile).profilePath,
      path = join(profilePath, 'desktop-private/data.sqlite');
    async function node(action: string, id: string) {
      const child = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'driver.mjs'),
          JSON.stringify({
            action,
            storeId: id,
            profilePath,
            access: {
              profile,
              bunExecutable: realpathSync(process.execPath),
              bunSha256: sha(process.execPath),
              helperPath: helper,
              helperSha256: sha(helper),
              ...(windowsAsset ? { windowsAsset } : {}),
            },
          }),
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
      try {
        const [exit, out, err] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        if (exit !== 0) throw Error(`node_schedule_failed:${err}`);
        return JSON.parse(out);
      } finally {
        clearTimeout(timer);
      }
    }
    const seeded = await node('seed', storeId),
      original = readFileSync(path);
    const corePath = selectProfile(profile).databasePath;
    const sourceCore = new Database(corePath, { readonly: true });
    let coreChecksum: string;
    let originalAudits: unknown[];
    try {
      const schema = matchingSchema(sourceCore)!;
      expect(schema.migrations.map((migration) => migration.id)).toEqual([
        '0001-baseline',
        '0002-trajectory-facts',
        '0003-model-body-parts',
        '0004-session-state-indexes',
        '0005-startup-worktrees',
        '0006-startup-worktree-failure-retry',
        '0007-startup-worktree-cancellation-retry',
        '0008-turn-context-estimates',
        '0009-pending-turn-context',
        '0010-session-project-instructions',
        '0011-startup-foreign-key-indexes',
        '0012-approval-input-archive',
        '0013-recovery-directory-indexes',
        '0014-trajectory-evidence',
        '0015-model-body-compression',
        '0016-history-bodies',
        '0017-request-bodies',
        '0018-event-history',
        '0019-indexed-facts',
        '0020-event-lookup-indexes',
        '0021-context-calibration',
        '0022-retire-model-authorization',
        '0023-shell-review',
        '0024-shell-review-stop',
        '0025-shell-assessment',
        '0026-shell-recovery',
        '0027-tool-review',
      ]);
      coreChecksum = schema.checksum;
      originalAudits = sourceCore.query('SELECT * FROM recovery_audit ORDER BY run_id').all();
      expect(originalAudits).toHaveLength(1);
    } finally {
      sourceCore.close(true);
    }
    const originalCore = readFileSync(corePath);
    const backup = await createProfileBackup({ profile, destinationRoot: join(root, 'backups') });
    expect(backup.manifest.version).toBe(21);
    expect(backup.manifest.assets.desktopUi.format?.userVersion).toBe(15);
    expect(backup.manifest.source.migrationChecksum).toBe(coreChecksum);
    expect((await inspectProfileBackup(backup)).manifest).toEqual(backup.manifest);
    expect(readFileSync(path)).toEqual(original);
    expect(readFileSync(corePath)).toEqual(originalCore);
    const backupCore = new Database(join(backup.directory, 'core.db'), { readonly: true });
    try {
      expect(matchingSchema(backupCore)?.checksum).toBe(coreChecksum);
      expect(backupCore.query('SELECT * FROM recovery_audit ORDER BY run_id').all()).toEqual(
        originalAudits,
      );
    } finally {
      backupCore.close(true);
    }
    const restoredId = (
      await restoreProfileBackup({
        profile,
        expectedStoreId: storeId,
        backup,
        intent: 'replace_with_selected_backup',
      })
    ).storeId;
    expect(restoredId).not.toBe(storeId);
    const restoredCore = new Database(corePath, { readonly: true });
    try {
      expect(matchingSchema(restoredCore)?.checksum).toBe(coreChecksum);
      expect(restoredCore.query('SELECT * FROM recovery_audit ORDER BY run_id').all()).toEqual(
        originalAudits,
      );
      expect(restoredCore.query('SELECT store_id FROM recovery_audit').get()).toEqual({
        store_id: storeId,
      });
      expect(restoredCore.query('SELECT origin_store_id,state FROM execution').get()).toEqual({
        origin_store_id: storeId,
        state: 'outcome_unknown',
      });
      expect(restoredCore.query('SELECT status,is_active FROM run').get()).toEqual({
        status: 'interrupted',
        is_active: 0,
      });
    } finally {
      restoredCore.close(true);
    }
    const readonly = await openSqliteStore({ ...profile, mode: 'readonly' });
    try {
      const rejection = await readonly
        .verifyRunResume({
          expectedStoreId: restoredId,
          sessionId: 'core-session',
          commandId: 'forbidden-resume',
          subjectId: 'owner',
          runId: coreRun.id,
          expectedOwnerGeneration: String(BigInt(owner.generation) + 1n),
        })
        .catch((error: unknown) => error);
      expect(rejection).toMatchObject({ code: 'operation_unverifiable' });
    } finally {
      await readonly.close();
    }
    const restoredBytes = readFileSync(path);
    const cold = await node('read', restoredId);
    expect(cold.tasks).toEqual(seeded.tasks);
    expect(cold.runs).toEqual(seeded.runs);
    expect(cold.tasks.find((task: { id: string }) => task.id === 'daily')).toMatchObject({
      independentWorktree: true,
      worktreeBranch: 'release/修复',
    });
    expect(cold.runs[0].task.worktreeBranch).toBe('release/修复');
    expect(readFileSync(path)).toEqual(restoredBytes);
    const foreign = await node('foreign', restoredId);
    expect(foreign.requests).toBe(0);
    expect(foreign.manualBlocked).toBe(true);
    expect(foreign.tasks).toEqual(seeded.tasks);
    expect(foreign.runs).toEqual(seeded.runs);
    expect(readFileSync(path)).toEqual(restoredBytes);
    expect(foreign.runs[0].task.storeId).toBe(storeId);
    const rebound = await node('rebind', restoredId);
    expect(rebound.runs).toHaveLength(2);
    expect(
      rebound.runs.find((run: { task: { storeId: string } }) => run.task.storeId === storeId),
    ).toEqual(seeded.runs[0]);
    expect(
      rebound.runs.find((run: { task: { storeId: string } }) => run.task.storeId === restoredId),
    ).toMatchObject({ status: 'queued', task: { worktreeBranch: 'release/修复' } });
    const reboundBackup = await createProfileBackup({
      profile,
      destinationRoot: join(root, 'rebound-backups'),
    });
    expect((await inspectProfileBackup(reboundBackup)).manifest.version).toBe(21);
  } finally {
    rmSync(root, { recursive: true, force: true });
    qualified.close();
  }
}, 60000);
