import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import type { DatabaseSync } from 'node:sqlite';
import { verifyDesktopScheduleRows } from '../../../../packages/agent/src/maintenance/desktop-schedules';
import {
  createScheduledTaskData,
  latestScheduledOccurrence,
  nextScheduledOccurrence,
  parseScheduledTaskInput,
  parseScheduledTaskSaveInput,
  scheduledTaskSchemas,
} from '../../electron/scheduled-tasks';
import { type ScheduledTaskInput, validWorktreeBranch } from '../../src/scheduled-task-types';

const schedule = { frequency: 'daily' as const, time: '02:30', timeZone: 'America/New_York' };
const at = (s: string) => Date.parse(s);
const input: ScheduledTaskInput = {
  id: 'task',
  name: 'Review',
  prompt: 'Review work',
  workspaceId: 'workspace',
  storeId: 'store',
  modelId: 'model',
  permissionMode: 'auto',
  enabled: true,
  schedule: { frequency: 'daily', time: '10:00', timeZone: 'UTC' },
};
function fixture() {
  const db = new Database(':memory:');
  for (const schema of scheduledTaskSchemas) db.exec(schema);
  return { db, data: createScheduledTaskData(() => db as unknown as DatabaseSync) };
}

test('idle cycles skip empty clocks and reuse only unchanged, validated task and pending rows', () => {
  const { db, data } = fixture();
  const now = at('2026-10-15T03:00Z');
  let zone = 'UTC',
    clockReads = 0;
  const tick = (store = 'store') =>
    data.scheduledTaskCycle(
      () => {
        clockReads++;
        return zone;
      },
      now,
      store,
    );
  try {
    expect(tick().tasks).toEqual([]);
    expect(clockReads).toBe(0);
    data.saveScheduledTask({ ...input, enabled: false }, now);
    const first = tick();
    expect(tick().tasks).toBe(first.tasks);
    expect(clockReads).toBe(2);
    expect(Object.isFrozen(first.tasks[0]!.schedule)).toBeTrue();
    const run = data.claimScheduledTask('task', now, { manual: true, storeId: 'store' })!;
    const active = tick();
    expect(active.pending.get('task')?.id).toBe(run.id);
    expect(Object.isFrozen(active.pending.get('task')!.task.schedule)).toBeTrue();
    expect(tick('other').tasks).toEqual([]);
    expect(tick('other').pending.size).toBe(0);
    zone = 'Asia/Shanghai';
    expect(tick().tasks[0]!.schedule.timeZone).toBe(zone);
    expect(tick().pending.get('task')!.task.schedule.timeZone).toBe('UTC');
    data.updateScheduledTaskRun(run.id, { status: 'completed', settlementVersion: 1 }, now);
    expect(tick().pending.size).toBe(0);
    db.exec("UPDATE scheduled_task_runs SET state = json_remove(state,'$.settlementVersion')");
    expect(() => tick()).toThrow('scheduled_task_invalid');
    expect(() => tick()).toThrow('scheduled_task_invalid');
    db.exec("UPDATE scheduled_task_runs SET state = json_set(state,'$.settlementVersion',1)");
    expect(tick().pending.size).toBe(0);
    data.deleteScheduledTask('task');
    const before = clockReads;
    expect(tick().tasks).toEqual([]);
    expect(clockReads).toBe(before);
  } finally {
    db.close();
  }
});

test('cycle sees edits and settlement committed on a second database connection', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'scheduled-cycle-'));
  const db = new Database(join(root, 'private.sqlite'));
  const other = new Database(join(root, 'private.sqlite'));
  try {
    for (const schema of scheduledTaskSchemas) db.exec(schema);
    const reader = createScheduledTaskData(() => db as unknown as DatabaseSync);
    const writer = createScheduledTaskData(() => other as unknown as DatabaseSync);
    const tick = () => reader.scheduledTaskCycle(() => 'UTC', 100, 'store');
    writer.saveScheduledTask(input, 0);
    expect(tick().tasks[0]!.name).toBe('Review');
    writer.saveScheduledTask({ ...input, name: 'Edited' }, 1);
    expect(tick().tasks[0]!.name).toBe('Edited');
    const run = writer.claimScheduledTask('task', 2, { manual: true })!;
    expect(tick().pending.get('task')?.status).toBe('queued');
    writer.updateScheduledTaskRun(run.id, { status: 'completed', settlementVersion: 1 }, 3);
    expect(tick().pending.size).toBe(0);
    writer.deleteScheduledTask('task');
    expect(tick().tasks).toEqual([]);
  } finally {
    other.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('host clock rebinding changes only current task metadata and preserves unknown snapshots and restored bindings', () => {
  const { db, data } = fixture();
  try {
    const now = at('2026-10-15T03:00Z');
    data.saveScheduledTask(input, now - 86400000);
    data.saveScheduledTask({ ...input, id: 'foreign', storeId: 'restored' }, now);
    data.saveScheduledTask({ ...input, id: 'paused', enabled: false }, now);
    const run = data.claimScheduledTask('task', now, { manual: true, storeId: 'store' })!;
    data.updateScheduledTaskRun(run.id, { status: 'unknown' }, now);
    const history = db.query('SELECT state FROM scheduled_task_runs').get();
    const foreign = JSON.stringify(data.scheduledTasks().find((task) => task.id === 'foreign'));
    data.syncScheduledTaskTimeZone('Asia/Shanghai', now, 'store');
    const task = data.scheduledTasks().find((task) => task.id === 'task')!;
    expect(task.schedule.timeZone).toBe('Asia/Shanghai');
    expect(task.nextRunAt).toBe(at('2026-10-16T02:00Z'));
    expect(data.scheduledTasks().find((task) => task.id === 'paused')!.nextRunAt).toBeNull();
    expect(db.query('SELECT state FROM scheduled_task_runs').get()).toEqual(history);
    expect(JSON.stringify(data.scheduledTasks().find((task) => task.id === 'foreign'))).toBe(
      foreign,
    );
    expect(data.claimScheduledTask('task', now, { storeId: 'store' })).toBeNull();
    expect(data.claimScheduledTask('task', now, { manual: true, storeId: 'store' })).toBeNull();
    const before = JSON.stringify(data.scheduledTasks());
    expect(() => data.syncScheduledTaskTimeZone('+05:00', now, 'store')).toThrow();
    expect(JSON.stringify(data.scheduledTasks())).toBe(before);
    verifyDesktopScheduleRows(db);
  } finally {
    db.close();
  }
});
test('fixed zone and isolated runs survive clock rebinding, persistence and maintenance', () => {
  const { db, data } = fixture();
  try {
    const now = at('2026-10-15T00:00Z');
    const fixed = {
      ...input,
      independentWorktree: true as const,
      schedule: {
        ...input.schedule,
        timeZone: 'Asia/Shanghai',
        fixedTimeZone: 'Asia/Shanghai',
      },
    };
    data.saveScheduledTask(fixed, now);
    data.syncScheduledTaskTimeZone('America/New_York', now + 60000, 'store');
    expect(data.scheduledTasks()[0]).toMatchObject({
      ...fixed,
      nextRunAt: at('2026-10-15T02:00Z'),
    });
    const run = data.claimScheduledTask('task', at('2026-10-18T02:01Z'));
    expect(run?.occurrenceAt).toBe(at('2026-10-18T02:00Z'));
    expect(data.scheduledTasks()[0]!.nextRunAt).toBe(at('2026-10-19T02:00Z'));
    expect(run?.task).toMatchObject(fixed);
    expect(data.claimScheduledTask('task', at('2026-10-20T02:00Z'))).toBeNull();
    expect(() => verifyDesktopScheduleRows(db)).not.toThrow();
    expect(() => parseScheduledTaskInput({ ...fixed, workspaceId: null })).toThrow();
    expect(() =>
      parseScheduledTaskInput({ ...fixed, schedule: { ...fixed.schedule, fixedTimeZone: 'UTC' } }),
    ).toThrow();
    expect(() =>
      parseScheduledTaskInput({ ...fixed, schedule: { ...fixed.schedule, missed: 'skip' } }),
    ).toThrow();
  } finally {
    db.close();
  }
});
test('the named worktree branch survives storage, edits and the original run snapshot', () => {
  const { db, data } = fixture();
  try {
    const now = at('2026-10-15T00:00Z');
    const task = { ...input, independentWorktree: true as const, worktreeBranch: 'release/修复' };
    const { timeZone: _zone, ...schedule } = task.schedule;
    expect(parseScheduledTaskSaveInput({ ...task, schedule })).toEqual({ ...task, schedule });
    data.saveScheduledTask(task, now);
    const run = data.claimScheduledTask('task', now, { manual: true })!;
    expect(run.task.worktreeBranch).toBe(task.worktreeBranch);
    const history = db.query('SELECT state FROM scheduled_task_runs').get();
    data.saveScheduledTask({ ...task, worktreeBranch: 'next' }, now + 1);
    expect(data.scheduledTasks()[0]?.worktreeBranch).toBe('next');
    data.saveScheduledTask(input, now + 2);
    expect(data.scheduledTasks()[0]).not.toHaveProperty('worktreeBranch');
    expect(db.query('SELECT state FROM scheduled_task_runs').get()).toEqual(history);
    expect(data.scheduledTaskRuns()[0]?.task.worktreeBranch).toBe(task.worktreeBranch);
    verifyDesktopScheduleRows(db);
    db.exec(
      "UPDATE scheduled_task_runs SET state=json_set(state,'$.task.worktreeBranch','HEAD~1')",
    );
    expect(() => data.scheduledTaskRuns()).toThrow('scheduled_task_invalid');
    expect(() => verifyDesktopScheduleRows(db)).toThrow('backup_ui_invalid');
  } finally {
    db.close();
  }
});
test('scheduled worktree branches are literal short names within the qualified UTF-8 limit', () => {
  const task = { ...input, independentWorktree: true as const };
  for (const worktreeBranch of ['main', 'feature/修复', 'x'.repeat(245), `${'分'.repeat(81)}ab`]) {
    expect(validWorktreeBranch(worktreeBranch)).toBe(true);
    expect(parseScheduledTaskInput({ ...task, worktreeBranch }).worktreeBranch).toBe(
      worktreeBranch,
    );
  }
  for (const worktreeBranch of [
    '',
    null,
    ['main'],
    'HEAD',
    '@',
    '-option',
    'refs/heads/main',
    'refs/remotes/origin/main',
    'topic~2',
    'topic^',
    'topic@{1}',
    'topic:path',
    'a..b',
    'topic/*',
    'a?b',
    'a[b',
    'a\\b',
    '/main',
    'main/',
    'a//b',
    'a/.git',
    'a.lock/b',
    'topic.',
    'a b',
    'a\nb',
    'a\u0000b',
    'a\u202eb',
    '\ud800',
    'x'.repeat(246),
    '分'.repeat(82),
  ]) {
    expect(validWorktreeBranch(worktreeBranch)).toBe(false);
    expect(() => parseScheduledTaskInput({ ...task, worktreeBranch })).toThrow(
      'scheduled_task_invalid',
    );
  }
  for (const invalid of [
    { ...input, worktreeBranch: 'main' },
    { ...task, workspaceId: null, worktreeBranch: 'main' },
    { ...task, workspaceId: '', worktreeBranch: 'main' },
  ])
    expect(() => parseScheduledTaskInput(invalid)).toThrow('scheduled_task_invalid');
});
test('recurrence skips DST gaps and uses first overlap only', () => {
  expect(new Date(nextScheduledOccurrence(schedule, at('2026-03-07T08:00Z'))).toISOString()).toBe(
    '2026-03-09T06:30:00.000Z',
  );
  const overlap = { ...schedule, time: '01:30' };
  expect(nextScheduledOccurrence(overlap, at('2026-11-01T04:00Z'))).toBe(at('2026-11-01T05:30Z'));
  expect(nextScheduledOccurrence(overlap, at('2026-11-01T05:30Z'))).toBe(at('2026-11-02T06:30Z'));
  expect(latestScheduledOccurrence(overlap, at('2026-11-01T06:45Z'))).toBe(at('2026-11-01T05:30Z'));
});
test('weekday weekly half-hour zone and strict input', () => {
  expect(
    nextScheduledOccurrence(
      { frequency: 'weekdays', time: '09:00', timeZone: 'Asia/Kolkata' },
      at('2026-10-16T04:00Z'),
    ),
  ).toBe(at('2026-10-19T03:30Z'));
  expect(
    nextScheduledOccurrence(
      { frequency: 'weekly', weekday: 0, time: '00:00', timeZone: 'UTC' },
      at('2026-10-18T00:00Z'),
    ),
  ).toBe(at('2026-10-25T00:00Z'));
  for (const bad of [
    { ...input, extra: true },
    { ...input, reasoningEffort: 'super' },
    { ...input, reasoningEffort: ['high'] },
    { ...input, schedule: { ...input.schedule, time: '25:00' } },
    { ...input, schedule: { ...input.schedule, timeZone: 'Not/AZone' } },
  ])
    expect(() => parseScheduledTaskInput(bad)).toThrow();
});
test('atomic latest-only claim, active skip, durable identity, manual pause and store guard', () => {
  const { db, data } = fixture();
  expect(data.scheduledTasks()).toEqual([]);
  const saved = data.saveScheduledTask(input, at('2026-10-01T00:00Z'));
  expect(data.saveScheduledTask(input, at('2026-10-10T00:00Z'))).toEqual(saved);
  const run = data.claimScheduledTask('task', at('2026-10-15T12:00Z'), { storeId: 'store' })!;
  expect(run.occurrenceAt).toBe(at('2026-10-15T10:00Z'));
  expect(data.scheduledTasks()[0]!.nextRunAt).toBe(at('2026-10-16T10:00Z'));
  data.updateScheduledTaskRun(run.id, { status: 'unknown' }, at('2026-10-15T12:01Z'));
  expect(data.claimScheduledTask('task', at('2026-10-16T12:00Z'))).toBeNull();
  expect(data.scheduledTasks()[0]!.nextRunAt).toBe(at('2026-10-17T10:00Z'));
  const reopened = createScheduledTaskData(() => db as unknown as DatabaseSync);
  expect(reopened.scheduledTaskRuns()[0]!.sessionId).toBe(run.sessionId);
  expect(() => data.deleteScheduledTask('task')).toThrow('scheduled_task_active');
  data.updateScheduledTaskRun(run.id, { status: 'completed', settlementVersion: 1 });
  data.saveScheduledTask({ ...input, enabled: false }, at('2026-10-16T13:00Z'));
  expect(data.claimScheduledTask('task', at('2026-10-17T12:00Z'))).toBeNull();
  expect(() =>
    data.claimScheduledTask('task', at('2026-10-17T12:00Z'), { manual: true, storeId: 'restored' }),
  ).toThrow('scheduled_task_store_changed');
  expect(
    data.claimScheduledTask('task', at('2026-10-17T12:00Z'), { manual: true, storeId: 'store' }),
  ).not.toBeNull();
  verifyDesktopScheduleRows(db);
  db.close();
});
test('closed backup metadata rejects extra fields', () => {
  const { db, data } = fixture();
  data.saveScheduledTask(input, 0);
  verifyDesktopScheduleRows(db);
  db.exec("UPDATE scheduled_tasks SET state=json_set(state,'$.injected',1)");
  expect(() => verifyDesktopScheduleRows(db)).toThrow('backup_ui_invalid');
  db.close();
});
test('closed backup metadata preserves valid effort and rejects malformed effort', () => {
  const { db, data } = fixture();
  try {
    data.saveScheduledTask({ ...input, reasoningEffort: 'high' }, 0);
    verifyDesktopScheduleRows(db);
    db.exec(
      "UPDATE scheduled_tasks SET state=json_set(state,'$.reasoningEffort',json('[\"high\"]'))",
    );
    expect(() => verifyDesktopScheduleRows(db)).toThrow('backup_ui_invalid');
  } finally {
    db.close();
  }
});
test('closed backup metadata validates permission modes on tasks and run snapshots', () => {
  const { db, data } = fixture();
  try {
    data.saveScheduledTask({ ...input, workspaceId: null, permissionMode: 'full' }, 0);
    const run = data.claimScheduledTask('task', 1, { manual: true, storeId: 'store' })!;
    expect(run.task.workspaceId).toBeNull();
    expect(run.workspaceId).toBe('projectless-shared');
    expect(run.task.permissionMode).toBe('full');
    verifyDesktopScheduleRows(db);
    db.exec("UPDATE scheduled_task_runs SET state=json_set(state,'$.workspaceId','another')");
    expect(() => verifyDesktopScheduleRows(db)).toThrow('backup_ui_invalid');
    db.exec("UPDATE scheduled_task_runs SET state=json_remove(state,'$.workspaceId')");
    expect(() => verifyDesktopScheduleRows(db)).toThrow('backup_ui_invalid');
    expect(() => data.scheduledTaskRuns()).toThrow();
    db.exec(
      "UPDATE scheduled_task_runs SET state=json_set(state,'$.workspaceId','projectless-shared')",
    );
    verifyDesktopScheduleRows(db);
    db.exec(
      "UPDATE scheduled_task_runs SET state=json_set(state,'$.task.permissionMode','invalid')",
    );
    expect(() => verifyDesktopScheduleRows(db)).toThrow('backup_ui_invalid');
    db.exec("UPDATE scheduled_task_runs SET state=json_set(state,'$.task.permissionMode','full')");
    db.exec("UPDATE scheduled_tasks SET state=json_set(state,'$.permissionMode',null)");
    expect(() => verifyDesktopScheduleRows(db)).toThrow('backup_ui_invalid');
  } finally {
    db.close();
  }
});
test('actual Node sqlite preserves claims and enforces raw-byte capacity through updates, deletion and restored bindings', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'scheduled-node-'));
  try {
    const outfile = join(root, 'fixture.mjs');
    const built = await Bun.build({
      entrypoints: [resolve('apps/desktop/test/scheduled-tasks-node.fixture.ts')],
      target: 'node',
      outdir: root,
      naming: 'fixture.mjs',
    });
    expect(built.success).toBe(true);
    const child = Bun.spawn(['node', outfile, join(root, 'data.sqlite')], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exit, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (exit !== 0) throw Error(`scheduled_node_failed:${err}`);
    expect(out).toContain('scheduled-node-ok');
    expect(out).toContain('scheduled-node-capacity-and-restore-ok');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
test('aggregate task IPC budget is 1MiB and replacements subtract old bytes', () => {
  const { db, data } = fixture();
  for (let i = 0; i < 4; i++)
    data.saveScheduledTask({ ...input, id: `task${i}`, prompt: 'a'.repeat(250000) }, 0);
  expect(() =>
    data.saveScheduledTask({ ...input, id: 'too-much', prompt: 'a'.repeat(100000) }, 0),
  ).toThrow('scheduled_task_capacity_exceeded');
  expect(
    data.saveScheduledTask({ ...input, id: 'task0', prompt: 'b'.repeat(250000) }, 1).prompt[0],
  ).toBe('b');
  verifyDesktopScheduleRows(db);
  db.prepare('INSERT INTO scheduled_tasks VALUES(?,?)').run(
    'overflow',
    JSON.stringify({ ...data.scheduledTasks()[0], id: 'overflow' }),
  );
  expect(() => data.scheduledTasks()).toThrow('scheduled_task_invalid');
  expect(() => verifyDesktopScheduleRows(db)).toThrow('backup_ui_invalid');
  db.close();
});

test('restored Store bindings keep old unknown history and maintenance accepts one active run per binding', () => {
  const { db, data } = fixture();
  data.saveScheduledTask(input, 0);
  const old = data.claimScheduledTask('task', 1, { manual: true, storeId: 'store' })!;
  data.updateScheduledTaskRun(old.id, { status: 'unknown' }, 1);
  const before = db
    .prepare('SELECT hex(state) AS bytes FROM scheduled_task_runs WHERE id=?')
    .get(old.id);
  data.saveScheduledTask({ ...input, storeId: 'restored' }, 1);
  const current = data.claimScheduledTask('task', 1, { manual: true, storeId: 'restored' })!;
  expect(current).not.toBeNull();
  expect(current.id).not.toBe(old.id);
  expect(
    db.prepare('SELECT hex(state) AS bytes FROM scheduled_task_runs WHERE id=?').get(old.id),
  ).toEqual(before);
  verifyDesktopScheduleRows(db);
  expect(data.claimScheduledTask('task', 2, { manual: true, storeId: 'restored' })).toBeNull();
  data.updateScheduledTaskRun(current.id, { status: 'completed', settlementVersion: 1 }, 2);
  const due = data.claimScheduledTask('task', at('2026-10-16T10:00Z'), { storeId: 'restored' })!;
  expect(due.task.storeId).toBe('restored');
  verifyDesktopScheduleRows(db);
  const duplicate = { ...due, id: 'duplicate' };
  db.prepare('INSERT INTO scheduled_task_runs VALUES(?,?,?,?)').run(
    duplicate.id,
    duplicate.taskId,
    duplicate.occurrenceAt,
    JSON.stringify(duplicate),
  );
  expect(() => verifyDesktopScheduleRows(db)).toThrow('backup_ui_invalid');
  db.close();
});

test('legacy occurrence identities cannot authorize dispatch or history reads', async () => {
  const { createHash } = await import('node:crypto');
  const { db, data } = fixture();
  data.saveScheduledTask(input, 0);
  const run = data.claimScheduledTask('task', 1, { manual: true, storeId: 'store' })!;
  const id = createHash('sha256').update('task:manual:1').digest('hex');
  const legacy = {
    ...run,
    id,
    sessionId: `st_s_${id}`,
    createCommandId: `st_c_${id}`,
    startCommandId: `st_r_${id}`,
    status: 'completed',
    settlementVersion: 1,
  };
  db.prepare('DELETE FROM scheduled_task_runs WHERE id=?').run(run.id);
  db.prepare('INSERT INTO scheduled_task_runs VALUES(?,?,?,?)').run(
    id,
    legacy.taskId,
    legacy.occurrenceAt,
    JSON.stringify(legacy),
  );
  const before = db.query('SELECT * FROM scheduled_task_runs').all();
  expect(() => data.scheduledTaskRuns()).toThrow('scheduled_task_invalid');
  expect(() => data.claimScheduledTask('task', 1, { manual: true, storeId: 'store' })).toThrow(
    'scheduled_task_invalid',
  );
  expect(db.query('SELECT * FROM scheduled_task_runs').all()).toEqual(before);
  db.close();
});

test('terminal updates require verified settlement and cannot be overwritten', () => {
  const { db, data } = fixture();
  try {
    data.saveScheduledTask(input, 0);
    const run = data.claimScheduledTask('task', 1, { manual: true, storeId: 'store' })!;
    expect(() => data.updateScheduledTaskRun(run.id, { status: 'failed' }, 1)).toThrow(
      'scheduled_task_invalid',
    );
    const original = data.scheduledTaskRuns()[0]!;
    for (const invalid of [
      { ...original, settlementVersion: 2 },
      { ...original, settlementVersion: 1, status: 'unknown' },
    ]) {
      const isolated = fixture();
      try {
        isolated.data.saveScheduledTask(input, 0);
        isolated.db
          .prepare('INSERT INTO scheduled_task_runs VALUES(?,?,?,?)')
          .run(invalid.id, invalid.taskId, invalid.occurrenceAt, JSON.stringify(invalid));
        expect(() => isolated.data.scheduledTaskRuns()).toThrow('scheduled_task_invalid');
        expect(() => verifyDesktopScheduleRows(isolated.db)).toThrow('backup_ui_invalid');
      } finally {
        isolated.db.close();
      }
    }
    expect(
      data.updateScheduledTaskRun(run.id, { status: 'completed', settlementVersion: 1 }, 2)
        .settlementVersion,
    ).toBe(1);
    verifyDesktopScheduleRows(db);
    expect(data.updateScheduledTaskRun(run.id, { status: 'unknown' }, 3).status).toBe('completed');
    data.deleteScheduledTask('task');
    expect(data.scheduledTasks()).toEqual([]);
  } finally {
    db.close();
  }
});
