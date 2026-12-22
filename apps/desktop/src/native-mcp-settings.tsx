import type { UserMcpSettingsView, UserMcpToolsPage } from '@kite-ai/client';
import {
  googleWorkspaceMcpName,
  googleWorkspaceMcpUrl,
  googleWorkspaceServices,
} from '@kite-ai/plugins/google-workspace';
import {
  Button,
  Input,
  SettingsActionIcon,
  SettingsNavigationIcon,
  Switch,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type {
  NativeUserMcpFacts,
  NativeUserMcpOperation,
  NativeUserMcpRequest,
  NativeUserMcpResult,
  NativeUserMcpSubmission,
} from './mcp-bridge';
import type { NativeSettingsEditorControl, NativeSettingsRequestPort } from './native-bridge';
import { nativeMarketSourceLabels } from './native-market-source-labels';
import {
  emptyMcpDraft,
  type McpAddDraft,
  mcpDraftEntry,
  NativeMcpAddFields,
} from './native-mcp-add-form';
import { McpSourceMenu, McpToolCatalogue } from './native-mcp-components';
import {
  mcpSettingsError as errorMessage,
  type McpFeedbackNotice,
  mcpFeedbackNotices,
} from './native-mcp-feedback';
import { useRefreshAfterSettings } from './native-plugin-catalogue';
import { NativePluginMcpSettings, type PluginSession } from './native-plugin-mcp-settings';
import { StoreIcon } from './native-plugin-storefront';
import { useNativeSettingsFeedback } from './native-settings-feedback';
import { NativeSettingsDetail } from './native-settings-heading';
import { NativeSettingsListRow } from './native-settings-list-row';
import { NativeWorkspaceMcpSources } from './native-workspace-mcp-sources';
import type { NativeInstalledPlugin, NativePluginComponentToggle } from './plugin-bridge';

type Source = UserMcpSettingsView['sources'][number];
const pending = (value: NativeUserMcpSubmission) =>
  ['submitting', 'pending', 'outcome_unknown'].includes(value.phase);
const errorCode = (error: unknown) =>
  (error as { code?: string })?.code ?? (error as Error)?.message ?? '';
const operationLabel: Record<NativeUserMcpOperation['kind'], string> = {
  get add() {
    return displayText('settings', 'addMCP');
  },
  get remove() {
    return displayText('settings', 'deleteMCP');
  },
  get enabled() {
    return displayText('settings', 'changeEnabledState');
  },
  get authStatus() {
    return displayText('settings', 'checkSigninStatus');
  },
  get login() {
    return displayText('settings', 'signIn');
  },
  get authRefresh() {
    return displayText('settings', 'refreshSignin');
  },
  get clear() {
    return displayText('settings', 'signOut');
  },
  get revoke() {
    return displayText('settings', 'revokeAccess');
  },
  get bind() {
    return displayText('settings', 'linkCredentials');
  },
  get connect() {
    return displayText('settings', 'connect');
  },
  get refresh() {
    return displayText('settings', 'refreshTools');
  },
  get reconnect() {
    return displayText('settings', 'reconnect');
  },
  get disconnect() {
    return displayText('settings', 'disconnect');
  },
};
const connectionLabel = (source: Source) =>
  !source.configured && source.connection.state !== 'disconnected'
    ? source.connection.state === 'outcome_unknown'
      ? displayText('settings', 'connectionPending')
      : displayText('settings', 'cleanupPending')
    : !source.enabled
      ? displayText('settings', 'disabled')
      : {
          disconnected: displayText('settings', 'disconnected'),
          connecting: displayText('settings', 'connecting'),
          ready: displayText('settings', 'connected'),
          failed: displayText('settings', 'connectionFailed'),
          outcome_unknown: displayText('settings', 'connectionPending'),
        }[source.connection.state];
const authenticationLabel = (source: Source) =>
  source.authentication.policy === 'environment'
    ? displayText('settings', 'useEnvironmentVariables')
    : {
        none: displayText('settings', 'noSigninRequired'),
        missing: displayText('settings', 'signedOut'),
        present: displayText('settings', 'signedIn'),
        locked: displayText('settings', 'credentialsLocked'),
        unavailable: displayText('settings', 'signinStatusUnavailable'),
        unknown: displayText('settings', 'notChecked'),
      }[source.authentication.status];

export function NativeMcpSettings({
  bridge,
  generation,
  storeId,
  submissions,
  panelHost,
  editorControl,
  onRequestEditorClose,
  addFrom,
  settingsOpen = false,
  switchesOnly = false,
  showWorkspaceReview = false,
  onDirectory,
  query = '',
  listFocus,
  marketplaces,
  onComponentChange,
  componentPending,
  marketSession,
  onReturnToSession,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  submissions: readonly NativeUserMcpSubmission[];
  panelHost: HTMLElement | null;
  editorControl?: RefObject<NativeSettingsEditorControl | null>;
  onRequestEditorClose?: () => void;
  addFrom?: { readonly trigger: HTMLElement };
  settingsOpen?: boolean;
  switchesOnly?: boolean;
  showWorkspaceReview?: boolean;
  onDirectory?(state: { empty: boolean; writable: boolean }): void;
  query?: string;
  listFocus?: RefObject<HTMLElement | null>;
  marketplaces?: readonly NativeInstalledPlugin[];
  onComponentChange?(selection: NativePluginComponentToggle): void;
  componentPending?: boolean;
  marketSession?: PluginSession;
  onReturnToSession?: () => void;
}) {
  const settingsCopy = useTranslation('settings');

  const fieldId = useId();
  const [facts, setFacts] = useState<NativeUserMcpFacts>();
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [reading, setReading] = useState(false),
    [busy, setBusy] = useState(false);
  const [observationValid, setObservationValid] = useState(false);
  const [panel, setPanel] = useState<
    | { kind: 'add' }
    | { kind: 'source'; id: string }
    | { kind: 'market'; pluginId: string; name: string }
  >();
  const activePanel = useRef(panel);
  activePanel.current = panel;
  const [review, setReview] = useState<NativeUserMcpOperation>();
  const [draft, setDraft] = useState(emptyMcpDraft);
  const { name, transport } = draft;
  const address = transport === 'http' ? draft.url : draft.command;
  const [expiry, setExpiry] = useState('');
  const [editingExpiry, setEditingExpiry] = useState(false);
  const [sourceMenuHost, setSourceMenuHost] = useState<HTMLDivElement | null>(null);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [pendingObservation, setPendingObservation] = useState(0);
  const [local, setLocal] = useState<NativeUserMcpSubmission[]>([]);
  const [tools, setTools] = useState<UserMcpToolsPage>(),
    [toolsLoading, setToolsLoading] = useState(false);
  const [toolsFailed, setToolsFailed] = useState(false);
  const [fieldError, setFieldError] = useState<'name' | 'address'>();
  const refreshButton = useRef<HTMLButtonElement>(null),
    origin = useRef<HTMLElement | null>(null),
    nameField = useRef<HTMLInputElement>(null),
    addressField = useRef<HTMLInputElement>(null),
    sourceHeading = useRef<HTMLHeadingElement>(null),
    heading = useRef<HTMLHeadingElement>(null);
  const identity = `${generation}/${storeId ?? ''}`,
    current = useRef(identity);
  const feedback = useNativeSettingsFeedback(identity);
  current.current = identity;
  const readVersion = useRef(0),
    toolVersion = useRef(0),
    flight = useRef(false),
    restoreReviewFocus = useRef(false),
    restoreFocus = useRef(false);
  // Keep Main's stable record order and authoritative states; local replies only fill missing IDs.
  const records = new Map(submissions.map((row) => [row.commandId, row]));
  for (const row of local) if (!records.has(row.commandId)) records.set(row.commandId, row);
  const notices = mcpFeedbackNotices([...records.values()], facts?.sources ?? [], dismissed);
  // Keep the initiating surface when Main settles a pending switch after navigation.
  const listSwitches = useRef(new Set<string>());
  const removals = new Set(
    local.filter((row) => row.operation.kind === 'remove').map((row) => row.commandId),
  );
  const isListFailure = (row: NativeUserMcpSubmission) =>
    row.phase === 'failed' &&
    !row.legacy &&
    row.association === 'current' &&
    listSwitches.current.has(row.commandId);
  const inlineNotices = feedback.handled
    ? notices.filter(
        ({ row }) =>
          !isListFailure(row) &&
          !(row.phase === 'failed' && row.association === 'current' && removals.has(row.commandId)),
      )
    : notices;
  const announceConfigurationResults = useEffectEvent(() => {
    for (const id of removals) {
      const row = records.get(id);
      if (
        !row ||
        row.storeId !== storeId ||
        row.association !== 'current' ||
        row.operation.kind !== 'remove'
      )
        continue;
      if (row.phase === 'completed') feedback.report(id, displayText('activity', 'mcpDeleted'));
      else if (row.phase === 'failed') feedback.report(id, errorMessage(row.error, row.operation));
    }
    for (const { row } of notices) {
      if (isListFailure(row))
        feedback.report(row.commandId, errorMessage(row.error, row.operation));
    }
  });
  // A local operation can settle in Main before its submit or lookup reply reaches this page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: observe local and authoritative changes with current notices.
  useEffect(() => announceConfigurationResults(), [local, submissions]);
  const pendingOperation = [...records.values()].some(
    (row) => row.storeId === storeId && pending(row) && (!row.legacy || row.legacyUser),
  );
  const livePendingId = [...records.values()].find(
    (row) =>
      row.storeId === storeId &&
      row.phase === 'pending' &&
      row.association === 'current' &&
      !row.legacy,
  )?.commandId;
  const writable = !!facts?.canWrite && observationValid && !busy && !pendingOperation && !reading;
  const source =
    panel?.kind === 'source' ? facts?.sources.find((row) => row.id === panel.id) : undefined;
  const marketSources = nativeMarketSourceLabels(marketplaces);
  const marketRows = (marketplaces ?? []).flatMap((plugin) =>
    plugin.mcp.map((entry) => ({ plugin, entry })),
  );
  const marketRow =
    panel?.kind === 'market'
      ? marketRows.find(
          ({ plugin, entry }) => plugin.pluginId === panel.pluginId && entry.name === panel.name,
        )
      : undefined;
  const cleanupOnly = !!source && (!source.configured || !facts?.canWrite);
  const sourceName = (id: string) => facts?.sources.find((row) => row.id === id)?.name ?? 'MCP';
  const statusLabel = (source: Source) => {
    const operation = [...records.values()].find(
      (row) =>
        row.storeId === storeId &&
        row.association === 'current' &&
        !row.legacy &&
        row.phase === 'pending' &&
        'serverId' in row.operation &&
        row.operation.serverId === source.id,
    )?.operation;
    return operation?.kind === 'login'
      ? settingsCopy('signingIn')
      : operation?.kind === 'connect' || operation?.kind === 'reconnect'
        ? settingsCopy('connecting')
        : operation?.kind === 'disconnect'
          ? settingsCopy('disconnecting')
          : connectionLabel(source);
  };
  const canCleanup = (operation: NativeUserMcpOperation) =>
    operation.kind === 'disconnect' &&
    !!facts?.sources.some(
      (row) =>
        row.id === operation.serverId &&
        (!row.configured || !facts?.canWrite) &&
        row.connection.state !== 'disconnected',
    ) &&
    !busy &&
    !reading &&
    ![...records.values()].some(
      (row) =>
        row.storeId === storeId &&
        pending(row) &&
        !row.legacy &&
        row.operation.kind === 'disconnect' &&
        row.operation.serverId === operation.serverId,
    );

  const remember = (row: NativeUserMcpSubmission) =>
    setLocal((rows) => [...rows.filter((old) => old.commandId !== row.commandId), row]);
  async function request(
    input: NativeUserMcpRequest,
    isCurrent: () => boolean = () => true,
  ): Promise<NativeUserMcpResult | undefined> {
    const original = identity;
    try {
      const result = await bridge.request(input);
      if (current.current !== original || !isCurrent()) return undefined;
      if (!result || !('kind' in result) || !result.kind.startsWith('settings.userMcp'))
        throw Error('mcp_source_unavailable');
      return result as NativeUserMcpResult;
    } catch (cause) {
      if (current.current === original && isCurrent()) {
        const code = errorCode(cause);
        if (input.method === 'settings.userMcp.read') {
          setReadError(code || 'mcp_source_unavailable');
          return undefined;
        }
        if (
          feedback.handled &&
          input.method === 'settings.userMcp.submit' &&
          (input.operation.kind === 'remove' || (input.operation.kind === 'enabled' && !panel))
        ) {
          feedback.reset('configuration-request');
          feedback.report('configuration-request', errorMessage(code, input.operation));
        } else setError(code);
      }
    }
    return undefined;
  }
  function resetTools() {
    toolVersion.current++;
    setTools(undefined);
    setToolsFailed(false);
    setToolsLoading(false);
  }
  async function read() {
    const original = identity,
      version = ++readVersion.current;
    setReading(true);
    setObservationValid(false);
    setError('');
    resetTools();
    const result = await request(
      { method: 'settings.userMcp.read', generation },
      () => readVersion.current === version,
    );
    if (current.current !== original || readVersion.current !== version) return;
    setReading(false);
    if (result?.kind === 'settings.userMcp' && result.storeId === storeId) {
      setReadError('');
      setFacts(result);
      setObservationValid(true);
      setReview(undefined);
    } else if (result) setReadError('mcp_source_unavailable');
  }
  useRefreshAfterSettings(settingsOpen, () => void read());
  function closePanel(restore = true) {
    resetTools();
    continueLogin.current = undefined;
    setPanel(undefined);
    setReview(undefined);
    setError('');
    restoreFocus.current = restore;
  }
  function requestEditorClose() {
    if (onRequestEditorClose) onRequestEditorClose();
    else closePanel();
  }
  function hasUnsavedChanges() {
    if (panel?.kind === 'add') {
      const base = emptyMcpDraft();
      return (Object.keys(draft) as (keyof McpAddDraft)[]).some((key) => {
        const value = draft[key];
        const original = base[key];
        if (!Array.isArray(value) || !Array.isArray(original)) return value !== original;
        return (
          value.length !== original.length ||
          value.some(
            (row, index) =>
              row.key !== original[index]?.key || row.value !== original[index]?.value,
          )
        );
      });
    }
    return panel?.kind === 'source' && editingExpiry && expiry !== '';
  }
  function settlePanel(row: NativeUserMcpSubmission, observedPanel: typeof panel) {
    if (
      row.phase !== 'completed' ||
      row.storeId !== storeId ||
      row.association !== 'current' ||
      !observedPanel ||
      activePanel.current !== observedPanel
    )
      return;
    const operation = row.operation;
    if (operation.kind === 'add' && observedPanel.kind === 'add') {
      closePanel();
    } else if (
      observedPanel.kind === 'source' &&
      'serverId' in operation &&
      observedPanel.id === operation.serverId &&
      (operation.kind === 'remove' || (operation.kind === 'disconnect' && cleanupOnly))
    )
      closePanel();
  }
  function openPanel(next: NonNullable<typeof panel>, trigger: HTMLElement) {
    if (panel?.kind === 'add' && next.kind === 'add') return;
    resetTools();
    origin.current = trigger;
    restoreFocus.current = false;
    setError('');
    setFieldError(undefined);
    setReview(undefined);
    setEditingExpiry(false);
    setExpiry('');
    setPanel(next);
    if (next.kind === 'add') {
      setDraft(emptyMcpDraft());
    }
  }
  const observedAddFrom = useRef<typeof addFrom>(undefined);
  const presentEmbeddedAdd = useEffectEvent((request: NonNullable<typeof addFrom>) => {
    openPanel({ kind: 'add' }, request.trigger);
  });
  useEffect(() => {
    if (
      !addFrom?.trigger.isConnected ||
      !writable ||
      !panelHost ||
      observedAddFrom.current === addFrom
    )
      return;
    observedAddFrom.current = addFrom;
    presentEmbeddedAdd(addFrom);
  }, [addFrom, writable, panelHost]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: this read lease follows only the global Store and connection identity.
  useEffect(() => {
    setFacts(undefined);
    setReadError('');
    listSwitches.current.clear();
    setLocal([]);
    setDismissed([]);
    closePanel(false);
    flight.current = false;
    setBusy(false);
    void read();
    return () => {
      if (current.current === identity) current.current = `${identity}/closed`;
      readVersion.current++;
      toolVersion.current++;
      void bridge.request({ method: 'settings.userMcp.close', generation }).catch(() => {});
    };
    // Session selection is deliberately absent from this global page identity.
  }, [identity, bridge, generation]);
  const marketPanelAvailable = !!marketRow;
  const abandonMarketPanel = useEffectEvent(() => closePanel());
  useEffect(() => {
    if (panel?.kind === 'add') {
      nameField.current?.focus();
    }
    if (panel?.kind === 'market') {
      if (marketPanelAvailable) heading.current?.focus({ preventScroll: true });
      else abandonMarketPanel();
    }
    if (panel?.kind === 'source') sourceHeading.current?.focus({ preventScroll: true });
  }, [panel, marketPanelAvailable]);
  useEffect(() => {
    if (!panel && !reading && !busy && restoreFocus.current) {
      // The parent owns the Add trigger. Wait for its disabled state to reflect this read.
      let current = true;
      queueMicrotask(() => {
        if (!current || !restoreFocus.current) return;
        restoreFocus.current = false;
        (origin.current?.isConnected && !origin.current.matches(':disabled')
          ? origin.current
          : (listFocus?.current ?? refreshButton.current)
        )?.focus({ preventScroll: true });
      });
      return () => {
        current = false;
      };
    }
    return undefined;
  }, [panel, reading, busy, listFocus]);
  useEffect(() => {
    if (review) {
      heading.current?.focus();
      restoreReviewFocus.current = true;
    } else if (restoreReviewFocus.current) {
      restoreReviewFocus.current = false;
      panelHost?.querySelector<HTMLButtonElement>('[data-mcp-more]')?.focus();
    }
  }, [review, panelHost]);
  const closeCurrent = useRef(closePanel);
  closeCurrent.current = closePanel;
  const dirty = useRef(false);
  dirty.current = hasUnsavedChanges();
  useEffect(() => {
    if (!editorControl || !panel) return;
    const control: NativeSettingsEditorControl = {
      close: () => closeCurrent.current(),
      hasUnsavedChanges: () => dirty.current,
    };
    editorControl.current = control;
    return () => {
      if (editorControl.current === control) editorControl.current = null;
    };
  }, [editorControl, panel]);
  // Only a login explicitly started in this live editor may resume a connection.
  // Never infer consent from a restored receipt or a tool call.
  const continueLogin = useRef<
    { commandId: string; panel: typeof panel; address: string | null; serverId: string } | undefined
  >(undefined);
  const [resumeLogin, setResumeLogin] = useState<typeof continueLogin.current>();
  function observeLogin(result: NativeUserMcpSubmission) {
    const original = continueLogin.current;
    if (!original || original.commandId !== result.commandId || result.phase === 'pending') return;
    continueLogin.current = undefined;
    if (
      result.phase === 'completed' &&
      result.storeId === storeId &&
      result.association === 'current' &&
      !result.legacy &&
      result.operation.kind === 'login' &&
      result.operation.serverId === original.serverId
    )
      setResumeLogin(original);
  }
  const resumeConnection = useEffectEvent(() => {
    if (source) void submit({ kind: 'connect', serverId: source.id });
  });
  useEffect(() => {
    if (!resumeLogin || reading || busy) return;
    setResumeLogin(undefined);
    if (
      resumeLogin.panel !== panel ||
      !writable ||
      !source?.enabled ||
      !source.configured ||
      source.id !== resumeLogin.serverId ||
      source.address !== resumeLogin.address ||
      source.authentication.policy !== 'auto' ||
      source.authentication.status !== 'present' ||
      source.diagnostics.length ||
      !['disconnected', 'failed'].includes(source.connection.state)
    )
      return;
    resumeConnection();
  }, [resumeLogin, reading, busy, panel, writable, source]);
  async function submit(operation: NativeUserMcpOperation) {
    if (!facts || flight.current) return;
    const cleanup = canCleanup(operation);
    if (!writable && !cleanup) return;
    const original = identity;
    const observedPanel = activePanel.current;
    flight.current = true;
    setBusy(true);
    setError('');
    const result = await request({
      method: 'settings.userMcp.submit',
      generation,
      observationId: facts.observationId,
      operation,
    });
    if (current.current !== original) return;
    flight.current = false;
    setBusy(false);
    if (result?.kind !== 'settings.userMcp.submission') return;
    if (operation.kind === 'enabled' && !observedPanel) listSwitches.current.add(result.commandId);
    if (
      operation.kind === 'login' &&
      source?.authentication.policy === 'auto' &&
      source.id === operation.serverId &&
      observedPanel === activePanel.current
    ) {
      continueLogin.current = {
        commandId: result.commandId,
        panel: observedPanel,
        address: source.address,
        serverId: source.id,
      };
      observeLogin(result);
    }
    remember(result);
    setReview(undefined);
    if (result.phase === 'completed' && operation.kind === 'bind') setEditingExpiry(false);
    settlePanel(result, observedPanel);
    if (!pending(result)) await read();
  }
  async function recover(row: NativeUserMcpSubmission, cancel = false) {
    if (busy || row.association !== 'current' || flight.current) return;
    if (cancel && continueLogin.current?.commandId === row.commandId)
      continueLogin.current = undefined;
    const original = identity;
    const observedPanel = activePanel.current;
    flight.current = true;
    setBusy(true);
    setError('');
    const result = await request({
      method: cancel ? 'settings.userMcp.cancel' : 'settings.userMcp.lookup',
      generation,
      commandId: row.commandId,
    });
    if (current.current !== original) return;
    flight.current = false;
    setBusy(false);
    setPendingObservation((value) => value + 1);
    if (result?.kind === 'settings.userMcp.submission') {
      observeLogin(result);
      remember(result);
      settlePanel(result, observedPanel);
      if (!pending(result)) await read();
    }
  }
  const observePending = useEffectEvent((commandId: string) => {
    const row = records.get(commandId);
    if (row?.phase === 'pending' && row.storeId === storeId && row.association === 'current')
      void recover(row);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: every completed lookup, including an immediate pending reply, schedules the next observation.
  useEffect(() => {
    if (!livePendingId || busy || reading) return;
    // Only observe a live accepted operation. Cold/unknown originals still need an explicit lookup.
    const timer = setTimeout(() => observePending(livePendingId), 750);
    return () => clearTimeout(timer);
    // A fast pending reply can batch busy=true/false into one render; the next poll still needs a timer.
  }, [livePendingId, busy, reading, pendingObservation]);
  async function loadTools(afterIndex?: number) {
    if (
      !facts ||
      !observationValid ||
      !source ||
      source.connection.generation === null ||
      toolsLoading ||
      reading
    )
      return;
    const version = ++toolVersion.current,
      original = identity;
    setToolsLoading(true);
    setToolsFailed(false);
    setError('');
    const result = await request(
      {
        method: 'settings.userMcp.tools',
        generation,
        observationId: facts.observationId,
        serverId: source.id,
        connectionGeneration: source.connection.generation,
        ...(afterIndex === undefined ? {} : { afterIndex }),
      },
      () => toolVersion.current === version,
    );
    if (current.current !== original || toolVersion.current !== version) return;
    setToolsLoading(false);
    setToolsFailed(!result);
    if (result?.kind === 'settings.userMcp.tools' && result.page.serverId === source.id) {
      setTools((previous) =>
        afterIndex !== undefined && previous?.generation === result.page.generation
          ? { ...result.page, entries: [...previous.entries, ...result.page.entries] }
          : result.page,
      );
    }
  }
  const observeTools = useEffectEvent(() => void loadTools());
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new observation or connection retires the old catalogue lease.
  useEffect(() => {
    if (
      panel?.kind === 'source' &&
      source?.connection.state === 'ready' &&
      !cleanupOnly &&
      observationValid &&
      !reading
    )
      observeTools();
  }, [
    panel,
    facts?.observationId,
    source?.connection.state,
    source?.connection.generation,
    cleanupOnly,
    observationValid,
    reading,
  ]);
  async function dismiss(rows: readonly NativeUserMcpSubmission[]) {
    if (
      !rows.length ||
      rows.some(
        (row) => row.phase !== 'failed' || row.association !== 'current' || row.storeId !== storeId,
      ) ||
      busy ||
      flight.current
    )
      return;
    const original = identity;
    flight.current = true;
    setBusy(true);
    try {
      for (const row of rows) {
        await bridge.request({
          method: 'settings.userMcp.clear',
          generation,
          commandId: row.commandId,
        });
        if (current.current !== original) return;
        setDismissed((ids) => [...ids, row.commandId]);
        setLocal((rows) => rows.filter((value) => value.commandId !== row.commandId));
      }
    } catch (cause) {
      if (current.current === original) setError(errorCode(cause));
    } finally {
      if (current.current === original) {
        flight.current = false;
        setBusy(false);
      }
    }
  }
  function editDraft(next: McpAddDraft) {
    const nextAddress = next.transport === 'http' ? next.url : next.command;
    if (
      (fieldError === 'name' && draft.name !== next.name) ||
      (fieldError === 'address' && (transport !== next.transport || address !== nextAddress))
    ) {
      setFieldError(undefined);
      setError('');
    }
    setDraft(next);
  }
  function addSource() {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name.trim())) {
      setError('mcp_name_required');
      setFieldError('name');
      nameField.current?.focus();
      return;
    }
    if (transport === 'http') {
      try {
        const url = new URL(address.trim());
        if (
          !['http:', 'https:'].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          address.includes('${')
        )
          throw Error();
      } catch {
        setError('mcp_http_url_invalid');
        setFieldError('address');
        addressField.current?.focus();
        return;
      }
    } else if (
      !address.trim() ||
      address.trim().startsWith('@') ||
      [...address].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ) ||
      address.includes('${')
    ) {
      setError('mcp_absolute_command_required');
      setFieldError('address');
      addressField.current?.focus();
      return;
    }
    setError('');
    setFieldError(undefined);
    try {
      void submit({ kind: 'add', name: name.trim(), entry: mcpDraftEntry(draft) });
    } catch (cause) {
      setError(errorCode(cause));
    }
  }

  const sourceOperation = [...records.values()].find(
    (row) =>
      row.storeId === storeId &&
      pending(row) &&
      'serverId' in row.operation &&
      row.operation.serverId === source?.id,
  );
  const cancellableSourceOperation =
    sourceOperation?.phase === 'pending' &&
    sourceOperation.association === 'current' &&
    !sourceOperation.legacy
      ? sourceOperation
      : undefined;
  const cancelPrimary =
    cancellableSourceOperation &&
    ['login', 'connect', 'reconnect'].includes(cancellableSourceOperation.operation.kind);
  const addOperation = [...records.values()].find(
    (row) =>
      row.storeId === storeId &&
      row.phase === 'pending' &&
      row.association === 'current' &&
      !row.legacy &&
      row.operation.kind === 'add' &&
      panel?.kind === 'add' &&
      row.operation.name === name.trim(),
  );
  const needsLogin =
    !!source?.authentication.loginAllowed && source.authentication.status !== 'present';
  const canConnect =
    source?.connection.state === 'disconnected' || source?.connection.state === 'failed';
  const primaryLabel =
    sourceOperation?.phase === 'outcome_unknown'
      ? settingsCopy('awaitingConfirmation')
      : cancelPrimary
        ? sourceOperation?.operation.kind === 'login'
          ? settingsCopy('cancelSignin')
          : settingsCopy('cancelConnection')
        : sourceOperation?.operation.kind === 'login'
          ? settingsCopy('mcpSettingsSigningIn')
          : sourceOperation?.operation.kind === 'connect' ||
              source?.connection.state === 'connecting'
            ? settingsCopy('mcpSettingsConnecting')
            : needsLogin
              ? settingsCopy('signIn')
              : source?.connection.state === 'failed'
                ? settingsCopy('retryConnection')
                : settingsCopy('mcpSettingsConnect');
  const alert = (error || readError) && (
    <p className="provider-notice provider-notice-error" role="alert">
      {errorMessage(error || readError)}
    </p>
  );
  const reviewDescription =
    review?.kind === 'remove'
      ? settingsCopy('thisServiceWillBeRemovedFrom')
      : review?.kind === 'clear'
        ? settingsCopy('clearCredentialsOnThisDeviceYou')
        : review?.kind === 'revoke'
          ? settingsCopy('revokeServiceAccessAndClearLocal')
          : settingsCopy('renewTheSavedCredentialsForThis');
  const belongsToPanel = ({ row }: McpFeedbackNotice) =>
    row.operation.kind === 'add'
      ? panel?.kind === 'add' && row.operation.name === name.trim()
      : !!source && row.operation.serverId === source.id;
  const failureMessage = (row: NativeUserMcpSubmission) => {
    const serverId = 'serverId' in row.operation ? row.operation.serverId : undefined;
    return errorMessage(
      row.error,
      row.operation,
      facts?.sources.find((source) => source.id === serverId),
    );
  };
  const operationNotice = ({ row, key, failures }: McpFeedbackNotice) => (
    <section
      className="mcp-inline-notice"
      role={row.phase === 'failed' ? 'alert' : 'status'}
      key={key}
      aria-label={row.legacy ? settingsCopy('previousMCPOperation') : settingsCopy('mcpResult')}
    >
      <p>
        {row.legacy
          ? settingsCopy('previousMCPOperation')
          : row.operation.kind === 'add'
            ? row.operation.name
            : sourceName(row.operation.serverId)}{' '}
        · {pending(row) ? settingsCopy('resultPendingConfirmation') : failureMessage(row)}
      </p>
      {row.association !== 'current' && <p>{settingsCopy('reconnectToTheOriginalServiceTo')}</p>}
      <div className="catalogue-actions">
        {pending(row) &&
          (row.phase !== 'pending' || row.legacy || row.association !== 'current') && (
            <Button
              type="button"
              className="provider-button"
              disabled={busy || row.association !== 'current'}
              onClick={() => void recover(row)}
            >
              {settingsCopy('viewResult')}
            </Button>
          )}
        {pending(row) && !row.legacy && (
          <Button
            type="button"
            className="provider-button"
            disabled={busy || row.association !== 'current'}
            onClick={() => void recover(row, true)}
          >
            {row.operation.kind === 'login' && row.phase === 'pending'
              ? settingsCopy('cancelSignin')
              : settingsCopy('cancelOperation')}
          </Button>
        )}
        {!pending(row) && (
          <Button
            type="button"
            className="provider-button"
            disabled={busy || row.association !== 'current'}
            onClick={() => void dismiss(failures)}
          >
            {settingsCopy('dismiss')}
          </Button>
        )}
      </div>
    </section>
  );
  const customSources = facts?.sources.filter(
    (row) =>
      !(
        row.transport === 'http' &&
        googleWorkspaceServices.some(
          (service) =>
            row.name === googleWorkspaceMcpName(service) &&
            row.address === googleWorkspaceMcpUrl(service),
        )
      ),
  );
  const matchingSources = customSources?.filter((row) =>
    [row.name, row.address, row.transport].some((value) => value?.toLowerCase().includes(query)),
  );
  const matchingPlugins = marketRows.filter(({ plugin, entry }) =>
    [entry.name, plugin.manifest.name, entry.endpoint].some((value) =>
      value?.toLowerCase().includes(query),
    ),
  );
  const hasMatches = !!matchingSources?.length || matchingPlugins.length > 0;

  const readFailed = !!readError || !!facts?.errors.length;
  const [hasProjectSources, setHasProjectSources] = useState(false);
  const empty = !!facts && !hasMatches && !hasProjectSources && !readFailed && !error;
  useLayoutEffect(() => {
    onDirectory?.({ empty, writable });
  }, [onDirectory, empty, writable]);
  const serviceMark = (
    <span className="mcp-settings-service-icon">
      <SettingsNavigationIcon name="mcp" />
    </span>
  );
  const refreshAction = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      onClick={() => void read()}
      disabled={reading || busy}
      aria-label={settingsCopy('refreshCustomConnections')}
      title={settingsCopy('refreshList')}
      ref={refreshButton}
    >
      <SettingsActionIcon name="refresh" />
    </Button>
  );
  return (
    <section
      className="catalogue-settings provider-settings mcp-settings mcp-settings-embedded"
      aria-label={settingsCopy('mcpSettings')}
      aria-busy={reading || undefined}
    >
      {showWorkspaceReview && marketSession && onReturnToSession && (
        <NativeWorkspaceMcpSources
          key={JSON.stringify(marketSession)}
          bridge={bridge}
          scope={marketSession}
          query={query}
          onReturnToSession={onReturnToSession}
          onDirectory={setHasProjectSources}
        />
      )}
      <div>
        {!panel && alert}
        {!readError &&
          facts?.errors.map((value, index) => (
            <p
              className="provider-notice provider-notice-error"
              role="alert"
              key={`${value}/${index}`}
            >
              {errorMessage(value)}
            </p>
          ))}
        {readFailed && !panel && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void read()}
            disabled={reading || busy}
            ref={refreshButton}
          >
            {settingsCopy('retryLoadingMCP')}
          </Button>
        )}
        {(hasMatches || switchesOnly) && (
          <section
            className="catalogue-section"
            aria-label={switchesOnly ? settingsCopy('customMCP') : settingsCopy('mcpServices')}
          >
            {(switchesOnly || !!matchingSources?.length) && (
              <>
                {!switchesOnly && (
                  <div className="provider-directory-heading">
                    <h3>{settingsCopy('customConnections')}</h3>
                    {!readFailed && refreshAction}
                  </div>
                )}
                {facts && !readFailed && !error && !matchingSources?.length && switchesOnly && (
                  <p className="plugin-settings-empty" role="status">
                    {customSources?.length
                      ? settingsCopy('noMatchingMCPServices')
                      : settingsCopy('noMCPServicesYet')}
                  </p>
                )}
                {!!matchingSources?.length && (
                  <ul className="provider-instance-list">
                    {matchingSources?.map((row) => (
                      <NativeSettingsListRow
                        key={row.id}
                        label={settingsCopy('manage0', { 0: String(row.name) })}
                        title={row.name}
                        mark={serviceMark}
                        description={`${row.transport?.toUpperCase() ?? settingsCopy('checkConfiguration')}${row.address ? ` · ${row.address}` : ''}`}
                        selected={source?.id === row.id}
                        controls={source?.id === row.id ? `${fieldId}-editor` : undefined}
                        disabled={!panelHost}
                        onOpen={
                          switchesOnly
                            ? undefined
                            : (event) => {
                                openPanel({ kind: 'source', id: row.id }, event.currentTarget);
                              }
                        }
                        status={
                          <>
                            <span
                              className={`provider-badge${row.connection.state === 'ready' ? ' is-configured' : ''}`}
                            >
                              <span className="provider-status-dot" />
                              {statusLabel(row)}
                            </span>
                            {!switchesOnly && <StoreIcon name="ChevronRight" size={14} />}
                          </>
                        }
                        actions={
                          <Switch
                            aria-label={settingsCopy('enable0', { 0: String(row.name) })}
                            checked={row.enabled}
                            disabled={!writable || !row.configured}
                            onCheckedChange={(enabled) =>
                              void submit({ kind: 'enabled', serverId: row.id, enabled })
                            }
                          />
                        }
                      />
                    ))}
                  </ul>
                )}
              </>
            )}
            {matchingPlugins.length > 0 && (
              <section
                className="plugin-settings-managed-mcp"
                aria-label={settingsCopy('fromPlugins')}
              >
                <div className="provider-directory-heading">
                  <h3>{settingsCopy('fromPlugins')}</h3>
                </div>
                <ul className="provider-instance-list">
                  {matchingPlugins.map(({ plugin, entry }) => {
                    const supported = entry.available && !!entry.serverId;
                    const enabled =
                      supported &&
                      plugin.enabled &&
                      !plugin.disabledComponents?.mcp?.includes(entry.name);
                    const selected =
                      marketRow?.plugin.pluginId === plugin.pluginId &&
                      marketRow?.entry.name === entry.name;
                    return (
                      <NativeSettingsListRow
                        key={`market/${plugin.pluginId}/${entry.name}`}
                        label={settingsCopy('manage0From1', {
                          0: String(entry.name),
                          1: String(marketSources.label(plugin)),
                        })}
                        title={entry.name}
                        mark={serviceMark}
                        metadata={settingsCopy('source0', {
                          0: String(marketSources.label(plugin)),
                        })}
                        selected={selected}
                        controls={selected ? `${fieldId}-editor` : undefined}
                        disabled={!panelHost}
                        onOpen={
                          switchesOnly
                            ? undefined
                            : (event) => {
                                openPanel(
                                  { kind: 'market', pluginId: plugin.pluginId, name: entry.name },
                                  event.currentTarget,
                                );
                              }
                        }
                        status={
                          <>
                            {!supported ? (
                              <span className="provider-badge">{settingsCopy('unsupported')}</span>
                            ) : !enabled ? (
                              <span className="provider-badge">
                                {plugin.enabled
                                  ? settingsCopy('disabled')
                                  : settingsCopy('pluginDisabled')}
                              </span>
                            ) : null}
                            {!switchesOnly && <StoreIcon name="ChevronRight" size={14} />}
                          </>
                        }
                        actions={
                          onComponentChange && (
                            <Switch
                              aria-label={settingsCopy('enable0From1', {
                                0: String(entry.name),
                                1: String(marketSources.label(plugin)),
                              })}
                              checked={enabled}
                              disabled={componentPending || !plugin.enabled || !supported}
                              onCheckedChange={(enabled) =>
                                onComponentChange({
                                  pluginId: plugin.pluginId,
                                  revision: plugin.revision,
                                  component: 'mcp',
                                  name: entry.name,
                                  enabled,
                                })
                              }
                            />
                          )
                        }
                      />
                    );
                  })}
                </ul>
              </section>
            )}
          </section>
        )}
        {switchesOnly &&
          [...records.values()].some(
            (row) => row.storeId === storeId && !row.legacy && pending(row),
          ) && (
            <p role="status" className="plugin-settings-detail-note">
              {settingsCopy('checkPendingConnectionsOnThePlugins')}
            </p>
          )}
        {!switchesOnly &&
          notices
            .filter(
              (notice) => !notice.row.legacy && pending(notice.row) && !belongsToPanel(notice),
            )
            .map(operationNotice)}
      </div>
      {marketRow &&
        panelHost &&
        createPortal(
          <NativeSettingsDetail
            id={`${fieldId}-editor`}
            label={
              marketSources.repository(marketRow.plugin)
                ? settingsCopy('item0From1', {
                    0: String(marketRow.entry.name),
                    1: String(marketSources.label(marketRow.plugin)),
                  })
                : marketRow.entry.name
            }
            title={marketRow.entry.name}
            detailFocus={heading}
            onClose={requestEditorClose}
          >
            <div className="plugin-settings-form">
              <p className="plugin-settings-detail-note">
                {settingsCopy('source')}
                {marketSources.label(marketRow.plugin)}
              </p>
              {!marketRow.entry.available || !marketRow.entry.serverId ? (
                <p className="plugin-settings-detail-note">
                  {settingsCopy('kiteDoesNotSupportThisPlugin')}
                </p>
              ) : marketRow.plugin.disabledComponents?.mcp?.includes(marketRow.entry.name) ? (
                <p className="plugin-settings-detail-note">{settingsCopy('thisMCPIsDisabled')}</p>
              ) : (
                <NativePluginMcpSettings
                  bridge={bridge}
                  session={onReturnToSession ? marketSession : undefined}
                  plugin={marketRow.plugin}
                  serverId={marketRow.entry.serverId}
                  onReturnToSession={onReturnToSession ?? (() => {})}
                />
              )}
            </div>
          </NativeSettingsDetail>,
          panelHost,
        )}
      {panel &&
        panel.kind !== 'market' &&
        panelHost &&
        createPortal(
          <NativeSettingsDetail
            id={`${fieldId}-editor`}
            label={
              panel.kind === 'add' ? settingsCopy('mcpSettingsAddMCP') : (source?.name ?? 'MCP')
            }
            detailFocus={panel.kind === 'source' ? sourceHeading : undefined}
            mark={source && serviceMark}
            description={source && !review ? source.address : undefined}
            extra={
              source &&
              !cleanupOnly &&
              !review && (
                <McpSourceMenu
                  source={source}
                  disabled={!writable}
                  container={sourceMenuHost ?? panelHost}
                  onAction={(operation, confirm) =>
                    confirm ? setReview(operation) : void submit(operation)
                  }
                  onBind={() => setEditingExpiry(true)}
                  onCancel={
                    cancellableSourceOperation && !cancelPrimary
                      ? () => void recover(cancellableSourceOperation, true)
                      : undefined
                  }
                  cancelDisabled={busy}
                />
              )
            }
            title={
              panel.kind === 'add' ? settingsCopy('mcpSettingsAddMCP') : (source?.name ?? 'MCP')
            }
            onClose={requestEditorClose}
          >
            <div
              className="catalogue-settings provider-panel-content mcp-settings"
              ref={setSourceMenuHost}
            >
              <div className="provider-editor right-sidebar-editor">
                <div className="provider-editor-body right-sidebar-editor-body">
                  {panel.kind === 'add' && (
                    <form
                      id={`${fieldId}-add`}
                      aria-label={settingsCopy('addMCPSource')}
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (writable) addSource();
                      }}
                    >
                      <NativeMcpAddFields
                        draft={draft}
                        onChange={editDraft}
                        disabled={busy || pendingOperation}
                        nameField={nameField}
                        addressField={addressField}
                        fieldError={fieldError}
                        fieldId={fieldId}
                      />
                    </form>
                  )}
                  {source && cleanupOnly && (
                    <section className="provider-form-section">
                      <h4>{settingsCopy('connect')}</h4>
                      <p>
                        {source.connection.state === 'ready'
                          ? settingsCopy('configurationUnavailableYouCanDisconnectThe')
                          : settingsCopy('configurationUnavailableYouCanCleanUp')}
                      </p>
                      <Button
                        className="provider-button"
                        disabled={
                          !canCleanup({ kind: 'disconnect', serverId: source.id }) ||
                          source.connection.state === 'disconnected'
                        }
                        onClick={() => void submit({ kind: 'disconnect', serverId: source.id })}
                      >
                        {source.connection.state === 'ready' ||
                        source.connection.state === 'connecting'
                          ? settingsCopy('disconnect')
                          : settingsCopy('cleanUpConnection')}
                      </Button>
                      {cancellableSourceOperation && (
                        <Button
                          className="provider-button"
                          disabled={busy}
                          onClick={() => void recover(cancellableSourceOperation, true)}
                        >
                          {settingsCopy('cancelOperation')}
                        </Button>
                      )}
                    </section>
                  )}
                  {source && !cleanupOnly && !review && (
                    <>
                      <section className="provider-form-section">
                        <div className="mcp-detail-heading">
                          <div className="mcp-detail-status">
                            <span
                              className={`provider-badge${source.connection.state === 'ready' ? ' is-configured' : ''}`}
                            >
                              <span className="provider-status-dot" />
                              {statusLabel(source)}
                            </span>
                            <span>{authenticationLabel(source)}</span>
                          </div>
                          <div className="mcp-detail-actions">
                            <label className="mcp-enable" htmlFor={`${fieldId}-enabled`}>
                              {settingsCopy('enableService')}
                              <Switch
                                id={`${fieldId}-enabled`}
                                aria-label={settingsCopy('enable0', { 0: String(source.name) })}
                                checked={source.enabled}
                                disabled={!writable}
                                onCheckedChange={(enabled) =>
                                  void submit({ kind: 'enabled', serverId: source.id, enabled })
                                }
                              />
                            </label>
                            {((source.enabled &&
                              (canConnect || source.connection.state === 'connecting')) ||
                              cancelPrimary) && (
                              <Button
                                className={
                                  cancelPrimary
                                    ? 'provider-button'
                                    : 'provider-button provider-save'
                                }
                                disabled={
                                  cancelPrimary
                                    ? busy
                                    : !writable || source.connection.state === 'connecting'
                                }
                                onClick={() =>
                                  cancelPrimary && cancellableSourceOperation
                                    ? void recover(cancellableSourceOperation, true)
                                    : void submit({
                                        kind: needsLogin
                                          ? 'login'
                                          : source.diagnostics.includes('mcp_source_conflict')
                                            ? 'reconnect'
                                            : 'connect',
                                        serverId: source.id,
                                      })
                                }
                              >
                                {primaryLabel}
                              </Button>
                            )}
                          </div>
                        </div>
                        {cancellableSourceOperation?.operation.kind === 'login' && (
                          <p className="provider-field-help" role="status">
                            {settingsCopy('finishSigningInInYourBrowser')}
                          </p>
                        )}
                        {!source.enabled && (
                          <p className="provider-field-help">
                            {settingsCopy('enableThisServiceToConnect')}
                          </p>
                        )}
                        {!!source.diagnostics.length && (
                          <p className="provider-field-help">
                            {settingsCopy('checkAndCorrectConnectionSettingsThen')}
                          </p>
                        )}
                      </section>
                      {editingExpiry && source.authentication.policy === 'credential' && (
                        <section className="provider-form-section">
                          <h4>{settingsCopy('credentialExpiry')}</h4>
                          <label className="provider-field" htmlFor={`${fieldId}-expiry`}>
                            {settingsCopy('expires')}
                            <Input
                              id={`${fieldId}-expiry`}
                              type="datetime-local"
                              aria-label={settingsCopy('credentialExpiry')}
                              value={expiry}
                              onChange={(event) => setExpiry(event.target.value)}
                            />
                          </label>
                          <div className="catalogue-actions">
                            <Button
                              className="provider-button"
                              onClick={() => setEditingExpiry(false)}
                            >
                              {settingsCopy('cancel')}
                            </Button>
                            <Button
                              className="provider-button provider-save"
                              disabled={
                                !writable ||
                                !Number.isFinite(Date.parse(expiry)) ||
                                Date.parse(expiry) <= Date.now()
                              }
                              onClick={() =>
                                void submit({
                                  kind: 'bind',
                                  serverId: source.id,
                                  expiresAt: Date.parse(expiry),
                                })
                              }
                            >
                              {settingsCopy('save')}
                            </Button>
                          </div>
                        </section>
                      )}
                      {source.connection.state === 'ready' ? (
                        <McpToolCatalogue
                          key={`${facts?.observationId}/${source.id}/${source.connection.generation}`}
                          page={tools}
                          loading={toolsLoading}
                          failed={toolsFailed || (!observationValid && !reading)}
                          onRetry={() => void (observationValid ? loadTools() : read())}
                          onMore={(after) => void loadTools(after)}
                        />
                      ) : (
                        <p className="catalogue-empty-note">
                          {settingsCopy('connectToSeeAvailableTools')}
                        </p>
                      )}
                    </>
                  )}
                  {review && (
                    <section
                      className="provider-form-section"
                      aria-label={settingsCopy('confirmMcpOperation')}
                    >
                      <h4 ref={heading} tabIndex={-1}>
                        {operationLabel[review.kind]}？
                      </h4>
                      <p className="mcp-confirm-name">
                        {'serverId' in review ? sourceName(review.serverId) : ''}
                      </p>
                      <p className="provider-field-help">{source?.address}</p>
                      <p className="provider-field-help">{reviewDescription}</p>
                    </section>
                  )}
                  {alert}
                  {inlineNotices.filter(belongsToPanel).map(operationNotice)}
                </div>
                {(panel.kind === 'add' || review) && (
                  <footer className="provider-editor-footer right-sidebar-editor-footer">
                    <Button
                      className="provider-button"
                      disabled={busy}
                      onClick={() =>
                        review
                          ? setReview(undefined)
                          : addOperation
                            ? void recover(addOperation, true)
                            : requestEditorClose()
                      }
                    >
                      {addOperation ? settingsCopy('cancelAdding') : settingsCopy('cancel')}
                    </Button>
                    {review ? (
                      <Button
                        className="provider-button provider-remove"
                        aria-label={settingsCopy('confirmMcpOperation')}
                        disabled={!writable}
                        onClick={() => void submit(review)}
                      >
                        {operationLabel[review.kind]}
                      </Button>
                    ) : (
                      <Button
                        type="submit"
                        form={`${fieldId}-add`}
                        className="provider-button provider-save"
                        disabled={!writable}
                      >
                        {busy || pendingOperation ? settingsCopy('adding') : settingsCopy('add')}
                      </Button>
                    )}
                  </footer>
                )}
              </div>
            </div>
          </NativeSettingsDetail>,
          panelHost,
        )}
    </section>
  );
}
