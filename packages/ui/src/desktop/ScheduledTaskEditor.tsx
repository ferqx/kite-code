import { dialogLanguage } from '@kite-ai/i18n/locale';
import { type ReactNode, useId, useRef, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Input } from './components/ui/input';
import { PillSelectTrigger } from './components/ui/pill-select-trigger';
import { ButtonSpinner } from './components/ui/spinner';
import { TimePicker } from './components/ui/time-picker';
import { displayText, useLanguage, useTranslation } from './i18n';
import {
  ModelEffortSelector,
  type ModelEffortSelectorProps,
  resolveThinkingEffort,
} from './ModelEffortSelector';
import { ProjectSelector } from './NewConversation';
import { PermissionSelector } from './PermissionSelector';
import {
  type ScheduledTaskDraft,
  type ScheduledTaskReasoningEffort,
  type ScheduledTaskSummary,
  type ScheduledTasksProps,
  scheduledTaskError,
  validScheduledTaskDraft,
} from './scheduled-task-types';
import { Button, Textarea } from './ui';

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
      : (props.workspaces[0]?.id ?? (props.canStartProjectless ? null : '')),
  );
  const validWorkspace =
    workspaceId === null
      ? !!props.canStartProjectless
      : props.workspaces.some((item) => item.id === workspaceId);
  const [modelId, setModelId] = useState(initial?.modelId ?? props.models?.[0]?.id ?? '');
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
  const [weekday, setWeekday] = useState(initial?.schedule.weekday ?? 1);
  const [pending, setPending] = useState(false),
    pendingRef = useRef(false);
  const [error, setError] = useState<string>();
  const modelSelection: ModelEffortSelectorProps = {
    model: selectedModel,
    models: props.models ?? [],
    disabled: pending || !props.models?.length,
    reasoningEffort: effort,
    onModelChange: (_provider, _name, id) => {
      if (id !== undefined) {
        setModelId(id);
        setReasoningEffort(undefined);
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
      ...(frequency === 'weekly' ? { weekday } : {}),
    },
    environment: 'local',
  };
  const valid =
    validScheduledTaskDraft(draft) &&
    validWorkspace &&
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
      className="scheduled-editor right-sidebar-editor"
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
      <div className="scheduled-editor-body right-sidebar-editor-body">
        <EditorSection title={localize('taskContent')}>
          <div className="scheduled-field">
            <label className="scheduled-field-label" htmlFor={nameId}>
              {localize('name')} <span aria-hidden="true">*</span>
            </label>
            <Input
              id={nameId}
              name="name"
              className="h-9"
              value={name}
              disabled={pending}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </div>
          <div className="scheduled-field">
            <label className="scheduled-field-label" htmlFor={promptId}>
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
                  ? { selected: workspaceId === null, onSelect: () => setWorkspaceId(null) }
                  : undefined
              }
              onChange={setWorkspaceId}
            />
          </EditorRow>
          {!validWorkspace && (
            <small className="scheduled-field-hint">{localize('chooseAProject')}</small>
          )}
          <EditorRow label={localize('model')}>
            <ModelEffortSelector {...modelSelection} mode="model" />
          </EditorRow>
          {props.modelError ? (
            <small className="scheduled-field-hint" role="alert">
              {scheduledTaskError(props.modelError)}
            </small>
          ) : !selectedModel ? (
            <small className="scheduled-field-hint">
              {props.models?.length ? localize('chooseAModel') : localize('noModelsAvailable')}
            </small>
          ) : null}
          <EditorRow label={localize('reasoningEffort')}>
            <ModelEffortSelector {...modelSelection} mode="effort" />
          </EditorRow>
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
      <footer className="scheduled-editor-footer right-sidebar-editor-footer">
        <Button variant="ghost" onClick={onClose} disabled={pending}>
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
      </footer>
    </form>
  );
}
