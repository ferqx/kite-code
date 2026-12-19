import { expect, test } from 'bun:test';
import { createCredentialVault, createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import {
  createRegistryPackageEnvironment,
  type RegistryEnvironmentHead,
  type RegistryEnvironmentTarget,
} from '../../src/registry-package-environment';

const owner = {
  storeId: 'original-store',
  pluginId: `plugin-${'a'.repeat(64)}`,
  serverId: `mcp-${'b'.repeat(64)}`,
  instance: 'a3fbff07-91e8-4ed4-8f58-dba349fac38f',
  content: 'c'.repeat(64),
};
const fields = [
  { name: 'FIXTURE_API_TOKEN', secret: true },
  { name: 'FIXTURE_REGION', secret: false },
] as const;
const original = { FIXTURE_API_TOKEN: 'synthetic-original-token', FIXTURE_REGION: 'test-original' };
const replacement = { FIXTURE_API_TOKEN: 'synthetic-next-token', FIXTURE_REGION: 'test-next' };

function fixture() {
  const backend = createTemporaryCredentialBackend();
  type Fault = 'after-dispatch' | 'malformed' | 'changed-value';
  let fault: Fault | undefined;
  const written: string[] = [];
  const vault = createCredentialVault({
    backend: {
      ...backend,
      async put(id, raw) {
        written.push(id);
        if (fault === 'malformed') {
          await backend.put(id, '{');
          return;
        }
        if (fault === 'changed-value') {
          const candidate = JSON.parse(raw);
          await backend.put(
            id,
            JSON.stringify({
              ...candidate,
              values: { ...candidate.values, FIXTURE_API_TOKEN: 'synthetic-unexpected-token' },
            }),
          );
          return;
        }
        await backend.put(id, raw);
        if (fault === 'after-dispatch') throw Error('synthetic_os_reply_lost');
      },
    },
  });
  const environment = createRegistryPackageEnvironment('original-profile', vault);
  const published: RegistryEnvironmentHead[] = [];
  let target: RegistryEnvironmentTarget = {
    fields,
    instance: owner.instance,
    content: owner.content,
    head: null,
  };
  return {
    backend,
    environment,
    published,
    vault,
    written,
    get target() {
      return target;
    },
    setFault(value: Fault | undefined) {
      fault = value;
    },
    write(values: unknown, assertCurrent: () => void | Promise<void> = () => {}) {
      return environment.write(owner, target, values, assertCurrent, (head) => {
        published.push(head);
        target = { ...target, head };
        return head;
      });
    },
  };
}

test('an incomplete or changed inactive environment slot never replaces the published values', async () => {
  const f = fixture();
  const read = () =>
    f.environment.read(owner, f.target, (values, assertCurrent) => ({ values, assertCurrent }));
  const first = await f.write(original);
  expect(first).toMatchObject({ slot: 'a', configured: true });
  expect(JSON.stringify(first)).not.toContain(original.FIXTURE_API_TOKEN);
  const active = f.written[0]!;
  const pinned = await read();
  expect(pinned.values).toEqual(original);

  for (const fault of ['after-dispatch', 'malformed', 'changed-value'] as const) {
    f.setFault(fault);
    await expect(f.write(replacement)).rejects.toThrow(
      'mcp_registry_package_config_outcome_unknown',
    );
    const inactive = f.written.at(-1)!;
    expect(inactive).not.toBe(active);
    expect(await f.backend.resolve(inactive)).not.toBeNull();
    expect(f.published).toEqual([first]);
    expect(f.target.head).toEqual(first);
    expect(pinned.assertCurrent).not.toThrow();
    expect((await read()).values).toEqual(original);
  }
  f.setFault(undefined);

  const next = await f.write(replacement);
  expect(next).toMatchObject({ slot: 'b', configured: true });
  expect(next.revision).not.toBe(first.revision);
  expect(f.published).toEqual([first, next]);
  expect(await f.backend.resolve(active)).toBeNull();
  expect(pinned.assertCurrent).toThrow('credential_owned_changed');
  expect((await read()).values).toEqual(replacement);
});

test('environment scope and published revision fence clear and reject a stale lease', async () => {
  const f = fixture();
  const read = (target: RegistryEnvironmentTarget) =>
    f.environment.read(owner, target, (values, assertCurrent) => ({ values, assertCurrent }));
  await expect(read(f.target)).rejects.toThrow('mcp_registry_package_config_required');
  await expect(f.write({ FIXTURE_API_TOKEN: 'synthetic-incomplete' })).rejects.toThrow(
    'mcp_registry_package_config_invalid',
  );
  expect(f.written).toEqual([]);
  expect(f.published).toEqual([]);

  const head = await f.write(original);
  const configured = f.target;
  const pinned = await read(configured);
  let matched = false;
  const use = () => {
    matched = true;
  };
  for (const foreign of [
    { ...owner, storeId: 'foreign-store' },
    { ...owner, pluginId: `plugin-${'d'.repeat(64)}` },
    { ...owner, serverId: `mcp-${'d'.repeat(64)}` },
    { ...owner, instance: '5baba56f-e19b-4a02-b01f-ddbc77704723' },
    { ...owner, content: 'd'.repeat(64) },
  ]) {
    const target = { ...configured, instance: foreign.instance, content: foreign.content };
    await expect(f.environment.read(foreign, target, use)).rejects.toThrow(
      'mcp_registry_package_config_unavailable',
    );
  }
  const foreignProfile = createRegistryPackageEnvironment('another-profile', f.vault);
  await expect(foreignProfile.read(owner, configured, use)).rejects.toThrow(
    'mcp_registry_package_config_unavailable',
  );
  expect(matched).toBe(false);

  let checks = 0;
  await expect(
    f.write({}, () => {
      if (++checks === 2) throw Error('synthetic_original_scope_changed');
    }),
  ).rejects.toThrow('synthetic_original_scope_changed');
  expect(checks).toBe(2);
  expect(f.published).toEqual([head]);
  expect(pinned.assertCurrent).not.toThrow();
  expect((await read(configured)).values).toEqual(original);

  const cleared = await f.write({});
  expect(cleared).toMatchObject({ slot: 'b', configured: false });
  expect(cleared.revision).not.toBe(head.revision);
  expect(pinned.assertCurrent).toThrow('credential_owned_changed');
  await expect(read(f.target)).rejects.toThrow('mcp_registry_package_config_required');
  await expect(read(configured)).rejects.toThrow('mcp_registry_package_config_unavailable');

  const reentered = await f.write(original);
  expect(reentered).toMatchObject({ slot: head.slot, configured: true });
  expect(reentered.revision).not.toBe(head.revision);
  await expect(read(configured)).rejects.toThrow('mcp_registry_package_config_unavailable');
  expect((await read(f.target)).values).toEqual(original);
});
