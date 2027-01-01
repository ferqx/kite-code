import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mcpCanonical, registryApplicationStageVariable } from '@kite-ai/agent/config';
import type { AuthorizationRequest, Json } from '@kite-ai/agent/extensions';
import {
  createMcpAdapter,
  createMcpStdioTransportPort,
  McpAdapterError,
  type McpCredentialIdentity,
  type McpLifecycleTransportPort,
  type McpScopedSourcePort,
  type McpScopedSourceResolution,
  mcpSourceConnectionJobId,
  registryLocalStartupFailure,
} from '@kite-ai/agent/mcp';
import { mcpConnectionReviewTransport } from '../mcp-connection-review-facts';
import { createMcpHttpTransportPort } from '../mcp-http-port';
import { mcpHttpHeaders, mcpStdioEnvironment } from '../mcp-launch-configuration';
import type { createMcpOAuthSession } from '../mcp-oauth-session';
import type { RegistryRuntime } from '../registry-python-runtime';
import { userMcpOAuthScope } from '../user-mcp-credentials';
import type { createSelection } from './create-selection';
import type { createSourceContext } from './create-source-context';
import {
  closedKeys,
  type Derivation,
  hash,
  type McpSelectedSourceSnapshot,
  type McpSourceCapture,
  mcpSourcesExtensionId,
  object,
  type Replacement,
  seal,
  selectedSourceSnapshot,
} from './shared';

export function createResolver(
  sourceContext: ReturnType<typeof createSourceContext>,
  selectionContext: ReturnType<typeof createSelection>,
) {
  const {
    scope,
    observe,
    selection,
    registryCredentials,
    configuration,
    registryCredential,
    connectionCheck,
    openingChecks,
    oauthPolicy,
    options,
    profile,
    oauthTarget,
    broker,
    oauthChallenges,
    registryEnvironment,
    replacements,
  } = sourceContext;
  const {
    select,
    original,
    verifyReplacementParent,
    assertSnapshot,
    acceptedMetadata,
    isolatedHttp,
    anonymousHttp,
  } = selectionContext;

  // The same identity is checked during review, admission and the live Job.
  // Inherited snapshots are derived on the real child Session and can contain
  // more recent file revisions. Only the exact selected target owns this open.
  function openingDigest(snapshot: McpSelectedSourceSnapshot, serverId: string) {
    const decision = snapshot.decisionDigests?.[serverId];
    if (!decision) return hash({ snapshot, serverId });
    return hash({
      scope: snapshot.scopeDigest,
      server: snapshot.servers.find((s) => s.id === serverId),
      explicit: snapshot.selection.present,
      decision,
    });
  }
  function isolatedIdentity(id: string, declaration: string, config: string, workspace: string) {
    return hash([id, declaration, config, workspace, 'anonymous', 'isolated-http']);
  }
  async function resolveSource(
    input: { serverId: string; sessionId: string; executionId: string },
    { signal }: { signal: AbortSignal },
    replacement?: Replacement,
  ): Promise<McpScopedSourceResolution> {
    const source = await scope(input.sessionId);
    const own = await source.host.getExecution(input.executionId);
    if (
      !own ||
      own.originStoreId !== source.sourceScope.storeId ||
      own.sessionId !== source.session.id ||
      own.definitionVersion !== '1' ||
      !(replacement
        ? own.kind === 'job' && own.definitionId === 'builtin.mcp/mcp.reconnect'
        : ['mcp.connect', 'builtin.mcp/mcp.connect'].includes(own.definitionId))
    )
      throw new McpAdapterError('operation_unverifiable');
    const current = replacement ? observe(source) : null;
    const state: ReturnType<typeof observe> & {
      snapshot: McpSelectedSourceSnapshot;
      derivations?: readonly Derivation[];
    } = current
      ? {
          ...current,
          snapshot: select(current.capture, selection(source.sourceScope, source.root)).snapshot,
        }
      : await original(source, own);
    const expected = state.snapshot;
    if (replacement) await verifyReplacementParent(source, own, input, replacement);
    else if (
      !expected.selection.serverIds.includes(input.serverId) &&
      state.capture.servers.some(
        (server) =>
          server.id === input.serverId && server.reason === 'mcp_registry_package_config_required',
      )
    )
      throw new McpAdapterError('mcp_registry_package_config_required');

    let pinnedRegistry: Awaited<ReturnType<typeof registryCredentials.pin>> | undefined;
    let pinnedEnvironment: (() => void) | undefined;
    const assertCredentialFresh = () => {
      pinnedRegistry?.assertStoredCurrent();
      try {
        pinnedEnvironment?.();
      } catch {
        throw new McpAdapterError('mcp_registry_package_config_changed');
      }
    };
    const readSelected = (signal: AbortSignal) =>
      assertSnapshot(source, expected, input.serverId, signal, state.derivations ?? []);
    const fresh = ({ signal }: { signal: AbortSignal }) => {
      readSelected(signal);
      assertCredentialFresh();
    };
    const now = readSelected(signal);
    const entry = now.state.entries.find((entry) => entry.server.id === input.serverId)!;
    const transport = configuration(entry, source.root)!;
    const configDigest = createMcpAdapter({ id: input.serverId, transport }).getCatalogue()
      .configDigest;
    if (
      replacement &&
      (configDigest !== replacement.expectedConfigDigest ||
        mcpCanonical(expected.readSet) !== mcpCanonical(replacement.expectedReadSet))
    )
      throw new McpAdapterError('mcp_source_stale');
    await acceptedMetadata(source, now.state, entry);
    fresh({ signal });
    const snapshotDigest = openingDigest(expected, input.serverId);
    const captureDigest = replacement
      ? hash({ snapshot: expected, serverId: input.serverId, parentInputDigest: hash(own.input) })
      : snapshotDigest;
    const admit = async (
      binding: Parameters<McpLifecycleTransportPort['open']>[0],
      { signal }: { signal: AbortSignal },
    ) => {
      signal.throwIfAborted();
      const job = await source.host.getExecution(binding.executionId);
      if (
        job?.kind !== 'job' ||
        job.definitionId !== mcpSourceConnectionJobId ||
        job.definitionVersion !== '1' ||
        job.originStoreId !== source.sourceScope.storeId ||
        job.sessionId !== source.session.id ||
        !['dispatching', 'running'].includes(job.status) ||
        binding.originalStoreId !== job.originStoreId ||
        binding.sessionId !== job.sessionId ||
        binding.serverId !== input.serverId ||
        binding.configDigest !== configDigest ||
        object(job.input).parentExecutionId !== own.id ||
        object(job.input).parentInputDigest !== hash(own.input) ||
        object(job.input).captureDigest !== captureDigest ||
        object(job.input).configDigest !== configDigest ||
        object(job.input).originStoreId !== job.originStoreId ||
        !object(job.input).bootstrapId
      )
        throw new McpAdapterError('operation_unverifiable');
      if (replacement) {
        if (
          job.parentExecutionId !== own.id ||
          job.runId !== own.runId ||
          job.rootWorkCommandId !== own.rootWorkCommandId ||
          job.rootWorkSeq !== own.rootWorkSeq ||
          !closedKeys(job.input, [
            'serverId',
            'configDigest',
            'originStoreId',
            'key',
            'bootstrapId',
            'captureDigest',
            'parentExecutionId',
            'parentInputDigest',
          ]) ||
          typeof object(job.input).bootstrapId !== 'string' ||
          typeof object(job.input).key !== 'string' ||
          object(job.input).serverId !== input.serverId
        )
          throw new McpAdapterError('operation_unverifiable');
        const currentParent = await source.host.getExecution(own.id);
        if (!currentParent || hash(currentParent.input) !== hash(own.input))
          throw new McpAdapterError('operation_unverifiable');
        await verifyReplacementParent(source, currentParent, input, replacement);
      }
      fresh({ signal });
      const current = observe(source);
      await acceptedMetadata(
        source,
        current.state,
        current.state.entries.find((entry) => entry.server.id === input.serverId)!,
      );
      fresh({ signal });
    };
    const registry = registryCredential(source, entry);
    const check = connectionCheck(source, entry);
    if (check?.app) throw new McpAdapterError('mcp_connection_client_managed');
    let oauthRevision: string | undefined;
    let authenticated = false;
    let authorizationRevision = 0;
    let observeOpening: McpScopedSourceResolution['observeOpening'];
    if (check) {
      observeOpening = () => {
        const token = Symbol();
        if (openingChecks.size >= 512 && !openingChecks.has(check.slot)) return () => {};
        openingChecks.set(check.slot, token);
        return (result) => {
          if (openingChecks.get(check.slot) !== token) return;
          openingChecks.delete(check.slot);
          if (result === 'cancelled') return;
          check.record(
            result === 'ready' ? (authenticated ? 'authenticated' : 'public') : 'blocked',
            pinnedRegistry?.revision ?? oauthRevision,
          );
        };
      };
    }
    let statefulPeer = false;
    let port: McpLifecycleTransportPort;
    if (transport.type === 'http') {
      const savedBinding = entry.userCredentialBinding ?? entry.credentialBinding;
      const policy = oauthPolicy(entry);
      let useUserOAuth = false;
      if (
        policy &&
        entry.server.source.kind === 'user' &&
        typeof options.credentialVault.readOwned === 'function'
      ) {
        try {
          useUserOAuth =
            (await options.credentialVault.readOwned(
              userMcpOAuthScope(profile.profileAccessKey, source.sourceScope.storeId, entry),
            )) !== null;
        } catch {
          /* The original target still reports unavailable/locked without widening authority. */
        }
      }
      // A temporary/manual-only host cannot silently become an OAuth authority.
      const oauth =
        policy && typeof options.credentialVault.readOwned === 'function'
          ? oauthTarget(
              source,
              entry,
              replacement ? expected.readSet! : readSelected,
              useUserOAuth ? 'user' : 'workspace',
            )
          : null;
      port = createMcpHttpTransportPort({
        ...options.http,
        isolatedRequests: !!isolatedHttp(entry),
        onSessionState() {
          statefulPeer = true;
        },
        servers: [
          {
            id: input.serverId,
            url: transport.url,
            ...(registry
              ? {
                  registryCredential: {
                    header: registry.target.header,
                    async withHeaders(consume) {
                      if (!pinnedRegistry)
                        throw new McpAdapterError('mcp_registry_credential_required');
                      return pinnedRegistry.use(consume);
                    },
                    onUnauthorized() {
                      if (pinnedRegistry) check?.record('blocked', pinnedRegistry.revision);
                    },
                  },
                }
              : mcpHttpHeaders(entry.transport!, options.environment)),
            ...(savedBinding
              ? {
                  credential: {
                    broker,
                    async bind(binding, { signal }) {
                      await admit(binding, { signal });
                      fresh({ signal });
                      const identity: McpCredentialIdentity = {
                        profileId: profile.profileAccessKey,
                        originalStoreId: source.sourceScope.storeId,
                        workspaceId: source.workspace.id,
                        workspaceIdentity: source.identity,
                        sessionId: source.session.id,
                        connectionExecutionId: binding.executionId,
                        source: {
                          kind: entry.server.source.kind,
                          id: entry.server.source.pathDigest,
                          revision: entry.server.rawEntryDigest,
                        },
                        serverId: input.serverId,
                        configDigest,
                        authProfileId: savedBinding.authProfile,
                        policyRevision: hash(savedBinding),
                      };
                      const issued = broker.issue({
                        identity,
                        purpose: 'mcp.http',
                        credentialRef: savedBinding.vaultRef,
                        expiresAt: savedBinding.expiresAt,
                        revocationRevision: 0,
                      });
                      fresh({ signal });
                      return { ref: issued, identity, revocationRevision: 0 };
                    },
                  },
                }
              : oauth
                ? {
                    credential: {
                      broker,
                      canWriteOwned: true,
                      ...(!useUserOAuth
                        ? { authorizationRevision: () => authorizationRevision }
                        : {}),
                      async bind(binding, { signal }) {
                        await admit(binding, { signal });
                        fresh({ signal });
                        const status = await oauth.status(signal);
                        // An absent-auth server can still be unauthenticated. An unavailable vault is not permission to use a token.
                        if (status.status !== 'available') {
                          if (policy === 'auto') return null;
                          throw new McpAdapterError(
                            status.status === 'locked'
                              ? 'mcp_credential_store_locked'
                              : 'mcp_credential_store_unavailable',
                          );
                        }
                        if (!status.credentialPresent) return null;
                        const release = await oauth.acquire(signal);
                        let credential: Awaited<
                          ReturnType<ReturnType<typeof createMcpOAuthSession>['credential']>
                        > = null;
                        let failed = false;
                        let failure: unknown;
                        try {
                          credential = await oauth.session(signal).credential();
                        } catch (error) {
                          failed = true;
                          failure = error;
                        } finally {
                          try {
                            release();
                          } catch {
                            failed = true;
                            failure = new McpAdapterError('mcp_oauth_cleanup_unknown');
                          }
                        }
                        if (failed) throw failure;
                        if (!credential) return null;
                        fresh({ signal });
                        authenticated = true;
                        if (check?.app) oauthRevision = credential.tokenRevision;
                        const identity: McpCredentialIdentity = {
                          profileId: profile.profileAccessKey,
                          originalStoreId: source.sourceScope.storeId,
                          workspaceId: source.workspace.id,
                          workspaceIdentity: source.identity,
                          sessionId: source.session.id,
                          connectionExecutionId: binding.executionId,
                          source: {
                            kind: entry.server.source.kind,
                            id: entry.server.source.pathDigest,
                            revision: entry.server.rawEntryDigest,
                          },
                          serverId: input.serverId,
                          configDigest,
                          authProfileId: String(object(entry.transport?.auth).profile ?? 'oauth'),
                          policyRevision: hash({
                            ownerDigest: oauth.ownedScope.ownerDigest,
                            tokenRevision: credential.tokenRevision,
                          }),
                        };
                        const originalRevision = credential.tokenRevision;
                        const issued = broker.issueOwned({
                          identity,
                          purpose: 'mcp.http',
                          expiresAt:
                            credential.expiresAt ??
                            (options.oauth?.now?.() ?? Date.now()) + 3600000,
                          revocationRevision: 0,
                          async resolve(signal) {
                            fresh({ signal });
                            const current = oauth.provider(signal);
                            try {
                              const token = await current.readAccessToken(originalRevision);
                              fresh({ signal });
                              return token;
                            } finally {
                              current.cancel();
                            }
                          },
                        });
                        return { ref: issued, identity, revocationRevision: 0 };
                      },
                    },
                  }
                : {}),
            ...(oauth
              ? {
                  onUnauthorized(_binding, { signal, authenticated, resourceMetadataUrl, scopes }) {
                    fresh({ signal });
                    if (
                      !oauthChallenges.has(oauth.ownedScope.ownerDigest) &&
                      oauthChallenges.size >= 512
                    )
                      throw new McpAdapterError('mcp_scope_limit');
                    check?.record('blocked', oauthRevision);
                    oauthChallenges.set(oauth.ownedScope.ownerDigest, {
                      status: authenticated ? 'reauth_required' : 'login_required',
                      ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
                      ...(scopes ? { scopes: [...scopes] } : {}),
                    });
                  },
                }
              : {}),
          },
        ],
        admit,
        assertFresh: (_binding, { signal }) => fresh({ signal }),
      });
    } else {
      if (!options.stdio) throw new McpAdapterError('mcp_stdio_asset_unavailable');
      const stdioEnvironment = mcpStdioEnvironment(entry.transport!, options.environment);
      const managed = entry.managedPlugin;
      const application =
        managed &&
        options.registryPackageEnvironment?.(
          source.workspace.id,
          managed.pluginId,
          input.serverId,
          managed.revision,
        );
      const appOwner = application &&
        managed && {
          storeId: source.sourceScope.storeId,
          pluginId: managed.pluginId,
          serverId: input.serverId,
          instance: application.instance,
          content: application.content,
        };
      const stdio = options.stdio;
      const wireName = (name: string) => (process.platform === 'win32' ? name.toUpperCase() : name);
      const makePort = (ownStage?: () => string) =>
        createMcpStdioTransportPort({
          ...stdio,
          controlBase: stdio.controlBase ?? profile.coordinationPath,
          servers: [
            {
              id: input.serverId,
              configuration: { ...transport, args: [...transport.args], env: { ...transport.env } },
              ...(entry.server.source.kind === 'user' || entry.managedPlugin
                ? {
                    environment:
                      application && appOwner && ownStage
                        ? {
                            names: [
                              ...stdioEnvironment.names,
                              ...application.fields.map(({ name }) => wireName(name)),
                              registryApplicationStageVariable,
                            ],
                            async resolve(_binding, context) {
                              const base = stdioEnvironment.resolve();
                              return registryEnvironment.read(
                                appOwner,
                                application,
                                (values, verify) => {
                                  fresh({ signal: context.signal });
                                  verify();
                                  pinnedEnvironment = verify;
                                  return {
                                    ...base,
                                    ...Object.fromEntries(
                                      Object.entries(values).map(([name, value]) => [
                                        wireName(name),
                                        value,
                                      ]),
                                    ),
                                    [registryApplicationStageVariable]: ownStage(),
                                  };
                                },
                              );
                            },
                          }
                        : stdioEnvironment,
                  }
                : {}),
            },
          ],
          allowedEnvNames: Object.keys(transport.env),
          admit,
          assertFresh: (_binding, { signal }) => fresh({ signal }),
        });
      if (application) {
        const registryRuntime = options.registryRuntime;
        if (!registryRuntime || !appOwner) throw new McpAdapterError('mcp_stdio_asset_unavailable');
        port = {
          async open(binding, context) {
            let stage: ReturnType<RegistryRuntime['ownApplicationStage']> | undefined;
            const owned = await makePort(() => {
              stage = registryRuntime.ownApplicationStage();
              return stage.name;
            }).open(binding, context);
            return {
              ...owned,
              readStartupFailure() {
                const evidence = owned.readProcessEvidence?.();
                if (!evidence) return;
                let exit: number | null | undefined;
                if (evidence.coverage === 'windows-job-members') exit = evidence.server?.exitCode;
                else if ('server' in evidence) exit = evidence.server?.exit?.code;
                const failure = Object.values(registryLocalStartupFailure).find(
                  (candidate) => candidate.exit === exit,
                );
                return failure ? new McpAdapterError(failure.code) : undefined;
              },
              stopped: owned.stopped.then((proof) => {
                if (proof.supervision === 'ended') {
                  try {
                    stage?.reclaim();
                  } catch {
                    // Filesystem cleanup can fail independently of the exact process stop proof.
                  }
                }
                return proof;
              }),
            };
          },
        };
      } else port = makePort();
    }
    if (replacement) {
      fresh({ signal });
      const binding = {
        sessionId: source.session.id,
        originStoreId: own.originStoreId,
        serverId: input.serverId,
        configDigest,
        parentInputDigest: hash(own.input),
        captureDigest,
      };
      const prior = replacements.get(own.id);
      if (
        (prior && mcpCanonical(prior) !== mcpCanonical(binding)) ||
        (!prior && replacements.size >= 512)
      )
        throw new McpAdapterError('mcp_scope_limit');
      replacements.set(own.id, Object.freeze(binding));
    }
    const borrowIdentity =
      !replacement &&
      own.kind === 'tool' &&
      source.session.id === source.session.rootSessionId &&
      !expected.inheritance &&
      isolatedHttp(entry)
        ? isolatedIdentity(
            input.serverId,
            entry.server.rawEntryDigest,
            configDigest,
            source.identity,
          )
        : undefined;
    return Object.freeze({
      rawEntryDigest: entry.server.rawEntryDigest,
      ...(borrowIdentity
        ? {
            async borrow(
              consumer: {
                sessionId: string;
                runId: string;
                workspaceId: string;
                rawEntryDigest: string;
                connectionExecutionId: string;
                catalogueGeneration?: number;
                onSameStep?: (spawnId: string) => void;
              },
              signal?: AbortSignal,
            ) {
              if (
                statefulPeer ||
                consumer.workspaceId !== source.workspace.id ||
                consumer.rawEntryDigest !== entry.server.rawEntryDigest ||
                !isolatedHttp(entry)
              )
                return;
              const host = source.host;
              const [child, run, tool, job, command] = await Promise.all([
                host.getSession(consumer.sessionId),
                host.getRun(consumer.runId),
                host.getExecution(own.id),
                host.getExecution(consumer.connectionExecutionId),
                host.getCommand(own.originCommandId),
              ]);
              if (
                !child ||
                child.deletedAt !== null ||
                child.parentSessionId !== source.session.id ||
                child.rootSessionId !== source.session.id ||
                child.workspaceId !== source.workspace.id ||
                !run?.isActive ||
                run.sessionId !== child.id ||
                run.originStoreId !== own.originStoreId ||
                BigInt(run.rootWorkSeq) < BigInt(own.rootWorkSeq) ||
                !tool ||
                tool.status !== 'succeeded' ||
                !tool.authorization?.dispatched ||
                tool.cancelRequestedAt !== null ||
                !tool.authorization.human?.accepted ||
                tool.authorization.human.optionKind !== 'scope' ||
                !job ||
                job.parentExecutionId !== own.id ||
                job.originStoreId !== own.originStoreId ||
                job.sessionId !== own.sessionId ||
                job.rootWorkCommandId !== own.rootWorkCommandId ||
                job.rootWorkSeq !== own.rootWorkSeq ||
                job.status !== 'running' ||
                !job.authorization?.dispatched ||
                job.definitionId !== mcpSourceConnectionJobId ||
                job.cancelRequestedAt !== null ||
                !command ||
                command.cancelRequestedAt !== null
              )
                return;
              const actor = await host.getCommand(run.originCommandId);
              const request = object(actor?.request);
              if (
                actor?.kind !== 'child.start' ||
                request.kind !== 'child.start' ||
                typeof request.parentExecutionId !== 'string' ||
                actor.cancelRequestedAt !== null ||
                actor.subjectId !== command.subjectId ||
                actor.sessionId !== child.id
              )
                return;
              const carrier = await host.getExecution(request.parentExecutionId);
              if (
                !carrier?.parentExecutionId ||
                carrier.childSessionId !== child.id ||
                carrier.sessionId !== source.session.id ||
                carrier.status !== 'running' ||
                carrier.cancelRequestedAt !== null ||
                !carrier.authorization?.dispatched ||
                !carrier.childConfiguration ||
                carrier.definitionId !== 'agent/' + carrier.childConfiguration.id ||
                carrier.definitionVersion !== carrier.childConfiguration.version ||
                request.configurationId !== carrier.childConfiguration.id ||
                request.configurationVersion !== carrier.childConfiguration.version ||
                !['agent/general', 'agent/explore'].includes(carrier.definitionId)
              )
                return;
              // The child can start just before task.spawn commits its receipt.
              // Only an already granted loan needs that direct lineage proof.
              let spawn = await host.getExecution(carrier.parentExecutionId);
              const deadline = Date.now() + 15_000;
              while (
                signal &&
                spawn?.definitionId === 'task.spawn' &&
                spawn.authorization?.dispatched &&
                spawn.cancelRequestedAt === null &&
                ['running', 'dispatching'].includes(spawn.status) &&
                Date.now() < deadline
              ) {
                await delay(40, undefined, { signal });
                spawn = await host.getExecution(carrier.parentExecutionId);
              }
              if (
                !own.runId ||
                !spawn?.runId ||
                spawn.originStoreId !== own.originStoreId ||
                spawn.rootWorkCommandId !== run.rootWorkCommandId ||
                spawn.rootWorkSeq !== run.rootWorkSeq ||
                spawn.definitionId !== 'task.spawn' ||
                spawn.sessionId !== source.session.id ||
                spawn.cancelRequestedAt !== null ||
                spawn.status !== 'succeeded' ||
                !spawn.authorization?.dispatched
              )
                return;
              const [delegatingRun, delegator] = await Promise.all([
                host.getRun(spawn.runId),
                host.getCommand(spawn.originCommandId),
              ]);
              if (
                !delegatingRun ||
                (!delegatingRun.isActive && delegatingRun.status !== 'completed') ||
                delegatingRun.sessionId !== source.session.id ||
                delegatingRun.rootWorkCommandId !== run.rootWorkCommandId ||
                delegatingRun.rootWorkSeq !== run.rootWorkSeq ||
                !delegator ||
                delegator.cancelRequestedAt !== null ||
                delegator.subjectId !== command.subjectId ||
                delegator.sessionId !== source.session.id
              )
                return;
              const selected = selectedSourceSnapshot(run.configuration);
              if (
                selected?.inheritance?.parentSessionId !== source.session.id ||
                selected.inheritance.parentRunId !== spawn.runId ||
                selected.inheritance.parentExecutionId !== spawn.id ||
                selected.inheritance.parentExecutionDigest !== hash(spawn.input) ||
                selected.inheritance.rootSessionId !== source.session.id ||
                selected.inheritance.rootWorkCommandId !== run.rootWorkCommandId ||
                selected.inheritance.rootWorkSeq !== run.rootWorkSeq ||
                !selected.selection.serverIds.includes(input.serverId)
              )
                return;
              const query = {
                expectedStoreId: own.originStoreId,
                sessionId: source.session.id,
                subjectId: command.subjectId,
              };
              let page = await host.listPermissionGrants(query);
              while (true) {
                for (const { grant } of page.items) {
                  const scope = object(grant.scope),
                    task = object(scope.task);
                  if (
                    grant.id === tool.authorization.human.interactionId &&
                    grant.executionId === own.id &&
                    grant.ruleId === 'builtin.mcp.connection' &&
                    grant.sessionId === source.session.id &&
                    grant.workspaceId === source.workspace.id &&
                    scope.serverId === input.serverId &&
                    scope.identity === borrowIdentity &&
                    (grant.contractId === 'builtin.mcp.session-connection' ||
                      (grant.contractId === 'builtin.mcp.task-connection' &&
                        task.rootSessionId === source.session.id &&
                        task.rootWorkCommandId === own.rootWorkCommandId &&
                        task.rootWorkSeq === own.rootWorkSeq &&
                        (scope.liveOwnerExecutionId === own.id ||
                          (scope.liveOwnerExecutionId === undefined &&
                            spawn.runId === own.runId &&
                            run.rootWorkCommandId === own.rootWorkCommandId &&
                            run.rootWorkSeq === own.rootWorkSeq))))
                  ) {
                    if (statefulPeer) return;
                    fresh({ signal: signal ?? new AbortController().signal });
                    if (
                      spawn.runId === own.runId &&
                      spawn.stepId === own.stepId &&
                      carrier.definitionId === 'agent/general'
                    ) {
                      // The late projection is limited to the directory approved
                      // in this Step, never a refresh under the same server id.
                      if (
                        consumer.catalogueGeneration === undefined ||
                        object(object(tool.result).details).generation !==
                          consumer.catalogueGeneration
                      )
                        return;
                      consumer.onSameStep?.(spawn.id);
                    }
                    return {
                      grantId: grant.id,
                      sessionId: source.session.id,
                      connectionExecutionId: job.id,
                      identity: borrowIdentity,
                      serverId: input.serverId,
                    };
                  }
                }
                if (!page.nextAfterSeq) return;
                page = await host.listPermissionGrants({
                  ...query,
                  afterSeq: page.nextAfterSeq,
                  upperSeq: page.upperSeq,
                });
              }
            },
          }
        : {}),
      label: entry.server.name,
      ...(entry.managedPlugin
        ? {
            managedSourceDigest: entry.server.rawEntryDigest,
            managedPublicationSource: Object.freeze({
              pluginId: entry.managedPlugin.pluginId,
              workspaceId: source.workspace.id,
              revision: entry.managedPlugin.revision,
            }),
          }
        : {}),
      async loginAfterToolFailure(
        toolContext: import('@kite-ai/agent/extensions').ToolContext,
      ): Promise<Json> {
        fresh({ signal: toolContext.signal });
        const actualTool = await source.host.getExecution(toolContext.executionId);
        const actualRun = actualTool?.runId ? await source.host.getRun(actualTool.runId) : null;
        const actor = actualRun ? await source.host.getCommand(actualRun.originCommandId) : null;
        if (
          actualTool?.kind !== 'tool' ||
          actualTool.originStoreId !== source.sourceScope.storeId ||
          actualTool.sessionId !== source.session.id ||
          toolContext.sessionId !== source.session.id ||
          !actualRun ||
          !actor ||
          actor.subjectId !== options.observerSubjectId ||
          !['dispatching', 'running'].includes(actualTool.status) ||
          actualTool.cancelRequestedAt !== null
        )
          throw new McpAdapterError('mcp_provider_action_scope_invalid');
        const authSource = await scope(toolContext.sessionId);
        const observed = observe(authSource);
        const configured = observed.capture.servers.find((server) => server.id === input.serverId);
        if (!configured?.admitted || configured.configDigest !== configDigest)
          throw new McpAdapterError('mcp_provider_action_source_changed');
        const target = oauthTarget(
          authSource,
          observed.state.entries.find((entry) => entry.server.id === input.serverId)!,
          observed.capture.readSet,
        );
        if (!target?.loginAllowed) throw new McpAdapterError('mcp_oauth_login_unavailable');
        const authCommand = await source.host.invokeActionFromTool({
          parentExecutionId: toolContext.executionId,
          expectedStoreId: source.sourceScope.storeId,
          commandId: randomUUID(),
          sessionId: source.session.id,
          subjectId: actor.subjectId,
          request: {
            kind: 'extension.invoke',
            extensionId: mcpSourcesExtensionId,
            actionId: 'mcp.auth.login',
            definitionVersion: '1',
            input: {
              serverId: input.serverId,
              expectedReadSet: observed.capture.readSet as unknown as Json,
            },
          },
        });
        const deadline = Date.now() + 180000;
        while (Date.now() < deadline) {
          toolContext.signal.throwIfAborted();
          const current = await source.host.getCommand(authCommand.id);
          const executionId = object(current?.receipt).executionId;
          if (typeof executionId === 'string') {
            const execution = await source.host.getExecution(executionId);
            if (
              execution &&
              execution.kind === 'job' &&
              execution.parentExecutionId === actualTool.id &&
              execution.originStoreId === source.sourceScope.storeId &&
              execution.sessionId === source.session.id &&
              execution.definitionId === `${mcpSourcesExtensionId}/mcp.auth.login` &&
              execution.definitionVersion === '1' &&
              ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status)
            ) {
              const detail = object(object(execution.result).details);
              if (execution.status === 'succeeded' && detail.code === 'mcp_oauth_authenticated') {
                fresh({ signal: toolContext.signal });
                // The owned login completed and published material before this receipt.
                // Preserve the failed RPC; only later requests may rebind.
                authorizationRevision++;
              }
              const approvalDenied =
                execution.status === 'failed' &&
                execution.authorization?.dispatched === false &&
                execution.authorization.human?.state === 'answered' &&
                execution.authorization.human.decision === 'deny' &&
                detail.adapterAttempted === false &&
                detail.code === 'approval_denied';
              return {
                commandId: authCommand.id,
                executionId,
                status: execution.status,
                ...(approvalDenied ? { approvalDenied: true } : {}),
                ...(execution.status === 'failed' &&
                !approvalDenied &&
                typeof detail.code === 'string'
                  ? { failureCode: detail.code }
                  : {}),
              };
            }
          }
          await new Promise<void>((resolve, reject) => {
            const abort = () => {
              clearTimeout(timer);
              reject(toolContext.signal.reason);
            };
            const timer = setTimeout(() => {
              toolContext.signal.removeEventListener('abort', abort);
              resolve();
            }, 100);
            if (toolContext.signal.aborted) abort();
            else toolContext.signal.addEventListener('abort', abort, { once: true });
          });
        }
        return { commandId: authCommand.id, status: 'outcome_unknown' };
      },
      server: seal({
        id: input.serverId,
        transport,
        ...(typeof entry.transport?.timeout === 'number'
          ? { limits: { timeoutMs: entry.transport.timeout } }
          : {}),
      }),
      captureDigest,
      snapshotDigest,
      transportPort: port,
      ...(transport.type === 'stdio' &&
      entry.managedPlugin &&
      options.isRegistryStdioSource?.(source.workspace.id, entry.managedPlugin, input.serverId)
        ? { startupTimeoutMs: 60_000 }
        : {}),
      ...(registry
        ? {
            assertCredentialFresh,
            async prepareOpening(
              ...[binding, context]: Parameters<McpLifecycleTransportPort['open']>
            ) {
              await admit(binding, context);
              pinnedRegistry = await registryCredentials.pin(
                registry.identity,
                registry.target,
                () => {
                  fresh({ signal: context.signal });
                  const current = registryCredential(source, entry);
                  if (!current || mcpCanonical(current.target) !== mcpCanonical(registry.target))
                    throw new McpAdapterError('mcp_registry_credential_scope_changed');
                },
              );
              authenticated = true;
            },
          }
        : transport.type === 'stdio' && entry.managedPlugin
          ? {
              async prepareOpening(
                ...[binding, context]: Parameters<McpLifecycleTransportPort['open']>
              ) {
                await admit(binding, context);
                try {
                  if (!options.preparePluginStdio) throw Error('plugin_mcp_source_unavailable');
                  await options.preparePluginStdio(
                    source.workspace.id,
                    entry.managedPlugin!,
                    input.serverId,
                    context.signal,
                  );
                } catch (error) {
                  context.signal.throwIfAborted();
                  if (
                    error instanceof Error &&
                    error.message === 'mcp_registry_python_verification_failed'
                  )
                    throw new McpAdapterError('mcp_registry_python_verification_failed');
                  throw new McpAdapterError('plugin_mcp_stdio_preparation_failed');
                }
                fresh({ signal: context.signal });
              },
            }
          : {}),
      ...(observeOpening ? { observeOpening } : {}),
      assertFresh: fresh,
      ...(!replacement && transport.type === 'stdio' ? { assertToolResultFresh: fresh } : {}),
    });
  }
  /** Host-derived, non-secret metadata for the exact selected opening only.
   * No transport open, credential lookup, or permission decision occurs here. */
  async function connectionReviewContext(request: AuthorizationRequest) {
    if (
      request.definitionVersion !== '1' ||
      !(
        (request.kind === 'tool' && request.definitionId === 'mcp.connect') ||
        (request.kind === 'job' && request.definitionId === mcpSourceConnectionJobId)
      )
    )
      return;
    const input = object(request.input);
    if (typeof input.serverId !== 'string') return;
    try {
      const source = await scope(request.sessionId);
      const own = await source.host.getExecution(request.executionId);
      if (
        !own ||
        own.originStoreId !== source.sourceScope.storeId ||
        own.sessionId !== request.sessionId ||
        own.kind !== request.kind ||
        own.definitionId !== request.definitionId ||
        own.definitionVersion !== request.definitionVersion ||
        hash(own.input) !== hash(request.input)
      )
        return;
      const parent =
        request.kind === 'job' && own.parentExecutionId
          ? await source.host.getExecution(own.parentExecutionId)
          : own;
      if (
        !parent ||
        parent.originStoreId !== own.originStoreId ||
        parent.sessionId !== own.sessionId ||
        parent.rootWorkCommandId !== own.rootWorkCommandId ||
        parent.rootWorkSeq !== own.rootWorkSeq ||
        parent.kind !== 'tool' ||
        (request.kind === 'job' && parent.authorization?.dispatched !== true) ||
        parent.definitionId !== 'mcp.connect' ||
        parent.definitionVersion !== '1' ||
        object(parent.input).serverId !== input.serverId
      )
        return;
      const state = await original(source, parent);
      const expected = state.snapshot;
      const observed = assertSnapshot(
        source,
        expected,
        input.serverId,
        request.signal,
        'derivations' in state ? (state.derivations ?? []) : [],
      );
      const entry = observed.state.entries.find((entry) => entry.server.id === input.serverId);
      if (!entry) return;
      const transport = configuration(entry, source.root);
      if (!transport) return;
      const configDigest = createMcpAdapter({ id: input.serverId, transport }).getCatalogue()
        .configDigest;
      if (
        expected.servers.find((server) => server.id === input.serverId)?.configDigest !==
        configDigest
      )
        return;
      const captureDigest = openingDigest(expected, input.serverId);
      if (
        request.kind === 'job' &&
        (input.parentExecutionId !== parent.id ||
          input.parentInputDigest !== hash(parent.input) ||
          input.captureDigest !== captureDigest ||
          input.configDigest !== configDigest)
      )
        return;
      await acceptedMetadata(source, observed.state, entry);
      assertSnapshot(
        source,
        expected,
        input.serverId,
        request.signal,
        'derivations' in state ? (state.derivations ?? []) : [],
      );
      const isolated = isolatedHttp(entry);
      const sessionIdentity = isolated
        ? isolatedIdentity(
            input.serverId,
            entry.server.rawEntryDigest,
            configDigest,
            source.identity,
          )
        : hash([
            input.serverId,
            entry.server.rawEntryDigest,
            configDigest,
            source.identity,
            entry.server.source,
            expected.decisionDigests?.[input.serverId] ?? null,
          ]);
      const shareIdentity =
        own.sessionId === source.session.rootSessionId && !expected.inheritance && isolated
          ? sessionIdentity
          : undefined;
      // Only a child already asking for this exact isolated catalogue can
      // wait for the root. No model step or unrelated service is held here.
      let discovery:
        | {
            parentId: string;
            sessionId: string;
            runId: string;
            storeId: string;
            workspaceId: string;
            rawEntryDigest: string;
            serverId: string;
            configDigest: string;
          }
        | undefined;
      let openingTimeout = false;
      const inheritance =
        own.runId && own.parentExecutionId && request.kind === 'tool' && isolatedHttp(entry)
          ? selectedSourceSnapshot((await source.host.getRun(own.runId))?.configuration)
              ?.inheritance
          : undefined;
      if (
        request.kind === 'tool' &&
        own.runId &&
        own.parentExecutionId &&
        inheritance &&
        Object.keys(input).length === 1
      ) {
        const host = source.host;
        const parentId = inheritance.parentSessionId;
        const carrier = await host.getExecution(own.parentExecutionId);
        if (
          carrier?.definitionId === 'agent/general' &&
          carrier.childSessionId === own.sessionId &&
          carrier.sessionId === parentId &&
          carrier.parentExecutionId === inheritance.parentExecutionId
        ) {
          const view = await host.getView(parentId, { includeMessages: false });
          const opening = view.executions.find(
            (e) =>
              e.runId === inheritance.parentRunId &&
              e.kind === 'tool' &&
              e.definitionId === 'mcp.connect' &&
              e.definitionVersion === '1' &&
              e.interactionBinding &&
              object(e.input).serverId === input.serverId &&
              e.cancelRequestedAt === null &&
              ['planned', 'dispatching', 'running'].includes(e.status),
          );
          if (opening) {
            const deadline = Date.now() + 30000;
            for (;;) {
              request.signal.throwIfAborted();
              const current = await host.getExecution(opening.id);
              if (
                !current ||
                current.cancelRequestedAt !== null ||
                !['planned', 'dispatching', 'running'].includes(current.status)
              )
                break;
              if (Date.now() >= deadline) {
                openingTimeout = true;
                break;
              }
              await delay(80, undefined, { signal: request.signal });
            }
          }
          discovery = {
            parentId,
            sessionId: own.sessionId,
            runId: own.runId,
            storeId: own.originStoreId,
            workspaceId: source.workspace.id,
            rawEntryDigest: entry.server.rawEntryDigest,
            serverId: input.serverId,
            configDigest,
          };
        }
      }
      const facts: Record<string, Json> = {
        ...(anonymousHttp(entry) ? { directHttp: true } : {}),
        kind: 'verified_selected_source',
        selectionOrigin: entry.managedPlugin ? 'managed_plugin' : entry.server.source.kind,
        sourceAdmitted: true,
        selectionExplicit: expected.selection.present,
        configDigest,
        captureDigest,
        transport: mcpConnectionReviewTransport(transport),
      };
      // This is not sent to the reviewer. The precise parent execution scopes
      // reuse to one admitted connection, never another connect of this source.
      return {
        facts,
        serverId: input.serverId,
        shareIdentity,
        sessionIdentity,
        discovery,
        openingTimeout,
        parentExecutionId: parent.id,
        parentInputDigest: hash(parent.input),
        operationDigest: hash({
          parentExecutionId: parent.id,
          parentInputDigest: hash(parent.input),
          facts,
        }),
      };
    } catch {
      request.signal.throwIfAborted();
      // A stale or unverified source must not be represented as verified.
      return undefined;
    }
  }
  async function connectionReviewFacts(request: AuthorizationRequest) {
    return (await connectionReviewContext(request))?.facts;
  }
  const sourcePort: McpScopedSourcePort = {
    resolve: (input, options) => resolveSource(input, options),
    resolveReplacement: (input, options) => resolveSource(input, options, input),
  };
  function page(servers: McpSourceCapture['servers'], input: Json) {
    const request = object(input),
      limit = Number(request.limit ?? 100);
    const remaining = [...servers]
      .sort((a, b) => a.id.localeCompare(b.id))
      .filter((server) => !request.afterId || server.id > String(request.afterId));
    const items = remaining.slice(0, limit);
    return { items, nextAfterId: remaining.length > limit ? items.at(-1)!.id : null };
  }
  return { page, sourcePort, connectionReviewFacts, connectionReviewContext };
}
