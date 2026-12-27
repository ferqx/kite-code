import type {
  ScheduledTaskDraft,
  ScheduledTasksProps,
  WorkspaceSummary,
} from '@kite-ai/ui/desktop';
import { currentLanguage, displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NativeBridge, NativeDirectory } from './native-bridge';
import { renderModelProviderIcon } from './native-provider-mark';
import type { NativeScheduledRequest, NativeScheduledResult } from './scheduled-bridge';
import { validWorktreeBranch } from './scheduled-task-types';

const readCompletionLimit = 512;
const runTime = () =>
  new Intl.DateTimeFormat(currentLanguage(), {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

function readCompletedRuns(key: string): Set<string> | undefined {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return undefined;
    const ids: unknown = JSON.parse(raw);
    if (Array.isArray(ids) && ids.every((id) => typeof id === 'string'))
      return new Set(ids.slice(-readCompletionLimit));
  } catch {
    // The live notice still works when local preferences are unavailable.
  }
  return undefined;
}

function useScheduledCompletionNotices(
  storeId: string | undefined,
  facts: NativeScheduledResult | undefined,
  viewedTaskId: string | undefined,
) {
  const [receipt, setReceipt] = useState<{ storeId: string; ids: Set<string> }>();
  const readIds = receipt && receipt.storeId === storeId ? receipt.ids : undefined;
  const completed = useMemo(() => {
    const taskIds = new Set(
      facts?.tasks.filter((task) => task.storeId === storeId).map((task) => task.id),
    );
    return (
      facts?.runs.filter(
        (run) =>
          run.originStoreId === storeId && run.status === 'completed' && taskIds.has(run.taskId),
      ) ?? []
    );
  }, [facts, storeId]);

  useLayoutEffect(() => {
    if (!storeId || !facts) return;
    const key = `kite.scheduled.completed.read.${storeId}`;
    const previous = readIds ?? readCompletedRuns(key);
    // Treat the first successful list as history. Thereafter only mark runs shown in the detail.
    const additions = completed
      .filter((run) => !previous || (run.taskId === viewedTaskId && !previous.has(run.id)))
      .map(({ id }) => id);
    if (readIds && !additions.length) return;
    const ids = new Set([...(previous ?? []), ...additions].slice(-readCompletionLimit));
    setReceipt({ storeId, ids });
    if (previous && !additions.length) return;
    try {
      window.localStorage.setItem(key, JSON.stringify([...ids]));
    } catch {
      // Keep the acknowledgement for the current window.
    }
  }, [storeId, facts, viewedTaskId, completed, readIds]);

  return new Set(
    readIds
      ? completed
          .filter((run) => run.taskId !== viewedTaskId && !readIds.has(run.id))
          .map(({ taskId }) => taskId)
      : [],
  );
}

/** Page reads never select a Session; only the explicit result action changes navigation. */
export function useNativeScheduledTasks(options: {
  bridge: NativeBridge;
  generation: number;
  storeId?: string;
  active: boolean;
  canStartProjectless?: boolean;
  viewedTaskId?: string;
  revision?: number;
  workspaces: readonly WorkspaceSummary[];
  sessionDirectory?: {
    storeId: string;
    sessions: readonly Pick<
      NativeDirectory['sessions'][number],
      'id' | 'title' | 'parentSessionId' | 'deletedAt'
    >[];
  };
  onDeleted?: () => void;
  onOpen: (sessionId: string) => Promise<void>;
}): ScheduledTasksProps {
  const copy = useTranslation('common');
  const { bridge, generation, storeId, active, revision, workspaces } = options;
  const sessions =
    options.sessionDirectory?.storeId === storeId ? options.sessionDirectory?.sessions : undefined;
  const sessionTitles = useMemo(() => {
    const titles = new Map<string, string>();
    for (const session of sessions ?? []) {
      const title = session.title.trim();
      if (title && session.deletedAt === null && session.parentSessionId === null)
        titles.set(session.id, title);
    }
    return titles;
  }, [sessions]);
  const scope = JSON.stringify([generation, storeId]);
  const [snapshot, setSnapshot] = useState<{ scope: string; facts: NativeScheduledResult }>();
  const facts = snapshot?.scope === scope ? snapshot.facts : undefined;
  const unreadCompletions = useScheduledCompletionNotices(
    storeId,
    facts,
    active ? options.viewedTaskId : undefined,
  );
  const [models, setModels] = useState<NonNullable<ScheduledTasksProps['models']>>([]);
  const [failedList, setFailedList] = useState<string>();
  const [failedModels, setFailedModels] = useState<string>();
  const [listRead, setListRead] = useState<{ scope: string; pending: boolean }>();
  const loading =
    active && generation !== 0 && !!storeId && (listRead?.scope !== scope || listRead.pending);
  const identity = `${generation}/${storeId}/${revision ?? 0}`;
  const current = useRef(identity);
  current.current = identity;
  const sequence = useRef(0);
  const creations = useRef(new Map<string, { id: string; storeId: string; confirmed: boolean }>());
  const publish = useCallback(
    (value: unknown, original: string, request: number) => {
      if (
        !value ||
        typeof value !== 'object' ||
        !('kind' in value) ||
        value.kind !== 'scheduled.tasks'
      )
        throw Error('scheduled_tasks_unavailable');
      const result = value as NativeScheduledResult;
      if (current.current === original && sequence.current === request) {
        for (const creation of creations.current.values())
          if (
            result.tasks.some(
              (task) => task.id === creation.id && task.storeId === creation.storeId,
            )
          )
            creation.confirmed = true;
        setSnapshot({ scope, facts: result });
      }
      return result;
    },
    [scope],
  );
  useEffect(() => {
    if (!active || !generation || !storeId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let modelTimer: ReturnType<typeof setTimeout> | undefined;
    const original = identity;
    const read = async () => {
      const request = ++sequence.current;
      try {
        const value = await bridge.request({ method: 'scheduled.list', generation });
        if (!stopped && current.current === original && request === sequence.current) {
          publish(value, original, request);
          setFailedList(undefined);
        }
      } catch {
        if (!stopped && current.current === original && request === sequence.current)
          setFailedList(original);
      } finally {
        if (!stopped) {
          setListRead({ scope, pending: false });
          timer = setTimeout(read, 5000);
        }
      }
    };
    const readModels = async () => {
      if (stopped || current.current !== original) return;
      try {
        const value = await bridge.request({ method: 'conversation.models.read', generation });
        if (stopped || current.current !== original) return;
        if (
          !value ||
          !('kind' in value) ||
          value.kind !== 'settings.models' ||
          !('models' in value) ||
          value.storeId !== storeId
        )
          throw Error('scheduled_models_unavailable');
        setModels(
          value.models
            .filter((model) => model.enabled && model.configured)
            .map((model) => ({
              id: model.id,
              provider: model.provider ?? displayText('content', 'other'),
              name: model.alias ?? model.model ?? model.id,
              ...(model.alias ? { originalName: model.model ?? model.id } : {}),
              reasoningEffort: model.reasoningEffort ?? undefined,
              reasoningEffortChoices: model.reasoningEffortChoices ?? [],
            })),
        );
        setFailedModels(undefined);
      } catch {
        if (!stopped && current.current === original) {
          setFailedModels(original);
          modelTimer = setTimeout(readModels, 5000);
        }
      }
    };
    setListRead({ scope, pending: true });
    setModels([]);
    setFailedModels(undefined);
    void read();
    void readModels();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (modelTimer) clearTimeout(modelTimer);
      sequence.current++;
    };
  }, [active, identity, bridge, generation, storeId, scope, publish]);
  const readBranches = useCallback(
    async (workspaceId: string) => {
      const result = await bridge.request({ method: 'scheduled.branch', generation, workspaceId });
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'conversation.branch' ||
        !('branches' in result) ||
        result.workspaceId !== workspaceId ||
        result.storeId !== storeId ||
        current.current !== identity
      )
        throw Error('scheduled_tasks_scope_changed');
      return { ...result, branches: result.branches.filter(validWorktreeBranch) };
    },
    [bridge, generation, storeId, identity],
  );
  async function mutate(request: NativeScheduledRequest) {
    const original = identity;
    const sequenceId = ++sequence.current;
    const value = await bridge.request(request);
    const result = publish(value, original, sequenceId);
    if (current.current !== original) return;
    if (request.method === 'scheduled.delete') {
      if (result.tasks.some((task) => task.id === request.id))
        throw Error('scheduled_tasks_unavailable');
      options.onDeleted?.();
    }
    if (sequence.current === sequenceId) {
      setFailedList(undefined);
      return;
    }
    // An intervening GET may have preceded this mutation's commit. Reconcile
    // the current list instead of publishing its old reply or replaying a write.
    const read = ++sequence.current;
    try {
      const latest = await bridge.request({ method: 'scheduled.list', generation });
      if (current.current !== original || sequence.current !== read) return;
      publish(latest, original, read);
      setFailedList(undefined);
    } catch {
      if (current.current === original && sequence.current === read) setFailedList(original);
    }
  }
  async function save(draft: ScheduledTaskDraft, id?: string, creationKey?: string) {
    if (!storeId) throw Error('store_identity_unavailable');
    const key = JSON.stringify([storeId, creationKey ?? 'default']);
    const pending = id ? undefined : creations.current.get(key);
    const taskId = id ?? pending?.id ?? crypto.randomUUID();
    let operation: 'create' | 'update' = id ? 'update' : 'create';
    let enabled = id ? (facts?.tasks.find((task) => task.id === id)?.enabled ?? false) : true;
    if (!id && !pending) creations.current.set(key, { id: taskId, storeId, confirmed: false });
    if (pending) {
      const original = identity;
      const request = ++sequence.current;
      const result = publish(
        await bridge.request({ method: 'scheduled.list', generation }),
        original,
        request,
      );
      if (current.current !== original) throw Error('scheduled_tasks_scope_changed');
      const saved = result.tasks.find((task) => task.id === taskId);
      if (saved) {
        if (saved.storeId !== storeId) throw Error('scheduled_task_identity_conflict');
        operation = 'update';
        enabled = saved.enabled;
      } else if (pending.confirmed) throw Error('scheduled_task_not_found');
    }
    await mutate({
      method: 'scheduled.save',
      generation,
      operation,
      input: {
        id: taskId,
        name: draft.name,
        prompt: draft.prompt,
        workspaceId: draft.workspaceId,
        ...(draft.environment === 'worktree' && { independentWorktree: true as const }),
        ...(draft.environment === 'worktree' &&
          draft.worktreeBranch && {
            worktreeBranch: draft.worktreeBranch,
          }),
        modelId: draft.modelId,
        ...(draft.reasoningEffort === undefined ? {} : { reasoningEffort: draft.reasoningEffort }),
        ...(draft.permissionMode === undefined ? {} : { permissionMode: draft.permissionMode }),
        storeId,
        schedule: { ...draft.schedule },
        enabled,
      },
    });
    if (!id && creations.current.get(key)?.id === taskId) creations.current.delete(key);
  }
  return {
    workspaces,
    readBranches,
    canStartProjectless: options.canStartProjectless,
    models,
    renderProviderIcon: renderModelProviderIcon,
    error: failedList === identity ? displayText('content', 'readFailed') : '',
    modelError:
      failedModels === identity ? displayText('content', 'couldNotLoadModels') : undefined,
    loading,
    tasks: (facts?.tasks ?? []).map((task) => ({
      id: task.id,
      name: task.name,
      prompt: task.prompt,
      workspaceLabel:
        task.workspaceId === null
          ? copy('noProject')
          : (workspaces.find((workspace) => workspace.id === task.workspaceId)?.label ??
            displayText('content', 'projectUnavailable')),
      scheduleLabel:
        (task.schedule.frequency === 'daily'
          ? displayText('content', 'daily')
          : task.schedule.frequency === 'weekdays'
            ? displayText('content', 'weekdays')
            : displayText('content', 'weeklyOn', {
                0: displayText(
                  'content',
                  (['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const)[
                    task.schedule.weekday ?? 0
                  ]!,
                ),
              })) +
        ' ' +
        task.schedule.time +
        (task.schedule.fixedTimeZone ? ' · ' + task.schedule.fixedTimeZone : ''),
      environment: task.independentWorktree ? 'worktree' : 'local',
      hasUnreadCompletion: unreadCompletions.has(task.id),
      status: task.enabled && task.storeId === storeId ? 'active' : 'paused',
      nextRunAt:
        task.enabled && task.storeId === storeId && task.nextRunAt !== null
          ? new Date(task.nextRunAt).toLocaleString(currentLanguage(), {
              timeZone: task.schedule.timeZone,
              dateStyle: 'medium',
              timeStyle: 'short',
            })
          : undefined,
      draft: {
        name: task.name,
        prompt: task.prompt,
        workspaceId: task.workspaceId,
        modelId: task.modelId,
        ...(task.reasoningEffort === undefined ? {} : { reasoningEffort: task.reasoningEffort }),
        ...(task.permissionMode === undefined ? {} : { permissionMode: task.permissionMode }),
        schedule: {
          frequency: task.schedule.frequency,
          time: task.schedule.time,
          ...(task.schedule.fixedTimeZone && { fixedTimeZone: task.schedule.fixedTimeZone }),
          ...(task.schedule.weekday === undefined ? {} : { weekday: task.schedule.weekday }),
        },
        environment: task.independentWorktree ? 'worktree' : 'local',
        ...(task.worktreeBranch && { worktreeBranch: task.worktreeBranch }),
      },
      runs: (facts?.runs ?? [])
        .filter((run) => run.taskId === task.id)
        .map((run) => ({
          id: run.id,
          status: run.status,
          startedAt: runTime().format(run.createdAt),
          finishedAt: run.finishedAt === undefined ? undefined : runTime().format(run.finishedAt),
          sessionId: run.sessionId,
          sessionTitle: sessionTitles.get(run.sessionId),
          error: run.status === 'completed' ? undefined : run.error,
        })),
    })),
    onCreate: (draft, creationKey) => save(draft, undefined, creationKey),
    onUpdate: (id, draft) => save(draft, id),
    onToggle: (id, enabled) => mutate({ method: 'scheduled.toggle', generation, id, enabled }),
    onDelete: (id) => mutate({ method: 'scheduled.delete', generation, id }),
    onRunNow: (id) => mutate({ method: 'scheduled.runNow', generation, id }),
    onOpenRun: async (taskId, runId) => {
      const run = facts?.runs.find((run) => run.taskId === taskId && run.id === runId);
      if (!run) throw Error('scheduled_run_unavailable');
      await options.onOpen(run.sessionId);
    },
  };
}
