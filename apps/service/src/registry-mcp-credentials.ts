import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { AgentError } from '@kite-ai/agent';
import type { createCredentialVault, OwnedCredentialScope } from '@kite-ai/agent/config';
import { McpAdapterError } from '@kite-ai/agent/mcp';
import {
  isMcpRegistryCredential,
  isMcpRegistryCredentialSecrets,
  type McpRegistryCredential,
} from '@kite-ai/agent/mcp-entry';
import {
  type KnowledgeApp,
  knowledgeEndpoints,
  memosCredential,
  obsidianMcpEndpoint,
  tencentDocsMcpEndpoint,
  yuqueApiEndpoint,
  zoteroLocalGrant,
} from '@kite-ai/plugins/releases';
import { z } from 'zod';

const opaqueId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/u);
const fields = {
  expectedStoreId: opaqueId,
  workspaceId: opaqueId,
  sessionId: opaqueId,
  pluginId: z.string().regex(/^plugin-[a-f0-9]{64}$/u),
  serverId: z.string().regex(/^mcp-[a-f0-9]{64}$/u),
};
const observation = z.string().regex(/^[a-f0-9]{64}$/u);
const secret = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[!-~]+$/u);
const secrets = z.custom<Record<string, string>>(isMcpRegistryCredentialSecrets);

export const registryMcpCredentialPath = '/internal/desktop/registry-mcp-credential';
export const registryMcpCredentialRequestSchema = z.union([
  z.strictObject({ ...fields, operation: z.literal('status') }),
  z.strictObject({ ...fields, operation: z.literal('save'), observation, secret }),
  z.strictObject({ ...fields, operation: z.literal('save'), observation, secrets }),
  z.strictObject({ ...fields, operation: z.literal('clear'), observation }),
]);
export const registryMcpCredentialResponseSchema = z.strictObject({
  credentialPresent: z.boolean(),
  observation,
});

export type RegistryMcpCredentialRequest = z.infer<typeof registryMcpCredentialRequestSchema>;
export type RegistryMcpCredentialResponse = z.infer<typeof registryMcpCredentialResponseSchema>;
export type RegistryMcpCredentialPort = (
  input: RegistryMcpCredentialRequest,
  signal: AbortSignal,
) => Promise<RegistryMcpCredentialResponse>;

export interface RegistryMcpCredentialTarget {
  endpoint: string;
  header: McpRegistryCredential;
  tencentDocsAuthorization?: true;
  knowledgeApp?: KnowledgeApp;
  obsidianLocal?: true;
  yuqueReadOnlyAdapter?: true;
  installInstance: string;
  revision: string;
}

export type RegistryMcpCredentialLookup = (
  workspaceId: string,
  pluginId: string,
  serverId: string,
  expectedSourceRevision?: string,
) => RegistryMcpCredentialTarget | undefined;

// The private app endpoint has no session. Its inputs are reconstructed from the
// verified built-in installation. Public registry requests still require both IDs.
type AppCredentialRequest = {
  expectedStoreId: string;
  pluginId: string;
  serverId: string;
  workspaceId?: never;
  sessionId?: never;
} & (
  | { operation: 'status' }
  | { operation: 'save'; observation: string; secret: string }
  | { operation: 'clear'; observation: string }
);
type RegistryMcpCredentialVault = Partial<
  Pick<ReturnType<typeof createCredentialVault>, 'withOwnedValue' | 'writeOwned'>
>;
type RegistryMcpCredentialIdentity = {
  storeId: string;
  pluginId: string;
  serverId: string;
};
const materialSchema = z.union([
  z.strictObject({ revision: z.uuid(), secret }),
  z.strictObject({ revision: z.uuid(), secrets }),
  z.strictObject({ revision: z.uuid(), cleared: z.literal(true) }),
]);
type Material = z.infer<typeof materialSchema>;
type SavedMaterial = Exclude<Material, { cleared: true }>;
type CredentialValues = { secret: string } | { secrets: Record<string, string> };
const observationState = (material: Material | null) =>
  material && { revision: material.revision, present: !('cleared' in material) };

function matchesCredential(header: McpRegistryCredential, material: CredentialValues) {
  if (typeof header === 'string')
    return 'secret' in material && secret.safeParse(material.secret).success;
  if (!('secrets' in material) || !isMcpRegistryCredentialSecrets(material.secrets)) return false;
  const values = material.secrets;
  return (
    Object.keys(values).length === header.length &&
    header.every((name) => Object.hasOwn(values, name))
  );
}

function wireHeaders(
  { header, tencentDocsAuthorization }: RegistryMcpCredentialTarget,
  material: SavedMaterial,
): Record<string, string> {
  const format = (name: string, value: string) =>
    name === 'authorization' && !tencentDocsAuthorization ? `Bearer ${value}` : value;
  if ('secrets' in material)
    return Object.fromEntries(
      Object.entries(material.secrets).map(([name, value]) => [name, format(name, value)]),
    );
  if (typeof header !== 'string') throw new AgentError('mcp_credential_store_unavailable');
  return { [header]: format(header, material.secret) };
}

function validEndpoint(target: RegistryMcpCredentialTarget) {
  if (!isMcpRegistryCredential(target.header)) return false;
  if (
    target.knowledgeApp &&
    (target.header !== 'authorization' ||
      target.endpoint !== knowledgeEndpoints[target.knowledgeApp])
  )
    return false;
  if (
    target.tencentDocsAuthorization &&
    (target.header !== 'authorization' || target.endpoint !== tencentDocsMcpEndpoint)
  )
    return false;
  if (
    target.obsidianLocal &&
    (target.header !== 'authorization' || target.endpoint !== obsidianMcpEndpoint)
  )
    return false;
  if (
    target.yuqueReadOnlyAdapter &&
    (target.header !== 'authorization' || target.endpoint !== yuqueApiEndpoint)
  )
    return false;
  try {
    const url = new URL(target.endpoint);
    return (
      url.href === target.endpoint &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function createRegistryMcpCredentials(profileId: string, vault: RegistryMcpCredentialVault) {
  const secretObservationKey = randomBytes(32);
  const writing = new Set<string>();

  function owner(
    identity: RegistryMcpCredentialIdentity,
    target: RegistryMcpCredentialTarget,
  ): OwnedCredentialScope {
    if (!validEndpoint(target)) throw new AgentError('mcp_registry_credential_scope_changed');
    return {
      namespace: 'mcp.registry',
      ownerDigest: createHash('sha256')
        .update(
          JSON.stringify([
            'kite-registry-mcp-credential-v1',
            profileId,
            identity.storeId,
            identity.pluginId,
            identity.serverId,
            target.installInstance,
            target.endpoint,
            target.header,
            ...(target.tencentDocsAuthorization ? ['tencent-docs-raw-authorization'] : []),
            ...(target.knowledgeApp ? [target.knowledgeApp] : []),
            ...(target.obsidianLocal ? ['obsidian-local'] : []),
            ...(target.yuqueReadOnlyAdapter ? ['yuque-read-only-adapter'] : []),
          ]),
        )
        .digest('hex'),
    };
  }

  async function withMaterial<T>(
    scope: OwnedCredentialScope,
    header: McpRegistryCredential,
    use: (value: Material | null, assertStoredCurrent: () => void) => T,
  ): Promise<T> {
    if (!vault.withOwnedValue) throw new AgentError('mcp_credential_store_unavailable');
    let used = false;
    try {
      return await vault.withOwnedValue(scope, (raw, assertStoredCurrent) => {
        const material = raw === null ? null : materialSchema.parse(JSON.parse(raw));
        if (material && !('cleared' in material) && !matchesCredential(header, material))
          throw new AgentError('mcp_credential_store_unavailable');
        used = true;
        return use(material, assertStoredCurrent);
      });
    } catch (error) {
      if (used || error instanceof AgentError || error instanceof McpAdapterError) throw error;
      throw new AgentError('mcp_credential_store_unavailable');
    }
  }

  return {
    async manage(
      input: RegistryMcpCredentialRequest | AppCredentialRequest,
      target: RegistryMcpCredentialTarget,
      context: {
        workspaceIdentity?: string;
        confirmSession(): Promise<void>;
        assertCurrent(): void;
        signal: AbortSignal;
      },
    ): Promise<RegistryMcpCredentialResponse> {
      const scope = owner(
        { storeId: input.expectedStoreId, pluginId: input.pluginId, serverId: input.serverId },
        target,
      );
      const view = (state: ReturnType<typeof observationState>): RegistryMcpCredentialResponse => ({
        credentialPresent: state?.present ?? false,
        observation: createHmac('sha256', secretObservationKey)
          .update(
            JSON.stringify([
              scope.ownerDigest,
              input.workspaceId,
              input.sessionId,
              context.workspaceIdentity,
              target.revision,
              state?.revision ?? null,
            ]),
          )
          .digest('hex'),
      });
      const assertCurrent = () => {
        context.signal.throwIfAborted();
        context.assertCurrent();
      };
      assertCurrent();
      const saved =
        input.operation === 'save'
          ? 'secrets' in input
            ? { secrets: input.secrets }
            : { secret: input.secret }
          : null;
      if (
        saved &&
        target.knowledgeApp &&
        (!('secret' in saved) ||
          (target.knowledgeApp === 'memos' && !memosCredential(saved.secret ?? '')) ||
          (target.knowledgeApp === 'zotero' && saved.secret !== zoteroLocalGrant))
      )
        throw new AgentError('mcp_registry_credential_scope_changed');
      if (saved && !matchesCredential(target.header, saved))
        throw new AgentError('mcp_registry_credential_scope_changed');
      // Capture the validated values before awaiting session confirmation or Vault IO.
      if (saved && 'secrets' in saved) saved.secrets = { ...saved.secrets };
      const readState = () =>
        withMaterial(scope, target.header, (material, assertStoredCurrent) => ({
          state: observationState(material),
          assertStoredCurrent,
        }));
      if (input.operation === 'status') {
        const before = await readState();
        await context.confirmSession();
        assertCurrent();
        before.assertStoredCurrent();
        return view(before.state);
      }
      if (!vault.writeOwned) throw new AgentError('mcp_credential_store_unavailable');
      if (writing.has(scope.ownerDigest)) throw new AgentError('mcp_registry_credential_busy');
      writing.add(scope.ownerDigest);
      try {
        const before = await readState();
        await context.confirmSession();
        assertCurrent();
        before.assertStoredCurrent();
        if (view(before.state).observation !== input.observation)
          throw new AgentError('mcp_registry_credential_observation_changed');
        const revision = randomUUID();
        const after: Material = saved ? { revision, ...saved } : { revision, cleared: true };
        try {
          // A non-secret replacement acknowledges clear across Service restarts and fences absent-state ABA.
          await vault.writeOwned(scope, JSON.stringify(after));
        } catch {
          // An OS report after dispatch may have landed. Read the original owner before retrying.
          throw new AgentError('mcp_registry_credential_outcome_unknown');
        }
        // Once the Host has dispatched the original vault mutation, settle it even if the UI closed.
        return view(observationState(after));
      } finally {
        writing.delete(scope.ownerDigest);
      }
    },
    async pin(
      identity: RegistryMcpCredentialIdentity,
      target: RegistryMcpCredentialTarget,
      assertCurrent: () => void,
    ) {
      const scope = owner(identity, target);
      const pinned = await withMaterial(scope, target.header, (material, assertStoredCurrent) => {
        assertCurrent();
        if (!material || 'cleared' in material)
          throw new McpAdapterError('mcp_registry_credential_required');
        return { revision: material.revision, assertStoredCurrent };
      });
      return {
        revision: pinned.revision,
        assertStoredCurrent() {
          try {
            pinned.assertStoredCurrent();
          } catch {
            throw new McpAdapterError('mcp_registry_credential_changed');
          }
        },
        use<T>(consume: (headers: Record<string, string>) => T): Promise<T> {
          return withMaterial(scope, target.header, (material) => {
            assertCurrent();
            if (material?.revision !== pinned.revision || 'cleared' in material)
              throw new McpAdapterError('mcp_registry_credential_changed');
            return consume(wireHeaders(target, material));
          });
        },
      };
    },
    readRevision(identity: RegistryMcpCredentialIdentity, target: RegistryMcpCredentialTarget) {
      return withMaterial(
        owner(identity, target),
        target.header,
        (material, assertStoredCurrent) =>
          material && !('cleared' in material)
            ? { revision: material.revision, assertStoredCurrent }
            : undefined,
      );
    },
  };
}
