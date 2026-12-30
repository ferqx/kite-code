import { dialogLanguage } from '@kite-ai/i18n/locale';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { DialogFooter } from './components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Input } from './components/ui/input';
import { PillSelectTrigger } from './components/ui/pill-select-trigger';
import { Popover } from './components/ui/popover';
import { ButtonSpinner } from './components/ui/spinner';
import { TimePicker } from './components/ui/time-picker';
import { displayText, useLanguage, useTranslation } from './i18n';
import {
  effortForModelSwitch,
  ModelEffortSelector,
  type ModelEffortSelectorProps,
  resolveThinkingEffort,
} from './ModelEffortSelector';
import { ProjectSelector, ProjectSettings, WorktreeSummary } from './NewConversation';
import { PermissionSelector } from './PermissionSelector';
import {
  type ScheduledProjectBranches,
  type ScheduledTaskDraft,
  type ScheduledTaskReasoningEffort,
  type ScheduledTaskSummary,
  type ScheduledTasksProps,
  scheduledTaskError,
  validScheduledTaskDraft,
} from './scheduled-task-types';
import { Button, Textarea } from './ui';

function useScheduledBranches(
  workspaceId: string | null,
  read: ScheduledTasksProps['readBranches'],
) {
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    workspaceId: string;
    read: typeof read;
    revision: number;
    branch?: ScheduledProjectBranches;
  }>();
  useEffect(() => {
    setSnapshot((current) =>
      current?.workspaceId === workspaceId && current.read === read ? current : undefined,
    );
    if (!workspaceId || !read) return;
    let active = true;
    const publish = (branch?: ScheduledProjectBranches) => {
      if (active) setSnapshot({ workspaceId, read, revision, branch });
    };
    void read(workspaceId).then(publish, () => publish());
    return () => {
      active = false;
    };
  }, [workspaceId, read, revision]);
  const current =
    snapshot?.workspaceId === workspaceId && snapshot.read === read ? snapshot : undefined;
  return {
    branch: current?.branch,
    pending: !!workspaceId && !!read && current?.revision !== revision,
    failed: !!current && !current.branch,
    refresh: () => setRevision((value) => value + 1),
  };
}

function worktreeIssue(branches: ReturnType<typeof useScheduledBranches>, selected?: string) {
  if (branches.failed) return displayText('content', 'scheduleBranchesUnavailable');
  const { branch } = branches;
  if (!branch)
    return branches.pending ? undefined : displayText('content', 'scheduleWorktreeUnavailable');
  if (!branch.worktreeAvailable) {
    return branch.hasHead
      ? displayText('activity', 'cannotCreateAWorktreeInThisProject')
      : displayText('activity', 'thisProjectHasNoCommitToCreate');
  }
  if (selected && !branch.branches.includes(selected)) {
    return displayText('activity', 'baseBranchUnavailableSelectAnother');
  }
  return undefined;
}

function ScheduleZone({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (zone: string) => void;
  disabled: boolean;
}) {
  const t = useTranslation('content');
  const [zones] = useState(() =>
    Array.from(
      new Set([
        'UTC',
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(value ? [value] : []),
        ...Intl.supportedValuesOf('timeZone'),
      ]),
    ),
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <PillSelectTrigger
          aria-label={t('scheduleZone')}
          title={value || undefined}
          disabled={disabled}
          className="scheduled-choice"
        >
          {value || t('systemZone')}
        </PillSelectTrigger>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={16}>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          <DropdownMenuRadioItem value="" indicatorPosition="end">
            {t('systemZone')}
          </DropdownMenuRadioItem>
          {zones.map((zone) => (
            <DropdownMenuRadioItem key={zone} value={zone} indicatorPosition="end">
              {zone}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function EditorSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="scheduled-editor-section" aria-label={title}>
      {children}
    </section>
  );
}
function EditorRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="scheduled-setting-row">
      <span className="scheduled-setting-label">{label}</span>
      <div className="scheduled-setting-value">{children}</div>
    </div>
  );
}
export function ScheduledTaskEditor({
  props,
  task,
  onClose,
  onSavingChange,
}: {
  props: ScheduledTasksProps;
  task?: ScheduledTaskSummary;
  onClose: () => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const localize = useTranslation('content');
  const common = useTranslation('common');

  const weekdays = [
    displayText('content', 'sun'),
    displayText('content', 'mon'),
    displayText('content', 'tue'),
    displayText('content', 'wed'),
    displayText('content', 'thu'),
    displayText('content', 'fri'),
    displayText('content', 'sat'),
  ];
  const frequencies = [
    ['daily', displayText('content', 'daily')],
    ['weekdays', displayText('content', 'weekdays')],
    ['weekly', displayText('content', 'weekly')],
  ] as const;
  const locale = useLanguage();
  const initial = task?.draft;
  const creationKey = useId(),
    formId = useId(),
    nameId = useId(),
    promptId = useId();
  const scheduleId = useId(),
    timeId = useId();
  const [name, setName] = useState(initial?.name ?? '');
  const [prompt, setPrompt] = useState(initial?.prompt ?? '');
  const [workspaceId, setWorkspaceId] = useState<ScheduledTaskDraft['workspaceId']>(
    initial
      ? initial.workspaceId
      : props.canStartProjectless
        ? null
        : (props.workspaces[0]?.id ?? ''),
  );
  const validWorkspace =
    workspaceId === null
      ? !!props.canStartProjectless
      : props.workspaces.some((item) => item.id === workspaceId);
  const [modelId, setModelId] = useState(initial?.modelId ?? '');
  const [reasoningEffort, setReasoningEffort] = useState<string | undefined>(
    initial?.reasoningEffort,
  );
  const [permissionMode, setPermissionMode] = useState<ScheduledTaskDraft['permissionMode']>(
    task ? initial?.permissionMode : 'auto',
  );
  const selectedModel = props.models?.find((model) => model.id === modelId);
  const effort = selectedModel
    ? resolveThinkingEffort(
        reasoningEffort ?? selectedModel.reasoningEffort,
        selectedModel.reasoningEffortChoices,
      )
    : undefined;
  const [frequency, setFrequency] = useState<ScheduledTaskDraft['schedule']['frequency']>(
    initial?.schedule.frequency ?? 'weekdays',
  );
  const [time, setTime] = useState(initial?.schedule.time ?? '09:00');
  const [zone, setZone] = useState(initial?.schedule.fixedTimeZone ?? '');
  const [error, setError] = useState<string>();
  const [worktree, setWorktree] = useState<{ branch?: string } | undefined>(
    initial?.environment === 'worktree' ? { branch: initial.worktreeBranch } : undefined,
  );
  const chooseProject = (next: string | null) => {
    if (next === workspaceId) return;
    setWorkspaceId(next);
    setWorktree(undefined);
    setError(undefined);
  };
  const branches = useScheduledBranches(validWorkspace ? workspaceId : null, props.readBranches);
  const { branch } = branches;
  const showSettings =
    validWorkspace &&
    (!!worktree ||
      branches.failed ||
      (branch?.repository && (branch.hasHead || branch.branches.length > 0)));
  const followLabel =
    branch?.hasHead && !branch.current ? common('commit') : localize('followCurrentBranch');
  const issue = worktreeIssue(branches, worktree?.branch);
  const [weekday, setWeekday] = useState(initial?.schedule.weekday ?? 1);
  const [pending, setPending] = useState(false),
    pendingRef = useRef(false);
  const modelSelection: ModelEffortSelectorProps = {
    model: selectedModel,
    models: props.models ?? [],
    renderProviderIcon: props.renderProviderIcon,
    disabled: pending || !props.models?.length,
    reasoningEffort: effort,
    onModelChange: (_provider, _name, id) => {
      if (id !== undefined) {
        setModelId(id);
        const choices = props.models?.find((model) => model.id === id)?.reasoningEffortChoices;
        setReasoningEffort(effortForModelSwitch(effort, choices));
      }
    },
    onReasoningEffortChange: setReasoningEffort,
  };
  const draft: ScheduledTaskDraft = {
    name: name.trim(),
    prompt: prompt.trim(),
    workspaceId,
    modelId,
    ...(effort === undefined ? {} : { reasoningEffort: effort as ScheduledTaskReasoningEffort }),
    ...(permissionMode === undefined ? {} : { permissionMode }),
    schedule: {
      frequency,
      time,
      ...(zone && { fixedTimeZone: zone }),
      ...(frequency === 'weekly' ? { weekday } : {}),
    },
    environment: worktree ? 'worktree' : 'local',
    ...(worktree?.branch && { worktreeBranch: worktree.branch }),
  };
  const valid =
    validScheduledTaskDraft(draft) &&
    validWorkspace &&
    (!worktree || (!branches.pending && !!branch?.worktreeAvailable && !issue)) &&
    !!selectedModel &&
    (effort === undefined ||
      selectedModel.reasoningEffortChoices === undefined ||
      selectedModel.reasoningEffortChoices.includes(effort as ScheduledTaskReasoningEffort) ||
      effort === selectedModel.reasoningEffort);
  const save = task
    ? props.onUpdate
      ? () => props.onUpdate!(task.id, draft)
      : undefined
    : props.onCreate
      ? () => props.onCreate!(draft, creationKey)
      : undefined;
  return (
    <form
      id={formId}
      className="scheduled-editor dialog-form"
      aria-busy={pending}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!valid || !save || pendingRef.current) return;
        const form = event.currentTarget;
        pendingRef.current = true;
        setPending(true);
        onSavingChange?.(true);
        setError(undefined);
        try {
          await save();
          onClose();
        } catch (failure) {
          if (!form.isConnected) return;
          setError(failure instanceof Error ? failure.message : String(failure));
        } finally {
          pendingRef.current = false;
          setPending(false);
          onSavingChange?.(false);
        }
      }}
    >
      <div className="scheduled-editor-body dialog-body">
        <EditorSection title={localize('taskContent')}>
          <div className="dialog-field">
            <label htmlFor={nameId}>
              {localize('name')} <span aria-hidden="true">*</span>
            </label>
            <Input
              id={nameId}
              name="name"
              value={name}
              disabled={pending}
              onChange={(event) => setName(event.target.value)}
              placeholder={localize('enterTaskName')}
              required
            />
          </div>
          <div className="dialog-field">
            <label htmlFor={promptId}>
              {localize('instructions')} <span aria-hidden="true">*</span>
            </label>
            <Textarea
              id={promptId}
              name="prompt"
              className="scheduled-prompt-input"
              value={prompt}
              disabled={pending}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={localize('describeWhatToDoOnEachRun')}
              required
            />
          </div>
        </EditorSection>
        <section className="scheduled-time-section" aria-labelledby={scheduleId}>
          <h3 className="scheduled-field-label" id={scheduleId}>
            {localize('scheduledTaskEditorSchedule')}
          </h3>
          <div className="scheduled-time-controls">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <PillSelectTrigger aria-label={localize('repeat')} disabled={pending}>
                  {frequencies.find(([value]) => value === frequency)![1]}
                </PillSelectTrigger>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" collisionPadding={16}>
                <DropdownMenuRadioGroup value={frequency}>
                  {frequencies.map(([value, label]) => (
                    <DropdownMenuRadioItem
                      key={value}
                      value={value}
                      indicatorPosition="end"
                      onSelect={() => setFrequency(value)}
                    >
                      {label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <TimePicker
              id={timeId}
              value={time}
              onValueChange={setTime}
              disabled={pending}
              form={formId}
            />
            <ScheduleZone value={zone} disabled={pending} onChange={setZone} />
            {frequency === 'weekly' && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <PillSelectTrigger
                    aria-label={localize('runOn', { 0: String(weekdays[weekday]) })}
                    disabled={pending}
                  >
                    {localize('day')}
                    {weekdays[weekday]}
                  </PillSelectTrigger>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" collisionPadding={16}>
                  <DropdownMenuRadioGroup
                    value={String(weekday)}
                    onValueChange={(value) => setWeekday(Number(value))}
                  >
                    {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                      <DropdownMenuRadioItem key={day} value={String(day)} indicatorPosition="end">
                        {localize('day')}
                        {weekdays[day]}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </section>
        <EditorSection title={localize('runSettings')}>
          <EditorRow label={localize('project')}>
            <ProjectSelector
              projects={props.workspaces}
              value={workspaceId ?? ''}
              disabled={pending || (!props.workspaces.length && !props.canStartProjectless)}
              projectless={
                props.canStartProjectless
                  ? {
                      selected: workspaceId === null,
                      onSelect: () => chooseProject(null),
                    }
                  : undefined
              }
              onChange={chooseProject}
            />
            {showSettings && workspaceId && (
              <>
                {worktree && (
                  <WorktreeSummary
                    label={common('worktree') + ' · ' + (worktree.branch ?? followLabel)}
                  />
                )}
                <Popover key={workspaceId}>
                  <ProjectSettings
                    workspace={workspaceId}
                    busy={pending}
                    branchBusy={branches.pending}
                    branch={branch}
                    schedule={{ followLabel, refresh: branches.refresh }}
                    worktree={{
                      enabled: !!worktree,
                      available: !!branch?.worktreeAvailable,
                      branch: worktree?.branch,
                      currentBranch: branch?.current,
                      issue,
                      onEnabledChange: (enabled) => {
                        setWorktree(enabled ? {} : undefined);
                        setError(undefined);
                      },
                      onBranch: (branch) => {
                        setWorktree({ branch });
                        setError(undefined);
                      },
                    }}
                  />
                </Popover>
              </>
            )}
          </EditorRow>
          {!validWorkspace ? (
            <small className="scheduled-field-hint">{localize('chooseAProject')}</small>
          ) : worktree && issue ? (
            <small className="scheduled-field-hint" role="alert">
              {issue}
            </small>
          ) : null}
          <EditorRow label={localize('model')}>
            <ModelEffortSelector {...modelSelection} />
          </EditorRow>
          {props.modelError ? (
            <small className="scheduled-field-hint" role="alert">
              {scheduledTaskError(props.modelError)}
            </small>
          ) : !props.models?.length ? (
            <small className="scheduled-field-hint">{localize('noModelsAvailable')}</small>
          ) : null}
          <EditorRow label={localize('permissions')}>
            <PermissionSelector
              language={dialogLanguage(locale)}
              mode={permissionMode}
              field={{
                onFollowDefault:
                  task && initial?.permissionMode === undefined
                    ? () => setPermissionMode(undefined)
                    : undefined,
              }}
              disabled={pending}
              onChange={setPermissionMode}
            />
          </EditorRow>
        </EditorSection>
        {!save && (
          <p className="scheduled-unavailable" role="note">
            {localize('cannotSaveTask')}
          </p>
        )}
        {error && (
          <p className="scheduled-error" role="alert">
            {localize('saveFailed')}
            {scheduledTaskError(error)}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={pending}>
          {localize('cancel')}
        </Button>
        <Button
          type="submit"
          className="primary"
          disabled={!valid || !save || pending}
          aria-busy={pending || undefined}
        >
          <ButtonSpinner active={pending} />
          {task ? localize('save') : localize('create')}
        </Button>
      </DialogFooter>
    </form>
  );
}
