import { createHash, randomUUID } from 'node:crypto';
import { AgentError } from '@kite-ai/agent';
import type { createCredentialVault, OwnedCredentialScope } from '@kite-ai/agent/config';
import { isRegistryApplicationEnvironmentName } from '@kite-ai/agent/mcp-entry';
import { z } from 'zod';
import type { RegistryPackageEnvironmentField } from './agent-plugin-package';

export const registryEnvironmentInput = z
  .record(
    z.string().refine(isRegistryApplicationEnvironmentName),
    z
      .string()
      .min(1)
      .max(4096)
      .regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]+$/u),
  )
  .refine(
    (value) =>
      Object.keys(value).length <= 8 && Buffer.byteLength(JSON.stringify(value)) <= 12 * 1024,
  );
export const registryEnvironmentHeadSchema = z.strictObject({
  revision: z.uuid(),
  slot: z.enum(['a', 'b']),
  configured: z.boolean(),
});
export type RegistryEnvironmentHead = z.infer<typeof registryEnvironmentHeadSchema>;
export type RegistryEnvironmentTarget = {
  fields: readonly RegistryPackageEnvironmentField[];
  instance: string;
  content: string;
  head: RegistryEnvironmentHead | null;
};
type RegistryEnvironmentOwner = Pick<RegistryEnvironmentTarget, 'instance' | 'content'> & {
  storeId: string;
  pluginId: string;
  serverId: string;
};

const stored = z.strictObject({ revision: z.uuid(), values: registryEnvironmentInput });
type Vault = Partial<
  Pick<ReturnType<typeof createCredentialVault>, 'withOwnedValue' | 'writeOwned' | 'removeOwned'>
>;
const unavailable = 'mcp_registry_package_config_unavailable';
const uncertain = 'mcp_registry_package_config_outcome_unknown';

function matches(
  fields: readonly RegistryPackageEnvironmentField[],
  values: Record<string, string>,
) {
  return (
    fields.length === Object.keys(values).length &&
    fields.every(({ name }) => Object.hasOwn(values, name))
  );
}

export function createRegistryPackageEnvironment(profileId: string, vault: Vault) {
  const writing = new Set<string>();
  const scope = (
    owner: RegistryEnvironmentOwner,
    slot: RegistryEnvironmentHead['slot'],
  ): OwnedCredentialScope => ({
    namespace: 'mcp.registry',
    ownerDigest: createHash('sha256')
      .update(
        JSON.stringify([
          'kite-registry-app-environment-v1',
          profileId,
          owner.storeId,
          owner.pluginId,
          owner.serverId,
          owner.instance,
          owner.content,
          slot,
        ]),
      )
      .digest('hex'),
  });

  async function material<T>(
    owner: RegistryEnvironmentOwner,
    target: RegistryEnvironmentTarget,
    head: RegistryEnvironmentHead,
    use: (values: Readonly<Record<string, string>>, assertCurrent: () => void) => T,
  ): Promise<T> {
    if (!vault.withOwnedValue) throw new AgentError(unavailable);
    return vault
      .withOwnedValue(scope(owner, head.slot), (raw, assertCurrent) => {
        const record = raw === null ? null : stored.safeParse(JSON.parse(raw));
        if (
          !record?.success ||
          record.data.revision !== head.revision ||
          (head.configured
            ? !matches(target.fields, record.data.values)
            : Object.keys(record.data.values).length !== 0)
        )
          throw new AgentError(unavailable);
        return use(record.data.values, assertCurrent);
      })
      .catch((cause) => {
        if (cause instanceof AgentError) throw cause;
        throw new AgentError(unavailable);
      });
  }

  return {
    async read<T>(
      owner: RegistryEnvironmentOwner,
      target: RegistryEnvironmentTarget,
      use: (values: Readonly<Record<string, string>>, assertCurrent: () => void) => T,
    ): Promise<T> {
      if (!target.head?.configured) throw new AgentError('mcp_registry_package_config_required');
      return material(owner, target, target.head, use);
    },
    async write<T>(
      owner: RegistryEnvironmentOwner,
      target: RegistryEnvironmentTarget,
      values: unknown,
      assertCurrent: () => void | Promise<void>,
      publish: (head: RegistryEnvironmentHead) => T,
    ): Promise<T> {
      const next = registryEnvironmentInput.safeParse(values);
      if (
        !next.success ||
        (Object.keys(next.data).length > 0 && !matches(target.fields, next.data))
      )
        throw new AgentError('mcp_registry_package_config_invalid');
      if (!vault.writeOwned || !vault.removeOwned) throw new AgentError(unavailable);
      const lock = scope(owner, 'a').ownerDigest;
      if (writing.has(lock)) throw new AgentError('mcp_registry_package_config_changed');
      writing.add(lock);
      try {
        await assertCurrent();
        const head: RegistryEnvironmentHead = {
          slot: target.head?.slot === 'a' ? 'b' : 'a',
          revision: randomUUID(),
          configured: Object.keys(next.data).length > 0,
        };
        const active = scope(owner, head.slot);
        try {
          await vault.writeOwned(
            active,
            JSON.stringify({ revision: head.revision, values: next.data }),
          );
          await material(owner, target, head, (stored, verify) => {
            verify();
            if (Object.entries(next.data).some(([name, value]) => stored[name] !== value))
              throw new AgentError(uncertain);
          });
        } catch {
          // The active head still selects the previous value. A candidate never authorizes launch.
          throw new AgentError(uncertain);
        }
        await assertCurrent();
        const result = publish(head);
        try {
          await vault.removeOwned(scope(owner, head.slot === 'a' ? 'b' : 'a'));
        } catch {
          throw new AgentError(uncertain);
        }
        return result;
      } finally {
        writing.delete(lock);
      }
    },
  };
}
