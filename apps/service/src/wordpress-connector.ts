import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { createCredentialVault, OwnedCredentialScope } from '@kite-ai/agent/config';
import { z } from 'zod';
import {
  createWordPressDraftClient,
  normalizeWordPressCredentials,
  type WordPressCredentials,
  type WordPressDraftInput,
  wordpressDraftInput,
} from './wordpress-drafts';

const opaqueId = z.string().regex(/^[a-z0-9_-]{1,160}$/i);
// The paired service may reconstruct ports between operations; guards still share the same owner.
const activeInstallations = new Set<string>();
const materialSchema = z.strictObject({
  revision: z.uuid(),
  site: z.string(),
  username: z.string(),
  applicationPassword: z.string(),
  userId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
type Material = z.infer<typeof materialSchema>;
type Vault = Pick<
  ReturnType<typeof createCredentialVault>,
  'readOwned' | 'writeOwned' | 'removeOwned'
>;

export type WordPressDraftApproval = {
  readonly operation: 'wordpress.create_draft';
  readonly approvalId: string;
  readonly profileId: string;
  readonly storeId: string;
  readonly installationId: string;
  readonly revision: string;
  readonly site: string;
  readonly payloadDigest: string;
};

export type WordPressConnectorOptions = {
  readonly profileId: string;
  readonly storeId: string;
  readonly installationId: string;
  readonly vault: Vault;
  /** Owned host dependency: public DNS/IP admission and connection pinning on each request,
   * bounded deadline/response, normal TLS verification, never redirects or retries. No raw fetch. */
  readonly fetchPublic: (site: string, url: URL, init: RequestInit) => Promise<Response>;
  /** Workflow/UI approval owner must atomically validate and consume an exact, previously saved
   * approval; never supply a model-callable callback or a non-durable allow-once decision. */
  readonly consumeApproval: (
    proof: WordPressDraftApproval,
    signal?: AbortSignal,
  ) => Promise<boolean>;
};

function reject(code: string): never {
  throw new Error(code);
}

function publicSite(credentials: WordPressCredentials) {
  const value = normalizeWordPressCredentials(credentials);
  const url = new URL(value.site);
  const host = url.hostname.toLowerCase();
  // Reject known local aliases before any network I/O; authoritative address checks belong to
  // fetchPublic and must be repeated on DNS resolution/connection establishment.
  if (
    isIP(host.replace(/^\[(.*)\]$/, '$1')) ||
    url.port ||
    !host.includes('.') ||
    host.endsWith('.') ||
    /%(?:00|2e|2f|5c)/iu.test(url.pathname) ||
    /(?:^|\.)(?:localhost|local|internal|lan|home|onion)$/u.test(host)
  )
    reject('wordpress_site_must_be_public_https');
  return value;
}

function summarize(installationId: string, material: Material | null) {
  return material === null
    ? { state: 'not_connected' as const, installationId, revision: null }
    : {
        state: 'connected' as const,
        installationId,
        revision: material.revision,
        site: material.site,
        username: material.username,
        userId: material.userId,
      };
}

export function wordPressDraftApprovalDigest(draft: WordPressDraftInput) {
  const normalized = wordpressDraftInput.safeParse(draft);
  if (!normalized.success) reject('wordpress_invalid_draft');
  return createHash('sha256')
    .update(
      JSON.stringify([
        'kite-wordpress-create-draft-v1',
        normalized.data.title,
        normalized.data.content,
      ]),
    )
    .digest('hex');
}

/** Construct once per verified paired-host installation; never expose dispatch directly to a model. */
export function createWordPressConnector(options: WordPressConnectorOptions) {
  const { profileId, storeId, installationId, vault, fetchPublic, consumeApproval } = options;
  if (![profileId, storeId, installationId].every((id) => opaqueId.safeParse(id).success))
    reject('wordpress_installation_invalid');
  const scope: OwnedCredentialScope = {
    namespace: 'mcp.registry',
    ownerDigest: createHash('sha256')
      .update(
        JSON.stringify([
          'kite-native-wordpress-installation-v1',
          profileId,
          storeId,
          installationId,
        ]),
      )
      .digest('hex'),
  };
  async function exclusive<T>(task: () => Promise<T>) {
    const key = scope.ownerDigest;
    if (activeInstallations.has(key)) reject('wordpress_installation_busy');
    activeInstallations.add(key);
    try {
      return await task();
    } finally {
      activeInstallations.delete(key);
    }
  }

  async function read() {
    try {
      const raw = await vault.readOwned(scope);
      if (raw === null) return null;
      const saved = materialSchema.parse(JSON.parse(raw));
      const validated = publicSite({
        site: saved.site,
        username: saved.username,
        applicationPassword: saved.applicationPassword,
      });
      if (
        saved.site !== validated.site ||
        saved.username !== validated.username ||
        saved.applicationPassword !== validated.applicationPassword
      )
        reject('wordpress_credential_unavailable');
      return saved;
    } catch {
      reject('wordpress_credential_unavailable');
    }
  }

  async function inspect(expectedRevision: string | null) {
    const before = await read();
    if ((before?.revision ?? null) !== expectedRevision) reject('wordpress_installation_changed');
    return before;
  }

  function client(credentials: WordPressCredentials) {
    const normalized = publicSite(credentials);
    const base = new URL(normalized.site);
    return createWordPressDraftClient(normalized, (target, input) => {
      if (
        target.origin !== base.origin ||
        !target.pathname.startsWith(base.pathname) ||
        input.redirect !== 'manual' ||
        input.credentials !== 'omit'
      )
        reject('wordpress_endpoint_scope_changed');
      return fetchPublic(base.href, target, input);
    });
  }

  function save(
    kind: 'connect' | 'reconnect' | 'rebind',
    expectedRevision: string | null,
    credentials: WordPressCredentials,
    signal?: AbortSignal,
  ) {
    return exclusive(async () => {
      signal?.throwIfAborted();
      const normalized = publicSite(credentials);
      const before = await inspect(expectedRevision);
      if ((kind === 'connect') !== (before === null)) reject('wordpress_installation_changed');
      if (
        kind === 'reconnect' &&
        (before?.site !== normalized.site || before.username !== normalized.username)
      )
        reject('wordpress_rebind_required');
      const { userId } = await client(normalized).verify(signal);
      if (kind === 'reconnect' && before?.userId !== userId) reject('wordpress_rebind_required');
      signal?.throwIfAborted();
      await inspect(expectedRevision);
      const after: Material = { ...normalized, userId, revision: randomUUID() };
      try {
        await vault.writeOwned(scope, JSON.stringify(after));
      } catch {
        reject('wordpress_credential_unavailable');
      }
      return summarize(installationId, after);
    });
  }

  return {
    async status() {
      return summarize(installationId, await read());
    },
    connect(credentials: WordPressCredentials, signal?: AbortSignal) {
      return save('connect', null, credentials, signal);
    },
    reconnect(expectedRevision: string, credentials: WordPressCredentials, signal?: AbortSignal) {
      return save('reconnect', expectedRevision, credentials, signal);
    },
    rebind(expectedRevision: string, credentials: WordPressCredentials, signal?: AbortSignal) {
      return save('rebind', expectedRevision, credentials, signal);
    },
    disconnect(expectedRevision: string) {
      return exclusive(async () => {
        if (!(await inspect(expectedRevision))) reject('wordpress_installation_changed');
        try {
          await vault.removeOwned(scope);
        } catch {
          reject('wordpress_credential_unavailable');
        }
        return summarize(installationId, null);
      });
    },
    dispatchApprovedDraft(
      input: { expectedRevision: string; approvalId: string; draft: WordPressDraftInput },
      signal?: AbortSignal,
    ) {
      return exclusive(async () => {
        signal?.throwIfAborted();
        const { expectedRevision, approvalId } = input;
        const draft = wordpressDraftInput.safeParse(input.draft);
        if (!draft.success) reject('wordpress_invalid_draft');
        if (!opaqueId.safeParse(approvalId).success) reject('wordpress_draft_approval_required');
        const before = await inspect(expectedRevision);
        if (!before) reject('wordpress_installation_changed');
        const allowed = await consumeApproval(
          {
            operation: 'wordpress.create_draft',
            approvalId,
            profileId,
            storeId,
            installationId,
            revision: before.revision,
            site: before.site,
            payloadDigest: wordPressDraftApprovalDigest(draft.data),
          },
          signal,
        ).catch(() => false);
        if (!allowed) reject('wordpress_draft_approval_required');
        signal?.throwIfAborted();
        const selected = client({
          site: before.site,
          username: before.username,
          applicationPassword: before.applicationPassword,
        });
        if ((await selected.verify(signal)).userId !== before.userId)
          reject('wordpress_rebind_required');
        await inspect(expectedRevision);
        signal?.throwIfAborted();
        return await selected.createDraft(draft.data, signal);
      });
    },
  };
}
