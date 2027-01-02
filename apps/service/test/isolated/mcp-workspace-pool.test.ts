import { expect, spyOn, test } from 'bun:test';
import { managedPluginMcpServerId } from '@kite-ai/agent/config';
import {
  fixture,
  managedActivation,
  managedFixturePluginId,
  until,
  validBearer,
} from './mcp-source-configuration.fixture';

test.each([
  'https',
  'registry',
  'stdio',
] as const)('workspace activates an installed %s MCP component once, then retires its exact publication', async (kind) => {
  const f = await fixture(false, false, false, false, false, kind === 'https' ? true : kind, true);
  try {
    const owner = f.sources.pluginAuthorization.connections;
    const pluginId = f.stdioPackage?.id ?? managedFixturePluginId;
    const id = managedPluginMcpServerId(pluginId, 'local');
    const observe = async (workspace = 'w', subject = 'user') =>
      (
        await owner.selected(
          f.expectedStoreId,
          [id],
          new Map(),
          'observe',
          subject,
          undefined,
          workspace,
          'a',
        )
      )[0];
    const activate = () => owner.activateWorkspace('w', 'a', 'user', f.expectedStoreId);
    if (kind === 'registry') {
      const request = async (body: object) =>
        (
          await f.registryCredentialRequest({
            workspaceId: 'w',
            sessionId: 'a',
            serverId: id,
            pluginId,
            expectedStoreId: f.expectedStoreId,
            ...body,
          })
        ).json() as Promise<{ observation: string; credentialPresent: boolean }>;
      const before = await request({ operation: 'status' });
      const result = await request({
        operation: 'save',
        observation: before.observation,
        secret: validBearer,
      });
      expect(result.credentialPresent).toBeTrue();
    }
    await owner.start(f.expectedStoreId);
    expect(await observe()).toBeUndefined();
    await Promise.all([activate(), activate()]);
    const active = await until(async () => (await observe()) ?? null);
    expect(active.sourceAuthorized).toBeTrue();
    if (kind !== 'stdio') expect(f.wire).toEqual(['server/discover', 'tools/list']);
    const workspace = await f.runtime.getWorkspace('w');
    expect(
      await f.sources.readyPluginMcp(f.expectedStoreId, workspace!, new AbortController().signal),
    ).toContain(id);
    // An ordinary model step must not wait for a remote tools/list after invalidation.
    active.adapter.invalidateCatalogue();
    expect(
      await owner.selected(f.expectedStoreId, [id], new Map(), 'warm', 'user', undefined, 'w'),
    ).toEqual([active]);
    expect(active.adapter.getCatalogue().available).toBeFalse();
    if (kind !== 'stdio') expect(f.wire).toEqual(['server/discover', 'tools/list']);
    const page = await owner.catalogue(
      {
        expectedStoreId: f.expectedStoreId,
        workspaceId: 'w',
        sessionId: 'a',
        pluginId,
        serverId: id,
        query: { operation: 'tools' },
      },
      new AbortController().signal,
    );
    expect(page.kind).toBe('tools');
    expect(await observe('other')).toBeUndefined();
    expect(await observe('w', 'other')).toBeUndefined();
    await activate();
    expect(await observe()).toBe(active);
    if (kind !== 'stdio') {
      expect(f.wire.filter((x) => x === 'server/discover')).toHaveLength(1);
      // The private HTTP fixture has zero TTL. Opening the tools page revalidates exactly once.
      expect(f.wire.filter((x) => x === 'tools/list')).toHaveLength(2);
      expect(
        f.pluginAuthorizationHeaders.every(
          (x) => x === (kind === 'registry' ? `Bearer ${validBearer}` : null),
        ),
      ).toBeTrue();
      f.setPluginRevision(null);
      expect(() => active.assertFresh()).toThrow();
      await owner.reconcile(pluginId);
    } else await owner.deactivateWorkspace('w');
    expect(await observe()).toBeUndefined();
    expect(active.adapter.isConnected()).toBeFalse();
    expect(
      (await f.store.listExecutions('a')).some((e) => e.definitionId === 'mcp.source.connection'),
    ).toBeFalse();
  } finally {
    await f.close();
  }
}, 25000);

test('an ended workspace STDIO publication retries once, preserves manual refresh and retires on project exit', async () => {
  const f = await fixture(false, false, false, false, false, 'stdio', true);
  const owner = f.sources.pluginAuthorization.connections;
  const slots = owner.manager.publications;
  const current = () => [...slots.values()].find((slot) => slot.workspaceId === 'w');
  const ready = () => until(async () => current()?.active ?? null);
  const end = async () => {
    const slot = current()!;
    // End the physical transport without asking the owner to retire its source.
    await slot.channel!.stop();
    await until(async () => (current()?.active ? null : true));
  };
  try {
    await owner.start(f.expectedStoreId);
    await owner.activateWorkspace('w', 'a', 'user', f.expectedStoreId);
    const first = await ready();
    const serverId = first.serverId;
    await end();
    const replacement = await ready();
    expect(replacement.identity).not.toBe(first.identity);
    expect(replacement.authorizationId).toBeTruthy();
    expect(replacement.authorizationId).toBe(first.authorizationId);
    expect(() => first.assertFresh()).toThrow();
    await end();
    await Bun.sleep(1500);
    expect(current()).toBeUndefined();
    const workspace = await f.runtime.getWorkspace('w');
    await f.sources.readyPluginMcp(f.expectedStoreId, workspace!, new AbortController().signal);
    await owner.activateWorkspace('w', 'a', 'user', f.expectedStoreId);
    expect(current()).toBeUndefined();
    await owner.activateWorkspace('w', 'a', 'user', f.expectedStoreId, {
      refreshServerId: 'another-server',
    });
    expect(current()).toBeUndefined();
    await f.sources.readyPluginMcp(
      f.expectedStoreId,
      workspace!,
      new AbortController().signal,
      serverId,
    );
    expect((await ready()).identity).not.toBe(replacement.identity);
    await end();
    await owner.deactivateWorkspace('w');
    await Bun.sleep(1500);
    expect(current()).toBeUndefined();
  } finally {
    await f.close();
  }
}, 25000);

test('a retiring workspace peer cannot delay a warm model step or a healthy publication', async () => {
  const f = await fixture(false, false, false, false, false, true, true);
  const owner = f.sources.pluginAuthorization.connections;
  const gate = Promise.withResolvers<never>();
  const controller = new AbortController();
  const slots = owner.manager.publications;
  const id = managedPluginMcpServerId(managedFixturePluginId, 'local');
  try {
    await owner.start(f.expectedStoreId);
    slots.publish('retiring', {
      workspaceId: 'w',
      installation: 'stale',
      controller,
      opening: gate.promise,
    });
    const step = owner.selected(
      f.expectedStoreId,
      [id],
      new Map(),
      'warm',
      'user',
      undefined,
      'w',
      'a',
    );
    expect(await step).toEqual([]);
    await until(async () => (controller.signal.aborted ? true : null));
    const active = await until(
      async () =>
        (
          await owner.selected(
            f.expectedStoreId,
            [id],
            new Map(),
            'observe',
            'user',
            undefined,
            'w',
          )
        )[0] ?? null,
    );
    expect(active.serverId).toBe(id);
    await owner.activateWorkspace('w', 'a', 'user', f.expectedStoreId);
    await owner.reconcile(managedFixturePluginId);
    expect(slots.has('retiring')).toBeTrue();
    expect(f.wire).toEqual(['server/discover', 'tools/list']);
  } finally {
    gate.reject(Error('stopped'));
    await f.close();
  }
}, 15000);

test('repeated activations during a slow stop keep one replacement for the latest workspace', async () => {
  const f = await fixture(false, false, false, false, false, true, true);
  const owner = f.sources.pluginAuthorization.connections;
  const slots = owner.manager.publications;
  const gate = Promise.withResolvers<never>();
  const id = managedPluginMcpServerId(managedFixturePluginId, 'local');
  const key = JSON.stringify(['workspace', f.expectedStoreId, 'w', 'user', id]);
  const activate = () => owner.activateWorkspace('w', 'a', 'user', f.expectedStoreId);
  try {
    await owner.start(f.expectedStoreId);
    await activate();
    await until(async () => slots.get(key)?.active ?? null);
    const prior = slots.get(key)!;
    // Keep discovery unsettled after the transport has been acquired.
    prior.opening = gate.promise;
    prior.active = undefined;
    const stop = spyOn(prior.channel!, 'stop');
    f.setPluginRevision(managedActivation(2));
    await activate();
    expect(stop).toHaveBeenCalledTimes(1);
    const pending = spyOn(prior.closing!, 'then');
    try {
      for (let i = 0; i < 20; i++) await activate();
      expect(pending).not.toHaveBeenCalled();
      expect(f.wire).toEqual(['server/discover', 'tools/list']);
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      pending.mockRestore();
      stop.mockRestore();
    }
    gate.reject(Error('stopped'));
    await until(async () => slots.get(key)?.active ?? null);
    expect(f.wire).toEqual(['server/discover', 'tools/list', 'server/discover', 'tools/list']);
  } finally {
    gate.reject(Error('stopped'));
    await f.close();
  }
}, 15000);
