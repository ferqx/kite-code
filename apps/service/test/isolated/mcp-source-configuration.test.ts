import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend, managedPluginMcpServerId } from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import {
  createClient,
  decodeMcpConnectionFact,
  decodeMcpManagementSnapshot,
  decodeMcpSourcesPage,
} from '@kite-ai/client';
import { directoryLink, privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { startService } from '../../src/index';
import { createMcpSourceConfiguration } from '../../src/mcp-source-configuration';
import { pluginCataloguePath, pluginCatalogueResponse } from '../../src/plugin-catalogue';
import { registryMcpCredentialResponseSchema } from '../../src/registry-mcp-credentials';
import {
  type RegistryPackageConfigurationRequest,
  registryPackageConfigurationResponseSchema,
} from '../../src/registry-mcp-package-config';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import {
  answer,
  fixture,
  managedActivation,
  managedFixturePluginId,
  managedPluginCertificate,
  object,
  privateRejection,
  registryPackageMode,
  registryPackageName,
  registryPackageNextMode,
  until,
  validBearer,
  validRegistryKey,
  wrongBearer,
  wrongRegistryKey,
} from './mcp-source-configuration.fixture';

test('cold safe directory exposes selected source identity without credentials, connection or raw data', async () => {
  const f = await fixture();
  try {
    const metadata = await f.query();
    expect(object((metadata.items as Json[])[0]).id).toMatch(/^mcp-/);
    expect(JSON.stringify(metadata)).not.toContain(f.raw.url);
    expect(JSON.stringify(metadata)).not.toContain('RAW_PRIVATE_VALUE');
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    const registry = f.sources.registry({
      storeId: f.expectedStoreId,
      sessionId: 'a',
      workspaceId: 'w',
      workspacePath: f.workspace,
    });
    expect(registry.servers).toHaveLength(1);
    expect(f.wire).toEqual([]);
    expect(f.lifecycle.extension.jobs!.map((j) => j.id)).toEqual(['mcp.source.connection']);
  } finally {
    await f.close();
  }
});

test('explicit empty selection is empty; pending project shadows enabled same-name user and wide policy is no approval', async () => {
  const f = await fixture(true);
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    expect(server.admitted).toBe(false);
    expect(object(server.source).kind).toBe('workspace');
    const failed = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'blocked' },
      'connect-pending',
    );
    expect(failed.status).toBe('failed');
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    const scope = {
      profileId: f.profile.profileAccessKey,
      storeId: f.expectedStoreId,
      sessionId: 'a',
      workspaceId: 'w',
    };
    const capture = {
      version: 1 as const,
      scope,
      scopeDigest: String(object(metadata.readSet).scopeDigest),
      readSet: metadata.readSet as never,
      registryRevision: String(metadata.registryRevision),
      servers: metadata.items as never,
    };
    expect(f.sources.select(capture, { present: true, configurations: [] }).snapshot).toMatchObject(
      { servers: [], readSet: null, selection: { present: true, serverIds: [] } },
    );
  } finally {
    await f.close();
  }
});

test('project approval is actual accepted question and original HostMutation; source connect uses safe ordinary Job input', async () => {
  const f = await fixture(true);
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    const pending = f.invoke(
      'mcp.source.approve',
      { serverId: server.id!, expectedReadSet: metadata.readSet! },
      'approve-source',
    );
    const card = await until(
      async () =>
        (
          await f.store.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 'a',
            state: 'pending',
          })
        ).interactions[0] ?? null,
    );
    expect(card.kind).toBe('question');
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    await f.runtime.answerInteraction({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'user',
      commandId: 'answer-source',
      presentationSessionId: card.presentationSessionId,
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'question', answers: { decision: 'approved' } },
    });
    const approved = await pending;
    expect(approved.status).toBe('succeeded');
    expect(readFileSync(join(f.profile.profilePath, 'mcp-approvals.json'), 'utf8')).toContain(
      card.id,
    );
    const next = await f.query();
    expect(object((next.items as Json[])[0]).admitted).toBe(true);
    const connected = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'first' },
      'connect-source',
    );
    expect(connected.status).toBe('succeeded');
    expect(f.wire).toContain('initialize');
    const job = (await f.store.listExecutions('a')).find(
      (e) => e.definitionId === 'mcp.source.connection',
    )!;
    expect(job.definitionVersion).toBe('1');
    expect(job.originStoreId).toBe(f.expectedStoreId);
    expect(object(job.input).parentExecutionId).toBe(connected.id);
    expect(JSON.stringify(job.input)).not.toContain(f.raw.url);
    expect(JSON.stringify(job.input)).not.toContain('RAW_PRIVATE_VALUE');
  } finally {
    await f.close();
  }
});

test('installed HTTPS plugin honors exact workspace decisions and does not connect on discovery', async () => {
  const f = await fixture(false, false, false, false, false, true);
  const serverId = managedPluginMcpServerId(managedFixturePluginId, 'local');
  const metadata = async () => {
    const facts = await f.query();
    expect(JSON.stringify(facts)).not.toContain(f.pluginEndpoint);
    return {
      readSet: facts.readSet!,
      server: (facts.items as Json[]).map(object).find(({ id }) => id === serverId),
    };
  };
  try {
    const initial = await metadata();
    expect(initial.server).toMatchObject({
      id: serverId,
      admitted: true,
      reason: null,
    });
    expect(f.wire).toEqual([]);
    expect(f.dnsLookups).toBe(0);
    for (const decision of ['rejected', 'approved'] as const) {
      const facts = await metadata();
      const pending = f.invoke(
        'mcp.source.approve',
        { serverId, expectedReadSet: facts.readSet },
        `plugin-source-${decision}`,
      );
      const card = await answer(f, decision, () => {
        expect(f.wire).toEqual([]);
        expect(f.dnsLookups).toBe(0);
        expect(f.lookups).toBe(0);
      });
      expect(card.request).toMatchObject({
        managedPlugin: { pluginId: managedFixturePluginId, revision: managedActivation(1) },
      });
      expect(JSON.stringify(card.request)).not.toContain(f.pluginEndpoint);
      expect((await pending).status).toBe('succeeded');
      expect(f.wire).toEqual([]);
      expect(f.dnsLookups).toBe(0);
      if (decision === 'rejected') {
        expect((await metadata()).server?.reason).toBe('mcp_project_approval_rejected');
        expect(
          (await f.invoke('mcp.connect', { serverId, key: 'rejected' }, 'plugin-connect-rejected'))
            .status,
        ).toBe('failed');
        expect(f.wire).toEqual([]);
        expect(f.dnsLookups).toBe(0);
      }
    }
    const connected = await f.invoke(
      'mcp.connect',
      { serverId, key: 'approved' },
      'plugin-connect-approved',
    );
    expect(connected.status).toBe('succeeded');
    const countCalls = () => f.wire.filter((method) => method === 'tools/call').length;
    expect(f.wire.filter((method) => method === 'initialize')).toHaveLength(1);
    expect(f.pluginAuthorizationHeaders.every((value) => value === null)).toBe(true);
    for (const decision of ['deny', 'approve', 'disable'] as const) {
      const commandId = `plugin-tool-${decision}`;
      await f.runPluginModel(commandId);
      const card = await until(
        async () =>
          (
            await f.store.listInteractions({
              expectedStoreId: f.expectedStoreId,
              sessionId: 'a',
              state: 'pending',
            })
          ).interactions[0] ?? null,
      );
      expect(card.kind).toBe('approval');
      expect(card.definitionId).toContain(serverId);
      expect(countCalls()).toBe(decision === 'disable' ? 1 : 0);
      if (decision === 'disable') f.setPluginRevision(null);
      await f.runtime.answerInteraction({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'user',
        commandId: `answer-${commandId}`,
        presentationSessionId: card.presentationSessionId,
        interactionId: card.id,
        expectedRevision: card.revision,
        answer:
          decision === 'deny'
            ? { kind: 'approval', decision: 'deny' }
            : { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      await f.runtime.waitForCommand(commandId, { timeoutMs: 5000 });
      expect(countCalls()).toBe(decision === 'deny' ? 0 : 1);
    }
    const methods = [...f.wire];
    const dns = f.dnsLookups;
    f.setPluginRevision(null);
    expect((await metadata()).server).toBeUndefined();
    expect(
      (await f.invoke('mcp.connect', { serverId, key: 'disabled' }, 'plugin-connect-disabled'))
        .status,
    ).toBe('failed');
    f.setPluginRevision(managedActivation(2));
    expect((await metadata()).server).toMatchObject({
      id: serverId,
      admitted: true,
      reason: null,
    });
    expect(f.wire).toEqual(methods);
    expect(f.dnsLookups).toBe(dns);
    expect(existsSync(f.userPath)).toBe(false);
    expect(existsSync(f.projectPath)).toBe(false);
  } finally {
    await f.close();
  }
}, 20_000);

test('managed Registry HTTPS uses only the exact Host Vault credential', async () => {
  const f = await fixture(false, false, false, false, false, 'registry');
  const serverId = managedPluginMcpServerId(managedFixturePluginId, 'local');
  const scope = {
    expectedStoreId: f.expectedStoreId,
    workspaceId: 'w',
    sessionId: 'a',
    pluginId: managedFixturePluginId,
    serverId,
  };
  const request = (body: object, origin?: string) =>
    f.registryCredentialRequest({ ...scope, ...body }, origin);
  const readStatus = async (response: Response) => {
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return registryMcpCredentialResponseSchema.parse(await response.json());
  };
  const callConnection = (key: string) =>
    f.invoke('mcp.connect', { serverId, key }, `registry-${key}`);
  try {
    const wrongOrigin = await request({ operation: 'status' }, 'https://untrusted.fixture.invalid');
    expect(wrongOrigin.status).toBe(403);
    const wrongWorkspace = await request({ operation: 'status', workspaceId: 'other' });
    expect(wrongWorkspace.status).toBe(409);
    expect(await wrongWorkspace.json()).toMatchObject({
      code: 'mcp_registry_credential_scope_changed',
    });
    const initial = await readStatus(await request({ operation: 'status' }));
    expect(initial.credentialPresent).toBe(false);
    await f.runtime.createSession({
      expectedStoreId: scope.expectedStoreId,
      commandId: 'create-retired-registry-credential-session',
      sessionId: 'retired',
      workspaceId: scope.workspaceId,
      subjectId: 'user',
      title: 'retired credential form',
    });
    const retired = await readStatus(await request({ operation: 'status', sessionId: 'retired' }));
    const retiredView = await f.client.getView('retired');
    let retireOnLookup = true;
    f.beforeLookup(async () => {
      if (!retireOnLookup) return;
      retireOnLookup = false;
      await f.client.deleteSession('retired', {
        expectedStoreId: scope.expectedStoreId,
        commandId: 'retire-registry-credential-session',
        ifRevision: retiredView.session.controlRevision,
      });
    });
    const retiredSave = await request({
      operation: 'save',
      sessionId: 'retired',
      observation: retired.observation,
      secret: validBearer,
    });
    expect(retiredSave.status).toBe(409);
    expect(await retiredSave.json()).toMatchObject({
      code: 'mcp_registry_credential_scope_changed',
    });
    expect(await readStatus(await request({ operation: 'status' }))).toEqual(initial);

    const missing = await callConnection('missing');
    expect(missing.status).toBe('failed');
    expect(JSON.stringify(missing.result)).toContain('mcp_registry_credential_required');
    expect(f.dnsLookups).toBe(0);
    expect(f.pluginAuthorizationHeaders).toEqual([]);

    const saved = await readStatus(
      await request({
        operation: 'save',
        observation: initial.observation,
        secret: wrongBearer,
      }),
    );
    expect(saved.credentialPresent).toBe(true);
    expect(f.dnsLookups).toBe(0);
    const wrong = await callConnection('wrong');
    expect(wrong.status).toBe('failed');
    expect(JSON.stringify(wrong.result)).toContain('mcp_registry_credential_rejected');
    expect(f.bearerRejections).toEqual(['wrong']);
    expect(f.wire).toEqual([]);

    const rotated = await readStatus(
      await request({
        operation: 'save',
        observation: saved.observation,
        secret: validBearer,
      }),
    );
    expect(rotated.credentialPresent).toBe(true);
    const staleClear = await request({ operation: 'clear', observation: saved.observation });
    expect(staleClear.status).toBe(409);
    expect(await staleClear.json()).toMatchObject({
      code: 'mcp_registry_credential_observation_changed',
    });
    const connected = await callConnection('after-rotation');
    expect(connected.status).toBe('succeeded');
    expect(f.wire).toContain('initialize');
    expect(f.wire).toContain('tools/list');
    expect(
      f.pluginAuthorizationHeaders.slice(1).every((value) => value === `Bearer ${validBearer}`),
    ).toBe(true);

    const sent = f.pluginAuthorizationHeaders.length;
    const cleared = await readStatus(
      await request({ operation: 'clear', observation: rotated.observation }),
    );
    expect(cleared.credentialPresent).toBe(false);
    const revoked = await callConnection('after-clear');
    expect(revoked.status).toBe('failed');
    expect(JSON.stringify(revoked.result)).toContain('mcp_registry_credential_changed');
    const catalogue = await f.client.queryExtension('a', 'builtin.mcp', 'mcp.catalogue', {});
    expect(object((object(catalogue[0]?.payload).items as Json[])[0]).live).toBe(false);
    const capabilities = await f.lifecycle.readStepCapabilities({
      command: { originStoreId: f.expectedStoreId },
      session: { id: scope.sessionId },
    });
    expect(capabilities.toolIds).toEqual([]);
    expect(f.pluginAuthorizationHeaders).toHaveLength(sent);

    const publicFacts = JSON.stringify([
      initial,
      saved,
      rotated,
      cleared,
      await f.query(),
      await f.store.listExecutions('a'),
      await f.store.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 'a' }),
      catalogue,
      capabilities,
      f.modelBodies,
    ]);
    for (const privateValue of [validBearer, wrongBearer, privateRejection, f.pluginEndpoint])
      expect(publicFacts).not.toContain(privateValue);
  } finally {
    await f.close();
  }
}, 30_000);

test('installed Registry HTTPS sends the complete declared credential group only on connect', async () => {
  const f = await fixture(false, false, false, false, false, 'registry-group');
  const serverId = managedPluginMcpServerId(managedFixturePluginId, 'local');
  const request = (body: object) =>
    f.registryCredentialRequest({
      expectedStoreId: f.expectedStoreId,
      workspaceId: 'w',
      sessionId: 'a',
      pluginId: managedFixturePluginId,
      serverId,
      ...body,
    });
  const status = async (body: object) => {
    const response = await request(body);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return registryMcpCredentialResponseSchema.parse(await response.json());
  };
  const connect = (key: string) =>
    f.invoke('mcp.connect', { serverId, key }, `registry-group-${key}`);
  try {
    const absent = await status({ operation: 'status' });
    expect(absent.credentialPresent).toBe(false);
    const incomplete = await request({
      operation: 'save',
      observation: absent.observation,
      secrets: { authorization: validBearer },
    });
    expect(incomplete.status).toBe(400);
    const wrongScope = await request({
      operation: 'save',
      observation: absent.observation,
      secrets: { authorization: validBearer, 'x-unrelated-api-key': validRegistryKey },
    });
    expect(wrongScope.status).toBe(409);
    expect(await wrongScope.json()).toMatchObject({
      code: 'mcp_registry_credential_scope_changed',
    });
    expect(await status({ operation: 'status' })).toEqual(absent);
    const missing = await connect('missing');
    expect(missing.status).toBe('failed');
    expect(JSON.stringify(missing.result)).toContain('mcp_registry_credential_required');
    expect(f.dnsLookups).toBe(0);
    expect(f.pluginRegistryKeys).toEqual([]);

    const saved = await status({
      operation: 'save',
      observation: absent.observation,
      secrets: { 'x-fixture-api-key': wrongRegistryKey, authorization: validBearer },
    });
    expect(saved.credentialPresent).toBe(true);
    expect(f.dnsLookups).toBe(0);
    const rejected = await connect('wrong');
    expect(rejected.status).toBe('failed');
    expect(JSON.stringify(rejected.result)).toContain('mcp_registry_credential_rejected');
    expect(f.pluginRegistryKeys).toEqual([wrongRegistryKey]);
    expect(f.wire).toEqual([]);

    const rotated = await status({
      operation: 'save',
      observation: saved.observation,
      secrets: { authorization: validBearer, 'x-fixture-api-key': validRegistryKey },
    });
    expect(rotated.credentialPresent).toBe(true);
    expect((await connect('rotated')).status).toBe('succeeded');
    expect(f.wire).toContain('initialize');
    expect(f.wire).toContain('tools/list');
    expect(f.pluginRegistryKeys.slice(1)).toContain(validRegistryKey);
    expect(f.pluginRegistryKeys.slice(1).every((key) => key === validRegistryKey)).toBe(true);
    expect(f.pluginAuthorizationHeaders.every((header) => header === `Bearer ${validBearer}`)).toBe(
      true,
    );

    const requests = f.pluginRegistryKeys.length;
    const cleared = await status({ operation: 'clear', observation: rotated.observation });
    expect(cleared.credentialPresent).toBe(false);
    expect((await connect('cleared')).status).toBe('failed');
    expect(f.pluginRegistryKeys).toHaveLength(requests);
    const publicFacts = JSON.stringify([
      absent,
      saved,
      rotated,
      cleared,
      await f.query(),
      await f.store.listExecutions('a'),
      await f.store.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 'a' }),
      f.modelBodies,
    ]);
    for (const marker of [validBearer, validRegistryKey, wrongRegistryKey, privateRejection])
      expect(publicFacts).not.toContain(marker);
  } finally {
    await f.close();
  }
}, 30_000);

test('managed Registry package requires private configuration and fences the original connection grant on edits', async () => {
  const f = await fixture(false, false, false, false, false, 'registry-package');
  const pluginId = f.stdioPackage!.id;
  const serverId = managedPluginMcpServerId(pluginId, 'configured');
  const scope = {
    expectedStoreId: f.expectedStoreId,
    workspaceId: 'w',
    sessionId: 'a',
    pluginId,
    serverId,
  };
  const manage = async (input: RegistryPackageConfigurationRequest) => {
    const response = await f.registryPackageConfigurationRequest(input);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return registryPackageConfigurationResponseSchema.parse(await response.json());
  };
  const startup = `${f.ledger}.start`;
  const metadata = async () => {
    const facts = await f.query();
    return (facts.items as Json[]).map(object).find((entry) => entry.id === serverId);
  };
  const connect = (key: string) =>
    f.invoke('mcp.connect', { serverId, key }, `registry-package-connect-${key}`);
  let pid: number | undefined;
  try {
    expect(await metadata()).toMatchObject({
      id: serverId,
      transport: 'stdio',
      admitted: false,
      reason: 'mcp_registry_package_config_required',
      configDigest: null,
    });
    const blocked = await connect('missing');
    expect(blocked.status).toBe('failed');
    expect(blocked.result).toMatchObject({
      content: 'mcp_registry_package_config_required',
      details: { adapterAttempted: false },
    });
    expect(existsSync(startup)).toBe(false);

    const invalidOrigin = await f.registryPackageConfigurationRequest(
      { ...scope, operation: 'status' },
      'https://untrusted.fixture.invalid',
    );
    expect(invalidOrigin.status).toBe(403);
    const wrongWorkspace = await f.registryPackageConfigurationRequest({
      ...scope,
      workspaceId: 'other-workspace',
      operation: 'status',
    });
    expect(wrongWorkspace.status).toBe(409);
    expect(await wrongWorkspace.json()).toMatchObject({
      code: 'mcp_registry_package_config_scope_changed',
    });
    const absent = await manage({ ...scope, operation: 'status' });
    expect(absent.configured).toBe(false);
    const field = absent.fields[0];
    expect(field).toMatchObject({ name: '--mode' });
    const fieldId = field!.id;
    const configured = await manage({
      ...scope,
      operation: 'save',
      observation: absent.observation,
      values: { [fieldId]: registryPackageMode },
    });
    expect(configured.configured).toBe(true);
    const admitted = await metadata();
    expect(admitted).toMatchObject({ admitted: true, reason: null });

    f.permission('ask');
    const superseded = connect('before-edit');
    const card = await until(
      async () =>
        (
          await f.store.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 'a',
            state: 'pending',
          })
        ).interactions[0] ?? null,
    );
    expect(card.kind).toBe('approval');
    expect(existsSync(startup)).toBe(false);
    const updated = await manage({
      ...scope,
      operation: 'save',
      observation: configured.observation,
      values: { [fieldId]: registryPackageNextMode },
    });
    expect(updated.configured).toBe(true);
    expect(await metadata()).toMatchObject({
      reason: null,
      admitted: true,
    });
    expect((await metadata())!.configDigest).not.toEqual(admitted!.configDigest);
    await f.runtime.answerInteraction({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'user',
      commandId: `answer-${card.id}`,
      presentationSessionId: card.presentationSessionId,
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    expect((await superseded).status).toBe('failed');
    expect(existsSync(startup)).toBe(false);

    f.permission('allow');
    expect((await connect('current')).status).toBe('succeeded');
    const launched = JSON.parse(readFileSync(startup, 'utf8'));
    pid = launched.pid;
    expect(launched.args.slice(-3)).toEqual([
      '--',
      `${registryPackageName}@1.0.0`,
      `--mode=${registryPackageNextMode}`,
    ]);
    const wire = readFileSync(f.ledger, 'utf8');
    expect(wire).toContain('initialize');
    expect(wire).toContain('tools/list');
    f.directoryModel();
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'registry-package-directory-model',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'Show selected MCP sources' },
    });
    await f.runtime.waitForCommand('registry-package-directory-model', { timeoutMs: 5000 });
    expect(f.modelBodies).toHaveLength(2);
    expect(JSON.stringify(f.modelBodies[0])).not.toContain('local_mcp_metadata');

    const staleClear = await f.registryPackageConfigurationRequest({
      ...scope,
      operation: 'clear',
      observation: configured.observation,
    });
    expect(staleClear.status).toBe(409);
    expect(await staleClear.json()).toMatchObject({ code: 'mcp_registry_package_config_changed' });
    const cleared = await manage({
      ...scope,
      operation: 'clear',
      observation: updated.observation,
    });
    expect(cleared.configured).toBe(false);
    const current = await metadata();
    expect(current).toMatchObject({
      admitted: false,
      reason: 'mcp_registry_package_config_required',
    });
    const rejected = await connect('after-clear');
    expect(rejected.result).toMatchObject({ content: 'mcp_registry_package_config_required' });
    expect(readFileSync(f.ledger, 'utf8')).toBe(wire);
    const publicFacts = JSON.stringify([
      card,
      current,
      await f.store.listExecutions('a'),
      await f.store.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 'a' }),
      f.modelBodies,
    ]);
    for (const value of [registryPackageMode, registryPackageNextMode])
      expect(publicFacts).not.toContain(value);
  } finally {
    await f.close();
    if (pid) expect(() => process.kill(pid!, 0)).toThrow();
  }
}, 45_000);

test('managed STDIO starts an approved installed snapshot only on connection', async () => {
  const f = await fixture(false, false, false, false, false, 'stdio');
  const serverId = managedPluginMcpServerId(f.stdioPackage!.id, 'local');
  const startup = `${f.ledger}.start`;
  let pid: number | undefined;
  const readiness = async () =>
    f.sources.readyPluginMcp(
      f.expectedStoreId,
      (await f.store.getWorkspace('w'))!,
      new AbortController().signal,
    );
  const metadata = async () => {
    const facts = await f.query();
    return {
      readSet: facts.readSet!,
      server: (facts.items as Json[]).map(object).find(({ id }) => id === serverId),
    };
  };
  try {
    expect((await metadata()).server).toMatchObject({
      id: serverId,
      transport: 'stdio',
      admitted: true,
      reason: null,
    });
    expect(existsSync(f.pluginData!)).toBe(false);
    expect(await readiness()).toEqual([]);
    for (const decision of ['rejected', 'approved'] as const) {
      const pending = f.invoke(
        'mcp.source.approve',
        {
          serverId,
          expectedReadSet: (await metadata()).readSet,
        },
        `managed-stdio-${decision}`,
      );
      const card = await answer(f, decision, () => expect(existsSync(startup)).toBe(false));
      expect(card.request).toMatchObject({
        server: { transport: 'stdio' },
        managedPlugin: { pluginId: f.stdioPackage!.id, revision: f.stdioSource!.revision },
      });
      expect(JSON.stringify(card.request)).not.toContain(f.pluginRoot!);
      expect((await pending).status).toBe('succeeded');
      expect(existsSync(f.pluginData!)).toBe(false);
      if (decision === 'rejected') {
        const denied = await f.invoke(
          'mcp.connect',
          { serverId, key: 'rejected' },
          'managed-stdio-denied',
        );
        expect(denied.status).toBe('failed');
        expect(existsSync(startup)).toBe(false);
      }
    }
    const unexpected = join(f.pluginRoot!, 'unexpected.txt');
    writeFileSync(unexpected, 'modified snapshot');
    const tainted = await f.invoke(
      'mcp.connect',
      { serverId, key: 'tainted' },
      'managed-stdio-tainted',
    );
    expect(tainted.status).toBe('failed');
    expect(existsSync(f.pluginData!)).toBe(false);
    rmSync(unexpected);

    const connected = await f.invoke(
      'mcp.connect',
      { serverId, key: 'valid' },
      'managed-stdio-connect',
    );
    expect(connected.status).toBe('succeeded');
    const started = JSON.parse(readFileSync(startup, 'utf8'));
    pid = started.pid;
    expect(started).toMatchObject({
      root: f.pluginRoot!,
      data: f.pluginData!,
      fixture: f.pluginData!,
      literal: `\${UNEXPANDED}`,
    });
    expect(realpathSync.native(started.cwd)).toBe(f.pluginRoot!);
    const wire = readFileSync(f.ledger, 'utf8');
    expect(wire).toContain('initialize');
    expect(wire).toContain('tools/list');
    expect(await readiness()).toEqual([serverId]);
    const { id, source, revision } = f.stdioPackage!;
    if (process.platform === 'win32') {
      // The connected server holds its working directory open on Windows.
      expect(() => f.packagedStdio!.remove(id)).toThrow('plugin_files_in_use');
      expect(f.packagedStdio!.list('w')).toEqual([f.stdioPackage!]);
      await f.lifecycle.close();
    }
    f.packagedStdio!.update(
      {
        source,
        revision: '4'.repeat(40),
        files: new Map(
          ['plugin.json', 'mcp.json', 'server.ts'].map((path) => [
            path,
            readFileSync(join(f.pluginRoot!, path)),
          ]),
        ),
      },
      id,
      revision,
      'w',
    );
    expect((await metadata()).server).toMatchObject({
      admitted: true,
      reason: null,
    });
    expect(f.packagedStdio!.mcpSources('w')[0]?.stdio?.env?.PLUGIN_DATA).toBe(f.pluginData!);
    expect(await readiness()).toEqual([]);
    expect(() => f.packagedStdio!.prepareStdio('w', f.stdioSource!, serverId)).toThrow(
      'plugin_mcp_source_unavailable',
    );
    f.packagedStdio!.remove(f.stdioPackage!.id);
    expect((await metadata()).server).toBeUndefined();
    const removed = await f.invoke(
      'mcp.connect',
      { serverId, key: 'removed' },
      'managed-stdio-removed',
    );
    expect(removed.status).toBe('failed');
    expect(readFileSync(f.ledger, 'utf8')).toBe(wire);
  } finally {
    await f.close();
    if (pid) expect(() => process.kill(pid!, 0)).toThrow();
  }
}, 45000);

for (const modern of [false, true])
  test(`default native management offers implicitly enabled managed MCP only within explicit selection ceilings (${modern ? 'modern' : 'legacy'})`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-managed-mcp-management-')));
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
    privateDirectory(profile.profilePath);
    const configPath = join(profile.profilePath, 'config.jsonc');
    privateDirectory(join(workspace, '.kite-code'));
    const workspaceConfigPath = join(workspace, '.kite-code', 'kite-code.jsonc');
    const tls = managedPluginCertificate(root);
    const wire: string[] = [];
    const uri = 'skill://example/summary/SKILL.md';
    const text =
      '---\nname: summary\ndescription: Summarize reports\n---\n# Summary\nRead this document.';
    const skill = {
      uri,
      frontmatter: { name: 'summary', description: 'Summarize reports' },
      resources: [
        {
          uri,
          digest: `sha256:${createHash('sha256').update(text).digest('hex')}`,
          size: Buffer.byteLength(text),
        },
      ],
    };
    const remote = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      tls,
      async fetch(request) {
        if (request.method !== 'POST') return new Response(null, { status: 405 });
        const rpc = (await request.json()) as { id?: number; method: string };
        if (rpc.id === undefined) return new Response(null, { status: 202 });
        wire.push(rpc.method);
        if (modern) {
          expect(request.headers.get('mcp-protocol-version')).toBe('2026-07-28');
          expect(request.headers.get('mcp-method')).toBe(rpc.method);
          const results: Record<string, object> = {
            'server/discover': {
              supportedVersions: ['2026-07-28'],
              capabilities: {
                tools: {},
                resources: {},
                extensions: { 'io.modelcontextprotocol/skills': {} },
              },
            },
            'tools/list': {
              tools: [
                {
                  name: 'list_reports',
                  description: 'List your reports',
                  inputSchema: { type: 'object' },
                  annotations: { readOnlyHint: true },
                },
              ],
            },
            'skills/list': { skills: [skill] },
            'skills/get': { skill },
            'resources/read': { contents: [{ uri, text, mimeType: 'text/markdown' }] },
          };
          if (!results[rpc.method]) throw Error('unexpected RPC');
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              resultType: 'complete',
              ttlMs: 0,
              cacheScope: 'private',
              ...results[rpc.method],
            },
          });
        }
        if (rpc.method === 'server/discover')
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            error: { code: -32601, message: 'Method not found' },
          });
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result:
            rpc.method === 'initialize'
              ? {
                  protocolVersion: '2024-11-05',
                  serverInfo: { name: 'owned', version: '1' },
                  capabilities: { tools: {} },
                }
              : { tools: [] },
        });
      },
    });
    const config = {
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: 'http://127.0.0.1:9/v1',
          credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
          models: { local: {} },
        },
      },
    };
    let service: Awaited<ReturnType<typeof startService>> | undefined;
    try {
      const installed = createAgentPluginStore(profile.profilePath).install(
        {
          source: 'example/managed-mcp',
          revision: '2'.repeat(40),
          files: new Map([
            [
              'plugin.json',
              Buffer.from(
                JSON.stringify({
                  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
                  name: 'managed-mcp',
                }),
              ),
            ],
            [
              'mcp.json',
              Buffer.from(
                JSON.stringify({
                  $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
                  mcpServers: {
                    managed: {
                      type: 'streamable-http',
                      url: `https://owned.fixture.invalid:${remote.port}/mcp`,
                    },
                  },
                }),
              ),
            ],
          ]),
        },
        'w',
      );
      const serverId = managedPluginMcpServerId(installed.id, 'managed');
      writeFileSync(configPath, JSON.stringify(config));
      const host = createDefaultProcessConfiguration({
        userConfigurationPath: configPath,
        profile,
        observerSubjectId: 'user',
        credentialBackend: createTemporaryCredentialBackend(),
        mcpSources: {
          http: {
            allowLoopbackForTests: true,
            trustedTestCertificate: tls.cert,
            resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
          },
        },
      });
      const store = await openSqliteStore(profile);
      const expectedStoreId = (await store.getMetadata()).storeId;
      const runtime = createRuntime({
        store,
        artifacts: createArtifactStore({ profile, store }),
        permissions: host.permissions!,
        extensions: host.extensions,
        supportsExtensionInputs: host.supportsExtensionInputs,
        resolveRunConfiguration: host.resolveRunConfiguration,
        resolveRecoveryRunConfiguration: host.resolveRecoveryRunConfiguration,
      });
      const permissionManagement = host.permissionManagement?.(runtime);
      const serverProfile = {
        dataRoot: profile.dataRoot,
        name: profile.profile,
        accessKey: profile.profileAccessKey,
      };
      service = await startService({
        runtime,
        profile: serverProfile,
        buildId: 'managed-mcp-management',
        permissionManagement,
        pluginCatalogue: host.pluginCatalogue,
        readyPluginMcp: host.readyPluginMcp,
        subjectId: 'user',
      });
      const client = createClient({
        endpoint: service.endpoint,
        token: service.bootstrap.token,
        bootstrap: service.bootstrap,
        expected: {
          profile: serverProfile,
          apiMajor: 1,
          requiredCapabilities: ['commands', 'interactions', 'extension_queries'],
        },
      });
      await client.connect();
      await client.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'owned',
        rootUri: pathToFileURL(workspace).href,
      });
      await client.createSession({
        expectedStoreId,
        commandId: 'create',
        sessionId: 's',
        workspaceId: 'w',
        title: 'managed MCP',
      });
      await initializeLivePermissionFixture({
        runtime,
        profile,
        expectedStoreId,
        subjectId: 'user',
        sessionId: 's',
        workspaceId: 'w',
        mode: 'full',
        trusted: true,
      });
      const sources = async () =>
        decodeMcpSourcesPage(
          await client.queryExtension('s', 'builtin.mcp.sources', 'mcp.sources', {}),
        );
      expect((await sources()).items.find(({ id }) => id === serverId)).toMatchObject({
        admitted: true,
        reason: null,
      });
      expect(wire).toEqual([]);
      for (const [user, project, available] of [
        [config, null, true],
        [{ ...config, agent: { mcp: { mode: 'none' } } }, null, false],
        [config, { agent: { mcp: { mode: 'none' } } }, false],
        [config, { agent: { mcp: { mode: 'selected', include: ['managed'] } } }, true],
      ] as const) {
        writeFileSync(configPath, JSON.stringify(user));
        if (project) writeFileSync(workspaceConfigPath, JSON.stringify(project));
        else rmSync(workspaceConfigPath, { force: true });
        const state = decodeMcpManagementSnapshot(
          await client.queryExtension('s', 'builtin.mcp.management', 'mcp.servers', {}),
        );
        expect(state.items.find(({ id }) => id === serverId)).toMatchObject({
          admitted: true,
          selected: available,
          available,
          reason: available ? null : 'mcp_server_not_selected',
        });
      }
      expect(wire).toEqual([]);
      rmSync(workspaceConfigPath, { force: true });
      await client.invokeExtension('s', {
        kind: 'extension.invoke',
        expectedStoreId,
        commandId: 'connect',
        extensionId: 'builtin.mcp',
        actionId: 'mcp.connect',
        definitionVersion: '1',
        input: { serverId, key: 'default-managed-source' },
      });
      await runtime.waitForCommand('connect', { timeoutMs: 5000 });
      expect(
        (await store.listExecutions('s')).find((row) => row.originCommandId === 'connect')?.status,
      ).toBe('succeeded');
      const discovery = modern
        ? ['server/discover', 'tools/list']
        : ['server/discover', 'initialize', 'tools/list'];
      expect(wire).toEqual(discovery);
      const inspect = async (query: object, overrides: object = {}, origin = false) =>
        fetch(new URL(pluginCataloguePath, service!.endpoint), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${service!.bootstrap.token}`,
            'Content-Type': 'application/json',
            ...(origin ? { Origin: 'https://untrusted.example' } : {}),
          },
          body: JSON.stringify({
            expectedStoreId,
            sessionId: 's',
            workspaceId: 'w',
            serverId,
            pluginId: installed.id,
            query,
            ...overrides,
          }),
        });
      expect((await inspect({ operation: 'tools' }, {}, true)).status).toBe(403);
      expect((await inspect({ operation: 'tools' }, { workspaceId: 'other' })).status).toBe(409);
      expect((await inspect({ operation: 'tools', uri })).status).toBe(400);
      const response = await inspect({ operation: 'tools' });
      expect(response.status).toBe(200);
      const tools = pluginCatalogueResponse.parse(await response.json());
      if (tools.kind !== 'tools' || !tools.snapshot) throw Error('no live tools');
      expect(tools.supportsSkills).toBe(modern);
      await client.createSession({
        expectedStoreId,
        commandId: 'create-second',
        sessionId: 'second',
        workspaceId: 'w',
        title: 'Second',
      });
      const reused = await inspect({ operation: 'tools' }, { sessionId: 'second' });
      expect(reused.status).toBe(200);
      expect(pluginCatalogueResponse.parse(await reused.json())).toEqual(tools);
      expect(await store.listExecutions('second')).toEqual([]);
      expect(wire).toEqual(discovery);
      const { snapshot } = tools;
      expect((await inspect({ operation: 'skills', snapshot: 'f'.repeat(64) })).status).toBe(409);
      if (modern) {
        expect(tools.tools).toEqual([
          { name: 'list_reports', description: 'List your reports', access: 'read' },
        ]);
        const listing = pluginCatalogueResponse.parse(
          await (await inspect({ operation: 'skills', snapshot })).json(),
        );
        if (listing.kind !== 'skills') throw Error('missing skills');
        const skillId = listing.skills[0]!.id;
        expect(
          (await inspect({ operation: 'skill', snapshot, skillId, uri: 'file:///anywhere' }))
            .status,
        ).toBe(400);
        expect(
          (await inspect({ operation: 'skill', snapshot, skillId: 'f'.repeat(64) })).status,
        ).toBe(409);
        const result = pluginCatalogueResponse.parse(
          await (await inspect({ operation: 'skill', snapshot, skillId })).json(),
        );
        expect(result).toMatchObject({
          kind: 'skill',
          verified: true,
          body: expect.stringContaining('# Summary'),
        });
        expect(wire).toEqual([...discovery, 'skills/list', 'skills/get', 'resources/read']);
      } else {
        expect(tools.tools).toEqual([]);
        expect((await inspect({ operation: 'skills', snapshot })).status).toBe(409);
        expect(wire).toEqual(discovery);
      }
    } finally {
      try {
        await service?.close();
      } finally {
        remote.stop(true);
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, 30000);

test('actual reject and source drift after accepted approval are independent zero-wire outcomes', async () => {
  for (const mode of ['rejected', 'drift']) {
    const f = await fixture(true);
    try {
      const metadata = await f.query(),
        server = object((metadata.items as Json[])[0]);
      const pending = f.invoke(
        'mcp.source.approve',
        { serverId: server.id!, expectedReadSet: metadata.readSet! },
        `approve-${mode}`,
      );
      await answer(
        f,
        mode === 'rejected' ? 'rejected' : 'approved',
        mode === 'drift'
          ? () =>
              writeFileSync(
                f.projectPath,
                JSON.stringify({ mcpServers: { local: { ...f.raw, unknown: { changed: true } } } }),
              )
          : undefined,
      );
      const execution = await pending;
      expect(execution.status).toBe(mode === 'rejected' ? 'succeeded' : 'failed');
      expect(f.wire).toEqual([]);
      expect(f.lookups).toBe(0);
      if (mode === 'rejected')
        expect(object(((await f.query()).items as Json[])[0]).reason).toBe(
          'mcp_project_approval_rejected',
        );
    } finally {
      await f.close();
    }
  }
});

test.each([
  'valid',
  'missing',
  'wrong',
] as const)('bound static bearer %s uses the scoped vault and redacts public connection results', async (state) => {
  const f = await fixture(false, true);
  try {
    let metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    expect(server.admitted).toBe(false);
    expect(server.reason).toBe('mcp_credential_binding_required');
    expect(JSON.stringify(metadata).includes(f.credential.id)).toBe(false);
    expect(f.lookups).toBe(0);
    const pending = f.invoke(
      'mcp.credential.bind',
      { serverId: server.id!, expectedReadSet: metadata.readSet!, expiresAt: Date.now() + 60000 },
      'bind-credential',
    );
    const card = await answer(f, 'bind');
    const bound = await pending;
    expect(bound.status).toBe('succeeded');
    expect(readFileSync(join(f.profile.profilePath, 'mcp-auth-bindings.json'), 'utf8')).toContain(
      card.id,
    );
    metadata = await f.query();
    server = object((metadata.items as Json[])[0]);
    expect(server.admitted).toBe(true);
    expect(f.lookups).toBe(0);
    expect(f.wire).toEqual([]);
    if (state !== 'valid') await f.setCredential(state === 'wrong' ? wrongBearer : null);
    const connected = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'auth' },
      'connect-auth',
    );
    expect(f.lookups).toBeGreaterThan(0);
    expect(f.bearerRejections).toEqual(state === 'wrong' ? ['wrong'] : []);
    if (state === 'valid') {
      expect(connected.status).toBe('succeeded');
      expect(f.wire).toContain('initialize');
      expect(f.wire).toContain('tools/list');
    } else {
      expect(connected.status).toBe('failed');
      expect(f.wire).toEqual([]);
    }
    const publicFacts = JSON.stringify([
      await f.client.getCommand('connect-auth'),
      await f.client.getExecution(connected.id),
      await f.client.queryExtension('a', 'builtin.mcp', 'mcp.catalogue', {}),
      await f.query(),
    ]);
    expect(
      [validBearer, wrongBearer, privateRejection].some((privateValue) =>
        publicFacts.includes(privateValue),
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test.each([
  'mcp_http_dns_unavailable',
  'mcp_http_destination_denied',
] as const)('managed HTTP reports %s when the original Job proves no transport opened', async (code) => {
  const f = await fixture(false, false, false, false, false, true);
  const serverId = managedPluginMcpServerId(managedFixturePluginId, 'local');
  const privateLookupError = 'fixture-resolver-private-diagnostic';
  const reserved = '192.0.2.33';
  f.controlDns(async () => {
    if (code === 'mcp_http_dns_unavailable') throw Error(privateLookupError);
    return [{ address: reserved, family: 4 }];
  });
  try {
    const approval = f.invoke(
      'mcp.source.approve',
      { serverId, expectedReadSet: (await f.query()).readSet! },
      'prewire-source-approval',
    );
    await answer(f, 'approved');
    expect((await approval).status).toBe('succeeded');
    expect(f.dnsLookups).toBe(0);
    const input = { serverId, key: 'prewire-denied' };
    const attempt = await f.invoke('mcp.connect', input, 'prewire-connect');
    expect(attempt.status).toBe('failed');
    expect(attempt.result).toMatchObject({ outcome: 'failed', content: code });
    const jobId = String(object(object(object(attempt.result).details).operationRef).executionId);
    const job = await until(async () => {
      const value = await f.store.getExecution(jobId);
      return value?.status === 'failed' || value?.status === 'outcome_unknown' ? value : null;
    });
    expect(job).toMatchObject({
      status: 'failed',
      parentExecutionId: attempt.id,
      result: {
        outcome: 'failed',
        content: code,
        details: { transportStopped: true, remoteToolStopConfirmed: false },
      },
    });
    const response = await f.client.queryExtension('a', 'builtin.mcp', 'mcp.connection', {
      executionId: attempt.id,
      ...input,
    });
    const receipt = decodeMcpConnectionFact(response);
    expect(receipt).toMatchObject({
      phase: 'failed',
      reason: 'mcp_connection_not_established',
      live: false,
      connection: { id: jobId, status: 'failed' },
    });
    expect(f.dnsLookups).toBe(1);
    expect(f.pluginAuthorizationHeaders).toEqual([]);
    expect(f.modelBodies).toEqual([]);
    expect(JSON.stringify([response, attempt.result, job.result])).not.toContain(
      privateLookupError,
    );
    expect(JSON.stringify([response, attempt.result, job.result])).not.toContain(reserved);
  } finally {
    await f.close();
  }
}, 20_000);

test('source drift after real DNS admission blocks socket and preserves unknown original connection Job', async () => {
  const f = await fixture(false, false, true);
  const unknown = true;
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    f.afterDns(() =>
      writeFileSync(
        f.userPath,
        JSON.stringify({ mcpServers: { local: { ...f.raw, unknown: { drift: 'after-dns' } } } }),
      ),
    );
    const connected = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'dns-drift' },
      'connect-dns-drift',
    );
    expect(connected.status).toBe('failed');
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    const all = await f.store.listExecutions('a');
    console.log('DNS first execution snapshot', JSON.stringify(all));
    const job = all.find((e) => e.definitionId === 'mcp.source.connection')!;
    expect(job.status).toBe('outcome_unknown');
    expect(job.rootWorkCommandId).toBe('connect-dns-drift');
    expect(job.originCommandId).toBe(
      String(object(object(object(connected.result).details).operationRef).commandId),
    );
    expect(object(job.input).parentExecutionId).toBe(connected.id);
    console.log(
      'source DNS drift original unknown facts',
      JSON.stringify({ job, command: await f.runtime.getCommand('connect-dns-drift') }),
    );
  } finally {
    await f.close(unknown);
  }
});

test('source drift during actual vault lookup blocks socket after credentials resolve; original handle cleanup remains supervised', async () => {
  const f = await fixture(false, true);
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    const binding = f.invoke(
      'mcp.credential.bind',
      { serverId: server.id!, expectedReadSet: metadata.readSet!, expiresAt: Date.now() + 60000 },
      'bind-lookup-drift',
    );
    await answer(f, 'bind');
    expect((await binding).status).toBe('succeeded');
    f.beforeLookup(() =>
      writeFileSync(
        f.userPath,
        JSON.stringify({ mcpServers: { local: { ...f.raw, unknown: { drift: 'after-vault' } } } }),
      ),
    );
    const connected = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'vault-drift' },
      'connect-vault-drift',
    );
    expect(connected.status).toBe('failed');
    expect(f.lookups).toBeGreaterThan(0);
    expect(f.wire).toEqual([]);
    const old = await f.lifecycle.readStepCapabilities({
      command: { originStoreId: f.expectedStoreId },
      session: { id: 'a' },
    });
    expect(old.toolIds).toEqual([]);
  } finally {
    await f.close();
  }
});

test('owned stdio source uses qualified guardian asset and original scoped ordinary Job; cached Query does not reconnect', async () => {
  const f = await fixture(false, false, false, true);
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    expect(server.admitted).toBe(true);
    const connected = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'stdio' },
      'connect-stdio-source',
    );
    expect(connected.status).toBe('succeeded');
    const ledger = readFileSync(f.ledger, 'utf8');
    expect(ledger).toContain('initialize');
    expect(ledger).toContain('tools/list');
    const record = (await f.store.getExtensionRecord({
      sessionId: 'a',
      extensionId: 'builtin.mcp',
      key: `connection/${server.id}/stdio`,
    }))!;
    const value = object(record.value),
      operation = object(value.operationRef);
    const job = (await f.store.getExecution(String(operation.executionId)))!;
    expect(job.definitionId).toBe('mcp.source.connection');
    expect(job.definitionVersion).toBe('1');
    expect(job.parentExecutionId).toBe(connected.id);
    expect(JSON.stringify(job.input)).not.toContain(process.execPath);
    expect(JSON.stringify(job.input)).not.toContain(f.workspace);
    const cached = await f.client.queryExtension('a', 'builtin.mcp', 'mcp.catalogue', {});
    expect(JSON.stringify(cached)).toContain(String(server.id));
    expect(readFileSync(f.ledger, 'utf8')).toBe(ledger);
    expect(f.lookups).toBe(0);
    const binding = {
      serverId: server.id!,
      connectionKey: 'stdio',
      configDigest: value.configDigest!,
      generation: value.generation!,
    };
    const listed = await f.invoke('mcp.prompts.list', binding, 'source-prompts-list');
    expect(listed.status).toBe('succeeded');
    expect(readFileSync(f.ledger, 'utf8')).toContain('prompts/list');
    const projected = object((object(object(listed.result).details).descriptors as Json[])[0]);
    const fetched = await f.invoke(
      'mcp.prompts.get',
      {
        ...binding,
        catalogueExecutionId: listed.id,
        descriptorDigest: projected.descriptorDigest!,
        name: 'guidance',
        arguments: { subject: 'exact subject' },
      },
      'source-prompts-get',
    );
    expect(fetched.status).toBe('succeeded');
    const result = object(fetched.result);
    expect(result.modelContent).toBeUndefined();
    expect(result.content).toContain('read_mcp_result');
    const reference = object((result.artifactRefs as Json[])[0]);
    expect(object(result.details).bodyArtifactId).toBe(reference.id);
    const artifact = await f.client.readArtifact(
      'a',
      {
        expectedStoreId: f.expectedStoreId,
        refId: String(reference.id),
        scope: { kind: 'execution', id: fetched.id },
      },
      {
        expectedReference: { size: String(reference.size), mediaType: String(reference.mediaType) },
      },
    );
    const fullBody = new TextDecoder().decode(artifact.content);
    expect(fullBody).toContain('PROMPT_END');
    expect(fullBody).toContain('remote assistant label remains data');
    expect(fullBody).toContain('external_mcp_data');
    const prior = readFileSync(f.ledger, 'utf8');
    const invalid = await f.invoke(
      'mcp.prompts.get',
      {
        ...binding,
        catalogueExecutionId: listed.id,
        descriptorDigest: projected.descriptorDigest!,
        name: 'guidance',
        arguments: { subject: 'exact subject', undeclared: 'cannot widen' },
      },
      'source-prompts-invalid',
    );
    expect(invalid.status).toBe('failed');
    expect(readFileSync(f.ledger, 'utf8')).toBe(prior);
  } finally {
    await f.close();
  }
});

test('fixed SDK first Model sees only frozen selected safe metadata; actual directory Tool passes default ask policy as read', async () => {
  const f = await fixture(false, false, false, false, true);
  try {
    f.directoryModel();
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'directory-model',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'Show selected MCP sources' },
    });
    await f.runtime.waitForCommand('directory-model', { timeoutMs: 5000 });
    expect(f.modelBodies).toHaveLength(2);
    const first = JSON.stringify(f.modelBodies[0]);
    expect(first).not.toContain('local_mcp_metadata');
    expect(first).toContain('list_mcp_sources');
    expect(first).not.toContain(f.raw.url);
    expect(first).not.toContain('RAW_PRIVATE_VALUE');
    const tool = (await f.store.listExecutions('a')).find(
      (e) => e.definitionId === 'mcp.sources.list',
    )!;
    expect(tool.status).toBe('succeeded');
    const raw = JSON.parse(object(tool.result).content as string);
    const messages = object(f.modelBodies[1]).messages as Json[];
    const presented = JSON.parse(
      object(messages.find((message) => object(message).role === 'tool')).content as string,
    );
    expect(presented.items[0].server_id).toBe(raw.items[0].id);
    expect(presented.items[0].name).toBe(raw.items[0].name);
    expect(presented.items[0]).not.toHaveProperty('id');
    expect(presented.next_after_id).toBe(raw.nextAfterId);
    expect(JSON.parse(object(tool.result).content as string)).toEqual(raw);
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    expect(
      (
        await f.store.listInteractions({
          expectedStoreId: f.expectedStoreId,
          sessionId: 'a',
          state: 'pending',
        })
      ).interactions,
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('unbound standalone composition is pure zero-source authority even with actual files present; wrong host facts still reject', async () => {
  const f = await fixture();
  try {
    let hosts = 0,
      vault = 0;
    const unbound = createMcpSourceConfiguration({
      profile: f.profile,
      userRoot: f.profile.profilePath,
      runtime: () => {
        hosts++;
        throw Error('host-unbound');
      },
      credentialVault: {
        async resolve() {
          vault++;
          throw Error('no-vault');
        },
      },
    });
    const facts = {
      command: { originStoreId: f.expectedStoreId, sessionId: 'a' },
      session: { id: 'a', workspaceId: 'w' },
      workspace: { id: 'w' },
    };
    const selected = unbound.unboundSelection(facts, {
      present: true,
      configurations: [{ id: 'mcp-' + 'a'.repeat(64) }],
    });
    expect(selected.snapshot).toMatchObject({
      servers: [],
      readSet: null,
      selection: { present: true, serverIds: [] },
    });
    expect(hosts).toBe(0);
    expect(vault).toBe(0);
    expect(f.wire).toEqual([]);
    expect(() =>
      unbound.unboundSelection({ ...facts, command: { ...facts.command, sessionId: 'other' } }),
    ).toThrow('mcp_source_scope_invalid');
  } finally {
    await f.close();
  }
});

test('schema-valid saved approval cannot self-report original accepted decision authority', async () => {
  const f = await fixture(true);
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    const pending = f.invoke(
      'mcp.source.approve',
      { serverId: server.id!, expectedReadSet: metadata.readSet! },
      'approve-original',
    );
    await answer(f, 'approved');
    expect((await pending).status).toBe('succeeded');
    const path = join(f.profile.profilePath, 'mcp-approvals.json'),
      saved = JSON.parse(readFileSync(path, 'utf8'));
    const key = Object.keys(saved.records)[0]!;
    saved.records[key].proof.interactionId = 'forged-but-well-formed';
    saved.records[key].proof.decisionId =
      'forged-but-well-formed@' + saved.records[key].proof.acceptedRevision;
    writeFileSync(path, JSON.stringify(saved));
    expect(object(((await f.query()).items as Json[])[0]).admitted).toBe(true); // File schema admission is not a Tool grant.
    const failed = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'forged' },
      'connect-forged-proof',
    );
    expect(failed.status).toBe('failed');
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    expect(
      (await f.store.listExecutions('a')).filter((e) => e.definitionId === 'mcp.source.connection'),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('model directory returns a typed pending workspace source without selecting or connecting it', async () => {
  const f = await fixture(true, false, false, false, true);
  try {
    f.directoryModel();
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'pending-project-directory',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'Show current MCP sources' },
    });
    await f.runtime.waitForCommand('pending-project-directory', { timeoutMs: 5000 });
    const metadata = await f.query();
    const workspace = (metadata.items as Json[]).find(
      (item) => object(object(item).source).kind === 'workspace',
    );
    const executions = await f.store.listExecutions('a');
    const tool = executions.find((item) => item.definitionId === 'mcp.sources.list')!;
    expect(tool.status).toBe('succeeded');
    const payload = JSON.parse(String(object(tool.result).content));
    expect(payload.items).toContainEqual({
      id: object(workspace).id,
      name: 'local',
      connected: false,
      availability: 'needs_source_approval',
      source_scope: 'workspace',
    });
    expect(JSON.stringify(f.modelBodies[1])).toContain('needs_source_approval');
    expect(JSON.stringify(f.modelBodies[1])).not.toContain(f.raw.url);
    expect(executions.some((item) => item.definitionId === 'mcp.source.connection')).toBe(false);
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
  } finally {
    await f.close();
  }
});

test('old Run source capture refuses local directory drift; next Run captures changed source without changing old projection', async () => {
  const f = await fixture(false, false, false, false, true);
  try {
    const before = await f.query(),
      oldDigest = object((before.items as Json[])[0]).rawEntryDigest;
    let changed = false;
    f.directoryModel(() => {
      if (changed) return;
      changed = true;
      writeFileSync(
        f.userPath,
        JSON.stringify({ mcpServers: { local: { ...f.raw, unknown: { newRun: true } } } }),
      );
    });
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'old-source-run',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'Read source' },
    });
    await f.runtime.waitForCommand('old-source-run', { timeoutMs: 5000 });
    const old = (await f.store.listExecutions('a')).find(
      (e) => e.definitionId === 'mcp.sources.list' && e.rootWorkCommandId === 'old-source-run',
    )!;
    expect(old.status).toBe('failed');
    expect(object(old.result).content).toBe('mcp_source_stale');
    const oldRun = (await f.runtime.getRun(old.runId!))!;
    expect(JSON.stringify(oldRun.configuration)).toContain(String(oldDigest));
    f.directoryModel();
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'new-source-run',
      subjectId: 'user',
      request: { kind: 'run.start', content: '新任务：Read new source' },
    });
    const applied = await f.runtime.waitForCommand('new-source-run', { timeoutMs: 5000 });
    const receipt = applied.receipt as { runId: string };
    const appliedRun = (await f.runtime.getRun(receipt.runId))!;
    expect(appliedRun.originCommandId).toBe(applied.id);
    expect(appliedRun.rootWorkCommandId).toBe('new-source-run');
    const next = (await f.store.listExecutions('a')).find(
      (e) => e.definitionId === 'mcp.sources.list' && e.rootWorkCommandId === 'new-source-run',
    )!;
    expect(next.status).toBe('succeeded');
    expect(next.runId).toBe(appliedRun.id);
    expect(next.runId).not.toBe(old.runId);
    expect((await f.runtime.getRun(old.runId!))!.configuration).toEqual(oldRun.configuration);
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
  } finally {
    await f.close();
  }
});

test('unrelated fixed Model completes with malformed source and zero selected source dependencies', async () => {
  const f = await fixture(false, false, false, false, true);
  try {
    writeFileSync(f.userPath, '{ malformed private source');
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'plain-model',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'Ordinary task without MCP' },
    });
    await f.runtime.waitForCommand('plain-model', { timeoutMs: 5000 });
    expect(f.modelBodies).toHaveLength(1);
    const model = (await f.store.listExecutions('a')).find((e) => e.kind === 'model')!;
    expect(model.status).toBe('succeeded');
    const run = (await f.runtime.getRun(model.runId!))!,
      snapshot = object(object(run.configuration).snapshot),
      selected = object(object(snapshot.mcp).sources);
    expect(selected.servers).toEqual([]);
    expect(selected.readSet).toBe(null);
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
  } finally {
    await f.close();
  }
});

test('source connection Job has independent deny and Ask; approved grant cannot override captured source drift before port IO', async () => {
  for (const mode of ['deny', 'ask'] as const) {
    const f = await fixture();
    try {
      const metadata = await f.query(),
        server = object((metadata.items as Json[])[0]);
      f.permission(mode);
      const pending = f.invoke(
        'mcp.connect',
        { serverId: server.id!, key: mode },
        `source-job-${mode}`,
      );
      if (mode === 'ask') {
        const card = await until(
          async () =>
            (
              await f.store.listInteractions({
                expectedStoreId: f.expectedStoreId,
                sessionId: 'a',
                state: 'pending',
              })
            ).interactions[0] ?? null,
        );
        expect(card.kind).toBe('approval');
        expect(f.wire).toEqual([]);
        expect(f.lookups).toBe(0);
        writeFileSync(
          f.userPath,
          JSON.stringify({
            mcpServers: { local: { ...f.raw, unknown: { changedDuringGrant: true } } },
          }),
        );
        await f.runtime.answerInteraction({
          expectedStoreId: f.expectedStoreId,
          subjectId: 'user',
          commandId: `grant-${card.id}`,
          presentationSessionId: card.presentationSessionId,
          interactionId: card.id,
          expectedRevision: card.revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      }
      const failed = await pending;
      expect(failed.status).toBe('failed');
      expect(f.wire).toEqual([]);
      expect(f.lookups).toBe(0);
      const job = (await f.store.listExecutions('a')).find(
        (e) => e.definitionId === 'mcp.source.connection',
      )!;
      expect(job.status).toBe('failed');
      expect(
        (await f.store.listExecutions('a')).filter((e) => e.status === 'outcome_unknown'),
      ).toEqual([]);
    } finally {
      await f.close();
    }
  }
});

test('supported macOS ancestor alias binds actual canonical source root while final Workspace symlink rejects locally', async () => {
  const f = await fixture();
  try {
    const canonical = await f.query();
    const alias = f.workspace.startsWith('/private/var/')
      ? f.workspace.replace('/private/var/', '/var/')
      : f.workspace;
    await f.runtime.createWorkspace({
      expectedStoreId: f.expectedStoreId,
      id: 'alias-w',
      name: 'owned alias',
      rootUri: pathToFileURL(`${alias}/`).href,
    });
    await f.runtime.createSession({
      expectedStoreId: f.expectedStoreId,
      commandId: 'create-alias',
      sessionId: 'alias-a',
      workspaceId: 'alias-w',
      subjectId: 'user',
      title: 'alias',
    });
    const metadata = object(
      (await f.client.queryExtension('alias-a', 'builtin.mcp.sources', 'mcp.sources', {}))[0]!
        .payload,
    );
    expect(object((metadata.items as Json[])[0]).admitted).toBe(true);
    expect(object(object(metadata.readSet).workspace).identity).toEqual(
      object(object(canonical.readSet).workspace).identity,
    );
    const link = join(f.root, 'workspace-symlink');
    directoryLink(f.workspace, link);
    await f.runtime.createWorkspace({
      expectedStoreId: f.expectedStoreId,
      id: 'symlink-w',
      name: 'owned final link',
      rootUri: pathToFileURL(link).href,
    });
    await f.runtime.createSession({
      expectedStoreId: f.expectedStoreId,
      commandId: 'create-symlink',
      sessionId: 'symlink-a',
      workspaceId: 'symlink-w',
      subjectId: 'user',
      title: 'symlink',
    });
    const unavailable = object(
      (await f.client.queryExtension('symlink-a', 'builtin.mcp.sources', 'mcp.sources', {}))[0]!
        .payload,
    );
    expect(unavailable).toMatchObject({
      items: [],
      readSet: null,
      errors: ['workspace_configuration_unavailable'],
    });
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
  } finally {
    await f.close();
  }
});
