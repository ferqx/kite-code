import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CompressionInput } from '@kite-ai/agent';
import { createConfigurationSnapshot, type JsonObject } from '@kite-ai/agent/config';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { createSummaryCompressor } from '../../src/compression-configuration';
import { providerSettingsFacts } from '../../src/model-providers';
import { createUserConfiguration, routeId } from '../../src/user-configuration';
import { ownedUserConfiguration } from '../fixtures/user-configuration-fixture';

function localCodex(alias = 'codex-local-owned-account') {
  return {
    discover: () => ({
      alias,
      name: 'ChatGPT / Codex（本机）',
      models: [
        { name: 'actual-codex-first', contextWindowTokens: 500000 },
        { name: 'actual-codex-second' },
      ],
      defaultModel: 'actual-codex-second',
    }),
  };
}

test('Codex discovery adds a read-only local connection without creating or copying configuration', () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-codex-configuration-'));
  try {
    const { path } = ownedUserConfiguration(root);
    const source = createUserConfiguration(path, localCodex());
    const read = source.read();
    const models = read.value.models as JsonObject[];
    expect(read.exists).toBe(false);
    expect(models.map((model) => model.model)).toEqual([
      'actual-codex-first',
      'actual-codex-second',
    ]);
    expect(read.value.modelId).toBe(models[1]!.id);
    expect(models[0]).toMatchObject({
      provider: 'codex',
      protocol: 'responses',
      baseURL: 'https://chatgpt.com/backend-api/codex',
      enabled: true,
      modelCapabilities: { contextWindowTokens: 500000 },
    });
    const sealed = createConfigurationSnapshot(read.value);
    expect(sealed.configuration.models).toHaveLength(2);
    const facts = providerSettingsFacts(read.value, sealed.configuration.models!);
    expect(facts.find((provider) => provider.id === 'codex')!.connections).toMatchObject([
      { canWrite: false, hasCredential: true, protocol: 'responses' },
    ]);
    expect(() => readFileSync(path)).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Codex preferences use the existing fields without materializing its provider or replacing a user default', () => {
  const f = fixture();
  try {
    const source = createUserConfiguration(f.path, localCodex());
    const original = source.read();
    expect(original.value.modelId).toBe(f.source.read().value.modelId);
    const models = original.value.models as JsonObject[];
    const first = models.findIndex((model) => model.model === 'actual-codex-first');
    const second = models.find((model) => model.model === 'actual-codex-second')!;
    source.update({
      ifMatch: original.etag,
      operations: [
        { kind: 'set', path: ['models', first, 'enabled'], value: false },
        { kind: 'set', path: ['models', first, 'options'], value: { reasoningEffort: 'high' } },
        { kind: 'set', path: ['modelId'], value: second.id! },
      ],
    });
    const savedText = readFileSync(f.path, 'utf8');
    const saved = JSON.parse(savedText.slice(savedText.indexOf('{')));
    expect(Object.keys(saved.providers)).toEqual(['deepseek', 'qwen', 'codex']);
    expect(saved.agent.model).toBe('codex-local-owned-account:actual-codex-second');
    expect(saved.providers.codex).toEqual({
      models: { 'actual-codex-first': { enabled: false, options: { reasoningEffort: 'high' } } },
    });
    expect(saved.providers.deepseek.credentialRef).toBe(deepKey);
    expect(savedText.startsWith('// keep user comment')).toBe(true);
    const after = source.read().value;
    expect((after.models as JsonObject[])[first]).toMatchObject({
      enabled: false,
      options: { reasoningEffort: 'high' },
    });
    expect(after.modelId).toBe(second.id);
  } finally {
    f.close();
  }
});

test('local Codex effort enters the existing preference layer and an explicit model override takes precedence', () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-codex-effort-'));
  try {
    const { path } = ownedUserConfiguration(root);
    const local = localCodex();
    const source = createUserConfiguration(path, {
      discover: () => ({ ...local.discover(), reasoningEffort: 'high' as const }),
    });
    const before = source.read();
    const models = before.value.models as JsonObject[];
    expect(models.map((model) => model.options)).toEqual([
      { reasoningEffort: 'high' },
      { reasoningEffort: 'high' },
    ]);
    expect(before.value.modelId).toBe(models[1]!.id);
    expect(() => readFileSync(path)).toThrow();
    source.update({
      ifMatch: before.etag,
      operations: [
        { kind: 'set', path: ['models', 1, 'options'], value: { reasoningEffort: 'low' } },
      ],
    });
    const after = source.read().value.models as JsonObject[];
    expect(after.map((model) => model.options)).toEqual([
      { reasoningEffort: 'high' },
      { reasoningEffort: 'low' },
    ]);
    const saved = readFileSync(path, 'utf8');
    expect(JSON.parse(saved).provider).toBeUndefined();
    expect(JSON.parse(saved).providers.codex.models['actual-codex-second'].options).toEqual({
      reasoningEffort: 'low',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Codex account changes produce distinct routes and preserve an explicit old account selection', () => {
  const f = fixture();
  try {
    let current = localCodex('codex-account-a').discover();
    const source = createUserConfiguration(f.path, { discover: () => current });
    const before = source.read();
    const selected = (before.value.models as JsonObject[]).find(
      (model) => model.provider === 'codex',
    )!;
    source.update({
      ifMatch: before.etag,
      operations: [{ kind: 'set', path: ['modelId'], value: selected.id! }],
    });
    const old = source.read();
    current = localCodex('codex-account-b').discover();
    const next = source.read();
    expect(next.etag).toBe(old.etag);
    expect(createConfigurationSnapshot(next.value).digest).not.toBe(
      createConfigurationSnapshot(old.value).digest,
    );
    expect(next.value.modelId).toBe(selected.id);
    expect((next.value.models as JsonObject[]).some((model) => model.id === selected.id)).toBe(
      false,
    );
  } finally {
    f.close();
  }
});

test('a hand-written Codex protocol cannot seal a different protocol from its actual binding', () => {
  const source = createUserConfiguration();
  for (const protocol of ['chat-completions', 'unexpected']) {
    expect(() =>
      createConfigurationSnapshot(
        source.normalize({
          providers: {
            'codex-owned-account': {
              type: 'codex',
              protocol,
              baseURL: 'https://chatgpt.com/backend-api/codex',
              models: ['actual-codex-model'],
            },
          },
        }),
      ),
    ).toThrow('invalid_configuration');
  }
});

const deepKey = 'credential:00000000-0000-0000-0000-000000000001';
const qwenKey = 'credential:00000000-0000-0000-0000-000000000002';
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-user-configuration-')));
  const { path, homeEnvironment } = ownedUserConfiguration(root);
  writeFileSync(
    path,
    '// keep user comment\n' +
      JSON.stringify(
        {
          providers: {
            deepseek: {
              type: 'deepseek',
              credentialRef: deepKey,
              models: {
                first: { options: { reasoningEffort: 'high' } },
                second: { options: { reasoningEffort: 'high' } },
              },
            },
            qwen: {
              type: 'openai-compatible',
              baseURL: 'http://127.0.0.1:1234/v1',
              credentialRef: qwenKey,
              models: {
                other: {
                  contextWindowTokens: 128000,
                  maxOutputTokens: 2000,
                  options: { temperature: 0.3 },
                },
              },
            },
          },
          agent: { model: 'deepseek:first' },
          ui: { theme: 'dark' },
        },
        null,
        2,
      ),
    { mode: 0o600 },
  );
  return {
    root,
    path,
    homeEnvironment,
    source: createUserConfiguration(path),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}
test('one user file projects existing provider aliases and selection without exposing inline credentials', () => {
  const f = fixture();
  try {
    expect(createUserConfiguration().path).toBe(join(homedir(), '.kite-code', 'kite-code.jsonc'));
    const view = f.source.read();
    const models = view.value.models as JsonObject[];
    expect(models.map((model) => [model.providerName, model.model])).toEqual([
      ['deepseek', 'first'],
      ['deepseek', 'second'],
      ['qwen', 'other'],
    ]);
    expect(view.value.modelId).toBe(models[0]!.id);
    expect(models[0]!.options).toEqual({ reasoningEffort: 'high' });
    expect(models[2]!.provider).toBe('compatible');
    expect(models[2]!.options).toEqual({ temperature: 0.3 });
    expect(models[2]!.modelCapabilities).toEqual({
      contextWindowTokens: 128000,
      maxOutputTokens: 2000,
    });
    expect(JSON.stringify(view.value)).not.toContain('OWNED_');
    expect(models[0]!.credentialRef).toBe(deepKey);
    expect(models[2]!.credentialRef).toBe(qwenKey);
  } finally {
    f.close();
  }
});
for (const metadata of [
  { contextWindowTokens: 1048576 },
  { contextWindowTokens: 1048576, imageInput: true },
  { contextWindowTokens: 1048576, imageInput: false },
])
  test(`declared 1M window survives user normalization and applies its 80 percent trigger: ${JSON.stringify(metadata)}`, async () => {
    const f = fixture();
    try {
      const raw = JSON.parse(readFileSync(f.path, 'utf8').replace('// keep user comment\n', ''));
      raw.providers.deepseek.models = { first: metadata };
      writeFileSync(f.path, JSON.stringify(raw), { mode: 0o600 });
      const original = readFileSync(f.path, 'utf8');
      const before = f.source.read();
      const snapshot = createConfigurationSnapshot(before.value);
      const selected = snapshot.configuration.models!.find(
        (model) => model.id === snapshot.configuration.modelId,
      )!;
      expect(selected.modelCapabilities).toEqual(metadata);
      const compressor = createSummaryCompressor({ automatic: selected.modelCapabilities });
      const messages = [
        { role: 'user' as const, content: 'Understand this project' },
        { role: 'assistant' as const, content: 'Collected actual project evidence' },
      ];
      const request = { modelId: selected.id, messages, tools: [] };
      for (const inputTokens of [32768, 196608, 786432, 838860, 838861])
        expect(
          await compressor.shouldCompress!({
            modelId: selected.id,
            messages,
            tools: [],
            sources: [],
            tokenBaseline: { executionId: 'original', request, inputTokens },
          } as unknown as CompressionInput),
        ).toBe(inputTokens >= 838861);
      f.source.update({
        ifMatch: before.etag,
        operations: [{ kind: 'set', path: ['ui', 'theme'], value: 'light' }],
      });
      expect(JSON.parse(readFileSync(f.path, 'utf8')).providers.deepseek.models.first).toEqual({
        ...metadata,
      });
      expect(original).toContain('1048576');
      const refreshed = f.source.read();
      f.source.update({
        ifMatch: refreshed.etag,
        operations: [
          {
            kind: 'set',
            path: ['modelOptions', selected.id, 'contextWindowTokens'],
            value: 131072,
          },
        ],
      });
      expect(JSON.parse(readFileSync(f.path, 'utf8')).providers.deepseek.models.first).toEqual({
        ...metadata,
        contextWindowTokens: 131072,
      });
    } finally {
      f.close();
    }
  });

test('renaming a configured model preserves visual capability and alias while editing or clearing its window', () => {
  const f = fixture();
  try {
    const raw = JSON.parse(readFileSync(f.path, 'utf8').replace('// keep user comment\n', ''));
    raw.providers.deepseek.models.first = {
      alias: 'Vision',
      contextWindowTokens: 128000,
      imageInput: true,
    };
    raw.agent.modelRoles = {
      fast: { model: 'deepseek:first', purposes: { autoApproval: { model: 'deepseek:first' } } },
    };
    writeFileSync(f.path, JSON.stringify(raw), { mode: 0o600 });
    const before = f.source.read();
    const rows = before.value.models as JsonObject[];
    const index = rows.findIndex((row) => row.providerName === 'deepseek' && row.model === 'first');
    const renamed = {
      ...rows[index]!,
      id: routeId('deepseek', 'renamed'),
      model: 'renamed',
      modelCapabilities: { contextWindowTokens: 64000, imageInput: false },
    };
    f.source.update({
      ifMatch: before.etag,
      operations: [{ kind: 'set', path: ['models', index], value: renamed }],
      priorNames: new Map([[String(renamed.id), 'first']]),
    });
    const saved = JSON.parse(readFileSync(f.path, 'utf8'));
    expect(saved.providers.deepseek.models.first).toBeUndefined();
    expect(saved.providers.deepseek.models.renamed).toMatchObject({
      alias: 'Vision',
      contextWindowTokens: 64000,
      imageInput: false,
    });
    expect(saved.agent).toMatchObject({
      model: 'deepseek:renamed',
      modelRoles: {
        fast: {
          model: 'deepseek:renamed',
          purposes: { autoApproval: { model: 'deepseek:renamed' } },
        },
      },
    });
    const selected = (f.source.read().value.models as JsonObject[]).find(
      (row) => row.id === renamed.id,
    )!;
    expect(selected.modelCapabilities).toMatchObject({
      contextWindowTokens: 64000,
      imageInput: false,
    });
    const current = f.source.read();
    const renamedIndex = (current.value.models as JsonObject[]).findIndex(
      (row) => row.id === renamed.id,
    );
    f.source.update({
      ifMatch: current.etag,
      operations: [{ kind: 'set', path: ['models', renamedIndex, 'modelCapabilities'], value: {} }],
    });
    const cleared = JSON.parse(readFileSync(f.path, 'utf8')).providers.deepseek.models.renamed;
    expect(cleared.alias).toBe('Vision');
    expect(cleared.contextWindowTokens).toBeUndefined();
    expect(cleared.imageInput).toBeUndefined();
  } finally {
    f.close();
  }
});

test('atomic catalogue removal honors explicit default and role selections without silently detaching invalid choices', () => {
  const f = fixture();
  try {
    const raw = JSON.parse(readFileSync(f.path, 'utf8').replace('// keep user comment\n', ''));
    raw.agent.modelRoles = { fast: { model: 'deepseek:first' } };
    writeFileSync(f.path, JSON.stringify(raw), { mode: 0o600 });
    const before = f.source.read();
    const models = before.value.models as JsonObject[];
    const first = models.find((row) => row.model === 'first')!;
    const second = models.find((row) => row.model === 'second')!;
    const other = models.find((row) => row.model === 'other')!;
    const remaining = models.filter((row) => row.id !== first.id);
    const original = readFileSync(f.path, 'utf8');
    expect(() =>
      f.source.update({
        ifMatch: before.etag,
        operations: [
          { kind: 'set', path: ['models'], value: remaining },
          { kind: 'set', path: ['modelId'], value: first.id! },
        ],
      }),
    ).toThrow('invalid_user_model_selection');
    expect(readFileSync(f.path, 'utf8')).toBe(original);
    expect(() =>
      f.source.update({
        ifMatch: before.etag,
        operations: [
          { kind: 'set', path: ['models'], value: remaining },
          {
            kind: 'set',
            path: ['modelRoles'],
            value: { fast: { model: first.id!, purposes: { autoApproval: { model: other.id! } } } },
          },
        ],
      }),
    ).toThrow('invalid_user_model_role');
    expect(readFileSync(f.path, 'utf8')).toBe(original);
    f.source.update({
      ifMatch: before.etag,
      operations: [
        { kind: 'set', path: ['models'], value: remaining },
        { kind: 'set', path: ['modelId'], value: other.id! },
        {
          kind: 'set',
          path: ['modelRoles'],
          value: { fast: { model: second.id!, purposes: { autoApproval: { model: other.id! } } } },
        },
      ],
    });
    const saved = JSON.parse(readFileSync(f.path, 'utf8'));
    expect(saved.providers.deepseek.models.first).toBeUndefined();
    expect(saved.agent).toMatchObject({
      model: 'qwen:other',
      modelRoles: {
        fast: { model: 'deepseek:second', purposes: { autoApproval: { model: 'qwen:other' } } },
      },
    });
  } finally {
    f.close();
  }
});

test('malformed explicit context windows fail preflight instead of silently selecting a fallback', () => {
  const source = createUserConfiguration();
  for (const contextWindow of [0, -1, 1.5, '1m', null, Number.MAX_SAFE_INTEGER + 1])
    expect(() =>
      createConfigurationSnapshot(
        source.normalize({
          providers: {
            deepseek: {
              type: 'deepseek',
              models: { first: { contextWindowTokens: contextWindow } },
            },
          },
        }),
      ),
    ).toThrow();
  expect(() =>
    createConfigurationSnapshot(
      source.normalize({
        provider: {
          deepseek: {
            models: [{ name: 'first', contextWindow: 1048576, contextWindowTokens: 0 }],
          },
        },
      }),
    ),
  ).toThrow('invalid_configuration');
});
test('switch and default writes preserve the existing schema, comments, metadata and keys with exact byte CAS', () => {
  const f = fixture();
  try {
    writeFileSync(
      f.path,
      readFileSync(f.path, 'utf8').replace('"first":', '// sibling model\n"first":'),
    );
    const original = f.source.read(),
      models = original.value.models as JsonObject[];
    f.source.update({
      ifMatch: original.etag,
      operations: [{ kind: 'set', path: ['models', 1, 'enabled'], value: false }],
    });
    const switched = f.source.read();
    expect((switched.value.models as JsonObject[])[1]!.enabled).toBe(false);
    expect(() =>
      f.source.update({
        ifMatch: original.etag,
        operations: [{ kind: 'set', path: ['modelId'], value: models[2]!.id! }],
      }),
    ).toThrow('configuration_conflict');
    f.source.update({
      ifMatch: switched.etag,
      operations: [{ kind: 'set', path: ['modelId'], value: models[2]!.id! }],
    });
    const text = readFileSync(f.path, 'utf8');
    expect(text.startsWith('// keep user comment')).toBe(true);
    expect(text).toContain('// sibling model');
    const saved = JSON.parse(text.slice(text.indexOf('{')).replace('// sibling model', ''));

    expect(saved.agent.model).toBe('qwen:other');
    expect(saved.providers.deepseek.models.second.enabled).toBe(false);
    expect(saved.providers.deepseek.credentialRef).toBe(deepKey);
    expect(saved.providers.qwen.models.other).toEqual({
      contextWindowTokens: 128000,
      maxOutputTokens: 2000,
      options: { temperature: 0.3 },
    });
    expect(saved.ui.theme).toBe('dark');
    expect(saved.models).toBeUndefined();
    expect(saved.modelId).toBeUndefined();
  } finally {
    f.close();
  }
});

test('user format adaptation rejects unsafe edits before touching prototypes or the file', () => {
  const f = fixture();
  const marker = 'kiteUserConfigurationProbe';
  const prototype = Array.prototype as unknown as Record<string, unknown>;
  try {
    const original = readFileSync(f.path, 'utf8');
    expect(() =>
      f.source.update({
        ifMatch: f.source.read().etag,
        operations: [{ kind: 'set', path: ['models', '__proto__', marker], value: true }],
      }),
    ).toThrow('invalid_configuration_edit');
    expect(Object.hasOwn(prototype, marker)).toBe(false);
    expect(() =>
      f.source.update({
        ifMatch: f.source.read().etag,
        operations: [{ kind: 'set', path: ['models', 0, 'apiKey'], value: 'OWNED_SECRET_PROBE' }],
      }),
    ).toThrow('credential_reference_required');
    expect(readFileSync(f.path, 'utf8')).toBe(original);
  } finally {
    delete prototype[marker];
    f.close();
  }
});
test('adapted unchanged and changed defaults keep validation under the target lock', () => {
  const f = fixture();
  try {
    const original = readFileSync(f.path, 'utf8');
    for (const index of [0, 2]) {
      const before = f.source.read();
      const models = before.value.models as JsonObject[];
      let validations = 0;
      const validateUnderLock = () => {
        validations++;
        expect(() =>
          f.source.update({
            ifMatch: before.etag,
            operations: [{ kind: 'set', path: ['models', 1, 'enabled'], value: false }],
          }),
        ).toThrow('configuration_busy');
      };
      f.source.update({
        ifMatch: before.etag,
        operations: [{ kind: 'set', path: ['modelId'], value: models[index]!.id! }],
        validateCandidate: validateUnderLock,
        validatePublication: validateUnderLock,
      });
      expect(validations).toBe(2);
      expect(f.source.read().value.modelId).toBe(models[index]!.id);
      if (index === 0) expect(readFileSync(f.path, 'utf8')).toBe(original);
    }
  } finally {
    f.close();
  }
});
test('provider edits keep exact route IDs and new models persist disabled in the same user file', () => {
  const f = fixture();
  try {
    const original = f.source.read();
    const models = original.value.models as JsonObject[];
    const connection = models.filter((model) => model.providerName === 'qwen');
    const added = f.source
      .createModels('compatible', ['new-model', 'another-new-model'], connection)
      .map((model) => ({
        ...model,
        provider: 'compatible',
        baseURL: 'http://127.0.0.1:1234/v1',
        enabled: false,
        credentialRef: connection[0]!.credentialRef!,
      }));
    f.source.update({
      ifMatch: original.etag,
      operations: [{ kind: 'set', path: ['models'], value: [...models, ...added] }],
    });
    const after = f.source.read().value.models as JsonObject[];
    expect(after[2]!.id).toBe(models[2]!.id);
    expect(after.slice(3)).toMatchObject(added);
    expect(JSON.stringify(after)).not.toContain('OWNED_');
  } finally {
    f.close();
  }
});
test('missing or invalid user configuration never falls back to a Profile configuration', () => {
  const f = fixture();
  try {
    const profile = join(f.root, '.kite-code', 'unified-agent', 'default');
    mkdirSync(profile, { recursive: true });
    const retired = join(profile, 'config.jsonc');
    writeFileSync(retired, '{"models":[{"id":"must-not-load"}],"modelId":"must-not-load"}');
    rmSync(f.path);
    expect(f.source.read().value.models).toEqual([]);
    expect(f.source.read().value.modelId).toBeNull();
    writeFileSync(f.path, '{broken');
    expect(() => f.source.read()).toThrow('invalid_jsonc');
    expect(readFileSync(retired, 'utf8')).toContain('must-not-load');
  } finally {
    f.close();
  }
});

test('default updates retain unrelated disabled routes', () => {
  const f = fixture();
  try {
    const text = readFileSync(f.path, 'utf8');
    const raw = JSON.parse(text.slice(text.indexOf('{')));
    raw.providers.qwen.models['remember-disabled'] = { enabled: false };
    writeFileSync(f.path, JSON.stringify(raw));
    const original = f.source.read();
    const models = original.value.models as JsonObject[];
    f.source.update({
      ifMatch: original.etag,
      operations: [{ kind: 'set', path: ['modelId'], value: models[2]!.id! }],
    });
    const saved = JSON.parse(readFileSync(f.path, 'utf8'));
    expect(saved.agent.model).toBe('qwen:other');
    expect(saved.providers.qwen.models['remember-disabled'].enabled).toBe(false);
  } finally {
    f.close();
  }
});

test('actual default paired Services share the host user file across Profiles without a path override', async () => {
  const f = fixture();
  try {
    const dataRoot = join(f.root, '.kite-code', 'unified-agent');
    privateDirectory(join(dataRoot, 'default'));
    writeFileSync(join(dataRoot, 'default', 'config.jsonc'), '{"models":[{"id":"retired"}]}');
    const original = readFileSync(f.path, 'utf8');
    const moduleUrl = (path: string) => pathToFileURL(join(import.meta.dir, path)).href;
    const program = `
      import { selectProfile } from '@kite-ai/agent/profile';
      import { launchPairedService } from ${JSON.stringify(moduleUrl('../../src/paired.ts'))};
      for (const name of ['default', 'development']) {
        const handle = await launchPairedService({
          entrypoint: ${JSON.stringify(join(import.meta.dir, '../../src/main.ts'))},
          profile: selectProfile({ dataRoot: ${JSON.stringify(dataRoot)}, profile: name }),
          instanceId: crypto.randomUUID(), buildId: 'user-source-test', apiMajor: 1,
          requiredCapabilities: ['commands'],
        });
        try {
          const settings = await handle.client.getModelSettings('user', { storeId: handle.bootstrap.storeId });
          console.log(JSON.stringify({ name, scope: settings.scope, models: settings.models.map(m => m.model), defaultModelId: settings.defaultModelId }));
        } finally { await handle.close(); }
      }
    `;
    const child = Bun.spawn([process.execPath, '--no-install', '-e', program], {
      cwd: join(import.meta.dir, '../../../..'),
      env: {
        ...process.env,
        ...f.homeEnvironment,
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    const facts = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(facts.map((fact) => [fact.name, fact.scope, fact.models])).toEqual([
      ['default', 'user', ['first', 'second', 'other']],
      ['development', 'user', ['first', 'second', 'other']],
    ]);
    expect(facts[0].defaultModelId).toBe(facts[1].defaultModelId);
    expect(stdout).not.toContain('OWNED_');
    expect(readFileSync(f.path, 'utf8')).toBe(original);
  } finally {
    f.close();
  }
}, 20000);

test('provider protocol round-trips through normalized edits without changing sibling providers or secrets', () => {
  const f = fixture();
  try {
    const raw = JSON.parse(readFileSync(f.path, 'utf8').replace('// keep user comment\n', ''));
    raw.providers.qwen.protocol = 'responses';
    writeFileSync(f.path, '// keep user comment\n' + JSON.stringify(raw), { mode: 0o600 });
    const original = f.source.read();
    const models = original.value.models as JsonObject[];
    expect(models[0]!.protocol).toBeUndefined();
    expect(models[2]!.protocol).toBe('responses');
    const result = f.source.update({
      ifMatch: original.etag,
      operations: [{ kind: 'set', path: ['models', 2, 'protocol'], value: 'chat-completions' }],
    });
    expect((result.value.models as JsonObject[])[2]!.protocol).toBe('chat-completions');
    const text = readFileSync(f.path, 'utf8');
    expect(text).toContain('// keep user comment');
    const saved = JSON.parse(text.replace('// keep user comment\n', ''));
    expect(saved.providers.qwen.protocol).toBe('chat-completions');
    expect(saved.providers.qwen.credentialRef).toBe(qwenKey);
    expect(saved.providers.deepseek).toEqual(raw.providers.deepseek);
  } finally {
    f.close();
  }
});

test('provider-form model roles resolve routes, effort and purpose overrides to model IDs', () => {
  const f = fixture();
  try {
    const raw = JSON.parse(readFileSync(f.path, 'utf8').replace('// keep user comment\n', ''));
    raw.agent.modelRoles = {
      fast: {
        model: 'deepseek:second',
        reasoningEffort: 'low',
        purposes: {
          sessionTitle: { model: 'deepseek:first' },
          autoApproval: { model: 'qwen:other', reasoningEffort: 'high' },
        },
      },
    };
    writeFileSync(f.path, `// keep user comment\n${JSON.stringify(raw, null, 2)}`, {
      mode: 0o600,
    });
    const view = f.source.read().value;
    const models = view.models as JsonObject[];
    const firstId = String(models[0]!.id);
    const secondId = String(models[1]!.id);
    const otherId = String(models[2]!.id);
    expect(view.modelRoles).toEqual({
      fast: {
        model: secondId,
        reasoningEffort: 'low',
        purposes: {
          sessionTitle: { model: firstId },
          autoApproval: { model: otherId, reasoningEffort: 'high' },
        },
      },
    });
    expect(createConfigurationSnapshot(view).configuration.modelRoles).toEqual(
      view.modelRoles as never,
    );
    raw.agent.modelRoles = { fast: { model: 'deepseek:second', reasoningEffort: 'low' } };
    raw.providers.deepseek.efforts = ['medium'];
    writeFileSync(f.path, `// keep user comment\n${JSON.stringify(raw, null, 2)}`, {
      mode: 0o600,
    });
    expect(() => f.source.read()).toThrow('invalid_user_model_role');
  } finally {
    f.close();
  }
});

test('provider-form role edits write raw route references while reads remain normalized IDs', () => {
  const f = fixture();
  try {
    const before = f.source.read();
    const models = before.value.models as JsonObject[];
    const firstId = String(models[1]!.id);
    const otherId = String(models[2]!.id);
    const updated = f.source.update({
      ifMatch: before.etag,
      operations: [
        {
          kind: 'set',
          path: ['modelRoles'],
          value: {
            fast: {
              model: firstId,
              reasoningEffort: 'low',
              purposes: { autoApproval: { model: otherId } },
            },
          },
        },
      ],
    });
    const saved = JSON.parse(readFileSync(f.path, 'utf8').replace('// keep user comment\n', ''));
    expect(saved.agent.modelRoles).toEqual({
      fast: {
        model: 'deepseek:second',
        reasoningEffort: 'low',
        purposes: { autoApproval: { model: 'qwen:other' } },
      },
    });
    expect(updated.value.modelRoles).toEqual({
      fast: {
        model: firstId,
        reasoningEffort: 'low',
        purposes: { autoApproval: { model: otherId } },
      },
    });
    const cleared = f.source.update({
      ifMatch: updated.etag,
      operations: [{ kind: 'remove', path: ['modelRoles'] }],
    });
    expect(cleared.value.modelRoles).toBeUndefined();
    expect(
      JSON.parse(readFileSync(f.path, 'utf8').replace('// keep user comment\n', '')).agent
        .modelRoles,
    ).toBeUndefined();
  } finally {
    f.close();
  }
});

test('reject retired file layouts, unknown role targets, unsupported efforts and inline keys', () => {
  const source = createUserConfiguration();
  for (const raw of [
    { models: [], modelId: 'main' },
    { provider: {} },
    { model: 'foo:bar' },
    { providers: { foo: { type: 'openai', apiKey: 'private' } } },
    { agent: { modelRoles: { fast: { model: 'missing:model' } } } },
    { agent: { modelRoles: { fast: { model: 'foo:bar', reasoningEffort: 'bad' } } } },
  ]) {
    expect(() => source.normalize(raw as unknown as JsonObject)).toThrow();
  }
});
