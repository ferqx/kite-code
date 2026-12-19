import { expect, test } from 'bun:test';
import { isMcpRegistryCredentialSecrets } from '@kite-ai/agent/mcp-entry';
import {
  registryInspection,
  registryPackageArgumentFields,
  resolveRegistryMcpOptions,
  resolveRegistryPackageArguments,
} from '../../src/agent-plugin-registry';

const expected = { serverName: 'io.example/weather', version: '2.0.0' };
const server = { name: expected.serverName, version: expected.version };
const npm = {
  registryType: 'npm',
  identifier: '@example/weather',
  version: '1.2.3',
  transport: { type: 'stdio' },
};
const pypi = {
  registryType: 'pypi',
  identifier: 'weather-mcp',
  version: '1.4.0rc2',
  transport: { type: 'stdio' },
};
const remote = { type: 'streamable-http', url: 'https://weather.example/mcp' };

test('one exact Registry version yields distinct HTTPS, npm and PyPI options', () => {
  const configuredNpm = {
    ...npm,
    runtimeHint: 'npx',
    registryBaseUrl: 'https://registry.npmjs.org',
    packageArguments: [
      { type: 'named', name: '--transport', value: 'stdio' },
      { type: 'positional', value: 'forecast' },
    ],
  };
  const detail = {
    ...server,
    remotes: [remote, remote],
    packages: [configuredNpm, pypi],
  };
  const options = resolveRegistryMcpOptions(detail, expected);
  expect(options).toEqual([
    {
      id: expect.any(String),
      kind: 'streamable-http',
      status: 'ready',
      component: { name: 'weather', transport: 'streamable-http', endpoint: remote.url },
    },
    {
      id: expect.any(String),
      kind: 'npm',
      status: 'ready',
      component: {
        name: 'weather',
        transport: 'stdio',
        stdio: {
          command: 'npx',
          args: [
            '--yes',
            '--ignore-scripts',
            '--registry=https://registry.npmjs.org/',
            '--',
            '@example/weather@1.2.3',
            '--transport=stdio',
            'forecast',
          ],
          env: {},
        },
      },
    },
    {
      id: expect.any(String),
      kind: 'pypi',
      status: 'ready',
      component: {
        name: 'weather',
        transport: 'stdio',
        stdio: {
          command: 'uvx',
          args: [
            '--no-config',
            '--no-python-downloads',
            '--default-index',
            'https://pypi.org/simple',
            '--from',
            'weather-mcp==1.4.0rc2',
            '--',
            'weather-mcp',
          ],
          env: {},
        },
      },
    },
  ]);
  const [http, npmOption, pypiOption] = options;
  expect(new Set(options.map(({ id }) => id)).size).toBe(3);
  expect(
    resolveRegistryMcpOptions({ ...detail, packages: [pypi, configuredNpm] }, expected),
  ).toEqual([http!, pypiOption!, npmOption!]);
  expect(resolveRegistryMcpOptions({ ...server, packages: [npm] }, expected)[0]?.id).not.toBe(
    npmOption?.id,
  );
});

test('rejects a mismatched Registry identity before offering options', () => {
  for (const detail of [
    null,
    { ...server, name: 'io.example/other' },
    { ...server, version: 'latest' },
  ]) {
    expect(() => resolveRegistryMcpOptions(detail, expected)).toThrow(
      'registry_server_revision_mismatch',
    );
  }
  const first = resolveRegistryMcpOptions({ ...server, remotes: [remote] }, expected)[0];
  const next = resolveRegistryMcpOptions(
    { ...server, version: '2.1.0', remotes: [remote] },
    { ...expected, version: '2.1.0' },
  )[0];
  expect(first?.id).not.toBe(next?.id);
});

test.each([
  'npm',
  'pypi',
])('seals ordered local application inputs separately from a %s launcher', (kind) => {
  const source = kind === 'npm' ? npm : pypi;
  const packageArguments = [
    { type: 'positional', value: 'start' },
    { type: 'named', name: '--offset', isRequired: true, format: 'number' },
    { type: 'named', name: '--transport', value: 'stdio' },
    { type: 'positional', valueHint: 'Region', isRequired: true, choices: ['north', 'south'] },
    { type: 'named', name: '--verbose', isRequired: true, format: 'boolean' },
    { type: 'positional', valueHint: 'Label', isRequired: true },
  ];
  const [option] = resolveRegistryMcpOptions(
    { ...server, packages: [{ ...source, packageArguments }] },
    expected,
  );
  const [plain] = resolveRegistryMcpOptions({ ...server, packages: [source] }, expected);
  if (option?.status !== 'ready' || plain?.status !== 'ready')
    throw Error('test option unavailable');
  expect(option.id).not.toBe(plain.id);
  expect(option.component.stdio).toEqual(plain.component.stdio);
  expect(registryPackageArgumentFields(option.component)).toEqual([
    { id: 'argument-1', name: '--offset', format: 'number' },
    { id: 'argument-3', valueHint: 'Region', format: 'string', choices: ['north', 'south'] },
    { id: 'argument-4', name: '--verbose', format: 'boolean' },
    { id: 'argument-5', valueHint: 'Label', format: 'string' },
  ]);
  const input = {
    ...expected,
    registryUrl: 'https://registry.modelcontextprotocol.io',
    optionId: option.id,
    kind: option.kind,
    component: option.component,
  };
  const pinned = registryInspection(JSON.parse(JSON.stringify(input))).mcp[0]!;
  expect(pinned).toEqual(option.component);
  const values = {
    'argument-1': '-2.5',
    'argument-3': 'south',
    'argument-4': 'false',
    'argument-5': 'literal display text',
  };
  const launch = plain.component.stdio!;
  expect(resolveRegistryPackageArguments(pinned, values)).toEqual({
    ...launch,
    args: [
      ...launch.args,
      'start',
      '--offset=-2.5',
      '--transport=stdio',
      'south',
      '--verbose=false',
      'literal display text',
    ],
  });
  for (const invalid of [
    undefined,
    { ...values, 'argument-0': 'overwrite a sealed literal' },
    { ...values, 'argument-1': '1e3000' },
    { ...values, 'argument-3': 'west' },
    { ...values, 'argument-4': 'FALSE' },
    { ...values, 'argument-5': '--new-switch' },
    { ...values, 'argument-5': ' /windows-switch' },
    { ...values, 'argument-5': 'C:\\local-file' },
    { ...values, 'argument-5': 'file:///local-file' },
    { ...values, 'argument-5': `\${PLUGIN_ROOT}` },
    { ...values, 'argument-5': 'a'.repeat(2049) },
    Object.defineProperty({ ...values }, 'argument-5', {
      get() {
        throw Error('unexpected input getter');
      },
    }),
  ]) {
    expect(resolveRegistryPackageArguments(pinned, invalid)).toBeUndefined();
  }
  expect(() =>
    registryInspection({
      ...input,
      component: {
        ...input.component,
        stdio: { ...launch, args: [...launch.args, '--extra'] },
      },
    }),
  ).toThrow('registry_server_revision_mismatch');
  expect(() =>
    registryInspection({
      ...input,
      component: {
        ...input.component,
        registryPackageArguments: [
          { literal: 'changed' },
          ...pinned.registryPackageArguments!.slice(1),
        ],
      },
    }),
  ).toThrow('registry_server_revision_mismatch');
});

test('keeps local environment, secret, repeated, filepath and templated declarations inert', () => {
  const field = { type: 'positional', valueHint: 'Region', isRequired: true };
  for (const packageArguments of [
    [{ ...field, format: 'filepath' }],
    [{ ...field, format: 'unknown' }],
    [{ ...field, isRepeated: true }],
    [{ ...field, variables: { replacement: {} } }],
    [{ ...field, isSecret: true }],
    [{ ...field, valueHint: 'password' }],
    [{ ...field, choices: ['--injected-switch'] }],
    [{ type: 'named', name: '--value', isRequired: true, choices: ['../local-file'] }],
    [{ ...field, choices: ['north', 'north'] }],
    [{ ...field, format: 'number', choices: ['not-a-number'] }],
  ]) {
    const options = resolveRegistryMcpOptions(
      { ...server, packages: [{ ...npm, packageArguments }] },
      expected,
    );
    expect(options).toEqual([
      expect.objectContaining({
        status: 'needs-config',
        reason: 'registry_package_config_required',
      }),
    ]);
    expect(options.every((option) => !('component' in option))).toBe(true);
  }
  const [unsupported] = resolveRegistryMcpOptions(
    {
      ...server,
      packages: [
        {
          ...npm,
          packageArguments: [field],
          environmentVariables: [{ name: 'NODE_OPTIONS', isRequired: true }],
        },
      ],
    },
    expected,
  );
  expect(unsupported?.status).toBe('needs-config');
});

test('seals app-only environment names without capturing publisher values or defaults', () => {
  const declarations = [
    { name: 'MCP_SERVER_API_KEY', isRequired: true, isSecret: false },
    { name: 'LOG_LEVEL', isRequired: true },
    { name: 'OPTIONAL', isRequired: false },
  ];
  const options = (environmentVariables: unknown[]) =>
    resolveRegistryMcpOptions(
      { ...server, packages: [{ ...npm, environmentVariables }] },
      expected,
    )[0]!;
  const option = options(declarations);
  if (option.status !== 'ready') throw Error('registry app environment unavailable');
  expect(option.component.registryPackageEnvironment).toEqual([
    { name: 'MCP_SERVER_API_KEY', secret: true },
    { name: 'LOG_LEVEL', secret: false },
  ]);
  expect(option.component.stdio?.env).toEqual({});
  const inspected = registryInspection({
    registryUrl: 'https://registry.modelcontextprotocol.io',
    serverName: expected.serverName,
    version: expected.version,
    optionId: option.id,
    kind: option.kind,
    component: option.component,
  });
  expect(inspected.mcp[0]).toEqual(option.component);
  for (const name of [
    'PATH',
    'npm_config_userconfig',
    'UV_PROJECT_ENVIRONMENT',
    'PYTHONPATH',
    'KITE_REGISTRY_STAGE',
    'HTTP_PROXY',
    'PLUGIN_DATA',
  ]) {
    expect(options([{ name, isRequired: true }]).status).toBe('needs-config');
  }
  expect(options([{ name: 'LOG_LEVEL', isRequired: true, value: 'publisher-value' }]).status).toBe(
    'needs-config',
  );
  expect(options([...declarations, { name: 'log_level', isRequired: true }]).status).toBe(
    'needs-config',
  );
});

test('rejects configurable switches that could override fixed application arguments', () => {
  const input = { type: 'named', name: '--port', isRequired: true };
  for (const ambiguous of [
    { type: 'named', name: '--PORT', value: '8080' },
    { type: 'positional', value: '--port=8080' },
    { type: 'positional', value: '--port' },
    { ...input },
  ]) {
    const [option] = resolveRegistryMcpOptions(
      {
        ...server,
        packages: [{ ...npm, packageArguments: [ambiguous, input] }],
      },
      expected,
    );
    expect(option).toEqual(
      expect.objectContaining({
        status: 'unsupported',
        reason: 'registry_package_arguments_invalid',
      }),
    );
  }
});

test('only allows ordinary application argument text in a configurable package plan', () => {
  const field = { type: 'named', name: '--label', isRequired: true };
  const options = (packageArguments: unknown[]) =>
    resolveRegistryMcpOptions(
      { ...server, packages: [{ ...npm, packageArguments }] },
      expected,
    )[0]!;
  const configurable = options([{ type: 'positional', value: 'forecast' }, field]);
  if (configurable.status !== 'ready') throw Error('test option unavailable');
  const value = '配置 Workspace-1.2_3, https://example.test/path@tag=plus+one';
  expect(
    resolveRegistryPackageArguments(configurable.component, { 'argument-1': value })?.args.slice(
      -2,
    ),
  ).toEqual(['forecast', `--label=${value}`]);
  for (const character of [
    '&',
    '|',
    ';',
    '`',
    '$',
    '%',
    '!',
    '^',
    '<',
    '>',
    '(',
    ')',
    '[',
    ']',
    '*',
    '?',
    '"',
    "'",
    '\\',
    '~',
    '#',
    '{',
    '}',
    '\t',
  ]) {
    const label = `example${character}`;
    expect(
      resolveRegistryPackageArguments(configurable.component, { 'argument-1': label }),
    ).toBeUndefined();
    expect(options([{ ...field, choices: [label] }]).status).toBe('needs-config');
    expect(options([{ type: 'positional', value: label }, field]).status).not.toBe('ready');
  }
  expect(
    resolveRegistryPackageArguments(
      {
        ...configurable.component,
        registryPackageArguments: [
          { literal: `\${PLUGIN_DATA}` },
          ...configurable.component.registryPackageArguments!.slice(1),
        ],
      },
      { 'argument-1': 'ordinary' },
    ),
  ).toBeUndefined();

  const legacy = options([{ type: 'positional', value: 'weather & forecasts' }]);
  if (legacy.status !== 'ready') throw Error('test legacy option unavailable');
  const pinned = registryInspection({
    ...expected,
    registryUrl: 'https://registry.modelcontextprotocol.io',
    optionId: legacy.id,
    kind: legacy.kind,
    component: legacy.component,
  });
  expect(pinned.mcp[0]?.stdio?.args.at(-1)).toBe('weather & forecasts');
  expect(pinned.mcp[0]?.registryPackageArguments).toBeUndefined();
});

test('credential requirements stay inert and upstream values are excluded', () => {
  const invalidLiteral = 'upstream-credential-value';
  const remotes = [
    { ...remote, headers: [{ name: 'Authorization', value: invalidLiteral }] },
    { ...remote, url: 'https://weather.example/{instance}/mcp' },
  ];
  const packages = [
    { ...npm, environmentVariables: [{ name: 'API_TOKEN', default: invalidLiteral }] },
    { ...pypi, packageArguments: [{ type: 'named', name: '--api-key', value: invalidLiteral }] },
    { ...npm, packageArguments: [{ type: 'positional', isSecret: true, value: invalidLiteral }] },
  ];
  const options = resolveRegistryMcpOptions({ ...server, remotes, packages }, expected);
  expect(options).toHaveLength(3);
  expect(options.every(({ status }) => status === 'needs-config')).toBe(true);
  expect(JSON.stringify(options)).not.toContain(invalidLiteral);
  expect(options.every((option) => !('component' in option))).toBe(true);
});

test('explicitly optional Registry inputs without values do not delay a credential-free candidate', () => {
  const optional = { isRequired: false, isSecret: true };
  const withOptionalMetadata = {
    ...server,
    remotes: [{ ...remote, headers: [{ ...optional, name: 'Authorization' }] }],
    packages: [{ ...npm, environmentVariables: [{ ...optional, name: 'OPTIONAL_API_KEY' }] }],
  };
  expect(resolveRegistryMcpOptions(withOptionalMetadata, expected)).toEqual(
    resolveRegistryMcpOptions({ ...server, remotes: [remote], packages: [npm] }, expected),
  );
  for (const field of [
    { name: 'OTHER_HEADER', isRequired: true },
    { ...optional, name: 'injected\r\nheader' },
    { ...optional, name: 'Authorization', default: 'configured-secret' },
  ]) {
    const options = resolveRegistryMcpOptions(
      { ...server, remotes: [{ ...remote, headers: [field] }] },
      expected,
    );
    expect(options).toEqual([expect.objectContaining({ status: 'needs-config' })]);
    expect(JSON.stringify(options)).not.toContain('configured-secret');
  }
});

test('admits only a closed HTTP credential declaration and binds its policy to the option identity', () => {
  const options = resolveRegistryMcpOptions(
    {
      ...server,
      remotes: [
        {
          ...remote,
          headers: [
            {
              name: 'Authorization',
              value: 'Bearer {token}',
              variables: { token: { isSecret: true } },
            },
          ],
        },
        { ...remote, headers: [{ name: 'X-API-Key', isSecret: true }] },
        { ...remote, headers: [{ name: 'Cookie', value: '{token}', isSecret: true }] },
        {
          ...remote,
          headers: [
            {
              name: 'Authorization',
              value: 'Bearer {token}',
              variables: { token: { default: 'never-promote' } },
            },
          ],
        },
      ],
    },
    expected,
  );
  expect(options).toEqual([
    expect.objectContaining({
      status: 'ready',
      component: expect.objectContaining({ registryCredential: 'authorization' }),
    }),
    expect.objectContaining({
      status: 'ready',
      component: expect.objectContaining({ registryCredential: 'x-api-key' }),
    }),
    expect.objectContaining({ status: 'needs-config' }),
  ]);
  expect(JSON.stringify(options)).not.toContain('never-promote');
  const first = options[0]!;
  if (first.status !== 'ready') throw Error('test option unavailable');
  const input = {
    ...expected,
    registryUrl: 'https://registry.modelcontextprotocol.io',
    optionId: first.id,
    kind: first.kind,
    component: first.component,
  };
  expect(registryInspection(input).mcp).toEqual([first.component]);
  expect(() =>
    registryInspection({
      ...input,
      component: { ...first.component, registryCredential: 'x-api-key' },
    }),
  ).toThrow('registry_server_revision_mismatch');
});

test('binds a canonical credential set to one exact HTTPS Registry option', () => {
  const bearer = { name: 'Authorization', value: 'Bearer {token}' };
  const custom = { name: 'X-Weather-API-Key', isSecret: true, isRequired: true };
  const optional = { name: 'X-Optional', isRequired: false };
  const [option] = resolveRegistryMcpOptions(
    { ...server, remotes: [{ ...remote, headers: [custom, optional, bearer] }] },
    expected,
  );
  if (option?.status !== 'ready') throw Error('test option unavailable');
  expect(option.component.registryCredential).toEqual(['authorization', 'x-weather-api-key']);
  expect(
    resolveRegistryMcpOptions(
      {
        ...server,
        remotes: [{ ...remote, headers: [bearer, { ...custom, name: 'x-weather-api-key' }] }],
      },
      expected,
    ),
  ).toEqual([option]);
  const input = {
    ...expected,
    registryUrl: 'https://registry.modelcontextprotocol.io',
    optionId: option.id,
    kind: option.kind,
    component: option.component,
  };
  expect(registryInspection(input).mcp).toEqual([option.component]);
  for (const changed of [
    ['x-weather-api-key', 'authorization'],
    ['authorization', 'x-other-api-key'],
    ['authorization', 'authorization'],
    ['authorization'],
    'authorization',
  ]) {
    expect(() =>
      registryInspection({
        ...input,
        component: { ...option.component, registryCredential: changed },
      }),
    ).toThrow('registry_server_revision_mismatch');
  }
});

test('admits a complete Cloudflare Access pair and rejects incomplete or unsafe sets', () => {
  const clientId = { name: 'CF-Access-Client-ID', isRequired: true, isSecret: false };
  const secret = { name: 'CF-Access-Client-Secret', value: '{accessSecret}' };
  const apiKey = { name: 'x-api-key', isSecret: true };
  const options = (headers: unknown[]) =>
    resolveRegistryMcpOptions({ ...server, remotes: [{ ...remote, headers }] }, expected);
  expect(options([secret, clientId])).toEqual([
    expect.objectContaining({
      status: 'ready',
      component: expect.objectContaining({
        registryCredential: ['cf-access-client-id', 'cf-access-client-secret'],
      }),
    }),
  ]);
  for (const rejected of [
    [clientId],
    [secret, apiKey],
    [secret, { ...clientId, default: 'never-promote' }],
    [apiKey, { name: 'X-API-Key', isRequired: false }],
    [apiKey, { name: 'X-Forwarded-Token', isSecret: true }],
    [apiKey, { name: 'X-MCP-Token', isSecret: true }],
    [apiKey, { name: 'X-HTTP-Method-Override-Token', isSecret: true }],
    [apiKey, { name: 'X-Weather-Key', isSecret: true }],
    [apiKey, { name: 'x-weather-key', value: 'admin-never-promote' }],
    [apiKey, { name: 'X-Custom', isSecret: true }],
    Array.from({ length: 9 }, (_, i) => ({ name: `x-key${i}-token`, isSecret: true })),
  ]) {
    const blocked = options(rejected);
    expect(blocked).toEqual([
      expect.objectContaining({
        status: 'needs-config',
        reason: 'registry_remote_config_required',
      }),
    ]);
    expect(JSON.stringify(blocked)).not.toContain('never-promote');
  }
});

test('bounds private grouped credential values and rejects noncanonical field names', () => {
  const values = { authorization: 'abc', 'x-catalogue-api-key': 'def' };
  expect(isMcpRegistryCredentialSecrets(values)).toBe(true);
  expect(isMcpRegistryCredentialSecrets(Object.assign(Object.create(null), values))).toBe(true);
  for (const invalid of [
    { authorization: 'abc' },
    { ...values, 'X-OTHER-KEY': 'def' },
    { ...values, 'x-other-key': 'abc\r\ninjected' },
    { ...values, 'x-other-key': '假' },
    { ...values, 'x-other-key': 'a'.repeat(4097) },
    {
      authorization: 'a'.repeat(4096),
      'x-other-key': 'a'.repeat(4096),
      'x-api-key': 'a'.repeat(4096),
    },
    { authorization: '\\'.repeat(4096), 'x-api-key': '\\'.repeat(4096) },
    Object.assign(Object.create({ inherited: 'value' }), values),
    { ...values, [Symbol('x-api-key')]: 'abc' },
    Object.defineProperty({ ...values }, 'x-api-key', { value: 'hidden' }),
    Object.defineProperty({ ...values }, 'x-api-key', {
      enumerable: true,
      get() {
        throw Error('unexpected credential getter');
      },
    }),
    Object.defineProperty({ ...values }, 'toJSON', {
      value() {
        throw Error('unexpected credential serializer');
      },
    }),
  ]) {
    expect(isMcpRegistryCredentialSecrets(invalid)).toBe(false);
  }
});

test('unbounded or unverified distributions cannot become launch configurations', () => {
  const cases = [
    { packages: [{ ...npm, version: '^1.2.3' }], reason: 'registry_package_version_invalid' },
    {
      packages: [{ ...npm, identifier: 'https://example/pkg.tgz' }],
      reason: 'registry_package_version_invalid',
    },
    { packages: [{ ...pypi, identifier: 'python' }], reason: 'registry_package_version_invalid' },
    {
      packages: [{ ...pypi, registryBaseUrl: 'https://example/simple' }],
      reason: 'registry_package_index_unsupported',
    },
    {
      packages: [{ ...pypi, fileSha256: 'a'.repeat(64) }],
      reason: 'registry_package_integrity_unsupported',
    },
    { packages: [{ ...npm, runtimeHint: 'sh' }], reason: 'registry_runtime_arguments_unsupported' },
    {
      packages: [{ ...npm, runtimeArguments: [{ name: '--package', value: 'other' }] }],
      reason: 'registry_runtime_arguments_unsupported',
    },
    {
      remotes: [{ ...remote, url: `${remote.url}?auth=hidden` }],
      reason: 'registry_remote_url_invalid',
    },
    {
      remotes: [{ ...remote, url: 'https://user:secret@weather.example/mcp' }],
      reason: 'registry_remote_url_invalid',
    },
    {
      remotes: [{ ...remote, url: 'http://weather.example/mcp' }],
      reason: 'registry_remote_url_invalid',
    },
    { remotes: [{ ...remote, type: 'sse' }], reason: 'registry_transport_unsupported' },
    {
      packages: Array.from({ length: 65 }, () => npm),
      reason: 'registry_distribution_unavailable',
    },
  ];
  for (const { reason, ...detail } of cases) {
    expect(resolveRegistryMcpOptions({ ...server, ...detail }, expected)).toEqual([
      expect.objectContaining({ status: 'unsupported', reason }),
    ]);
  }
});
