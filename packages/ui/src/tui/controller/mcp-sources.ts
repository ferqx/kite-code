import { callerKey, type TuiCallerIntent, type TuiCallerRequest } from '../caller';
import type { TuiMcpIntent, TuiMcpOutcome } from '../mcp';
import {
  mcpAuthRequest,
  type TuiMcpAuthAction,
  type TuiMcpAuthOutcome,
  type TuiMcpAuthStatus,
} from '../mcp-auth';
import type { TuiMcpSourceApprovalIntent, TuiMcpSourceApprovalOutcome } from '../mcp-source';
import { reviewableMcpSource } from '../mcp-source-question';
import { sameMcpToolsOrigin } from '../mcp-tools';
import { freezeIntent, terminalText } from './contracts';
import type { TuiController } from './core';

export async function openMcpAuth(this: TuiController, serverId?: string) {
  const session = this.value.snapshot?.view.session,
    port = this.port.mcpAuth,
    observed = this.value.mcpSource?.facts;
  if (!session || !port || this.value.panel !== 'mcp' || this.disposed) return;
  if (
    serverId &&
    (!observed ||
      this.value.mcpSource?.read !== 'ready' ||
      !observed.items.some((x) => x.id === serverId && x.transport === 'http'))
  )
    return;
  this.mcpAuthView++;
  this.mcpAuthRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.mcpAuthRead = read;
  this.publish({
    mcpAuthEntry: this.value.mcpSourceOpen ? 'source' : 'directory',
    mcpAuthOpen: true,
    mcpAuthServerId: serverId,
    mcpAuthStatus: undefined,
    mcpAuthOutcome: undefined,
    mcpAuthReading: Boolean(serverId),
    mcpAuthError: undefined,
  });
  try {
    await this.restoreCallers();
    for (const key of this.mcpAuthOutcomes.keys())
      if (!this.value.callers.has(key)) this.mcpAuthOutcomes.delete(key);
    if (!serverId || !observed) return;
    const status = await port.read(observed, serverId, read.signal);
    if (
      this.disposed ||
      read.signal.aborted ||
      this.mcpAuthRead !== read ||
      generation !== this.generation ||
      !this.value.mcpAuthOpen ||
      this.value.sessionId !== session.id ||
      this.value.snapshot?.view.session.workspaceId !== session.workspaceId
    )
      return;
    if (
      status.serverId !== serverId ||
      status.workspaceId !== session.workspaceId ||
      !['oauth', 'auto'].includes(status.policy) ||
      !['available', 'locked', 'unavailable'].includes(status.status) ||
      typeof status.credentialPresent !== 'boolean' ||
      typeof status.loginAllowed !== 'boolean'
    )
      throw Error('mcp_auth_status_invalid');
    this.publish({ mcpAuthStatus: freezeIntent(structuredClone(status)), mcpAuthReading: false });
  } catch {
    if (!read.signal.aborted && this.mcpAuthRead === read && this.value.mcpAuthOpen)
      this.publish({ mcpAuthReading: false, mcpAuthError: 'mcp_auth_status_unavailable' });
  } finally {
    this.reads.delete(read);
  }
}

export function closeMcpAuth(this: TuiController) {
  this.mcpAuthView++;
  this.mcpAuthRead?.abort();
  this.publish({ mcpAuthOpen: false, mcpAuthReading: false, mcpAuthError: undefined });
}

export function selectMcpAuthOriginal(this: TuiController, key: string) {
  const row = this.value.callers.get(key);
  if (!row || !mcpAuthRequest(row.intent) || !this.value.mcpAuthOpen) return;
  this.mcpAuthRead?.abort();
  this.mcpAuthView++;
  this.publish({
    mcpAuthOutcome: this.mcpAuthOutcomes.get(key) ?? {
      intent: row.intent,
      phase: 'outcome_unknown',
    },
    mcpAuthReading: false,
    mcpAuthError: undefined,
  });
}

export async function requestMcpAuth(
  this: TuiController,
  action: TuiMcpAuthAction,
  observed = this.value.mcpSource?.facts,
) {
  const session = this.value.snapshot?.view.session,
    status = this.value.mcpAuthStatus,
    port = this.port.mcpAuth;
  if (
    this.disposed ||
    this.mcpAuthBusy ||
    !session ||
    !port ||
    !this.port.callers ||
    !this.value.mcpAuthOpen ||
    !observed ||
    observed !== this.value.mcpSource?.facts ||
    observed.sessionId !== session.id ||
    observed.workspaceId !== session.workspaceId ||
    observed.storeId !== this.port.storeId ||
    !observed.readSet ||
    !status ||
    status.serverId !== this.value.mcpAuthServerId ||
    status.status !== 'available' ||
    (action === 'mcp.auth.login' && !status.loginAllowed) ||
    !['mcp.auth.login', 'mcp.auth.refresh', 'mcp.auth.clear', 'mcp.auth.revoke'].includes(action)
  )
    return;
  this.mcpAuthBusy = true;
  const request: TuiCallerRequest = {
    expectedStoreId: this.port.storeId,
    commandId: this.port.nextCommandId(),
    kind: 'extension.invoke',
    extensionId: 'builtin.mcp.sources',
    actionId: action,
    definitionVersion: '1',
    input: JSON.parse(
      JSON.stringify({ serverId: status.serverId, expectedReadSet: observed.readSet }),
    ),
  };
  const generation = this.generation,
    view = this.mcpAuthView;
  let intent: TuiCallerIntent | undefined;
  try {
    intent = freezeIntent(await port.prepare(request, observed));
    if (
      intent.scope.storeId !== observed.storeId ||
      intent.scope.sessionId !== observed.sessionId ||
      intent.scope.workspaceId !== observed.workspaceId ||
      JSON.stringify(intent.request) !== JSON.stringify(request)
    )
      throw Error('mcp_auth_intent_invalid');
    const key = callerKey(intent);
    this.publish({
      callers: new Map(this.value.callers).set(key, { intent, phase: 'submitting' }),
    });
    const result = await port.submit(intent);
    if (JSON.stringify(result.intent) !== JSON.stringify(intent))
      throw Error('mcp_auth_intent_invalid');
    const outcome: TuiMcpAuthOutcome = {
      intent,
      phase:
        result.phase === 'accepted' || result.phase === 'applied' ? 'pending' : 'outcome_unknown',
      caller: result,
    };
    this.mcpAuthOutcomes.set(key, outcome);
    if (this.disposed) return;
    this.publish({ callers: new Map(this.value.callers).set(key, result) });
    if (
      generation === this.generation &&
      view === this.mcpAuthView &&
      this.value.mcpAuthOpen &&
      this.value.sessionId === session.id &&
      this.value.snapshot?.view.session.workspaceId === session.workspaceId
    )
      this.publish({ mcpAuthOutcome: outcome, mcpAuthError: undefined });
  } catch {
    if (intent) {
      const key = callerKey(intent),
        outcome: TuiMcpAuthOutcome = { intent, phase: 'outcome_unknown' };
      this.mcpAuthOutcomes.set(key, outcome);
      if (!this.disposed)
        this.publish({
          callers: new Map(this.value.callers).set(key, { intent, phase: 'unknown' }),
        });
    }
    if (
      !this.disposed &&
      generation === this.generation &&
      view === this.mcpAuthView &&
      this.value.mcpAuthOpen
    )
      this.publish({ mcpAuthError: 'mcp_auth_request_unavailable' });
  } finally {
    this.mcpAuthBusy = false;
  }
}

export async function lookupMcpAuth(this: TuiController) {
  const original = this.value.mcpAuthOutcome,
    port = this.port.mcpAuth;
  if (!original || !port || !this.value.mcpAuthOpen || this.disposed) return;
  this.mcpAuthRead?.abort();
  const read = this.reading(),
    generation = this.generation,
    key = callerKey(original.intent);
  this.mcpAuthRead = read;
  this.publish({ mcpAuthReading: true, mcpAuthError: undefined });
  try {
    const outcome = await port.lookup(original.intent, read.signal);
    if (JSON.stringify(outcome.intent) !== JSON.stringify(original.intent))
      throw Error('mcp_auth_intent_invalid');
    if (!read.signal.aborted) this.mcpAuthOutcomes.set(key, freezeIntent(structuredClone(outcome)));
    if (
      this.disposed ||
      read.signal.aborted ||
      generation !== this.generation ||
      this.mcpAuthRead !== read ||
      !this.value.mcpAuthOpen ||
      !this.value.mcpAuthOutcome ||
      callerKey(this.value.mcpAuthOutcome.intent) !== key
    )
      return;
    let refreshedAuth: TuiMcpAuthStatus | undefined;
    const source = this.value.mcpSource?.facts;
    const authRequest = mcpAuthRequest(original.intent);
    if (
      this.value.mcpAuthEntry === 'directory' &&
      source &&
      authRequest &&
      ['completed', 'failed', 'cancelled'].includes(outcome.phase)
    ) {
      try {
        const status = await port.read(source, String(authRequest.input.serverId), read.signal);
        if (
          status.serverId === authRequest.input.serverId &&
          status.workspaceId === source.workspaceId &&
          ['available', 'locked', 'unavailable'].includes(status.status) &&
          ['oauth', 'auto'].includes(status.policy) &&
          typeof status.loginAllowed === 'boolean' &&
          typeof status.credentialPresent === 'boolean'
        )
          refreshedAuth = freezeIntent(structuredClone(status));
      } catch {
        /* A changed source invalidates this cached status; refresh requires a new original read. */
      }
      if (
        this.disposed ||
        read.signal.aborted ||
        generation !== this.generation ||
        this.mcpAuthRead !== read ||
        !this.value.mcpAuthOpen ||
        this.value.mcpSource?.facts !== source ||
        !this.value.mcpAuthOutcome ||
        callerKey(this.value.mcpAuthOutcome.intent) !== key
      )
        return;
    }
    const directoryAuth = { ...this.value.mcpDirectoryAuth };
    if (this.value.mcpAuthEntry === 'directory' && authRequest && outcome.phase !== 'pending') {
      delete directoryAuth[String(authRequest.input.serverId)];
      if (refreshedAuth) directoryAuth[refreshedAuth.serverId] = refreshedAuth;
    }
    this.publish({
      mcpAuthOutcome: outcome,
      mcpAuthReading: false,
      ...(this.value.mcpAuthEntry === 'directory' && outcome.phase !== 'pending'
        ? { mcpDirectoryAuth: Object.freeze(directoryAuth), mcpAuthStatus: refreshedAuth }
        : {}),
      ...(outcome.caller ? { callers: new Map(this.value.callers).set(key, outcome.caller) } : {}),
    });
  } catch {
    if (!read.signal.aborted && this.mcpAuthRead === read && this.value.mcpAuthOpen)
      this.publish({ mcpAuthReading: false, mcpAuthError: 'mcp_auth_original_unavailable' });
  } finally {
    this.reads.delete(read);
  }
}

export async function cancelMcpAuth(this: TuiController) {
  const original = this.value.mcpAuthOutcome,
    e = original?.fact?.execution;
  if (
    !original ||
    !e ||
    original.phase !== 'pending' ||
    !['planned', 'dispatching', 'running'].includes(e.status) ||
    original.intent.scope.storeId !== this.port.storeId ||
    original.intent.scope.sessionId !== this.value.sessionId ||
    e.originStoreId !== original.intent.scope.storeId ||
    e.sessionId !== original.intent.scope.sessionId ||
    e.originCommandId !== original.intent.request.commandId ||
    original.fact?.phase !== 'pending' ||
    original.fact?.binding?.executionId !== e.id ||
    original.fact.binding.originalStoreId !== original.intent.scope.storeId ||
    original.fact.binding.sessionId !== original.intent.scope.sessionId ||
    original.fact.command?.subjectId !== original.intent.subjectId ||
    original.fact.command?.id !== original.intent.request.commandId ||
    original.fact.command.requestDigest !== original.intent.requestDigest ||
    !this.port.callers
  )
    return;
  try {
    await this.submitCaller(original.intent.scope, {
      expectedStoreId: this.port.storeId,
      commandId: this.port.nextCommandId(),
      kind: 'execution.cancel',
      executionId: e.id,
    });
  } catch {
    if (this.value.mcpAuthOpen) this.publish({ mcpAuthError: 'mcp_auth_cancel_unknown' });
  }
}

export function closeMcpSources(this: TuiController) {
  this.closeMcpAuth();
  this.closeMcpSourceMutations();
  this.mcpAuthRead?.abort();
  this.mcpSourceRead?.abort();
  this.mcpSourceLookupRead?.abort();
  this.publish({ mcpSourceOpen: false, mcpSourceReading: false, mcpSourceEntry: undefined });
}

export function selectMcpSourceOriginal(this: TuiController, commandId: string) {
  const outcome = this.mcpSourceIntents.get(commandId);
  if (
    !outcome ||
    outcome.intent.workspaceId !== this.value.snapshot?.view.session.workspaceId ||
    this.value.panel !== 'mcp' ||
    !this.value.mcpSourceOpen
  )
    return;
  this.mcpSourceLookupRead?.abort();
  this.publish({ mcpSourceOutcome: outcome, mcpSourceReading: false });
}

export async function requestMcpSourceApprovalFromDirectory(this: TuiController, serverId: string) {
  const observed = this.value.mcpSource?.facts;
  if (
    !observed ||
    this.value.mcpSource?.read !== 'ready' ||
    this.value.panel !== 'mcp' ||
    this.value.mcpDetailServerId !== serverId ||
    !reviewableMcpSource(
      observed.items.find((row) => row.id === serverId),
      observed,
    )
  )
    return;
  this.publish({ mcpSourceOpen: true, mcpSourceEntry: 'directory' });
  await this.requestMcpSourceApproval(serverId, observed);
}

export async function requestMcpSourceApproval(
  this: TuiController,
  serverId: string,
  observed = this.value.mcpSource?.facts,
) {
  const session = this.value.snapshot?.view.session,
    port = this.port.mcp?.source;
  const valid = () =>
    !this.disposed &&
    !this.mcpSourceBusy &&
    !this.value.stale &&
    !this.value.snapshotStale &&
    this.value.panel === 'mcp' &&
    this.value.mcpSourceOpen &&
    this.value.mcpSource?.read === 'ready' &&
    observed === this.value.mcpSource.facts &&
    this.value.snapshot?.view.session.id === session?.id &&
    this.value.snapshot?.view.session.workspaceId === session?.workspaceId;
  if (
    !session ||
    !port ||
    !observed ||
    !valid() ||
    observed.storeId !== this.port.storeId ||
    observed.sessionId !== session.id ||
    observed.workspaceId !== session.workspaceId
  )
    return;
  if (!(await this.restoreMcpSources()) || !valid()) return;
  if (
    !reviewableMcpSource(
      observed.items.find((row) => row.id === serverId),
      observed,
    ) ||
    !observed.readSet
  ) {
    this.publish({ error: 'mcp_source_approval_unavailable' });
    return;
  }
  if (
    [...this.mcpSourceIntents.values()].some(
      (row) =>
        row.intent.request.expectedStoreId === this.port.storeId &&
        row.intent.workspaceId === session.workspaceId &&
        row.intent.request.input.serverId === serverId &&
        ['pending', 'outcome_unknown'].includes(row.phase),
    )
  ) {
    this.publish({ error: 'mcp_original_source_required' });
    return;
  }
  if (this.mcpSourceIntents.size >= 128) {
    this.publish({ error: 'mcp_source_intent_limit' });
    return;
  }
  const generation = this.generation;
  const intent: TuiMcpSourceApprovalIntent = freezeIntent({
    sessionId: session.id,
    workspaceId: session.workspaceId,
    workspaceIdentity: observed.workspaceIdentity,
    request: {
      expectedStoreId: this.port.storeId,
      commandId: this.port.nextCommandId(),
      kind: 'extension.invoke',
      extensionId: 'builtin.mcp.sources',
      actionId: 'mcp.source.approve',
      definitionVersion: '1',
      input: { serverId, expectedReadSet: observed.readSet },
    },
  });
  let outcome: TuiMcpSourceApprovalOutcome = { intent, phase: 'outcome_unknown' };
  this.mcpSourceBusy = true;
  this.mcpSourceLookupRead?.abort();
  this.mcpSourceIntents.set(intent.request.commandId, outcome);
  this.publish({
    mcpSourceOutcome: outcome,
    mcpSourceSaved: [...this.mcpSourceIntents.values()],
    mcpSourceReading: false,
    error: undefined,
  });
  try {
    const reply = await port.submit(intent, observed);
    if (JSON.stringify(reply.intent) === JSON.stringify(intent))
      outcome = freezeIntent(structuredClone(reply));
  } catch {
  } finally {
    this.mcpSourceBusy = false;
  }
  this.mcpSourceIntents.set(intent.request.commandId, outcome);
  if (this.disposed) return;
  this.publish({ mcpSourceSaved: [...this.mcpSourceIntents.values()] });
  if (
    generation !== this.generation ||
    this.value.panel !== 'mcp' ||
    !this.value.mcpSourceOpen ||
    this.value.sessionId !== session.id ||
    this.value.snapshot?.view.session.workspaceId !== session.workspaceId ||
    this.value.mcpSourceOutcome?.intent.request.commandId !== intent.request.commandId
  )
    return;
  this.publish({ mcpSourceOutcome: outcome });
  await this.finishMcpDirectorySource(outcome, generation, session.id, session.workspaceId);
}

export async function lookupMcpSourceApproval(this: TuiController) {
  const original = this.value.mcpSourceOutcome,
    port = this.port.mcp?.source;
  if (
    !original ||
    !port ||
    this.disposed ||
    this.value.panel !== 'mcp' ||
    !this.value.mcpSourceOpen ||
    original.intent.workspaceId !== this.value.snapshot?.view.session.workspaceId
  )
    return;
  this.mcpSourceLookupRead?.abort();
  const read = this.reading(),
    generation = this.generation,
    sessionId = this.value.sessionId,
    workspaceId = this.value.snapshot?.view.session.workspaceId;
  this.mcpSourceLookupRead = read;
  this.publish({ mcpSourceReading: true });
  let outcome: TuiMcpSourceApprovalOutcome = {
    ...original,
    phase: 'outcome_unknown',
    fact: undefined,
  };
  try {
    const reply = await port.lookup(original.intent, read.signal);
    if (!read.signal.aborted && JSON.stringify(reply.intent) === JSON.stringify(original.intent))
      outcome = freezeIntent(structuredClone(reply));
  } catch {
  } finally {
    this.reads.delete(read);
  }
  if (read.signal.aborted || this.disposed) return;
  this.mcpSourceIntents.set(original.intent.request.commandId, outcome);
  this.publish({ mcpSourceSaved: [...this.mcpSourceIntents.values()] });
  if (
    this.mcpSourceLookupRead !== read ||
    generation !== this.generation ||
    this.value.panel !== 'mcp' ||
    !this.value.mcpSourceOpen ||
    this.value.sessionId !== sessionId ||
    this.value.snapshot?.view.session.workspaceId !== workspaceId ||
    this.value.mcpSourceOutcome?.intent.request.commandId !== original.intent.request.commandId
  )
    return;
  this.publish({ mcpSourceOutcome: outcome, mcpSourceReading: false });
  await this.finishMcpDirectorySource(outcome, generation, sessionId, workspaceId);
}

export async function finishMcpDirectorySource(
  this: TuiController,
  outcome: TuiMcpSourceApprovalOutcome,
  generation: number,
  sessionId: string | undefined,
  workspaceId: string | undefined,
) {
  if (
    this.value.mcpSourceEntry === 'directory' &&
    outcome.phase === 'saved' &&
    outcome.fact?.phase === 'saved' &&
    outcome.fact.decision === 'approved'
  ) {
    const serverId = outcome.intent.request.input.serverId;
    const name = this.value.mcpSource?.facts?.items.find((row) => row.id === serverId)?.name;
    await this.openMcp();
    if (
      generation === this.generation &&
      this.value.panel === 'mcp' &&
      this.value.sessionId === sessionId &&
      this.value.snapshot?.view.session.workspaceId === workspaceId
    ) {
      this.selectMcpServerDetail(serverId);
      this.publish({ notice: `Approved project MCP server ${terminalText(name ?? serverId)}.` });
    }
  }
}

export async function openMcpTools(this: TuiController, afterKey?: string) {
  this.closeMcpReconnections();
  const port = this.port.mcp,
    sessionId = this.value.sessionId;
  if (!sessionId || !port?.readToolsSnapshots) {
    this.publish({ error: 'mcp_tools_unavailable' });
    return;
  }
  await this.readMcpTools({ screen: 'snapshots', phase: 'reading' }, async (signal) => {
    const snapshots = await port.readToolsSnapshots!(sessionId, signal, { afterKey });
    if (snapshots.sessionId !== sessionId) throw Error('mcp_tools_scope_mismatch');
    if (
      afterKey &&
      ((snapshots.nextAfterKey !== null && snapshots.nextAfterKey <= afterKey) ||
        snapshots.items.some((row) => row.recordKey <= afterKey))
    )
      throw Error('mcp_tools_cursor_stale');
    return { screen: 'snapshots', phase: 'ready', snapshots };
  });
}

export async function selectMcpToolsSnapshot(
  this: TuiController,
  recordKey: string,
  afterIndex = 0,
) {
  const current = this.value.mcpTools,
    port = this.port.mcp,
    sessionId = this.value.sessionId;
  const snapshot = current?.snapshots?.items.find((row) => row.recordKey === recordKey);
  if (!sessionId || !current || !snapshot || !port?.readToolsPage) return;
  const starts = afterIndex === 0 ? [0] : [...(current.pageStarts ?? [0]), afterIndex];
  await this.readMcpTools(
    {
      ...current,
      screen: 'tools',
      phase: 'reading',
      snapshot,
      page: undefined,
      entry: undefined,
      metadata: undefined,
      pageStarts: starts,
    },
    async (signal) => {
      const page = await port.readToolsPage!(sessionId, snapshot, signal, {
        afterIndex,
        ...(snapshot.index ? { indexDigest: snapshot.index.hash } : {}),
      });
      if (
        page.recordKey !== snapshot.recordKey ||
        !sameMcpToolsOrigin(snapshot, page) ||
        page.binding.indexDigest !== (snapshot.index?.hash ?? null) ||
        page.startIndex !== afterIndex ||
        page.toolCount !== snapshot.toolCount
      )
        throw Error('mcp_tools_binding_mismatch');
      return {
        ...current,
        screen: 'tools',
        phase: 'ready',
        snapshot,
        page,
        pageStarts: starts,
        entry: undefined,
        metadata: undefined,
      };
    },
  );
}

export async function previousMcpToolsPage(this: TuiController) {
  const current = this.value.mcpTools,
    starts = current?.pageStarts ?? [];
  if (!current?.snapshot || starts.length < 2) return;
  this.publish({ mcpTools: { ...current, pageStarts: starts.slice(0, -2) } });
  await this.selectMcpToolsSnapshot(current.snapshot.recordKey, starts[starts.length - 2]);
}

export async function selectMcpTool(this: TuiController, index: number) {
  const current = this.value.mcpTools,
    page = current?.page,
    port = this.port.mcp,
    sessionId = this.value.sessionId;
  const entry = page?.entries.find((row) => row.index === index);
  if (
    !current ||
    !page ||
    !entry ||
    !sessionId ||
    !port?.readToolDescriptor ||
    page.availability !== 'available'
  )
    return;
  await this.readMcpTools(
    { ...current, screen: 'descriptor', phase: 'reading', entry, metadata: undefined },
    async (signal) => ({
      ...current,
      screen: 'descriptor',
      phase: 'ready',
      entry,
      metadata: await port.readToolDescriptor!(sessionId, page.binding, entry, signal),
    }),
  );
}

export function backMcpTools(this: TuiController) {
  const current = this.value.mcpTools;
  this.mcpToolsRead?.abort();
  this.mcpToolsRead = undefined;
  if (current?.screen === 'descriptor')
    this.publish({
      mcpTools: {
        ...current,
        screen: 'tools',
        phase: 'ready',
        entry: undefined,
        metadata: undefined,
        error: undefined,
      },
    });
  else if (current?.screen === 'tools')
    this.publish({
      mcpTools: { screen: 'snapshots', phase: 'ready', snapshots: current.snapshots },
    });
  else this.publish({ mcpTools: undefined });
}

export function selectMcpServerDetail(this: TuiController, serverId?: string) {
  const facts = this.value.mcp?.facts,
    session = this.value.snapshot?.view.session;
  if (
    serverId &&
    (!session ||
      !facts ||
      facts.storeId !== this.port.storeId ||
      facts.sessionId !== session.id ||
      facts.workspaceId !== session.workspaceId ||
      !facts.items.some((item) => item.id === serverId))
  )
    return;
  this.publish({ mcpDetailServerId: serverId });
}

export async function openMcp(this: TuiController) {
  const session = this.value.snapshot?.view.session,
    port = this.port.mcp;
  if (!session || !port || this.disposed || this.value.snapshotStale) {
    this.publish({ error: 'mcp_directory_unavailable' });
    return;
  }
  this.mcpConnectionRead?.abort();
  this.closeMcpReconnections();
  this.closeMcpSources();
  this.mcpRead?.abort();
  this.mcpToolsRead?.abort();
  const read = this.reading(),
    generation = this.generation;
  this.mcpRead = read;
  this.publish({
    panel: 'mcp',
    mcpTools: undefined,
    mcpDetailServerId: undefined,
    mcpDirectoryAuth: undefined,
    mcp: { facts: this.value.mcp?.facts, read: 'reading' },
    mcpOutcome: [...this.mcpIntents.values()].find(
      (outcome) =>
        outcome.intent.sessionId === session.id &&
        ['pending', 'outcome_unknown'].includes(outcome.phase),
    ),
    error: undefined,
  });
  try {
    if (port.reconnection) {
      await this.restoreMcpReconnections();
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        this.value.panel !== 'mcp' ||
        this.value.sessionId !== session.id
      )
        return;
    }
    if (port.connection) {
      await this.restoreMcpConnections();
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        this.value.panel !== 'mcp' ||
        this.value.sessionId !== session.id
      )
        return;
      this.publish({
        mcpConnection: [...this.mcpConnectionIntents.values()].find(
          (row) =>
            row.intent.sessionId === session.id &&
            ['pending', 'outcome_unknown'].includes(row.phase),
        ),
        mcpConnectionReading: false,
      });
    }
    if (port.list) {
      await this.restoreMcp();
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        this.value.panel !== 'mcp' ||
        this.value.sessionId !== session.id
      )
        return;
      this.publish({
        mcpOutcome: [...this.mcpIntents.values()].find(
          (row) =>
            row.intent.sessionId === session.id &&
            ['pending', 'outcome_unknown'].includes(row.phase),
        ),
      });
    }
    const facts = await port.read(session.id, read.signal);
    if (
      read.signal.aborted ||
      generation !== this.generation ||
      this.value.panel !== 'mcp' ||
      this.value.sessionId !== session.id
    )
      return;
    if (
      facts.storeId !== this.port.storeId ||
      facts.sessionId !== session.id ||
      facts.workspaceId !== session.workspaceId
    )
      throw Error('mcp_directory_scope_mismatch');
    this.publish({ mcp: { facts: freezeIntent(structuredClone(facts)), read: 'ready' } });
    const sourcePort = port.source,
      authPort = this.port.mcpAuth;
    if (sourcePort && authPort?.readDirectory) {
      // Only a genuinely login-eligible target can expose a directory credential fact.
      // Explicit authentication and original-request recovery use their independent reads.
      const source = await sourcePort.read(session.id, read.signal);
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        this.value.panel !== 'mcp' ||
        this.value.sessionId !== session.id ||
        source.storeId !== this.port.storeId ||
        source.sessionId !== session.id ||
        source.workspaceId !== session.workspaceId
      )
        return;
      const auth: Record<string, TuiMcpAuthStatus> = {};
      await Promise.all(
        source.items
          .filter((item) => item.transport === 'http')
          .slice(0, 25)
          .map(async (item) => {
            try {
              const status = await authPort.readDirectory!(source, item.id, read.signal);
              if (!status) return;
              if (
                status.serverId === item.id &&
                status.workspaceId === session.workspaceId &&
                ['oauth', 'auto'].includes(status.policy) &&
                ['available', 'locked', 'unavailable'].includes(status.status) &&
                typeof status.credentialPresent === 'boolean' &&
                status.loginAllowed === true
              )
                auth[item.id] = freezeIntent(structuredClone(status));
            } catch {
              /* Unknown stays unknown; it never promotes authentication or connection health. */
            }
          }),
      );
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        this.value.panel === 'mcp' &&
        this.value.sessionId === session.id &&
        this.value.snapshot?.view.session.workspaceId === session.workspaceId
      )
        this.publish({
          mcpDirectoryAuth: Object.freeze(auth),
          // An open Source panel owns its independent complete read. A late
          // directory read must not replace that observation or dismiss Review.
          ...(!this.value.mcpSourceOpen
            ? {
                mcpSource: {
                  facts: freezeIntent(structuredClone(source)),
                  read: 'ready' as const,
                },
              }
            : {}),
        });
    }
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation && this.value.panel === 'mcp')
      this.publish({
        mcp: { facts: this.value.mcp?.facts, read: 'failed' },
        error: error instanceof Error ? error.message : 'mcp_directory_unavailable',
      });
  } finally {
    this.reads.delete(read);
  }
}

export async function chooseMcp(
  this: TuiController,
  serverId: string,
  enabled: boolean,
  scope: 'user' | 'workspace',
  observed = this.value.mcp?.facts,
) {
  const session = this.value.snapshot?.view.session,
    port = this.port.mcp;
  if (
    !session ||
    !port ||
    this.disposed ||
    this.mcpBusy ||
    this.value.stale ||
    this.value.panel !== 'mcp' ||
    this.value.mcp?.read !== 'ready' ||
    !observed ||
    observed !== this.value.mcp.facts ||
    observed.storeId !== this.port.storeId ||
    observed.sessionId !== session.id ||
    observed.workspaceId !== session.workspaceId
  )
    return;
  if (
    !(await this.restoreMcp()) ||
    this.disposed ||
    this.value.snapshot?.view.session.id !== session.id ||
    this.value.panel !== 'mcp' ||
    observed !== this.value.mcp?.facts
  )
    return;
  const server = observed.items.find((row) => row.id === serverId);
  if (!server?.admitted || (scope === 'workspace' && observed.readSet.workspaceEtag === null)) {
    this.publish({ error: 'mcp_selection_unavailable' });
    return;
  }
  if (
    [...this.mcpIntents.values()].some(
      (outcome) =>
        outcome.intent.request.expectedStoreId === this.port.storeId &&
        ['pending', 'outcome_unknown'].includes(outcome.phase) &&
        (scope === 'user' ||
          outcome.intent.request.input.scope === 'user' ||
          outcome.intent.workspaceId === session.workspaceId),
    )
  ) {
    this.publish({ error: 'mcp_original_outcome_required' });
    return;
  }
  if (this.mcpIntents.size >= 128) {
    this.publish({ error: 'mcp_intent_limit' });
    return;
  }
  const generation = this.generation,
    intent: TuiMcpIntent = freezeIntent({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      workspaceIdentity: observed.workspaceIdentity,
      request: {
        expectedStoreId: this.port.storeId,
        commandId: this.port.nextCommandId(),
        kind: 'extension.invoke',
        extensionId: 'builtin.mcp.management',
        actionId: 'mcp.server.select',
        definitionVersion: '1',
        input: { serverId, enabled, scope, expectedReadSet: structuredClone(observed.readSet) },
      },
    });
  let outcome: TuiMcpOutcome = { intent, phase: 'outcome_unknown' };
  this.mcpBusy = true;
  this.mcpIntents.set(intent.request.commandId, outcome);
  this.publish({ mcpOutcome: outcome, error: undefined });
  try {
    const reply = await port.submit(intent);
    if (JSON.stringify(reply.intent) === JSON.stringify(intent)) outcome = reply;
  } catch {
  } finally {
    this.mcpBusy = false;
  }
  this.mcpIntents.set(intent.request.commandId, outcome);
  this.publish({ mcpSaved: [...this.mcpIntents.values()] });
  if (
    this.disposed ||
    generation !== this.generation ||
    this.value.sessionId !== session.id ||
    this.value.panel !== 'mcp'
  )
    return;
  this.publish({
    mcpOutcome: outcome,
    error: outcome.phase === 'failed' ? 'mcp_selection_failed' : undefined,
  });
  if (outcome.phase === 'applied') {
    await this.openMcp();
    if (generation === this.generation && this.value.panel === 'mcp')
      this.publish({ mcpOutcome: outcome });
  }
}

export async function lookupMcp(this: TuiController) {
  const original = this.value.mcpOutcome,
    port = this.port.mcp,
    generation = this.generation;
  if (
    !original ||
    !port ||
    this.disposed ||
    this.mcpBusy ||
    this.value.panel !== 'mcp' ||
    this.value.sessionId !== original.intent.sessionId
  )
    return;
  this.mcpRead?.abort();
  const read = this.reading();
  this.mcpRead = read;
  let outcome: TuiMcpOutcome = { ...original, phase: 'outcome_unknown' };
  try {
    const reply = await port.lookup(original.intent, read.signal);
    if (!read.signal.aborted && JSON.stringify(reply.intent) === JSON.stringify(original.intent))
      outcome = reply;
  } catch {
  } finally {
    this.reads.delete(read);
  }
  if (read.signal.aborted) return;
  this.mcpIntents.set(original.intent.request.commandId, outcome);
  this.publish({ mcpSaved: [...this.mcpIntents.values()] });
  if (
    this.disposed ||
    generation !== this.generation ||
    this.value.sessionId !== original.intent.sessionId ||
    this.value.panel !== 'mcp'
  )
    return;
  this.publish({
    mcpOutcome: outcome,
    error: outcome.phase === 'failed' ? 'mcp_selection_failed' : undefined,
  });
  if (outcome.phase === 'applied') {
    await this.openMcp();
    if (generation === this.generation && this.value.panel === 'mcp')
      this.publish({ mcpOutcome: outcome });
  }
}
