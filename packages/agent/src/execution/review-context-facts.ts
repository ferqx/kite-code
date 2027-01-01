import type {
  AuthorizationRequest,
  JobDefinition,
  PermissionDecision,
  ToolDefinition,
} from '../extensions';
import { dispatchScopeLeaves } from '../permissions/dispatch-scope';
import type { Json } from '../storage/types';
import { reviewArguments } from './review-arguments';

export interface ReviewDetails {
  definition?: ToolDefinition | JobDefinition;
  projectRoot?: string;
  executionRoot?: string;
  shellHost?: { platform?: string; qualification?: string; executable?: string };
}

// The step snapshot is the current host registration, not model input or env vars.
export function shellReviewHost(snapshot: Json | undefined): ReviewDetails['shellHost'] {
  const object = (value: Json | undefined) =>
    value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  const shell = object(object(snapshot)?.shell);
  if (shell?.available !== true) return;
  const asset = object(object(shell.assets)?.shell);
  return {
    ...(typeof shell.platform === 'string' ? { platform: shell.platform } : {}),
    ...(typeof shell.qualification === 'string' ? { qualification: shell.qualification } : {}),
    ...(typeof asset?.path === 'string' ? { executable: asset.path } : {}),
  };
}

/** A clock observation made by the executing host, never a permission or a model claim. */
export function reviewHostClock() {
  const now = new Date(Date.now());
  const utcOffsetMinutes = -now.getTimezoneOffset() || 0;
  const absolute = Math.abs(utcOffsetMinutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, '0');
  const minutes = String(absolute % 60).padStart(2, '0');
  const offset = (utcOffsetMinutes < 0 ? '-' : '+') + hours + ':' + minutes;
  const local = new Date(now.getTime() + utcOffsetMinutes * 60_000);
  return {
    source: 'runtime_host_clock',
    evidenceKind: 'trusted_host_observation',
    observedAtUtc: now.toISOString(),
    observedAtLocal: local.toISOString().replace(/Z$/, offset),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    utcOffsetMinutes,
  };
}

// Remote schema annotations can contain sample values unrelated to this invocation.
// Keep named fields (even fields named "default") and the actual validation schema intact.
function schemaForReview(value: Json, fieldMap = false): Json {
  if (Array.isArray(value)) return value.map((item) => schemaForReview(item));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => fieldMap || !['examples', 'default'].includes(key))
      .map(([key, child]) => [
        key,
        schemaForReview(
          child,
          !fieldMap &&
            [
              'properties',
              'patternProperties',
              '$defs',
              'definitions',
              'dependentSchemas',
            ].includes(key),
        ),
      ]),
  );
}

// The descriptor is the actual registered definition of the pending operation.
// Service-supplied MCP prose describes an interface, not authority to execute.
export function reviewContextFacts(
  request: Pick<AuthorizationRequest, 'kind' | 'definitionId' | 'definitionVersion'>,
  decision: Pick<PermissionDecision, 'snapshot' | 'shellRisk'>,
  details?: ReviewDetails,
) {
  const definition = details?.definition;
  const tool =
    definition?.id === request.definitionId && definition.version === request.definitionVersion
      ? {
          source: /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(definition.id)
            ? 'mcp_service'
            : 'registered_definition',
          trustedAsAuthority: false,
          kind: request.kind,
          id: definition.id,
          version: definition.version,
          ...('model' in definition && definition.model?.name
            ? { name: definition.model.name }
            : {}),
          description: definition.description,
          inputSchema: definition.inputSchema,
        }
      : undefined;
  const metadata =
    tool &&
    reviewArguments(
      tool.source === 'mcp_service'
        ? ({ ...tool, inputSchema: schemaForReview(tool.inputSchema as Json) } as unknown as Json)
        : (tool as unknown as Json),
    );
  const modes = new Set<Json>();
  const trust = new Set<Json>();
  const scopes = new Map<string, Json>();
  let registeredMcpTarget = false;
  if (decision.snapshot) {
    try {
      for (const { namespace, data } of dispatchScopeLeaves(
        decision.snapshot,
        'review_environment_unavailable',
      )) {
        if (namespace !== 'builtin.permissions') continue;
        if (typeof data.mode === 'string') modes.add(data.mode);
        if (typeof data.workspaceTrust === 'boolean') trust.add(data.workspaceTrust);
        const capability = data.capability;
        if (capability && typeof capability === 'object' && !Array.isArray(capability)) {
          // The host creates mcpRegistration only from the exact published
          // catalogue and connection identity. Expose that verified routing fact,
          // not any transport ID, remote assertion of behavior, or grant.
          if (
            tool?.source === 'mcp_service' &&
            capability.kind === request.kind &&
            capability.definitionId === request.definitionId &&
            capability.definitionVersion === request.definitionVersion &&
            capability.hardAllowed === true &&
            typeof capability.mcpRegistration === 'string' &&
            /^[a-f0-9]{64}$/.test(capability.mcpRegistration)
          )
            registeredMcpTarget = true;
          const scope = capability.executionScope;
          if (scope && typeof scope === 'object' && !Array.isArray(scope))
            scopes.set(JSON.stringify(scope), scope);
        }
      }
    } catch {
      // No inferred permission or process guarantee from an unfamiliar snapshot.
      registeredMcpTarget = false;
    }
  }
  const environment = reviewArguments({
    platform: details?.shellHost?.platform ?? process.platform,
    ...(details?.shellHost ? { shellHost: details.shellHost } : {}),
    ...(decision.shellRisk?.shell === 'git-bash'
      ? { pathStyle: 'git-bash-on-windows' }
      : {
          pathStyle:
            (details?.shellHost?.platform ?? process.platform) === 'win32' ? 'windows' : 'posix',
        }),
    ...(details?.projectRoot ? { projectRoot: details.projectRoot } : {}),
    ...(details?.executionRoot ? { executionRoot: details.executionRoot } : {}),
    ...(modes.size ? { permissionModes: [...modes] } : {}),
    ...(trust.size ? { workspaceTrusted: [...trust] } : {}),
    ...(scopes.size ? { executionScopes: [...scopes.values()] } : {}),
  });
  return {
    ...(metadata
      ? {
          toolDefinition: metadata.toolArguments,
          ...(metadata.withheldArgumentCount
            ? { withheldToolMetadataCount: metadata.withheldArgumentCount }
            : {}),
        }
      : {}),
    ...(registeredMcpTarget && tool
      ? {
          registeredMcpTarget: {
            source: 'host_selected_catalogue',
            evidenceKind: 'trusted_host_observation',
            definitionId: tool.id,
            definitionVersion: tool.version,
            catalogueRegistrationVerified: true,
            connectionBindingVerified: true,
          },
        }
      : {}),
    environment: environment.toolArguments,
  };
}
