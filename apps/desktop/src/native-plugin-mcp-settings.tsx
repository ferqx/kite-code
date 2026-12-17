import { pluginApp } from '@kite-ai/plugins';
import { Button, Input } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  type FormEvent,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { NativeAppControls } from './native-app-controls';
import { AppAddress, connectionSecret } from './native-app-token-installation';
import type { NativeSettingsRequestPort } from './native-bridge';
import { mcpSettingsError } from './native-mcp-feedback';
import { type McpLoginPrompt, NativeMcpLoginDialog } from './native-mcp-login-dialog';
import { createPluginActions } from './native-plugin-actions';
import type { usePluginContentsState } from './native-plugin-contents';
import { catalogueText } from './native-plugin-display';
import {
  AppConnectionFailure,
  appConnectionError,
  mcpLoginRequired,
  pluginMcpLoginPrompt,
  waitForMcp,
} from './native-storefront-mcp';
import {
  isNativePluginPythonPreparation,
  isPluginConnectionRuntimeFailure,
  type NativeInstalledPlugin,
  type NativePluginMcpResult,
  type NativePluginMcpSubmission,
  type NativePluginPythonPreparation,
  type NativePluginPythonRelease,
} from './plugin-bridge';

export type PluginSession = {
  generation: number;
  expectedStoreId: string;
  workspaceId: string;
  sessionId: string;
};
type Props = {
  bridge: NativeSettingsRequestPort;
  session?: PluginSession;
  profile?: Pick<PluginSession, 'generation' | 'expectedStoreId'>;
  plugin: NativeInstalledPlugin;
  serverId?: string;
  appName?: string;
  onUse?(): void;
  takeSignIn?(): HTMLElement | undefined;
  accountCheck?: number;
  onConnectionChange?: ReturnType<typeof usePluginContentsState>['onConnectionChange'];
  onReturnToSession(): void;
  onRecoverPrevious?(): void;
};

export function NativePluginMcpSettings({
  bridge,
  session,
  profile,
  plugin,
  serverId,
  appName,
  onUse,
  accountCheck,
  takeSignIn,
  onConnectionChange,
  onReturnToSession,
  onRecoverPrevious,
}: Props) {
  const settingsCopy = useTranslation('settings');

  const available = plugin.mcp.filter(
    (source) =>
      source.available &&
      source.serverId &&
      !plugin.disabledComponents?.mcp?.includes(source.name) &&
      (!appName || source.transport === 'streamable-http') &&
      (!serverId || source.serverId === serverId),
  );
  const [chosen, setChosen] = useState<string>();
  const active = available.find((source) => source.serverId === chosen) ?? available[0];
  if (!active?.serverId)
    return appName ? (
      <p className="plugin-settings-detail-note">{settingsCopy('appConnectionUnavailable')}</p>
    ) : null;
  if (
    !plugin.enabled ||
    plugin.mcp.some(
      ({ name, serverId: id }) => id === serverId && plugin.disabledComponents?.mcp?.includes(name),
    )
  )
    return appName ? (
      <p className="plugin-settings-detail-note">{settingsCopy('enableThisAppToConnect')}</p>
    ) : null;
  const scope = appName ? (profile ?? session) : session;
  if (!scope)
    return (
      <p className="plugin-settings-detail-note">
        {appName
          ? settingsCopy('cannotReadAccountReopenPlugin')
          : active.transport === 'stdio'
            ? settingsCopy('openAChatToConnectA')
            : settingsCopy('openAChatToConnectAn')}
      </p>
    );
  return (
    <section
      className="plugin-settings-mcp"
      aria-label={
        appName
          ? settingsCopy('item0Connection', { 0: String(appName) })
          : settingsCopy('configurePluginMCP')
      }
    >
      {!appName && !serverId && (
        <h3>{available.length === 1 ? active.name : settingsCopy('mcpServices')}</h3>
      )}
      {!appName && available.length > 1 && (
        <fieldset aria-label={settingsCopy('selectMCPService')} className="plugin-settings-filters">
          {available.map((item) => (
            <Button
              key={item.serverId}
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={item.serverId === active.serverId}
              onClick={() => setChosen(item.serverId)}
            >
              {item.name}
            </Button>
          ))}
        </fieldset>
      )}
      <SourceControls
        key={JSON.stringify([
          scope.generation,
          scope.expectedStoreId,
          session?.workspaceId,
          session?.sessionId,
          plugin.pluginId,
          plugin.revision,
          active.serverId,
          appName,
        ])}
        bridge={bridge}
        generation={scope.generation}
        expectedStoreId={scope.expectedStoreId}
        workspaceId={session?.workspaceId}
        sessionId={session?.sessionId}
        pluginId={plugin.pluginId}
        plugin={plugin}
        serverId={active.serverId}
        appName={appName}
        onUse={onUse}
        accountCheck={accountCheck}
        onConnectionChange={onConnectionChange}
        takeSignIn={takeSignIn}
        onReturnToSession={onReturnToSession}
        onRecoverPrevious={onRecoverPrevious}
      />
    </section>
  );
}

type Operation = NativePluginMcpSubmission['operation'];
type NativePluginMcpFacts = Extract<NativePluginMcpResult, { kind: 'settings.plugins.mcp' }>;
type PackageConfiguration = NonNullable<NativePluginMcpFacts['packageConfiguration']>;
type PackageChange = { operation: 'save'; values: Record<string, string> } | { operation: 'clear' };
type PackageEnvironment = NonNullable<PackageConfiguration['environment']>;
type PackageEnvironmentChange =
  | { operation: 'saveEnvironment'; values: Record<string, string> }
  | { operation: 'clearEnvironment' };
type PackageField = PackageConfiguration['fields'][number];
const unresolved = (receipt: NativePluginMcpSubmission) =>
  ['submitting', 'pending', 'outcome_unknown'].includes(receipt.phase);
const requiresSourceApproval = (reason?: string | null) =>
  reason === 'mcp_project_approval_pending' || reason === 'mcp_project_approval_rejected';

const actionLabels: Record<Operation, string> = {
  get approve() {
    return displayText('settings', 'connectMCP');
  },
  get connect() {
    return displayText('settings', 'connectMCP');
  },
  get login() {
    return displayText('settings', 'signInToMCP');
  },
  get clear() {
    return displayText('settings', 'clearLocalAuthorization');
  },
  get revoke() {
    return displayText('settings', 'revokeAccess');
  },
};
function SourceControls({
  bridge,
  generation,
  expectedStoreId,
  workspaceId,
  sessionId,
  pluginId,
  plugin,
  serverId,
  appName,
  onUse,
  accountCheck,
  takeSignIn,
  onConnectionChange,
  onReturnToSession,
  onRecoverPrevious,
}: Pick<PluginSession, 'generation' | 'expectedStoreId'> &
  Partial<Pick<PluginSession, 'workspaceId' | 'sessionId'>> & {
    bridge: NativeSettingsRequestPort;
    pluginId: string;
    plugin: NativeInstalledPlugin;
    serverId: string;
    appName?: string;
    onUse?(): void;
    takeSignIn?(): HTMLElement | undefined;
    accountCheck?: number;
    onConnectionChange?: ReturnType<typeof usePluginContentsState>['onConnectionChange'];
    onReturnToSession(): void;
    onRecoverPrevious?(): void;
  }) {
  const settingsCopy = useTranslation('settings');
  const sourceReadFailure = 'mcpStatusUnavailable';

  const token = !!plugin.mcp.find((item) => item.serverId === serverId)?.registryCredential;
  const actions = useMemo(
    () =>
      createPluginActions(bridge, {
        generation,
        expectedStoreId,
        workspaceId,
        sessionId,
        pluginId,
        serverId,
        revision: plugin.revision,
        app: !!appName,
        token,
      }),
    [
      bridge,
      generation,
      expectedStoreId,
      workspaceId,
      sessionId,
      pluginId,
      serverId,
      plugin.revision,
      appName,
      token,
    ],
  );
  const [facts, setFacts] = useState<NativePluginMcpFacts>();
  const [recent, setRecent] = useState<NativePluginMcpSubmission>();
  const [reading, setReading] = useState(true);
  const [busy, setBusy] = useState<
    | Operation
    | 'lookup'
    | 'credential-save'
    | 'credential-clear'
    | 'package-save'
    | 'package-clear'
    | 'python-prepare'
    | 'python-cancel'
  >();
  const [failure, setError] = useState<
    | ''
    | Parameters<typeof settingsCopy>[0]
    | { kind: 'app'; code: string; operation?: Operation }
    | { kind: 'mcp'; code: string }
    | { kind: 'raw'; message: string }
  >('');
  const error =
    typeof failure === 'string'
      ? failure && settingsCopy(failure)
      : failure.kind === 'raw'
        ? failure.message
        : failure.kind === 'app'
          ? appConnectionError(failure.code, failure.operation)
          : mcpSettingsError(failure.code);
  const [credentialFailure, setCredentialError] = useState<{
    code: string;
    invalidHeader?: string;
  }>();
  const credentialError = credentialFailure && {
    ...credentialFailure,
    message: credentialFailure.invalidHeader
      ? settingsCopy('useVisibleCharactersWithoutSpacesFor')
      : ['credential_unavailable', 'mcp_credential_store_unavailable'].includes(
            credentialFailure.code,
          )
        ? settingsCopy('unlockTheSystemCredentialStoreOr')
        : mcpSettingsError(credentialFailure.code),
  };
  const [confirmClear, setConfirmClear] = useState(false);
  const [packageError, setPackageError] = useState<string>();
  const [environmentError, setEnvironmentError] = useState<string>();
  function groupMessage(code: string | undefined, environmentChange: boolean) {
    if (!code) return undefined;
    const label = environmentChange
      ? settingsCopy('environmentVariables')
      : settingsCopy('launchArguments');
    if (
      code === 'mcp_registry_package_config_changed' ||
      code === 'mcp_registry_package_config_scope_changed'
    )
      return settingsCopy('item0OrChatChangedCheckCurrent', { 0: label });
    if (code === 'mcp_registry_package_config_invalid')
      return settingsCopy('item0NotSavedCheck1', {
        0: label,
        1: environmentChange ? settingsCopy('enteredValue') : settingsCopy('argument'),
      });
    return settingsCopy('cannotConfirm0CheckRefreshedSettings', { 0: label });
  }
  const [python, setPython] = useState<NativePluginPythonPreparation>();
  const [pythonConfirmation, setPythonConfirmation] = useState<{
    observationId: number;
    release: NativePluginPythonRelease;
  }>();
  const [pythonError, setPythonError] = useState<string>();
  const [pythonReadFailed, setPythonReadFailed] = useState(false);
  const [pythonOutcomeUnknown, setPythonOutcomeUnknown] = useState(false);
  const [pythonCancellation, setPythonCancellation] = useState<string>();
  const pythonConfirmationId = useId();
  const credentialId = useId();
  const address = useRef<HTMLInputElement>(null);
  const form = pluginApp(plugin.marketplaceEntryId)?.connectionForm;
  const credentialInputs = useRef(new Map<string, HTMLInputElement>());
  const [refresh, setRefresh] = useState(0);
  const loginControls = useRef<HTMLDivElement>(null);
  const [loginPrompt, setLoginPrompt] = useState<McpLoginPrompt>();
  const active = useRef(false);
  const inFlight = useRef(false);
  const loginFlow = useRef(0);
  const [cancelling, setCancelling] = useState(false);
  const cancelFlight = useRef(false);
  const requestedConnection = useRef<string | undefined>(undefined);
  const newestReturn = useRef(onReturnToSession);
  newestReturn.current = onReturnToSession;
  const newestConnectionChange = useRef(onConnectionChange);
  newestConnectionChange.current = onConnectionChange;
  const ready = facts?.ready;
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      loginFlow.current++;
    };
  }, []);
  const account =
    !appName || !facts
      ? undefined
      : !facts.credentialPresent && !facts.anonymousReady
        ? 'missing'
        : facts.loginAllowed
          ? 'reauth'
          : 'authorized';
  useLayoutEffect(() => {
    if (ready !== undefined || account !== undefined)
      newestConnectionChange.current?.(ready, serverId, false, account);
  }, [ready, serverId, account]);
  // Discovery can refresh a token or find a rejected grant. Obtain a new
  // one-use observation without interrupting or replaying a user's action.
  const checkedAccount = useRef(accountCheck);
  useEffect(() => {
    if (checkedAccount.current === accountCheck || busy || reading || cancelling) return;
    checkedAccount.current = accountCheck;
    setRefresh((value) => value + 1);
  }, [accountCheck, busy, reading, cancelling]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh is an explicit observation token.
  useEffect(() => {
    let current = true;
    setReading(true);
    void actions
      .read(refresh === 0 && !!takeSignIn)
      .then((result) => {
        if (!current) return;
        if (result.python !== undefined && !isNativePluginPythonPreparation(result.python))
          throw Error('plugin_mcp_scope_changed');
        setFacts(result);
        setPython(result.python);
        setPythonReadFailed(false);
        setPythonOutcomeUnknown(false);
        if (result.python && result.python.status !== 'missing') setPythonError(undefined);
        else
          setPythonError((failure) =>
            failure === 'mcp_registry_python_outcome_unknown' ? undefined : failure,
          );
        setError((message) => (message === sourceReadFailure ? '' : message));
      })
      .catch((cause) => {
        if (!current) return;
        setFacts(undefined);
        setPythonReadFailed(true);
        setError(
          appName &&
            cause instanceof Error &&
            [
              'mcp_credential_store_locked',
              'mcp_credential_store_unavailable',
              'mcp_oauth_scope_changed',
              'mcp_oauth_credential_unavailable',
              'mcp_oauth_material_invalid',
            ].includes(cause.message)
            ? { kind: 'app', code: cause.message }
            : sourceReadFailure,
        );
      })
      .finally(() => {
        if (current) setReading(false);
      });
    return () => {
      current = false;
    };
  }, [actions, refresh]);

  const receipts = facts?.submissions ?? [];
  const existing = receipts.slice().reverse().find(unresolved);
  const receipt =
    recent?.operation === 'login' && unresolved(recent)
      ? recent
      : existing && existing.commandId !== recent?.commandId
        ? existing
        : recent
          ? (receipts.find((item) => item.commandId === recent.commandId && !unresolved(item)) ??
            recent)
          : (existing ?? receipts.at(-1));
  const pending = Boolean(receipt && unresolved(receipt));
  // An older connect command may already be waiting for a Session approval.
  // Signing in must neither approve it nor submit a second connection.
  const loginDuringConnect =
    !!appName &&
    facts?.directLogin &&
    facts.loginAllowed &&
    !facts.credentialPresent &&
    receipt?.operation === 'connect' &&
    receipt.phase === 'pending';
  // Reopening after session approval may resume observation, never the operation itself.
  const resumeCommand =
    appName &&
    !loginDuringConnect &&
    !reading &&
    !busy &&
    !cancelling &&
    (!recent ||
      (recent.operation === 'login' &&
        recent.phase === 'completed' &&
        receipt?.operation === 'connect')) &&
    !error &&
    (receipt?.phase === 'pending' || receipt?.phase === 'submitting')
      ? receipt.commandId
      : undefined;
  const resume = useEffectEvent(() => {
    void attempt('lookup');
  });
  useEffect(() => {
    if (resumeCommand) resume();
  }, [resumeCommand]);
  const writable = facts?.canWrite === true && !reading && !busy && !pending && !cancelling;
  const packageConfiguration = facts?.packageConfiguration;
  const packageEnvironment = packageConfiguration?.environment;
  const packageConfigured =
    (!packageConfiguration?.fields.length || packageConfiguration.configured) &&
    (!packageEnvironment || packageEnvironment.configured);
  const registryCredential = facts?.registryCredential;
  const readyToConnect =
    packageConfigured &&
    !pythonOutcomeUnknown &&
    (!python || python.status === 'ready') &&
    (!registryCredential || facts?.credentialPresent === true);
  const canApprove =
    facts && readyToConnect && !facts.admitted && requiresSourceApproval(facts.reason);
  const notSelected = facts?.reason === 'mcp_server_not_selected';
  const canConnect = facts?.admitted === true && !notSelected && facts.canConnect && readyToConnect;
  const connectionOperation = canApprove ? 'approve' : canConnect ? 'connect' : undefined;
  const canLogin =
    facts?.admitted === true &&
    !notSelected &&
    facts.loginAllowed &&
    (!facts.credentialPresent ||
      facts.directLogin ||
      (appName && receipt?.error === 'mcp_oauth_reauth_required'));
  // A missing readiness response is not evidence of disconnection. Recheck
  // once after the grant settles, without resubmitting a connection.
  const retriedReadiness = useRef(false);
  useEffect(() => {
    if (account !== 'authorized' || ready === true) retriedReadiness.current = false;
    if (
      !actions.hasSession ||
      account !== 'authorized' ||
      ready === true ||
      !writable ||
      !canConnect ||
      error ||
      retriedReadiness.current
    )
      return;
    const timer = setTimeout(() => {
      retriedReadiness.current = true;
      setRefresh((value) => value + 1);
    }, 750);
    return () => clearTimeout(timer);
  }, [account, ready, actions.hasSession, writable, canConnect, error]);
  const takeInitialLogin = useEffectEvent(() => {
    const origin = takeSignIn?.();
    if (
      origin &&
      appName &&
      facts?.directLogin &&
      canLogin &&
      (writable || loginDuringConnect) &&
      !error &&
      !ready
    )
      void attempt('login', origin);
  });
  useLayoutEffect(() => {
    // Never carry the initial action past a failed read into a later refresh.
    if (!reading) takeInitialLogin();
  }, [reading]);
  const credentialHeaders = registryCredential
    ? typeof registryCredential.header === 'string'
      ? [registryCredential.header]
      : registryCredential.header
    : [];
  const credentialWritable = writable && registryCredential?.canWrite === true;
  const credentialOrigin = plugin.mcp.find((item) => item.serverId === serverId)?.endpoint;
  const canPreparePython =
    writable &&
    !notSelected &&
    !pythonOutcomeUnknown &&
    (python?.status === 'missing' || python?.status === 'failed' || python?.status === 'cancelled');
  const openPythonConfirmation =
    pythonConfirmation &&
    python &&
    'release' in python &&
    pythonConfirmation.observationId === facts?.observationId &&
    pythonConfirmation.release.sha256 === python.release.sha256 &&
    pythonConfirmation.release.version === python.release.version &&
    pythonConfirmation.release.origin === python.release.origin
      ? pythonConfirmation
      : undefined;
  const pendingPython = python?.status === 'preparing';
  const cancellingPython = pendingPython && python.attemptId === pythonCancellation;
  const needsPythonReadback =
    python && (pythonReadFailed || pythonOutcomeUnknown || python.status === 'outcome_unknown');
  useEffect(() => {
    if (!pendingPython || reading || busy || pythonReadFailed) return;
    const timer = setTimeout(() => setRefresh((value) => value + 1), 1200);
    return () => clearTimeout(timer);
  }, [pendingPython, reading, busy, pythonReadFailed]);

  async function changePython(operation: 'prepare' | 'cancel') {
    if (inFlight.current || !facts || !writable || notSelected) return;
    const intent =
      operation === 'prepare'
        ? canPreparePython && openPythonConfirmation && { operation: 'prepare' as const }
        : pendingPython &&
          !cancellingPython && { operation: 'cancel' as const, attemptId: python.attemptId };
    if (!intent) return;
    inFlight.current = true;
    setBusy(operation === 'prepare' ? 'python-prepare' : 'python-cancel');
    setPythonConfirmation(undefined);
    setPythonError(undefined);
    try {
      const result = await bridge.request({
        method: 'settings.plugins.mcp.python',
        ...actions.session(),
        observationId: facts.observationId,
        ...intent,
      });
      if (!active.current) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.plugins.mcp.python' ||
        !('serverId' in result) ||
        result.serverId !== serverId ||
        !('python' in result) ||
        !isNativePluginPythonPreparation(result.python)
      )
        throw Error('mcp_registry_python_outcome_unknown');
      setPython(result.python);
      if (intent.operation === 'cancel') setPythonCancellation(intent.attemptId);
    } catch (cause) {
      if (!active.current) return;
      setPythonOutcomeUnknown(true);
      const code = (cause as Error)?.message;
      setPythonError(
        code?.startsWith('mcp_registry_python_') ? code : 'mcp_registry_python_outcome_unknown',
      );
    } finally {
      inFlight.current = false;
      if (active.current) {
        setReading(true);
        setRefresh((value) => value + 1);
        setBusy(undefined);
      }
    }
  }

  async function changeCredential(operation: 'save' | 'clear'): Promise<boolean> {
    if (inFlight.current || !credentialWritable || !facts || !registryCredential) return false;
    const entries: [string, string][] = [];
    if (operation === 'save') {
      for (const header of credentialHeaders) {
        const input = credentialInputs.current.get(header);
        if (form && !address.current?.reportValidity()) return false;
        if (form?.mode !== 'none' && !input?.reportValidity()) return false;
        const secret = form
          ? connectionSecret(form, address.current, input?.value ?? '')
          : input?.value;
        if (!secret) {
          setCredentialError({ code: 'mcp_http_url_invalid' });
          return false;
        }
        entries.push([header, secret]);
      }
      if (!entries.length) return false;
    }
    const request =
      operation === 'clear'
        ? ({ operation } as const)
        : typeof registryCredential.header === 'string'
          ? ({ operation, secret: entries[0]![1] } as const)
          : ({ operation, secrets: Object.fromEntries(entries) } as const);
    for (const input of credentialInputs.current.values()) input.value = '';
    inFlight.current = true;
    setBusy(operation === 'save' ? 'credential-save' : 'credential-clear');
    setCredentialError(undefined);
    setConfirmClear(false);
    if (appName) {
      setRecent(undefined);
      setError('');
    }
    try {
      const present = await actions.credential(facts.observationId, request);
      if (!active.current) return false;
      if (present !== (operation === 'save')) throw Error('registry_credential_result_unavailable');
      if (appName && present && facts.credentialPresent)
        newestConnectionChange.current?.(false, serverId, true, 'authorized');
      return true;
    } catch (cause) {
      if (!active.current) return false;
      const code = (cause as Error)?.message;
      setCredentialError({ code: code ?? 'registry_credential_result_unavailable' });
      return false;
    } finally {
      inFlight.current = false;
      if (active.current) {
        setReading(true);
        setRefresh((value) => value + 1);
        setBusy(undefined);
      }
    }
  }

  async function changePackage(change: PackageChange | PackageEnvironmentChange) {
    const environmentChange =
      change.operation === 'saveEnvironment' || change.operation === 'clearEnvironment';
    const group = environmentChange ? packageEnvironment : packageConfiguration;
    if (inFlight.current || !writable || !facts || !group?.canWrite) return;
    const saving = change.operation === 'save' || change.operation === 'saveEnvironment';
    const setGroupError = environmentChange ? setEnvironmentError : setPackageError;
    inFlight.current = true;
    setBusy(saving ? 'package-save' : 'package-clear');
    setGroupError(undefined);
    try {
      const result = await bridge.request({
        method: 'settings.plugins.mcp.packageConfiguration',
        ...actions.session(),
        observationId: facts.observationId,
        ...change,
      });
      if (!active.current) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.plugins.mcp.packageConfiguration' ||
        !('configured' in result) ||
        result.configured !== saving
      )
        throw Error('registry_package_configuration_result_unavailable');
    } catch (cause) {
      if (!active.current) return;
      const code = (cause as Error)?.message;
      setGroupError(code ?? 'registry_package_configuration_result_unavailable');
    } finally {
      inFlight.current = false;
      if (active.current) {
        setReading(true);
        setRefresh((value) => value + 1);
        setBusy(undefined);
      }
    }
  }

  async function cancelOriginal() {
    if (!appName || !receipt?.cancellable || !pending || cancelFlight.current || reading) return;
    cancelFlight.current = true;
    loginFlow.current++;
    setCancelling(true);
    setError('');
    try {
      const result = await actions.original('cancel', receipt.commandId, receipt.operation);
      if (active.current) setRecent(result);
    } catch {
      if (active.current) setError('cancellationUnconfirmedCheckOriginalAction');
    } finally {
      cancelFlight.current = false;
      if (active.current) {
        setCancelling(false);
        setReading(true);
        setRefresh((value) => value + 1);
      }
    }
  }

  async function attempt(action: Operation | 'lookup', origin?: HTMLElement) {
    if (inFlight.current || !facts || reading || cancelFlight.current) return;
    if (action === 'lookup') {
      if (!receipt || !unresolved(receipt)) return;
    } else if (
      (!writable &&
        !(action === 'login' && loginDuringConnect && facts.canWrite && !busy && !cancelling)) ||
      (action === 'approve' && !canApprove) ||
      (action === 'connect' && !canConnect) ||
      (action === 'login' && !canLogin) ||
      ((action === 'clear' || action === 'revoke') && (!appName || !facts.canClearAuthorization))
    )
      return;
    const flow = ++loginFlow.current;
    const current = () => active.current && flow === loginFlow.current;
    const promptForLogin = async (reauthenticate = false) => {
      if (!origin) return;
      const prompt = await pluginMcpLoginPrompt(actions, plugin, origin, current, {
        reauthenticate,
        appName,
        appObservation: appName && action === 'login' ? facts : undefined,
        onAuthorized: setFacts,
        onSubmission: appName
          ? (submission) => {
              setRecent(submission);
            }
          : undefined,
      });
      if (!current()) return;
      if (appName && prompt) {
        await prompt.login();
        if (current()) {
          setReading(true);
          setRefresh((value) => value + 1);
        }
      } else if (prompt) setLoginPrompt(prompt);
      if (!prompt && action === 'login') {
        setError(
          appName
            ? 'authorizationUnconfirmedRefreshAndRetry'
            : 'mcpSigninUnconfirmedRefreshAndRetry',
        );
        setRefresh((value) => value + 1);
      }
    };
    inFlight.current = true;
    setBusy(action);
    setError('');
    if (action === 'connect') {
      requestedConnection.current = undefined;
    }
    if (action !== 'lookup') setRecent(undefined);
    try {
      if (action === 'login') {
        await promptForLogin(
          !!appName && (facts.credentialPresent || receipt?.error === 'mcp_oauth_reauth_required'),
        );
        return;
      }
      let returned =
        action === 'lookup'
          ? await actions.original('lookup', receipt!.commandId, receipt!.operation)
          : await actions.submit(action, facts.observationId);
      if (!current()) return;
      const expectedOperation = returned.operation;
      if (
        action === 'connect' ||
        action === 'clear' ||
        action === 'revoke' ||
        (appName && action === 'lookup')
      ) {
        if (action === 'connect') requestedConnection.current = returned.commandId;
        if (unresolved(returned)) setRecent(returned);
        const settled = await waitForMcp(
          returned,
          (commandId) => actions.original('lookup', commandId, expectedOperation),
          current,
          appName ? setRecent : undefined,
        );
        if (!settled || !current()) return;
        returned = settled;
        if (!appName && returned.phase === 'failed' && mcpLoginRequired(returned.error))
          await promptForLogin(returned.error === 'mcp_oauth_reauth_required');
      }
      setRecent(returned);
      if (ready && returned.phase === 'completed' && returned.operation === 'connect') {
        newestConnectionChange.current?.(true, serverId, true);
      }
      if (!unresolved(returned)) {
        if (appName) setReading(true);
        setRefresh((value) => value + 1);
        return;
      }
      if (action === 'approve' && returned.phase !== 'outcome_unknown') newestReturn.current();
    } catch (cause) {
      if (!current()) return;
      const code = (cause as Error)?.message;
      setError(
        appName
          ? cause instanceof AppConnectionFailure
            ? { kind: 'raw', message: cause.message }
            : { kind: 'app', code, operation: action === 'lookup' ? undefined : action }
          : { kind: 'mcp', code },
      );
      if (action !== 'lookup') {
        // Re-read the existing state and durable originals rather than guessing that the action was never sent.
        setRefresh((value) => value + 1);
      }
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(undefined);
    }
  }

  const button = (operation: Operation) => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={!writable}
      onClick={(event) => void attempt(operation, event.currentTarget)}
    >
      {busy === operation ? settingsCopy('submitting') : actionLabels[operation]}
    </Button>
  );
  const credentialGuide = pluginApp(plugin.marketplaceEntryId)?.credentialGuide;
  const credentialFields = credentialHeaders.map((header, index) => {
    const inputId = `${credentialId}-${index}`;
    const invalid = credentialError?.invalidHeader === header;
    const describeError = credentialError && (!credentialError.invalidHeader || invalid);
    const label =
      form?.mode === 'apiKey'
        ? 'API Key'
        : credentialHeaders.length > 1
          ? header
          : header === 'authorization'
            ? appName
              ? (catalogueText(credentialGuide?.label) ?? settingsCopy('personalAccessToken'))
              : settingsCopy('bearerToken')
            : header === 'x-api-key' || header === 'api-key'
              ? 'API Key'
              : header;
    return (
      <div key={header} className="plugin-settings-mcp-controls dialog-field">
        {form && (
          <AppAddress form={form} field={address} disabled={!credentialWritable || confirmClear} />
        )}
        {form?.mode !== 'none' && (
          <>
            <label htmlFor={inputId}>{label}</label>
            <Input
              id={inputId}
              name={header}
              ref={(input) => {
                if (input) credentialInputs.current.set(header, input);
                else credentialInputs.current.delete(header);
              }}
              type="password"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              pattern="[!-~]{1,4096}"
              maxLength={4096}
              disabled={!credentialWritable || confirmClear}
              aria-invalid={invalid || undefined}
              aria-describedby={
                describeError ? `${credentialId}-error` : form ? undefined : `${credentialId}-hint`
              }
              onChange={() => setCredentialError(undefined)}
              onInvalid={() =>
                setCredentialError((error) =>
                  error?.invalidHeader
                    ? error
                    : {
                        code: 'invalidHeader',
                        invalidHeader: header,
                      },
                )
              }
            />
          </>
        )}
      </div>
    );
  });
  const recovery = onRecoverPrevious &&
    receipt?.phase === 'failed' &&
    receipt.operation === 'connect' &&
    requestedConnection.current === receipt.commandId &&
    isPluginConnectionRuntimeFailure(receipt.error) && (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!writable}
        onClick={onRecoverPrevious}
      >
        {settingsCopy('restorePreviousVersion')}
      </Button>
    );
  if (appName)
    return (
      <NativeAppControls
        automatic={pluginApp(plugin.marketplaceEntryId)?.automatic}
        hasSession={actions.hasSession}
        recovery={recovery}
        name={appName}
        onUse={onUse}
        origin={credentialOrigin}
        facts={facts}
        reading={reading}
        busy={busy}
        error={failure === sourceReadFailure ? settingsCopy('cannotLoadAppStatusRetry') : error}
        pending={pending}
        receipt={receipt}
        recent={recent}
        next={canLogin ? 'login' : canApprove ? 'approve' : undefined}
        loginDuringConnect={loginDuringConnect}
        cancelling={cancelling}
        onAction={(operation, trigger) => void attempt(operation, trigger)}
        onCancel={() => void cancelOriginal()}
        onRefresh={() => {
          setError('');
          setRefresh((value) => value + 1);
        }}
        onReturnToSession={onReturnToSession}
        connectionForm={form}
        credentialGuide={credentialGuide}
        credentialFields={credentialFields}
        credentialId={credentialId}
        credentialError={credentialError?.message}
        credentialWritable={credentialWritable}
        onDismissCredentialError={() => setCredentialError(undefined)}
        onCredential={changeCredential}
      />
    );
  return (
    <div ref={loginControls} className="plugin-settings-mcp-controls" aria-busy={reading || !!busy}>
      {loginPrompt && (
        <NativeMcpLoginDialog
          prompt={loginPrompt}
          controls={loginControls}
          onClose={() => {
            setLoginPrompt(undefined);
            setRecent(undefined);
            setRefresh((value) => value + 1);
          }}
        />
      )}
      {error && (
        <p className="provider-notice" role="alert">
          {error}
        </p>
      )}
      {environmentError && !packageEnvironment && (
        <p className="provider-notice" role="alert">
          {groupMessage(environmentError, true)}
        </p>
      )}
      {(!facts ||
        (facts.reason === 'plugin_mcp_stdio_unavailable' && packageConfigured) ||
        facts.registryCredential?.canWrite === false ||
        (!!packageConfiguration?.fields.length && !packageConfiguration.canWrite) ||
        packageEnvironment?.canWrite === false ||
        python?.status === 'unavailable') &&
        !needsPythonReadback &&
        !reading &&
        !pending && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setError('');
              setRefresh((value) => value + 1);
            }}
          >
            {settingsCopy('refreshMCPStatus')}
          </Button>
        )}
      {facts && !pending && (
        <>
          {facts.launch && (
            <p>
              {settingsCopy('launchCommandAndArguments')}
              <code>{facts.launch}</code>
            </p>
          )}
          {facts.reason === 'plugin_mcp_stdio_unavailable' && !python && packageConfigured ? (
            <p>{settingsCopy('localLaunchSettingsUnavailableCheckCommand')}</p>
          ) : notSelected ? (
            <p>{settingsCopy('serviceNotSelectedInCurrentSettings')}</p>
          ) : !python &&
            packageConfigured &&
            !requiresSourceApproval(facts.reason) &&
            (!facts.admitted || (!canConnect && !canLogin && !registryCredential)) ? (
            <p>{settingsCopy('mcpUnavailableInThisChatCheck')}</p>
          ) : null}
          {!!packageConfiguration?.fields.length && (
            <RegistryPackageArgumentForm
              key={JSON.stringify(
                packageConfiguration.fields.map(({ id }) => [id, packageConfiguration.values[id]]),
              )}
              configuration={packageConfiguration}
              editable={writable && packageConfiguration.canWrite}
              error={groupMessage(packageError, false)}
              clearError={() => setPackageError(undefined)}
              change={(change) => void changePackage(change)}
            />
          )}
          {packageEnvironment && (
            <RegistryPackageEnvironmentForm
              key={JSON.stringify(packageEnvironment.fields)}
              environment={packageEnvironment}
              editable={writable && packageEnvironment.canWrite}
              error={groupMessage(environmentError, true)}
              change={(change) => void changePackage(change)}
            />
          )}
          {registryCredential && (
            <form
              className="plugin-settings-mcp-controls"
              method="post"
              onSubmit={(event) => {
                event.preventDefault();
                void changeCredential('save');
              }}
            >
              <p id={`${credentialId}-hint`}>
                {!registryCredential.canWrite
                  ? settingsCopy('credentialStoreStatusUnavailableRefresh')
                  : facts.credentialPresent
                    ? settingsCopy('credentialsSaved')
                    : settingsCopy('saveCredentialsBeforeConnecting')}
                {credentialHeaders.includes('authorization') &&
                  (credentialHeaders.length > 1
                    ? settingsCopy('enterOnlyTheTokenInAuthorization')
                    : settingsCopy('enterOnlyTheTokenKiteAdds'))}
                {credentialOrigin && (
                  <>
                    {settingsCopy('credentialsFor')}
                    <code>{credentialOrigin}</code>。
                  </>
                )}
              </p>
              {credentialFields.length > 1 ? (
                <fieldset className="plugin-settings-mcp-controls">
                  <legend>{settingsCopy('credentialsAllRequired')}</legend>
                  {credentialFields}
                </fieldset>
              ) : (
                credentialFields
              )}
              {credentialError && (
                <p id={`${credentialId}-error`} className="provider-notice" role="alert">
                  {credentialError.message}
                </p>
              )}
              {confirmClear && (
                <p>
                  {credentialHeaders.length > 1
                    ? settingsCopy('afterClearingAllCredentialsEnterThem')
                    : settingsCopy('afterClearingConfigureCredentialsAgainTo')}
                </p>
              )}
              <div className="plugin-settings-mcp-actions dialog-footer">
                {confirmClear ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!credentialWritable}
                      onClick={() => void changeCredential('clear')}
                    >
                      {settingsCopy('confirmClearing')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmClear(false)}
                    >
                      {settingsCopy('cancel')}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      type="submit"
                      size="sm"
                      variant="outline"
                      disabled={!credentialWritable}
                    >
                      {settingsCopy('saveCredentials')}
                    </Button>
                    {facts.credentialPresent && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={!credentialWritable}
                        onClick={() => setConfirmClear(true)}
                      >
                        {settingsCopy('clearCredentials')}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </form>
          )}
          {receipt?.phase === 'failed' && (
            <>
              <p className="provider-notice" role="alert">
                {mcpSettingsError(receipt.error)}
              </p>
              {recovery}
            </>
          )}
          {receipt?.phase === 'cancelled' && <p>{settingsCopy('operationCancelled')}</p>}
          {receipt?.phase === 'completed' && receipt.operation === 'connect' && (
            <p>{settingsCopy('chatConnectionRequestCompleted')}</p>
          )}
          <div className="plugin-settings-mcp-actions">
            {facts.ready && onUse ? (
              <Button
                className="primary"
                type="button"
                size="sm"
                onClick={onUse}
                disabled={!!busy || reading}
              >
                {settingsCopy('referenceInChat')}
              </Button>
            ) : (
              <>
                {connectionOperation && button(connectionOperation)}
                {canLogin && button('login')}
              </>
            )}
          </div>
        </>
      )}
      {python && !pending && (
        <div>
          {pythonError && (
            <p className="provider-notice" role="alert">
              {mcpSettingsError(pythonError)}
            </p>
          )}
          {pendingPython || busy === 'python-prepare' || busy === 'python-cancel' ? (
            <p role="status">
              {busy === 'python-cancel' || cancellingPython
                ? settingsCopy('cancellingPythonSetup')
                : settingsCopy('preparingPython')}
            </p>
          ) : python.status === 'ready' ? (
            <p role="status">
              {settingsCopy('pythonReady')} {python.release.version}
              {settingsCopy('pluginMcpSettingsSource')}
              <code>{python.release.origin}</code>。
            </p>
          ) : python.status === 'unavailable' || python.status === 'failed' ? (
            <p className="provider-notice" role="alert">
              {mcpSettingsError(
                python.error ??
                  (python.status === 'unavailable'
                    ? 'mcp_registry_python_unavailable'
                    : 'mcp_registry_python_prepare_failed'),
              )}
            </p>
          ) : python.status === 'cancelled' ? (
            <p role="status">{settingsCopy('pythonSetupCancelled')}</p>
          ) : python.status === 'missing' ? (
            <p>{settingsCopy('pythonRequiredForThisMCPConnection')}</p>
          ) : (
            <p className="provider-notice" role="alert">
              {mcpSettingsError('mcp_registry_python_outcome_unknown')}
            </p>
          )}
          {pendingPython && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!writable || notSelected || cancellingPython}
              onClick={() => void changePython('cancel')}
            >
              {settingsCopy('cancelPythonSetup')}
            </Button>
          )}
          {needsPythonReadback && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={reading || !!busy}
              onClick={() => {
                setError('');
                setPythonError(undefined);
                setRefresh((value) => value + 1);
              }}
            >
              {settingsCopy('checkPythonSetup')}
            </Button>
          )}
          {'release' in python &&
            (python.status === 'missing' ||
              python.status === 'failed' ||
              python.status === 'cancelled') && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canPreparePython}
                  aria-expanded={!!openPythonConfirmation}
                  aria-controls={openPythonConfirmation ? pythonConfirmationId : undefined}
                  onClick={() => {
                    if (!facts) return;
                    setPythonConfirmation(
                      openPythonConfirmation
                        ? undefined
                        : { observationId: facts.observationId, release: python.release },
                    );
                  }}
                >
                  {settingsCopy('setUpPython')}
                </Button>
                {openPythonConfirmation && (
                  <form
                    id={pythonConfirmationId}
                    aria-label={settingsCopy('confirmPythonSetup')}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void changePython('prepare');
                    }}
                  >
                    <p>
                      {settingsCopy('from')}
                      <code>{openPythonConfirmation.release.origin}</code>{' '}
                      {settingsCopy('downloadAndVerifyPython')}{' '}
                      {openPythonConfirmation.release.version}
                      {settingsCopy('andSaveItInKitesLocal')}
                    </p>
                    <div className="plugin-settings-mcp-actions dialog-footer">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setPythonConfirmation(undefined)}
                      >
                        {settingsCopy('cancel')}
                      </Button>
                      <Button
                        type="submit"
                        size="sm"
                        variant="outline"
                        disabled={!canPreparePython}
                      >
                        {settingsCopy('confirmAndSetUpPython')}
                      </Button>
                    </div>
                  </form>
                )}
              </>
            )}
        </div>
      )}
      {pending && (
        <>
          <p>
            {receipt?.phase === 'outcome_unknown'
              ? settingsCopy('resultUnconfirmedCheckOriginalOperationWithout')
              : settingsCopy('operationIncomplete')}
          </p>
          <div className="plugin-settings-mcp-actions">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!!busy || reading}
              onClick={() => void attempt('lookup')}
            >
              {settingsCopy('checkOriginalOperation')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onReturnToSession}>
              {settingsCopy('returnToChat')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function packageArgumentError(field: PackageField, value: string) {
  if (!value.trim()) return displayText('settings', 'enterThisArgument');
  if (value.length > 2048 || !/^[\p{L}\p{M}\p{N} ._,:/@=+-]+$/u.test(value))
    return displayText('settings', 'useUpTo2048LettersDigits');
  const start = value.trimStart();
  if (/^(?:[/\\]|(?:\.\.?|~)[/\\]|[a-z]:[/\\]|file:)/iu.test(start))
    return displayText('settings', 'enterAPlainArgumentNotA');
  if (!field.name && start.startsWith('-'))
    return displayText('settings', 'positionalArgumentsCannotStartWithOption');
  if (field.choices && !field.choices.includes(value))
    return displayText('settings', 'selectAListedValue');
  if (
    field.format === 'number' &&
    (!/^[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/u.test(value) || !Number.isFinite(Number(value)))
  )
    return displayText('settings', 'enterAnIntegerOrDecimal');
  if (field.format === 'boolean' && value !== 'true' && value !== 'false')
    return displayText('settings', 'selectYesOrNo');
  return undefined;
}

function RegistryPackageArgumentForm({
  configuration,
  editable,
  error,
  clearError,
  change,
}: {
  configuration: PackageConfiguration;
  editable: boolean;
  error?: string;
  clearError(): void;
  change(operation: PackageChange): void;
}) {
  const settingsCopy = useTranslation('settings');

  const id = useId();
  const [draft, setDraft] = useState(configuration.values);
  const [invalid, setInvalid] = useState<{ fieldId?: string; message: string }>();
  const [confirmClear, setConfirmClear] = useState(false);
  const disabled = !editable || confirmClear;
  const saved = configuration.configured;
  const unchanged =
    saved && configuration.fields.every(({ id }) => draft[id] === configuration.values[id]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || unchanged) return;
    const fields = configuration.fields;
    const values = Object.fromEntries(fields.map(({ id }) => [id, draft[id] ?? '']));
    for (const field of fields) {
      const message = packageArgumentError(field, values[field.id]!);
      if (!message) continue;
      setInvalid({ fieldId: field.id, message });
      const control = event.currentTarget.elements.namedItem(field.id);
      if (control && 'focus' in control && typeof control.focus === 'function') control.focus();
      return;
    }
    if (new TextEncoder().encode(JSON.stringify(values)).byteLength > 12_288) {
      setInvalid({ message: settingsCopy('launchArgumentsTooLongShortenThem') });
      return;
    }
    setInvalid(undefined);
    change({ operation: 'save', values });
  }

  return (
    <form
      className="plugin-settings-mcp-controls"
      method="post"
      aria-labelledby={`${id}-title`}
      noValidate
      onSubmit={submit}
    >
      <fieldset className="plugin-settings-mcp-controls" disabled={disabled}>
        <legend id={`${id}-title`}>{settingsCopy('launchArgumentsAllRequired')}</legend>
        <p role="status">
          {!configuration.canWrite
            ? settingsCopy('cannotEditArgumentsRefreshStatus')
            : saved
              ? settingsCopy('launchArgumentsSaved')
              : settingsCopy('configureArgumentsBeforeConnecting')}
        </p>
        {configuration.fields.map((field) => {
          const controlId = `${id}-${field.id}`;
          const message = invalid?.fieldId === field.id ? invalid.message : undefined;
          const choices =
            field.choices ?? (field.format === 'boolean' ? ['true', 'false'] : undefined);
          const control = {
            id: controlId,
            name: field.id,
            required: true,
            value: draft[field.id] ?? '',
            'aria-invalid': !!message || undefined,
            'aria-describedby': message ? `${controlId}-error` : undefined,
            onChange: (event: FormEvent<HTMLInputElement | HTMLSelectElement>) => {
              const value = event.currentTarget.value;
              setDraft((before) => ({ ...before, [field.id]: value }));
              if (!invalid?.fieldId || invalid.fieldId === field.id) setInvalid(undefined);
              clearError();
            },
          };
          return (
            <div className="plugin-settings-mcp-controls dialog-field" key={field.id}>
              <label htmlFor={controlId}>
                <code>
                  {field.name ?? settingsCopy('item0Positional', { 0: String(field.valueHint) })}
                </code>
              </label>
              {choices ? (
                <select
                  data-slot="native-select"
                  className="h-8 min-w-0 rounded-md border border-input bg-background px-2 text-sm"
                  {...control}
                >
                  <optgroup label="">
                    <option value="">{settingsCopy('select')}</option>
                    {choices.map((choice) => (
                      <option key={choice} value={choice}>
                        {field.format === 'boolean'
                          ? choice === 'true'
                            ? settingsCopy('yes')
                            : settingsCopy('no')
                          : choice}
                      </option>
                    ))}
                  </optgroup>
                </select>
              ) : (
                <Input
                  {...control}
                  type="text"
                  inputMode={field.format === 'number' ? 'decimal' : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={2048}
                />
              )}
              {message && (
                <p id={`${controlId}-error`} className="provider-notice" role="alert">
                  {message}
                </p>
              )}
            </div>
          );
        })}
      </fieldset>
      {(error || (invalid && !invalid.fieldId)) && (
        <p className="provider-notice" role="alert">
          {error ?? invalid?.message}
        </p>
      )}
      {confirmClear && <p>{settingsCopy('afterClearingEnterArgumentsAgainTo')}</p>}
      <div className="plugin-settings-mcp-actions dialog-footer">
        {confirmClear ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!editable}
              onClick={() => {
                setConfirmClear(false);
                setInvalid(undefined);
                change({ operation: 'clear' });
              }}
            >
              {settingsCopy('confirmClearingArguments')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>
              {settingsCopy('cancel')}
            </Button>
          </>
        ) : (
          <>
            <Button type="submit" size="sm" variant="outline" disabled={!editable || unchanged}>
              {settingsCopy('saveArguments')}
            </Button>
            {saved && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!editable}
                onClick={() => setConfirmClear(true)}
              >
                {settingsCopy('clearArguments')}
              </Button>
            )}
          </>
        )}
      </div>
    </form>
  );
}

function RegistryPackageEnvironmentForm({
  environment,
  editable,
  error,
  change,
}: {
  environment: PackageEnvironment;
  editable: boolean;
  error?: string;
  change(operation: PackageEnvironmentChange): void;
}) {
  const settingsCopy = useTranslation('settings');

  const id = useId();
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const [invalid, setInvalid] = useState<{ name?: string; message: string }>();
  const [confirmClear, setConfirmClear] = useState(false);
  const disabled = !editable || confirmClear;

  function clearDraft() {
    for (const input of inputs.current.values()) input.value = '';
    setInvalid(undefined);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const entries: Array<[string, string]> = [];
    for (const { name } of environment.fields) {
      const input = inputs.current.get(name);
      if (!input) return;
      const value = input.value;
      const message = !value
        ? settingsCopy('enterThisEnvironmentVariable')
        : value.length > 4096 || /[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(value)
          ? settingsCopy('enterUpTo4096PrintableCharacters')
          : undefined;
      if (message) {
        setInvalid({ name, message });
        input.focus();
        return;
      }
      entries.push([name, value]);
    }
    const values = Object.fromEntries(entries);
    if (new TextEncoder().encode(JSON.stringify(values)).byteLength > 12_288) {
      setInvalid({ message: settingsCopy('environmentVariablesTooLongShortenThem') });
      return;
    }
    clearDraft();
    change({ operation: 'saveEnvironment', values });
  }

  return (
    <form
      className="plugin-settings-mcp-controls"
      method="post"
      aria-labelledby={`${id}-title`}
      noValidate
      onSubmit={submit}
    >
      <fieldset className="plugin-settings-mcp-controls" disabled={disabled}>
        <legend id={`${id}-title`}>{settingsCopy('environmentVariablesAllRequired')}</legend>
        <p role="status">
          {!environment.canWrite
            ? settingsCopy('cannotEditVariablesRefreshStatus')
            : environment.configured
              ? settingsCopy('environmentVariablesConfigured')
              : settingsCopy('configureEnvironmentVariablesBeforeConnecting')}
        </p>
        {environment.fields.map(({ name, secret }, index) => {
          const inputId = `${id}-${index}`;
          const message = invalid?.name === name ? invalid.message : undefined;
          return (
            <div className="plugin-settings-mcp-controls dialog-field" key={name}>
              <label htmlFor={inputId}>
                <code>{name}</code>
              </label>
              <Input
                id={inputId}
                name={name}
                ref={(input) => {
                  if (input) inputs.current.set(name, input);
                  else inputs.current.delete(name);
                }}
                type={secret ? 'password' : 'text'}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={4096}
                aria-invalid={!!message}
                aria-describedby={message ? `${inputId}-error` : undefined}
                onChange={() => {
                  if (!invalid?.name || invalid.name === name) setInvalid(undefined);
                }}
              />
              {message && (
                <p id={`${inputId}-error`} className="provider-notice" role="alert">
                  {message}
                </p>
              )}
            </div>
          );
        })}
      </fieldset>
      {(error || (invalid && !invalid.name)) && (
        <p className="provider-notice" role="alert">
          {error ?? invalid?.message}
        </p>
      )}
      {confirmClear && <p>{settingsCopy('afterClearingConfigureVariablesAgainTo')}</p>}
      <div className="plugin-settings-mcp-actions dialog-footer">
        {confirmClear ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!editable}
              onClick={() => {
                setConfirmClear(false);
                clearDraft();
                change({ operation: 'clearEnvironment' });
              }}
            >
              {settingsCopy('confirmClearingEnvironmentVariables')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>
              {settingsCopy('cancel')}
            </Button>
          </>
        ) : (
          <>
            <Button type="submit" size="sm" variant="outline" disabled={!editable}>
              {settingsCopy('saveEnvironmentVariables')}
            </Button>
            {environment.configured && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!editable}
                onClick={() => setConfirmClear(true)}
              >
                {settingsCopy('clearEnvironmentVariables')}
              </Button>
            )}
          </>
        )}
      </div>
    </form>
  );
}
