import type { Database } from '../storage/sqlite/driver';
import { MaintenanceError } from './types';

/** Match Desktop's short local ref input, including the worker's 256-byte qualified ref limit. */
function validWorktreeBranch(value: unknown) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    Buffer.byteLength(value) <= 245 &&
    value !== 'HEAD' &&
    value !== '@' &&
    !value.startsWith('-') &&
    !value.startsWith('refs/') &&
    !value.endsWith('.') &&
    !value.includes('..') &&
    !value.includes('@{') &&
    !/[\p{Cc}\p{Cf}\p{Cs}\s~^:?*\\[]/u.test(value) &&
    value.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock'))
  );
}

/** Frozen DB10 caller metadata. Restore retains original Store binding; never dispatches work. */
export function verifyDesktopScheduleRows(db: Database) {
  const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
  const time = (v: unknown) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < 8640000000000000;
  const object = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error();
    return v as Record<string, unknown>;
  };
  const keys = (v: Record<string, unknown>, required: string[], optional: string[] = []) => {
    if (
      required.some((k) => !(k in v)) ||
      Object.keys(v).some((k) => !required.includes(k) && !optional.includes(k))
    )
      throw Error();
  };
  const task = (v: unknown, allowUnbound = false) => {
    const t = object(v);
    keys(
      t,
      [
        'id',
        'name',
        'prompt',
        'workspaceId',
        'modelId',
        'storeId',
        'schedule',
        'enabled',
        'nextRunAt',
        'createdAt',
        'updatedAt',
      ],
      ['reasoningEffort', 'permissionMode', 'independentWorktree', 'worktreeBranch'],
    );
    if (
      ![t.id, t.storeId].every(id) ||
      (t.workspaceId !== null && !id(t.workspaceId)) ||
      (t.independentWorktree !== undefined &&
        (t.independentWorktree !== true || t.workspaceId === null)) ||
      (t.worktreeBranch !== undefined &&
        (t.independentWorktree !== true || !validWorktreeBranch(t.worktreeBranch))) ||
      typeof t.modelId !== 'string' ||
      (!(
        allowUnbound &&
        t.modelId === '' &&
        t.enabled === false &&
        t.reasoningEffort === undefined
      ) &&
        !/^[A-Za-z0-9_.:/-]{1,128}$/.test(t.modelId)) ||
      typeof t.name !== 'string' ||
      !t.name.trim() ||
      Buffer.byteLength(t.name) > 512 ||
      typeof t.prompt !== 'string' ||
      !t.prompt.trim() ||
      Buffer.byteLength(t.prompt) > 262144 ||
      typeof t.enabled !== 'boolean' ||
      (t.reasoningEffort !== undefined &&
        (typeof t.reasoningEffort !== 'string' ||
          !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'].includes(
            t.reasoningEffort,
          ))) ||
      (t.permissionMode !== undefined &&
        (typeof t.permissionMode !== 'string' ||
          !['accept_edits', 'auto', 'full'].includes(t.permissionMode))) ||
      !time(t.createdAt) ||
      !time(t.updatedAt) ||
      (t.nextRunAt !== null && !time(t.nextRunAt)) ||
      t.enabled !== (t.nextRunAt !== null)
    )
      throw Error();
    const s = object(t.schedule);
    keys(s, ['frequency', 'time', 'timeZone'], ['weekday', 'fixedTimeZone', 'missed']);
    if (
      typeof s.frequency !== 'string' ||
      !['daily', 'weekdays', 'weekly'].includes(s.frequency) ||
      typeof s.time !== 'string' ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s.time) ||
      typeof s.timeZone !== 'string' ||
      (s.fixedTimeZone !== undefined && s.fixedTimeZone !== s.timeZone) ||
      (s.missed !== undefined && s.missed !== 'skip') ||
      s.timeZone.length > 128 ||
      /^[+-]/.test(s.timeZone) ||
      (s.weekday !== undefined &&
        (typeof s.weekday !== 'number' ||
          !Number.isInteger(s.weekday) ||
          s.weekday < 0 ||
          s.weekday > 6)) ||
      (s.frequency === 'weekly' && s.weekday === undefined)
    )
      throw Error();
    new Intl.DateTimeFormat('en', { timeZone: s.timeZone }).format(0);
    return t;
  };
  try {
    const tasks = new Set<string>(),
      active = new Set<string>();
    for (const table of ['scheduled_tasks', 'scheduled_task_runs']) {
      let count = 0,
        bytes = 0;
      for (const row of db
        .query<Record<string, unknown>, []>(
          `SELECT *,hex(CAST(state AS BLOB)) AS raw FROM ${table}`,
        )
        .iterate()) {
        if (typeof row.state !== 'string' || typeof row.raw !== 'string') throw Error();
        const raw = Buffer.from(row.raw, 'hex'),
          text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
        bytes += raw.length;
        if (
          text !== row.state ||
          bytes > (table === 'scheduled_tasks' ? 1048576 : 33554432) ||
          ++count > (table === 'scheduled_tasks' ? 128 : 10000)
        )
          throw Error();
        const v = object(JSON.parse(text));
        if (v.id !== row.id) throw Error();
        if (table === 'scheduled_tasks') {
          task(v, true);
          tasks.add(String(v.id));
          continue;
        }
        keys(
          v,
          [
            'id',
            'taskId',
            'task',
            'occurrenceAt',
            'sessionId',
            'createCommandId',
            'startCommandId',
            'status',
            'createdAt',
            'updatedAt',
          ],
          ['serviceRunId', 'error', 'finishedAt', 'settlementVersion', 'workspaceId'],
        );
        if (
          ![v.id, v.taskId, v.sessionId, v.createCommandId, v.startCommandId].every(id) ||
          ![v.occurrenceAt, v.createdAt, v.updatedAt].every(time) ||
          typeof v.status !== 'string' ||
          ![
            'queued',
            'creating',
            'starting',
            'running',
            'waiting',
            'completed',
            'failed',
            'unknown',
            'cancelled',
          ].includes(v.status) ||
          (v.serviceRunId !== undefined && !id(v.serviceRunId)) ||
          (v.error !== undefined && (typeof v.error !== 'string' || v.error.length > 4096)) ||
          (v.finishedAt !== undefined && !time(v.finishedAt)) ||
          (v.settlementVersion !== undefined &&
            (v.settlementVersion !== 1 ||
              !['completed', 'failed', 'cancelled'].includes(v.status))) ||
          task(v.task).id !== v.taskId ||
          (v.workspaceId !== undefined &&
            (object(v.task).workspaceId !== null || v.workspaceId !== 'projectless-shared')) ||
          row.task_id !== v.taskId ||
          row.occurrence_at !== v.occurrenceAt ||
          !tasks.has(String(v.taskId))
        )
          throw Error();
        if (!['completed', 'failed', 'cancelled'].includes(v.status)) {
          const binding = JSON.stringify([v.taskId, object(v.task).storeId]);
          if (active.has(binding)) throw Error();
          active.add(binding);
        }
      }
    }
  } catch {
    throw new MaintenanceError('backup_ui_invalid');
  }
}
