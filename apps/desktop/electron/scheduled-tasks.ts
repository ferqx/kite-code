import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { sharedProjectlessWorkspaceId } from '../src/native-projectless';
import {
  type ScheduledTask,
  type ScheduledTaskInput,
  type ScheduledTaskRun,
  type ScheduledTaskRunStatus,
  type ScheduledTaskRunUpdate,
  type ScheduledTaskSaveInput,
  type ScheduledTaskSchedule,
  validWorktreeBranch,
} from '../src/scheduled-task-types';

export type NativeScheduledTaskData = {
  scheduledTaskCycle(
    localTimeZone: () => string,
    now: number,
    storeId: string,
  ): { tasks: readonly ScheduledTask[]; pending: ReadonlyMap<string, ScheduledTaskRun> };
  scheduledTasks(): ScheduledTask[];
  detachScheduledModels(storeId: string, modelIds: readonly string[]): void;
  syncScheduledTaskTimeZone(timeZone: string, now: number, storeId: string): ScheduledTask[];
  saveScheduledTask(input: ScheduledTaskInput, now?: number): ScheduledTask;
  deleteScheduledTask(id: string): void;
  scheduledTaskRuns(taskId?: string): ScheduledTaskRun[];
  claimScheduledTask(
    id: string,
    now: number,
    options?: { manual?: boolean; storeId?: string },
  ): ScheduledTaskRun | null;
  updateScheduledTaskRun(
    id: string,
    update: ScheduledTaskRunUpdate,
    now?: number,
  ): ScheduledTaskRun;
};
const fail = (): never => {
  throw Error('scheduled_task_invalid');
};
const idValid = (s: unknown): s is string =>
  typeof s === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(s);
const timeValid = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n < 8640000000000000;
const terminal = (s: ScheduledTaskRunStatus) => ['completed', 'failed', 'cancelled'].includes(s);
const runByteLimit = 33554432;
const runBytes = (run: ScheduledTaskRun) => Buffer.byteLength(JSON.stringify(run));
const maximumRunUpdate = {
  status: 'cancelled' as const,
  serviceRunId: 'x'.repeat(128),
  error: '\u0000'.repeat(4096),
  updatedAt: 8639999999999999,
  finishedAt: 8639999999999999,
  settlementVersion: 1 as const,
};
// Reserve enough room for the largest terminal update before dispatch.
const reservedRunBytes = (run: ScheduledTaskRun) =>
  terminal(run.status) ? runBytes(run) : runBytes({ ...run, ...maximumRunUpdate });
const statuses = [
  'queued',
  'creating',
  'starting',
  'running',
  'waiting',
  'completed',
  'failed',
  'unknown',
  'cancelled',
];
export function parseScheduledTaskSaveInput(value: unknown): ScheduledTaskSaveInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const schedule = (value as ScheduledTaskSaveInput).schedule;
  if (
    !schedule ||
    typeof schedule !== 'object' ||
    Array.isArray(schedule) ||
    'timeZone' in schedule
  )
    fail();
  const clean = parseScheduledTaskInput({
    ...(value as ScheduledTaskSaveInput),
    schedule: { ...schedule, timeZone: schedule.fixedTimeZone ?? 'UTC' },
  });
  const { timeZone: _zone, ...wallClock } = clean.schedule;
  return { ...clean, schedule: wallClock };
}
export function parseScheduledTaskInput(value: unknown): ScheduledTaskInput {
  return parseTaskFields(value, false);
}
function parseTaskFields(value: unknown, allowUnbound: boolean): ScheduledTaskInput {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (k) =>
        ![
          'id',
          'name',
          'prompt',
          'workspaceId',
          'independentWorktree',
          'worktreeBranch',
          'modelId',
          'reasoningEffort',
          'permissionMode',
          'storeId',
          'schedule',
          'enabled',
        ].includes(k),
    )
  )
    fail();
  const schedule = (value as ScheduledTaskInput).schedule;
  if (
    !schedule ||
    typeof schedule !== 'object' ||
    Array.isArray(schedule) ||
    Object.keys(schedule).some(
      (k) => !['frequency', 'time', 'weekday', 'timeZone', 'fixedTimeZone'].includes(k),
    )
  )
    fail();
  return validateTask(value as ScheduledTaskInput, allowUnbound);
}
export function validateScheduledTaskInput(input: ScheduledTaskInput): ScheduledTaskInput {
  return validateTask(input, false);
}
// Only stored paused tasks may have no model. New requests and run snapshots stay bound.
function validateTask(input: ScheduledTaskInput, allowUnbound: boolean): ScheduledTaskInput {
  if (
    !input ||
    typeof input !== 'object' ||
    (input.id !== undefined && !idValid(input.id)) ||
    (input.workspaceId !== null && !idValid(input.workspaceId)) ||
    (input.independentWorktree !== undefined &&
      (input.independentWorktree !== true || input.workspaceId === null)) ||
    (input.worktreeBranch !== undefined &&
      (input.independentWorktree !== true || !validWorktreeBranch(input.worktreeBranch))) ||
    !idValid(input.storeId) ||
    typeof input.modelId !== 'string' ||
    (!(
      allowUnbound &&
      input.modelId === '' &&
      input.enabled === false &&
      input.reasoningEffort === undefined
    ) &&
      !/^[A-Za-z0-9_.:/-]{1,128}$/.test(input.modelId)) ||
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    Buffer.byteLength(input.name) > 512 ||
    typeof input.prompt !== 'string' ||
    !input.prompt.trim() ||
    Buffer.byteLength(input.prompt) > 262144 ||
    typeof input.enabled !== 'boolean' ||
    (input.permissionMode !== undefined &&
      !['accept_edits', 'auto', 'full'].includes(input.permissionMode))
  )
    fail();
  if (
    input.reasoningEffort !== undefined &&
    !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'].includes(
      input.reasoningEffort,
    )
  )
    fail();
  const s = input.schedule;
  if (
    !s ||
    (s.fixedTimeZone !== undefined && s.fixedTimeZone !== s.timeZone) ||
    !['daily', 'weekdays', 'weekly'].includes(s.frequency) ||
    typeof s.time !== 'string' ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s.time) ||
    (s.weekday !== undefined && (!Number.isInteger(s.weekday) || s.weekday < 0 || s.weekday > 6)) ||
    (s.frequency === 'weekly' && s.weekday === undefined) ||
    typeof s.timeZone !== 'string' ||
    s.timeZone.length > 128 ||
    /^[+-]/.test(s.timeZone)
  )
    fail();
  try {
    formatter(s.timeZone);
  } catch {
    fail();
  }
  return {
    ...(input.id ? { id: input.id } : {}),
    name: input.name,
    prompt: input.prompt,
    workspaceId: input.workspaceId,
    ...(input.independentWorktree && { independentWorktree: true as const }),
    ...(input.worktreeBranch !== undefined && { worktreeBranch: input.worktreeBranch }),
    modelId: input.modelId,
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
    ...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
    storeId: input.storeId,
    enabled: input.enabled,
    schedule: {
      frequency: s.frequency,
      time: s.time,
      timeZone: s.timeZone,
      ...(s.fixedTimeZone && { fixedTimeZone: s.fixedTimeZone }),
      ...(s.weekday !== undefined ? { weekday: s.weekday } : {}),
    },
  };
}
// Only explicit zones are reusable. The runner still reads the current OS zone each cycle.
const formats = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string) {
  const cached = formats.get(zone);
  if (cached) return cached;
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  format.format(0);
  if (formats.size >= 128) formats.delete(formats.keys().next().value!);
  formats.set(zone, format);
  return format;
}
function wall(format: Intl.DateTimeFormat, at: number): number {
  const p = Object.fromEntries(format.formatToParts(at).map((v) => [v.type, v.value]));
  return Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  );
}
/** Missing local times are skipped. Repeated times use the first instant only. */
function occurrence(
  schedule: ScheduledTaskSchedule,
  day: number,
  format: Intl.DateTimeFormat,
): number | null {
  const weekday = new Date(day).getUTCDay();
  if (
    (schedule.frequency === 'weekdays' && (weekday === 0 || weekday === 6)) ||
    (schedule.frequency === 'weekly' && weekday !== schedule.weekday)
  )
    return null;
  const [h, m] = schedule.time.split(':').map(Number);
  const target = day + h! * 3600000 + m! * 60000;
  const offsets = new Set<number>();
  for (let i = -36; i <= 36; i += 6) {
    const sample = target + i * 3600000;
    offsets.add(wall(format, sample) - sample);
  }
  const matches = [...offsets]
    .map((offset) => target - offset)
    .filter((at) => wall(format, at) === target);
  return matches.length ? Math.min(...matches) : null;
}
function findOccurrence(schedule: ScheduledTaskSchedule, at: number, direction: 1 | -1): number {
  if (!timeValid(at)) fail();
  const format = formatter(schedule.timeZone),
    local = new Date(wall(format, at));
  const day = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  for (let n = 0; n < 370; n++) {
    const result = occurrence(schedule, day + n * 86400000 * direction, format);
    if (result !== null && (direction === 1 ? result > at : result <= at)) return result;
  }
  return fail();
}
export const nextScheduledOccurrence = (schedule: ScheduledTaskSchedule, after: number): number =>
  findOccurrence(schedule, after, 1);
export const latestScheduledOccurrence = (schedule: ScheduledTaskSchedule, at: number): number =>
  findOccurrence(schedule, at, -1);
export const scheduledTaskSchemas = [
  'CREATE TABLE scheduled_tasks(id TEXT PRIMARY KEY,state TEXT NOT NULL)',
  'CREATE TABLE scheduled_task_runs(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,occurrence_at INTEGER NOT NULL,state TEXT NOT NULL)',
];
export function createScheduledTaskData(database: () => DatabaseSync): NativeScheduledTaskData {
  // PrivateData can start without a usable database. Prepare only on first read.
  const statements = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  const query = (sql: string) => {
    const existing = statements.get(sql);
    if (existing) return existing;
    const statement = database().prepare(sql);
    statements.set(sql, statement);
    return statement;
  };
  const transaction = <T>(action: () => T): T => {
    const db = database();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const parseTask = (value: unknown): ScheduledTask => {
    const t = value as ScheduledTask;
    if (
      !t ||
      typeof t !== 'object' ||
      Object.keys(t).some(
        (k) =>
          ![
            'id',
            'name',
            'prompt',
            'workspaceId',
            'independentWorktree',
            'worktreeBranch',
            'modelId',
            'reasoningEffort',
            'permissionMode',
            'storeId',
            'schedule',
            'enabled',
            'nextRunAt',
            'createdAt',
            'updatedAt',
          ].includes(k),
      )
    )
      fail();
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = t;
    parseTaskFields(input, true);
    if (t.permissionMode === undefined) fail();
    if (
      !idValid(t.id) ||
      !timeValid(t.createdAt) ||
      !timeValid(t.updatedAt) ||
      (t.nextRunAt !== null && !timeValid(t.nextRunAt)) ||
      t.enabled !== (t.nextRunAt !== null)
    )
      fail();
    return t;
  };
  const parseRun = (value: unknown): ScheduledTaskRun => {
    const r = value as ScheduledTaskRun;
    if (
      !r ||
      Object.keys(r).some(
        (k) =>
          ![
            'id',
            'taskId',
            'task',
            'occurrenceAt',
            'sessionId',
            'workspaceId',
            'createCommandId',
            'startCommandId',
            'serviceRunId',
            'status',
            'error',
            'createdAt',
            'updatedAt',
            'finishedAt',
            'settlementVersion',
          ].includes(k),
      ) ||
      ![r.id, r.taskId, r.sessionId, r.createCommandId, r.startCommandId].every(idValid) ||
      !statuses.includes(r.status) ||
      !timeValid(r.occurrenceAt) ||
      !timeValid(r.createdAt) ||
      !timeValid(r.updatedAt) ||
      (r.serviceRunId !== undefined && !idValid(r.serviceRunId)) ||
      (r.error !== undefined && (typeof r.error !== 'string' || r.error.length > 4096)) ||
      (r.finishedAt !== undefined && !timeValid(r.finishedAt)) ||
      (terminal(r.status) ? r.settlementVersion !== 1 : r.settlementVersion !== undefined)
    )
      fail();
    const task = parseTask(r.task);
    if (
      !task.modelId ||
      task.id !== r.taskId ||
      (task.workspaceId === null
        ? r.workspaceId !== sharedProjectlessWorkspaceId
        : r.workspaceId !== undefined) ||
      r.sessionId !== `st_s_${r.id}` ||
      r.createCommandId !== `st_c_${r.id}` ||
      r.startCommandId !== `st_r_${r.id}` ||
      !['manual', 'scheduled'].some(
        (kind) =>
          createHash('sha256')
            .update(`${r.taskId}:${task.storeId}:${kind}:${r.occurrenceAt}`)
            .digest('hex') === r.id,
      )
    )
      fail();
    return r;
  };
  const rows = <T>(
    table: 'scheduled_tasks' | 'scheduled_task_runs',
    parse: (v: unknown) => T,
    target?: { column: 'id' | 'task_id'; id: string },
  ): T[] => {
    const result: T[] = [];
    let bytes = 0;
    for (const row of query(
      `SELECT *,hex(CAST(state AS BLOB)) AS raw FROM ${table}${target ? ` WHERE ${target.column}=?` : ''} ORDER BY id`,
    ).iterate(...(target ? [target.id] : []))) {
      if (typeof row.state !== 'string' || typeof row.raw !== 'string') fail();
      const raw = Buffer.from(String(row.raw), 'hex'),
        text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
      bytes += raw.length;
      if (!target && table === 'scheduled_task_runs' && bytes > runByteLimit)
        throw Error('scheduled_task_capacity_exceeded');
      if (
        text !== row.state ||
        (!target && table === 'scheduled_tasks' && bytes > 1048576) ||
        result.length >= 10000
      )
        fail();
      const value = parse(JSON.parse(text));
      if ((value as { id: string }).id !== row.id) fail();
      if (table === 'scheduled_task_runs') {
        const run = value as ScheduledTaskRun;
        if (row.task_id !== run.taskId || row.occurrence_at !== run.occurrenceAt) fail();
      }
      result.push(value);
    }
    return result;
  };
  const tasks = () => {
    const values = rows('scheduled_tasks', parseTask);
    if (
      values.length > 128 ||
      values.reduce((n, t) => n + Buffer.byteLength(JSON.stringify(t)), 0) > 1048576
    )
      fail();
    return values;
  };
  const runs = () => rows('scheduled_task_runs', parseRun);
  const writeTask = (t: ScheduledTask) => {
    const bytes = Number(
      database()
        .prepare(
          'SELECT COALESCE(SUM(length(CAST(state AS BLOB))),0) AS bytes FROM scheduled_tasks WHERE id<>?',
        )
        .get(t.id)!.bytes,
    );
    if (bytes + Buffer.byteLength(JSON.stringify(t)) > 1048576)
      throw Error('scheduled_task_capacity_exceeded');
    database()
      .prepare(
        'INSERT INTO scheduled_tasks VALUES(?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state',
      )
      .run(t.id, JSON.stringify(t));
  };
  // Keep at most one validated view. Never cache a claim, or retain completed history.
  let cycle:
    | {
        revision: string;
        storeId: string;
        zone: string;
        tasks: readonly ScheduledTask[];
        pending: ReadonlyMap<string, ScheduledTaskRun>;
      }
    | undefined;
  const freezeTask = (task: ScheduledTask) => {
    Object.freeze(task.schedule);
    return Object.freeze(task);
  };
  const port: NativeScheduledTaskData = {
    scheduledTaskCycle(localTimeZone, now, storeId) {
      // Capture both local and other-connection writes BEFORE reading the rows. A write
      // during the refresh (including clock rebinding) then forces a fresh read next tick.
      const row = query(
        'SELECT EXISTS(SELECT 1 FROM scheduled_tasks) AS present, total_changes() AS writes, data_version FROM pragma_data_version',
      ).get()!;
      if (!row.present) {
        cycle = undefined;
        return { tasks: [], pending: new Map() };
      }
      const revision = `${row.writes}:${row.data_version}`;
      const zone = localTimeZone();
      if (cycle?.revision !== revision || cycle.storeId !== storeId || cycle.zone !== zone) {
        const current = port.syncScheduledTaskTimeZone(zone, now, storeId);
        const pending = new Map<string, ScheduledTaskRun>();
        for (const run of port.scheduledTaskRuns()) {
          if (run.task.storeId !== storeId || terminal(run.status)) continue;
          freezeTask(run.task);
          pending.set(run.taskId, Object.freeze(run));
        }
        cycle = {
          revision,
          storeId,
          zone,
          tasks: Object.freeze(current.filter((task) => task.storeId === storeId).map(freezeTask)),
          pending,
        };
      }
      return { tasks: cycle.tasks, pending: new Map(cycle.pending) };
    },
    scheduledTasks: tasks,
    detachScheduledModels(storeId, modelIds) {
      const removed = new Set(modelIds);
      transaction(() => {
        const now = Date.now();
        for (const task of tasks()) {
          if (task.storeId !== storeId || !removed.has(task.modelId)) continue;
          const { reasoningEffort: _effort, ...rest } = task;
          writeTask({ ...rest, enabled: false, modelId: '', nextRunAt: null, updatedAt: now });
        }
      });
    },
    syncScheduledTaskTimeZone(timeZone, now, storeId) {
      if (
        !timeValid(now) ||
        !idValid(storeId) ||
        typeof timeZone !== 'string' ||
        !timeZone ||
        timeZone.length > 128 ||
        /^[+-]/.test(timeZone)
      )
        fail();
      try {
        formatter(timeZone);
      } catch {
        fail();
      }
      const needsRebind = (task: ScheduledTask) =>
        task.storeId === storeId &&
        !task.schedule.fixedTimeZone &&
        task.schedule.timeZone !== timeZone;
      const current = tasks();
      if (!current.some(needsRebind)) return current;
      return transaction(() => {
        // Re-read under the write lock only when the clock actually needs rebinding.
        for (const task of tasks()) {
          if (!needsRebind(task)) continue;
          const schedule = { ...task.schedule, timeZone };
          // A changed clock binding starts at the next local occurrence, never a retroactive run.
          // Original run snapshots and restored Store bindings remain untouched.
          writeTask({
            ...task,
            schedule,
            nextRunAt: task.enabled ? nextScheduledOccurrence(schedule, now) : null,
            updatedAt: now,
          });
        }
        return tasks();
      });
    },
    scheduledTaskRuns(taskId) {
      return runs()
        .filter((r) => taskId === undefined || r.taskId === taskId)
        .sort((a, b) => b.createdAt - a.createdAt);
    },
    saveScheduledTask(input, now = Date.now()) {
      const clean = parseScheduledTaskInput({
        ...input,
        permissionMode: input.permissionMode ?? 'auto',
      });
      if (!timeValid(now)) fail();
      return transaction(() => {
        const all = tasks(),
          old = clean.id ? all.find((t) => t.id === clean.id) : undefined;
        if (!old && all.length >= 128) throw Error('scheduled_task_capacity_exceeded');
        if (
          old?.modelId &&
          JSON.stringify(validateScheduledTaskInput(old)) === JSON.stringify(clean)
        )
          return old;
        const task: ScheduledTask = {
          ...clean,
          id: old?.id ?? clean.id ?? randomUUID(),
          createdAt: old?.createdAt ?? now,
          updatedAt: now,
          nextRunAt: clean.enabled ? nextScheduledOccurrence(clean.schedule, now) : null,
        };
        if (
          all.reduce((sum, t) => sum + Buffer.byteLength(JSON.stringify(t)), 0) -
            (old ? Buffer.byteLength(JSON.stringify(old)) : 0) +
            Buffer.byteLength(JSON.stringify(task)) >
          1048576
        )
          throw Error('scheduled_task_capacity_exceeded');
        writeTask(task);
        return task;
      });
    },
    deleteScheduledTask(id) {
      transaction(() => {
        const task = tasks().find((t) => t.id === id);
        // Inspect only this target, without the aggregate history budget. Explicit deletion
        // can therefore recover old oversized metadata without silently dropping history.
        const history = rows('scheduled_task_runs', parseRun, { column: 'task_id', id });
        if (history.some((r) => r.task.storeId === task?.storeId && !terminal(r.status)))
          throw Error('scheduled_task_active');
        database().prepare('DELETE FROM scheduled_tasks WHERE id=?').run(id);
        database().prepare('DELETE FROM scheduled_task_runs WHERE task_id=?').run(id);
      });
    },
    claimScheduledTask(id, now, options = {}) {
      if (!timeValid(now)) fail();
      return transaction(() => {
        const task = tasks().find((t) => t.id === id);
        if (!task) throw Error('scheduled_task_not_found');
        if (options.storeId !== undefined && options.storeId !== task.storeId)
          throw Error('scheduled_task_store_changed');
        if (!task.modelId) {
          if (options.manual) throw Error('scheduled_model_unavailable');
          return null;
        }
        if (!options.manual && (!task.enabled || task.nextRunAt === null || task.nextRunAt > now))
          return null;
        const history = runs();
        // Consume elapsed occurrences even while another run blocks dispatch; never queue a backlog.
        const occurrenceAt = options.manual ? now : latestScheduledOccurrence(task.schedule, now);
        if (!options.manual)
          writeTask({
            ...task,
            nextRunAt: nextScheduledOccurrence(task.schedule, now),
            updatedAt: now,
          });
        if (
          history.some(
            (r) => r.taskId === id && r.task.storeId === task.storeId && !terminal(r.status),
          )
        )
          return null;
        const hash = createHash('sha256')
          .update(
            `${id}:${task.storeId}:${options.manual ? 'manual' : 'scheduled'}:${occurrenceAt}`,
          )
          .digest('hex');
        if (history.some((r) => r.id === hash)) return null;
        if (history.length >= 10000) throw Error('scheduled_task_capacity_exceeded');
        const run: ScheduledTaskRun = {
          id: hash,
          taskId: id,
          task,
          occurrenceAt,
          sessionId: `st_s_${hash}`,
          ...(task.workspaceId === null ? { workspaceId: sharedProjectlessWorkspaceId } : {}),
          createCommandId: `st_c_${hash}`,
          startCommandId: `st_r_${hash}`,
          status: 'queued',
          createdAt: now,
          updatedAt: now,
        };
        const storedBytes = new Map<string, number>();
        for (const row of database()
          .prepare('SELECT id,length(CAST(state AS BLOB)) AS bytes FROM scheduled_task_runs')
          .iterate())
          storedBytes.set(String(row.id), Number(row.bytes));
        if (
          history.reduce(
            (n, r) =>
              n +
              (terminal(r.status)
                ? storedBytes.get(r.id)!
                : Math.max(storedBytes.get(r.id)!, reservedRunBytes(r))),
            0,
          ) +
            reservedRunBytes(run) >
          runByteLimit
        )
          throw Error('scheduled_task_capacity_exceeded');
        database()
          .prepare('INSERT INTO scheduled_task_runs VALUES(?,?,?,?)')
          .run(run.id, id, occurrenceAt, JSON.stringify(run));
        return run;
      });
    },
    updateScheduledTaskRun(id, update, now = Date.now()) {
      if (!timeValid(now)) fail();
      if (
        !update ||
        typeof update !== 'object' ||
        Array.isArray(update) ||
        Object.keys(update).some(
          (key) => !['status', 'serviceRunId', 'error', 'settlementVersion'].includes(key),
        )
      )
        fail();
      return transaction(() => {
        const old = rows('scheduled_task_runs', parseRun, { column: 'id', id })[0];
        if (!old) throw Error('scheduled_task_run_not_found');
        if (terminal(old.status)) return old;
        if (old.serviceRunId && update.serviceRunId && old.serviceRunId !== update.serviceRunId)
          fail();
        const value = parseRun({
          ...old,
          status: update.status,
          ...(update.serviceRunId !== undefined ? { serviceRunId: update.serviceRunId } : {}),
          ...(update.error !== undefined ? { error: update.error ?? undefined } : {}),
          ...(update.settlementVersion !== undefined
            ? { settlementVersion: update.settlementVersion }
            : {}),
          updatedAt: now,
          ...(terminal(update.status) ? { finishedAt: now } : {}),
        });
        const bytes = Number(
          database()
            .prepare(
              'SELECT COALESCE(SUM(length(CAST(state AS BLOB))),0) AS bytes FROM scheduled_task_runs WHERE id<>?',
            )
            .get(id)!.bytes,
        );
        if (bytes + runBytes(value) > runByteLimit) throw Error('scheduled_task_capacity_exceeded');
        database()
          .prepare('UPDATE scheduled_task_runs SET state=? WHERE id=?')
          .run(JSON.stringify(value), id);
        return value;
      });
    },
  };
  return port;
}
