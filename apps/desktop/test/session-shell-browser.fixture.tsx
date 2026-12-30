import {
  Button,
  Input,
  NativeButton,
  PillSelectTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsNavigationIcon,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@kite-ai/ui/desktop';
import type { CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { NativeDesktop } from '../src/native';
import type { NativeWindowMenuAction, NativeWindowMenuBridge } from '../src/native-menu-bridge';
import { chatEffortLevels } from '../src/native-model-preference-bridge';
import type {
  NativeSessionSearchAction,
  NativeSessionSearchPresentation,
} from '../src/native-session-search-bridge';
import type { ScheduledTask } from '../src/scheduled-task-types';
import { mcpSettingsBridgeFixture } from './mcp-settings-bridge.fixture';
import { sessionSwitchBridge } from './session-switch-bridge.fixture';
import { visualFixture } from './visualize-session.fixture';
import '../src/native-tailwind.css';
import '@kite-ai/ui/desktop/style.css';

const platform = new URL(location.href).searchParams.get('page-navigation');
const pageNavigation = platform === 'windows' || platform === 'macos';
if (pageNavigation) {
  document.documentElement.dataset.nativeWindow = 'true';
  document.documentElement.dataset.platform = platform;
  let search: NativeSessionSearchPresentation | undefined;
  let onSearchAction: ((action: NativeSessionSearchAction) => void) | undefined;
  window.kiteNativeSessionSearch = {
    present(state) {
      search = state;
    },
    close(requestId) {
      if (search?.requestId === requestId) search = undefined;
    },
    watchActions(listener) {
      onSearchAction = listener;
      return () => {
        onSearchAction = undefined;
      };
    },
  };
  window.dismissFixtureSearch = () => {
    if (search) onSearchAction?.({ type: 'close', requestId: search.requestId });
  };
}
export const control = sessionSwitchBridge({
  ...(new URL(location.href).searchParams.has('visualize')
    ? {
        active: false,
        drafts: {
          a: '〔引用输入框 · "消息输入框" · 第1稿 · 1111111111111111〕 调整 {"radius":21}\n已写的草稿',
        },
      }
    : {}),
  unselectedModel: new URL(location.href).searchParams.has('unselected-model'),
  withoutPermissions: new URL(location.href).searchParams.has('without-permissions'),
  modelEfforts: new URL(location.href).searchParams.has('distinct-efforts')
    ? { a: 'high', b: 'low' }
    : undefined,
  holdDraft: new URL(location.href).searchParams.has('model-navigation'),
  saveDrafts: pageNavigation || new URL(location.href).searchParams.has('visualize'),
  protocol: 'chat-completions',
  modelNames: { b: 'Model B Extended Reasoning Route' },
  replyParagraphs:
    pageNavigation ||
    new URL(location.href).searchParams.has('long') ||
    new URL(location.href).searchParams.has('long-history')
      ? 40
      : new URL(location.href).searchParams.has('model-navigation')
        ? 20
        : 0,
  initialSelection: !new URL(location.href).searchParams.has('long'),
  worktreeNavigation: new URL(location.href).searchParams.has('worktree-navigation'),
  workspaceGit: new URL(location.href).searchParams.has('workspace-git'),
  shellDetails: new URL(location.href).searchParams.has('shell-details'),
  manageSessions: new URL(location.href).searchParams.has('manage-sessions'),
  sessionSidebar: new URL(location.href).searchParams.has('session-sidebar'),
  turnNotifications:
    new URL(location.href).searchParams.has('turn-notifications') ||
    new URL(location.href).searchParams.has('worktree-indicator'),
  cacheMetrics: !['none', 'context'].includes(
    new URL(location.href).searchParams.get('metrics') ?? '',
  ),
  contextUsage: ['both', 'context'].includes(
    new URL(location.href).searchParams.get('metrics') ?? '',
  ),
});
declare global {
  interface Window {
    sessionShellFixture: typeof control;
    remountSessionShellFixture: () => void;
    dismissFixtureSearch?: () => void;
    fixtureWindowMenu?: { opened: number; dispatch(action: NativeWindowMenuAction): void };
  }
}
if (platform === 'windows') {
  let onAction: ((action: NativeWindowMenuAction) => void) | undefined;
  const menu = {
    opened: 0,
    dispatch(action: NativeWindowMenuAction) {
      onAction?.(action);
    },
  };
  Object.assign(control.bridge, {
    async showWindowMenu() {
      menu.opened++;
    },
    watchWindowMenuAction(listener) {
      onAction = listener;
      return () => {
        onAction = undefined;
      };
    },
  } satisfies NativeWindowMenuBridge);
  window.fixtureWindowMenu = menu;
}
Object.defineProperty(window, 'kiteNative', { value: control.bridge });
if (new URL(location.href).searchParams.has('model-options')) {
  const request = control.bridge.request.bind(control.bridge);
  control.bridge.request = async (input) => {
    const result = await request(input);
    if (
      input.method !== 'input.models.read' ||
      !result ||
      !('kind' in result) ||
      result.kind !== 'settings.models' ||
      !('models' in result)
    )
      return result;
    const [first, second] = result.models.map((model) => ({
      ...model,
      reasoningEffortChoices: [...chatEffortLevels],
    }));
    if (!first || !second) return result;
    const restrictedConnection = 'a'.repeat(64);
    const maxConnection = 'b'.repeat(64);
    return {
      ...result,
      providerEfforts: [
        { connectionId: restrictedConnection, choices: ['low', 'high'] },
        { connectionId: maxConnection, choices: ['low', 'medium', 'high', 'xhigh', 'max'] },
      ],
      models: [
        {
          ...first,
          id: 'gpt-5.4',
          provider: 'OpenAI',
          model: 'GPT-5.4',
          connectionId: maxConnection,
        },
        { ...first, provider: 'OpenAI', model: 'GPT-5.4 mini' },
        { ...first, id: 'codex', provider: 'ChatGPT / Codex（本机）', model: 'GPT-5.3 Codex' },
        { ...second, id: 'deepseek', provider: 'DeepSeek', model: 'DeepSeek V4 Pro' },
        {
          ...second,
          provider: 'DeepSeek',
          alias: '代码审查',
          connectionId: restrictedConnection,
        },
        { ...second, id: 'qwen3:8b', provider: 'Ollama', model: 'Qwen3 8B' },
        { ...second, id: 'qwen3-coder:30b', provider: 'Ollama', model: 'Qwen3 Coder 30B' },
        ...['qwen3-coder-plus', 'qwen3-coder-flash'].map((id) => ({
          ...second,
          id,
          provider: 'Ollama',
          model: id,
          alias: '代码补全',
        })),
        ...Array.from({ length: 9 }, (_, i) => ({
          ...second,
          id: `local-${i}`,
          provider: 'Ollama',
          model: `Local ${i}`,
        })),
      ],
    };
  };
}
if (new URL(location.href).searchParams.has('visualize')) {
  const fail = visualFixture(control.bridge);
  if (new URL(location.href).searchParams.has('fail')) fail();
}
window.sessionShellFixture = control;
if (
  new URL(location.href).searchParams.has('utility-layout') ||
  new URL(location.href).searchParams.has('settings-geometry')
) {
  const request = control.bridge.request.bind(control.bridge);
  control.bridge.request = async (input) => {
    if (input.method === 'settings.skills.open')
      return {
        kind: 'settings.skills.page',
        readId: input.readId,
        scope: { generation: input.generation, storeId: 'store' },
        page: {
          version: 1,
          storeId: 'store',
          scope: 'user',
          revision: 'b'.repeat(64),
          availability: 'available',
          reason: null,
          entries: [
            {
              id: 'sample-skill',
              name: '示例 Skill',
              description:
                '用于整理跨团队评审会议。将各组意见按议题归类，区分已经达成的共识、仍待确认的问题和需要跟进的任务。保留发言人的原意和相关文档的引用，标出每项任务的负责人和截止日期。没有明确时间或负责人时，留待下次会议确认。输出包含会议摘要、讨论要点和行动清单，便于参会者快速回顾。',
              source: { scope: 'user', origin: '.agents' },
              version: 'a'.repeat(64),
              enabled: true,
              state: 'available',
              reason: null,
              requiredCapabilities: [],
              missingCapabilities: [],
            },
          ],
          nextAfterId: null,
          complete: true,
        },
      };
    if (input.method === 'settings.skills.document')
      return {
        kind: 'settings.skills.document',
        readId: input.readId,
        scope: { generation: input.generation, storeId: 'store' },
        document: {
          storeId: 'store',
          skillId: input.skillId,
          skillVersion: input.skillVersion,
          revision: input.revision,
          body: [
            '按议程整理会议结论。',
            ['```text', '会议记录'.repeat(40), '```'].join('\n'),
            ...Array.from({ length: 24 }, (_, i) => `${i + 1}. 记录决策、负责人和时间。`),
          ].join('\n\n'),
        },
      };
    if (
      input.method === 'settings.skills.close' ||
      input.method === 'settings.skills.document.close'
    )
      return null;
    return request(input);
  };
}
if (new URL(location.href).searchParams.has('utility-layout')) {
  const request = control.bridge.request.bind(control.bridge);
  const scheduledLayout = new URL(location.href).searchParams.has('scheduled-layout');
  const weeklyReport = {
    id: 'weekly-report',
    name: '每周报告',
    prompt: '整理每周进展',
    workspaceId: 'w',
    modelId: 'model-a',
    storeId: 'store',
    enabled: false,
    nextRunAt: null,
    createdAt: 1,
    updatedAt: 1,
    schedule: { frequency: 'weekdays' as const, time: '09:00', timeZone: 'UTC' },
  };
  let tasks: ScheduledTask[] = [
    ...Array.from({ length: 8 }, (_, index) => ({
      ...weeklyReport,
      id: `weekly-archive-${index + 1}`,
      name: `每周归档 ${index + 1}`,
    })),
    scheduledLayout
      ? { ...weeklyReport, enabled: true, nextRunAt: Date.UTC(2026, 11, 14, 9) }
      : weeklyReport,
    { ...weeklyReport, id: 'monthly-report', name: '每月报告', prompt: '整理每月进展' },
  ];
  control.bridge.request = async (input) => {
    if (scheduledLayout && input.method === 'directory') {
      const result = await request(input);
      if (result && 'workspaces' in result) return { ...result, canStartProjectless: true };
      return result;
    }
    if (input.method === 'scheduled.branch') {
      return {
        kind: 'conversation.branch',
        storeId: 'store',
        workspaceId: input.workspaceId,
        repository: true,
        hasHead: true,
        worktreeAvailable: true,
        current: 'main',
        label: 'main',
        branches: ['main', 'release/next'],
      };
    }
    if (input.method === 'outputs.library') {
      await request(input);
      return {
        kind: 'outputs.library',
        page: {
          storeId: input.storeId,
          items: Array.from({ length: 32 }, (_, index) => ({
            storeId: input.storeId,
            sessionId: 'a',
            rootSessionId: 'a',
            sessionTitle: 'Session A',
            fileId: index.toString(16).padStart(64, '0'),
            locator: { kind: 'delivery', key: `delivery/00000000000000000001/job/file-${index}` },
            ownerRunId: 'run-a',
            name: `报告-${index + 1}.md`,
            mediaType: 'text/markdown',
            size: '10',
            publishedAt: '2026-12-01T00:00:00Z',
          })),
        },
      };
    }
    if (input.method === 'settings.userMcp.read')
      return {
        kind: 'settings.userMcp',
        observationId: 1,
        storeId: 'store',
        canWrite: true,
        errors: [],
        sources: [],
      };
    if (input.method === 'settings.userMcp.close') return null;
    if (input.method === 'settings.plugins.list') {
      return {
        kind: 'settings.plugins.list',
        plugins: [
          {
            pluginId: 'summary-notes',
            marketplaceEntryId: 'registry:io.example/summary-notes',
            enabled: true,
            source: 'https://example.test/summary-notes',
            revision: 'fixture',
            manifest: { name: 'summary-notes', version: '1.0.0' },
            skills: [],
            mcp: [],
            diagnostics: [],
          },
        ],
      };
    }
    if (
      input.method === 'scheduled.list' ||
      input.method === 'scheduled.delete' ||
      input.method === 'scheduled.save'
    ) {
      if (input.method === 'scheduled.save') {
        const update = input.input;
        tasks = tasks.map((task) =>
          task.id === update.id
            ? {
                ...task,
                ...update,
                id: task.id,
                schedule: { ...task.schedule, ...update.schedule },
              }
            : task,
        );
      }
      if (input.method === 'scheduled.delete') tasks = tasks.filter((task) => task.id !== input.id);
      return {
        kind: 'scheduled.tasks',
        tasks,
        runs: [
          {
            id: 'weekly-run',
            taskId: weeklyReport.id,
            originStoreId: 'store',
            occurrenceAt: 1,
            sessionId: 'b',
            createCommandId: 'weekly-create',
            startCommandId: 'weekly-start',
            status: 'completed',
            createdAt: 1,
            finishedAt: 2,
            updatedAt: 2,
          },
        ],
      };
    }
    return request(input);
  };
}
if (new URL(location.href).searchParams.has('rename-workspaces')) {
  const request = control.bridge.request.bind(control.bridge);
  const key = (storeId: string, id: string) =>
    `fixture.workspace-name.${JSON.stringify([storeId, id])}`;
  const withNames = (directory: import('../src/native-bridge').NativeDirectory) => ({
    ...directory,
    canRenameWorkspaces: true,
    workspaces: directory.workspaces.map((workspace) => ({
      ...workspace,
      name: localStorage.getItem(key(directory.storeId, workspace.id)) ?? workspace.name,
    })),
  });
  control.bridge.request = async (input) => {
    if (input.method === 'draft.read' && input.sessionId === 'new-conversation')
      return {
        id: 'preparation',
        storeId: 'store',
        workspaceId: input.sessionId,
        rootSessionId: input.sessionId,
        revision: 0,
        content: '',
      };
    if (input.method === 'workspace.openProjectFolder') {
      document.documentElement.dataset.openedProject = JSON.stringify(input);
      return null;
    }
    if (input.method === 'workspace.rename') {
      localStorage.setItem(key(input.expectedStoreId, input.workspaceId), input.name);
      return control.bridge.request({ method: 'directory', generation: input.generation });
    }
    const value = await request(input);
    if (value && 'workspaces' in value) return withNames(value);
    if (value && 'directory' in value && value.directory)
      return { ...value, localFileReferences: true, directory: withNames(value.directory) };
    return value;
  };
}
const settingsGeometry = new URL(location.href).searchParams.has('settings-geometry');
if (settingsGeometry) {
  const mcpRequest = mcpSettingsBridgeFixture(
    new URL(location.href).searchParams.has('mcp-errors') ? 'errors' : 'normal',
  );
  document.documentElement.dataset.platform = 'windows';
  document.documentElement.dataset.nativeWindow = 'true';
  document.documentElement.dataset.windowMaterial = 'mica';
  const request = control.bridge.request.bind(control.bridge);
  control.bridge.request = async (input) => {
    if (input.method === 'settings.storage.trees' || input.method === 'settings.storage.inspect') {
      const trees = ['sidebar', 'preview', 'search'].map((commandId, i) => ({
        commandId,
        path:
          i === 1
            ? `~/Kite/worktrees/worktree-${'a'.repeat(64)}/${commandId}`
            : `~/Kite/worktrees/${commandId}`,
        status:
          input.method === 'settings.storage.trees'
            ? ('checking' as const)
            : i === 0
              ? ('ready' as const)
              : i === 1
                ? ('dirty' as const)
                : ('occupied' as const),
        ...(i === 0 && input.method === 'settings.storage.inspect'
          ? { fingerprint: 'a'.repeat(64) }
          : {}),
      }));
      return {
        kind: 'settings.storage.trees',
        storeId: input.expectedStoreId,
        rows:
          input.method === 'settings.storage.trees'
            ? trees
            : trees.filter((t) => t.commandId === input.commandId),
      };
    }
    if (input.method === 'settings.storage.deleteTrees')
      return {
        kind: 'settings.storage.deletion',
        storeId: input.expectedStoreId,
        phase: 'cancelled',
        applied: [],
      };
    if (input.method === 'settings.storage.read') {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return {
        kind: 'settings.storage',
        storeId: input.expectedStoreId,
        capacity: 512 * 2 ** 30,
        free: 160 * 2 ** 30,
        available: 152 * 2 ** 30,
        sizes: {
          database: 240 * 2 ** 20,
          blobs: 720 * 2 ** 20,
          desktop: 60 * 2 ** 20,
          other: 4 * 2 ** 20,
        },
      };
    }
    if (input.method === 'settings.archive.read')
      return {
        kind: 'settings.archive',
        storeId: input.expectedStoreId,
        revision: 0,
        canDelete: true,
        rows: [],
      };
    if (input.method === 'scheduled.list') return { kind: 'scheduled.tasks', tasks: [], runs: [] };
    if (input.method === 'directory') {
      const result = await request(input);
      return result && 'workspaces' in result ? { ...result, canConfigureWorktrees: true } : result;
    }
    if (input.method === 'settings.plugins.list')
      return { kind: 'settings.plugins.list', plugins: [] };
    if (input.method === 'settings.general.worktree.read') {
      return {
        kind: 'settings.general.worktree',
        storeId: 'store',
        customDirectory: null,
        defaultDirectory: '/profile/worktrees',
      };
    }
    if (input.method === 'settings.general.shell.read')
      return {
        kind: 'settings.general.shell',
        storeId: 'store',
        preference: 'git-bash',
        automatic: 'git-bash',
        gitBashAvailable: true,
        powerShellAvailable: true,
        powerShellVersion: '5.1.26100.10068',
        powerShell7Version: null,
      };
    if (input.method === 'settings.models.read')
      return {
        kind: 'settings.models',
        storeId: 'store',
        scope: 'user',
        observationId: 1,
        canWrite: true,
        errors: [],
        defaultModelId: null,
        models: [
          {
            id: 'demo-a',
            provider: 'compatible',
            model: 'Demo A',
            enabled: false,
            configured: true,
            diagnostics: [],
          },
          {
            id: 'demo-b',
            provider: 'compatible',
            model: 'Demo B',
            enabled: true,
            configured: true,
            diagnostics: [],
          },
        ],
      };
    if (input.method.startsWith('settings.userMcp.'))
      return (
        (await mcpRequest(input as import('../src/mcp-bridge').NativeUserMcpRequest)) ??
        request(input)
      );
    if (input.method === 'settings.providers.read')
      return {
        kind: 'settings.providers',
        storeId: 'store',
        observationId: 1,
        canWrite: true,
        errors: [],
        providers: [
          {
            id: 'openai',
            label: 'OpenAI',
            requiresCredential: true,
            defaultBaseURL: 'https://api.openai.com/v1',
            connections: [],
          },
          {
            id: 'compatible',
            label: '自定义服务商',
            requiresCredential: false,
            defaultBaseURL: '',
            connections: [
              {
                id: 'demo',
                name: 'Demo Service',
                baseURL: 'https://example.com/v1',
                protocol: 'chat-completions',
                hasCredential: false,
                modelNames: ['Demo A', 'Demo B'],
                modelIds: ['demo-a', 'demo-b'],
                defaultModelIds: [],
                canWrite: true,
              },
              {
                id: 'long-name',
                name: '长名称提供商 / A service with a longer connection name',
                baseURL: 'https://example.com/v1',
                protocol: 'responses',
                hasCredential: false,
                modelNames: [],
                modelIds: [],
                defaultModelIds: [],
                canWrite: false,
              },
            ],
          },
          {
            id: 'codex',
            label: 'ChatGPT / Codex',
            requiresCredential: false,
            defaultBaseURL: '',
            connections: [
              {
                id: 'local',
                name: 'ChatGPT / Codex（本机）',
                baseURL: '',
                protocol: 'responses',
                hasCredential: false,
                modelNames: [],
                modelIds: [],
                defaultModelIds: [],
                canWrite: false,
              },
            ],
          },
        ],
      };
    return request(input);
  };
}
const formControls = new URL(location.href).searchParams.has('form-controls');
if (formControls)
  document.documentElement.dataset.theme =
    new URL(location.href).searchParams.get('theme') ?? 'light';
let root = createRoot(document.getElementById('root')!);
window.remountSessionShellFixture = () => {
  root.unmount();
  root = createRoot(document.getElementById('root')!);
  root.render(<NativeDesktop nativeWindow={settingsGeometry || pageNavigation} />);
};
root.render(
  formControls ? (
    <section className="kite-client" aria-label="公共表单组件" style={{ padding: 24 }}>
      {['normal', 'invalid', 'disabled'].map((state) => (
        <fieldset
          key={state}
          data-control-state={state}
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 12,
            marginBottom: 24,
          }}
        >
          <legend>{state}</legend>
          <Input
            aria-label={`${state}-input`}
            defaultValue="输入内容"
            aria-invalid={state === 'invalid'}
            disabled={state === 'disabled'}
          />
          <Select defaultValue="a" disabled={state === 'disabled'}>
            <SelectTrigger aria-label={`${state}-select`} aria-invalid={state === 'invalid'}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="a">选项 A</SelectItem>
              <SelectItem value="b">选项 B</SelectItem>
            </SelectContent>
          </Select>
          <Textarea
            aria-label={`${state}-textarea`}
            defaultValue="多行内容"
            aria-invalid={state === 'invalid'}
            disabled={state === 'disabled'}
          />
        </fieldset>
      ))}
      {[
        ['项目设置', '项目配置与偏好设置中的完整项目名称'],
        ['Settings', 'Typography with long names and descending glyphs'],
      ].map(([label, longLabel]) => (
        <div
          key={label}
          data-control-alignment-row
          style={
            {
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              marginBottom: 12,
              '--select-font-size': '14px',
              '--select-line-height': '20px',
            } as CSSProperties
          }
        >
          <Button data-measure-control>
            <SettingsNavigationIcon name="general" />
            {label}
          </Button>
          <NativeButton className="button" data-measure-control>
            {label}
          </NativeButton>
          <Select defaultValue="initial">
            <SelectTrigger data-measure-control style={{ width: 124 }}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="initial">{longLabel}</SelectItem>
              <SelectItem value="other">{label}</SelectItem>
            </SelectContent>
          </Select>
          <PillSelectTrigger
            data-measure-control
            leading={<SettingsNavigationIcon name="general" />}
            style={{ width: 124 }}
          >
            {longLabel}
          </PillSelectTrigger>
          <Tabs defaultValue="initial">
            <TabsList>
              <TabsTrigger data-measure-control value="initial">
                {label}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      ))}
      <fieldset aria-label="公共开关组件" style={{ display: 'flex', gap: 24, padding: 16 }}>
        <legend>Switch</legend>
        <Switch aria-label="switch-off" />
        <Switch aria-label="switch-on" defaultChecked />
        <Switch aria-label="switch-disabled" defaultChecked disabled />
      </fieldset>
    </section>
  ) : (
    <>
      <NativeDesktop nativeWindow={settingsGeometry || pageNavigation} />
      {new URL(location.href).searchParams.has('turn-notifications') && (
        <section
          aria-label="完成提醒测试夹具"
          style={{ position: 'fixed', right: 8, top: 8, zIndex: 9999 }}
        >
          <button type="button" onClick={() => control.setTurn('b', 'completed')}>
            结束 B
          </button>
          <button type="button" onClick={() => control.setTurn('b', 'running', 'next-b')}>
            运行 B
          </button>
          <button type="button" onClick={() => control.setTurn('b', 'failed', 'next-b')}>
            B 新一轮失败
          </button>
          <button type="button" onClick={() => control.setTurn('a', 'completed')}>
            结束 A
          </button>
          <button type="button" onClick={() => control.setTurn('a', 'running', 'next-a')}>
            运行 A
          </button>
          <button type="button" onClick={() => control.setTurn('a', 'failed', 'next-a')}>
            A 新一轮失败
          </button>
          <button type="button" onClick={() => control.hold()}>
            暂停读取
          </button>
          <button type="button" onClick={() => control.release('selection')}>
            释放选择
          </button>
          <button type="button" onClick={() => control.release('models')}>
            释放模型
          </button>
          <button type="button" onClick={() => control.release('history')}>
            释放历史
          </button>
          <button type="button" onClick={() => control.release('receipt')}>
            释放已读保存
          </button>
          <button type="button" onClick={() => control.resume()}>
            恢复读取
          </button>
          <button type="button" onClick={() => control.fail(true)}>
            读取失败
          </button>
          <button type="button" onClick={() => control.fail(false)}>
            读取恢复
          </button>
          <button type="button" onClick={() => control.failReceipt(true)}>
            已读保存失败
          </button>
          <button type="button" onClick={() => control.failReceipt(false)}>
            已读保存恢复
          </button>
        </section>
      )}
    </>
  ),
);
