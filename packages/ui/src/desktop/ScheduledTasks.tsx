import { Add01Icon, AlarmClockIcon, Search01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from './components/ui/dialog';
import { Input } from './components/ui/input';
import { ScrollArea } from './components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './components/ui/tabs';
import { ScheduledTaskCard } from './ScheduledTaskCard';
import { ScheduledTaskDetails } from './ScheduledTaskDetails';
import { ScheduledTaskEditor } from './ScheduledTaskEditor';
import type { ScheduledTaskSummary, ScheduledTasksProps } from './scheduled-task-types';
import { Button } from './ui';

// Keep the public host contract and editor entry point stable.
export { ScheduledTaskEditor } from './ScheduledTaskEditor';
export type {
  ScheduledTaskDraft,
  ScheduledTaskRunSummary,
  ScheduledTaskSummary,
  ScheduledTasksProps,
} from './scheduled-task-types';
export { validScheduledTaskDraft } from './scheduled-task-types';

type Editor = { trigger: HTMLButtonElement; task?: ScheduledTaskSummary };

export function ScheduledTasks(props: ScheduledTasksProps & { backLinkHost?: HTMLElement | null }) {
  const titleId = useId();
  const searchId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const [dialogHost, setDialogHost] = useState<HTMLElement | null>(null);
  const attachSurface = useCallback((node: HTMLDivElement | null) => {
    setDialogHost(
      node?.closest<HTMLElement>('[data-window-dialog-host]') ??
        node?.closest<HTMLElement>('.kite-client.shell') ??
        node,
    );
  }, []);
  const [editor, setEditor] = useState<Editor>();
  const editorFocusOwner = useRef<Editor>(undefined);
  const [localTaskId, setLocalTaskId] = useState<string>();
  const { detailNavigation } = props;
  const taskId = detailNavigation ? detailNavigation.taskId : localTaskId;
  const changeTask = detailNavigation?.onChange ?? setLocalTaskId;
  const controlledDetail = detailNavigation !== undefined;
  const previousDetail = useRef<string>(undefined);
  const selectedTask = props.tasks.find((task) => task.id === taskId);
  const selectedId = selectedTask?.id;
  const restoreFocus = useCallback((origin?: HTMLButtonElement) => {
    (origin?.isConnected ? origin : title.current)?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const previousId = previousDetail.current;
    previousDetail.current = selectedId;
    if (selectedId !== undefined || previousId === undefined) return;
    if (!controlledDetail) setLocalTaskId(undefined);
    if (editorFocusOwner.current) return;
    const origin = Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>('[data-scheduled-task-id]') ?? [],
    ).find((button) => button.dataset.scheduledTaskId === previousId);
    restoreFocus(origin);
  }, [selectedId, controlledDetail, restoreFocus]);
  const [filter, setFilter] = useState<'all' | 'active' | 'paused'>('all');
  const [search, setSearch] = useState('');
  function showFirstTask() {
    if (viewport.current) viewport.current.scrollTop = 0;
  }
  const query = search.trim().toLocaleLowerCase();
  const visible = props.tasks.filter(
    (task) =>
      (filter === 'all' || task.status === filter) &&
      (!query ||
        `${task.name}\n${task.prompt}\n${task.workspaceLabel}`.toLocaleLowerCase().includes(query)),
  );
  function openEditor(trigger: HTMLButtonElement, task?: ScheduledTaskSummary) {
    const next = { trigger, task };
    editorFocusOwner.current = next;
    setEditor(next);
  }
  const [editorSaving, setEditorSaving] = useState(false);
  const closeEditor = () => setEditor((current) => (current === editor ? undefined : current));
  const content = (
    <>
      {!props.onCreate && (
        <p className="scheduled-unavailable" role="note">
          当前无法新建定时任务。
        </p>
      )}
      {props.error && (
        <p className="scheduled-error" role="alert">
          {props.error}
        </p>
      )}
      {visible.length ? (
        <section ref={list} className="scheduled-list" aria-label="定时任务列表">
          {visible.map((task) => (
            <ScheduledTaskCard
              key={task.id}
              task={task}
              props={props}
              onEditTask={(task, trigger) => openEditor(trigger, task)}
              onOpenTask={changeTask}
            />
          ))}
        </section>
      ) : props.tasks.length ? (
        <section className="scheduled-empty scheduled-filter-empty">
          <HugeiconsIcon icon={Search01Icon} aria-hidden="true" />
          <h2>无匹配定时任务</h2>
          <Button
            variant="secondary"
            onClick={() => {
              showFirstTask();
              setFilter('all');
              setSearch('');
              searchInput.current?.focus();
            }}
          >
            清除筛选
          </Button>
        </section>
      ) : !props.loading && !props.error ? (
        <section className="scheduled-empty">
          <div className="scheduled-empty-icon">
            <HugeiconsIcon icon={AlarmClockIcon} aria-hidden="true" />
          </div>
          <h2>暂无定时任务</h2>
          {props.onCreate && <p>选择项目和运行时间，让 Kite 按计划执行任务。</p>}
        </section>
      ) : null}
    </>
  );
  return (
    <div className="scheduled-surface" ref={attachSurface}>
      <ScrollArea
        className="scheduled-scroll"
        nativeScrollbars
        viewportRef={viewport}
        viewportClassName="utility-page-scrollbar"
        inert={!!selectedTask || undefined}
      >
        <Tabs
          value={filter}
          onValueChange={(value) => {
            if (value === 'all' || value === 'active' || value === 'paused') {
              showFirstTask();
              setFilter(value);
            }
          }}
          asChild
        >
          <section
            className="scheduled-page utility-page-content"
            aria-labelledby={titleId}
            aria-busy={props.loading || undefined}
          >
            <header className="scheduled-page-header utility-page-top">
              <div className="utility-page-heading">
                <h1 id={titleId} ref={title} tabIndex={-1}>
                  定时任务
                </h1>
                <Button
                  className="primary scheduled-create"
                  size="default"
                  aria-label="新建"
                  aria-haspopup="dialog"
                  onClick={(event) => openEditor(event.currentTarget)}
                >
                  <HugeiconsIcon icon={Add01Icon} aria-hidden="true" />
                  新建
                </Button>
              </div>
              {!!props.tasks.length && (
                <div className="utility-page-toolbar">
                  <TabsList aria-label="筛选定时任务" className="utility-page-filters">
                    {(
                      [
                        ['all', '全部'],
                        ['active', '已启用'],
                        ['paused', '已暂停'],
                      ] as const
                    ).map(([value, label]) => (
                      <TabsTrigger key={value} value={value} aria-label={`${label}定时任务`}>
                        {label}
                        <span className="scheduled-count" aria-hidden="true">
                          {
                            props.tasks.filter((task) => value === 'all' || task.status === value)
                              .length
                          }
                        </span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  <label className="utility-page-search" htmlFor={searchId}>
                    <HugeiconsIcon icon={Search01Icon} aria-hidden="true" />
                    <Input
                      ref={searchInput}
                      id={searchId}
                      type="search"
                      aria-label="搜索定时任务"
                      placeholder="搜索定时任务或项目"
                      value={search}
                      onChange={(event) => {
                        showFirstTask();
                        setSearch(event.target.value);
                      }}
                    />
                  </label>
                </div>
              )}
              {!!props.tasks.length && (
                <div className="scheduled-columns" aria-hidden="true">
                  <span>任务名称</span>
                  <span>项目</span>
                  <span>运行计划</span>
                  <span>运行记录</span>
                </div>
              )}
            </header>
            {props.tasks.length ? (
              <TabsContent value={filter} className="m-0">
                {content}
              </TabsContent>
            ) : (
              content
            )}
          </section>
        </Tabs>
      </ScrollArea>
      {selectedTask && (
        <div className="scheduled-detail-page">
          <ScheduledTaskDetails
            key={selectedTask.id}
            task={selectedTask}
            backHref={`#${titleId}`}
            backLinkHost={props.backLinkHost}
            onBack={() => changeTask(undefined)}
            onEdit={
              props.onUpdate && selectedTask.draft
                ? (trigger) => openEditor(trigger, selectedTask)
                : undefined
            }
            onOpenRun={props.onOpenRun}
          />
        </div>
      )}
      {editor && dialogHost && (
        <Dialog open onOpenChange={(open) => !open && !editorSaving && closeEditor()}>
          <DialogPortal container={dialogHost}>
            <div className="kite-client scheduled-dialog-layer" data-window-modal="">
              <DialogOverlay
                className="scheduled-dialog-overlay"
                onMouseDown={(event) => event.preventDefault()}
              />
              <DialogContent
                portalled={false}
                showOverlay={false}
                closeDisabled={editorSaving}
                className="scheduled-dialog"
                aria-describedby={undefined}
                onInteractOutside={(event) => event.preventDefault()}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  if (editorFocusOwner.current !== editor) return;
                  editorFocusOwner.current = undefined;
                  restoreFocus(editor.trigger);
                }}
              >
                <DialogTitle>{editor.task ? '编辑定时任务' : '新建定时任务'}</DialogTitle>
                <ScheduledTaskEditor
                  props={props}
                  task={editor.task}
                  onClose={closeEditor}
                  onSavingChange={setEditorSaving}
                />
              </DialogContent>
            </div>
          </DialogPortal>
        </Dialog>
      )}
    </div>
  );
}
