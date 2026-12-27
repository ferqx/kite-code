import type { PermissionModeState } from '@kite-ai/client';
import { displayText } from './i18n';

import type { ModelEffortSelectorProps, ModelOption, ThinkingEffort } from './ModelEffortSelector';
import type { WorkspaceSummary } from './types';

export type ScheduledTaskReasoningEffort = ThinkingEffort | 'none' | 'minimal';

export interface ScheduledTaskDraft {
  readonly name: string;
  readonly prompt: string;
  readonly workspaceId: string | null;
  readonly modelId: string;
  readonly reasoningEffort?: ScheduledTaskReasoningEffort;
  readonly permissionMode?: PermissionModeState['mode'];
  readonly schedule: {
    readonly frequency: 'daily' | 'weekdays' | 'weekly';
    readonly time: string;
    readonly weekday?: number;
  };
  readonly environment: 'local';
}
export interface ScheduledTaskRunSummary {
  readonly id: string;
  readonly status: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly sessionId?: string;
  readonly sessionTitle?: string;
  readonly error?: string;
}
export interface ScheduledTaskSummary {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly workspaceLabel: string;
  readonly scheduleLabel: string;
  readonly environment: 'worktree' | 'local';
  readonly status: 'active' | 'paused';
  readonly hasUnreadCompletion?: boolean;
  readonly nextRunAt?: string;
  readonly draft?: ScheduledTaskDraft;
  readonly runs?: readonly ScheduledTaskRunSummary[];
}
export type ScheduledTaskMutation = void | Promise<void>;
export interface ScheduledTasksProps {
  readonly tasks: readonly ScheduledTaskSummary[];
  readonly workspaces: readonly WorkspaceSummary[];
  readonly canStartProjectless?: boolean;
  readonly detailNavigation?: {
    readonly taskId?: string;
    readonly onChange: (taskId: string | undefined) => void;
  };
  readonly loading?: boolean;
  readonly error?: string;
  readonly modelError?: string;
  readonly models?: readonly (ModelOption & { readonly id: string })[];
  readonly renderProviderIcon?: ModelEffortSelectorProps['renderProviderIcon'];
  readonly onCreate?: (draft: ScheduledTaskDraft, creationKey?: string) => ScheduledTaskMutation;
  readonly onUpdate?: (id: string, draft: ScheduledTaskDraft) => ScheduledTaskMutation;
  readonly onToggle?: (id: string, active: boolean) => ScheduledTaskMutation;
  readonly onDelete?: (id: string) => ScheduledTaskMutation;
  readonly onRunNow?: (id: string) => ScheduledTaskMutation;
  readonly onOpenRun?: (taskId: string, runId: string) => ScheduledTaskMutation;
}
export function scheduledTaskError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const labels: Record<string, string> = {
    scheduled_task_not_started: displayText('content', 'noNewRunCheckHistory'),
    scheduled_run_session_unavailable: displayText('content', 'cannotOpenThisRunSChatRetry'),
    service_shutdown: displayText('content', 'kiteShutDownDuringThisRun'),
    scheduled_outcome_unknown: displayText('content', 'runResultUnconfirmed'),
    scheduled_stopped_before_start: displayText('content', 'schedulerStoppedBeforeTheTaskStarted'),
    human_work_deferred: displayText('content', 'manualActionRequiredToContinue'),
    scheduled_tasks_scope_changed: displayText(
      'content',
      'connectionOrConfigurationChangedSaveAgain',
    ),
    scheduled_projectless_unavailable: displayText('content', 'couldNotPrepareAnIsolatedFolder'),
    scheduled_reasoning_effort_unavailable: displayText(
      'content',
      'reasoningLevelUnavailableSelectAgain',
    ),
    scheduled_permission_failed: displayText('content', 'permissionsCouldNotBeAppliedTaskNot'),
    scheduled_permission_unknown: displayText('content', 'permissionsUnconfirmedTaskNotStarted'),
    scheduled_models_unavailable: displayText('content', 'modelsUnavailableContinueWhenRestored'),
    cancel_requested: displayText('content', 'stoppedAsRequested'),
    model_failed: displayText('content', 'modelResponseFailedCheckChat'),
    workspace_untrusted: displayText('content', 'projectUnauthorizedResolveInChat'),
  };
  return labels[message] ?? message;
}
export function validScheduledTaskDraft(draft: ScheduledTaskDraft): boolean {
  if (
    !draft.name.trim() ||
    !draft.prompt.trim() ||
    (draft.workspaceId !== null && !draft.workspaceId) ||
    !draft.modelId
  )
    return false;
  if (
    draft.reasoningEffort !== undefined &&
    !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'].includes(
      draft.reasoningEffort,
    )
  )
    return false;
  if (
    draft.permissionMode !== undefined &&
    !['accept_edits', 'auto', 'full'].includes(draft.permissionMode)
  )
    return false;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.schedule.time)) return false;
  if (
    draft.schedule.frequency === 'weekly' &&
    (!Number.isInteger(draft.schedule.weekday) ||
      draft.schedule.weekday! < 0 ||
      draft.schedule.weekday! > 6)
  )
    return false;
  return true;
}
