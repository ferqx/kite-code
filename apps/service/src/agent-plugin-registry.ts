import { createHash } from 'node:crypto';
import {
  isMcpRegistryCredential,
  isMcpRegistryCredentialHeader,
  isRegistryApplicationEnvironmentName,
  type McpRegistryCredential,
  type McpRegistryCredentialHeader,
  mcpHeaderName,
  mcpSecretName,
} from '@kite-ai/agent/mcp-entry';
import type {
  AgentPluginMcp,
  AgentPluginPackage,
  AgentPluginStdio,
  RegistryPackageArgument,
  RegistryPackageArgumentInput,
  RegistryPackageEnvironmentField,
} from './agent-plugin-package';
import { type McpEnvironmentReader, readMcpHostEnvironment } from './mcp-launch-configuration';

type RegistryOptionKind = 'streamable-http' | 'npm' | 'pypi' | 'other';
type UnavailableReason =
  | 'registry_distribution_unavailable'
  | 'registry_transport_unsupported'
  | 'registry_remote_url_invalid'
  | 'registry_remote_config_required'
  | 'registry_package_version_invalid'
  | 'registry_package_index_unsupported'
  | 'registry_package_integrity_unsupported'
  | 'registry_runtime_arguments_unsupported'
  | 'registry_package_config_required'
  | 'registry_package_arguments_invalid';
type OptionStatus =
  | { status: 'ready'; component: AgentPluginMcp }
  | { status: 'needs-config' | 'unsupported'; reason: UnavailableReason };

export type RegistryMcpOption = OptionStatus & { id: string; kind: RegistryOptionKind };
export type RegistryPluginContext = {
  registryUrl: string;
  serverName: string;
  version: string;
  optionId: string;
  kind: 'streamable-http' | 'npm' | 'pypi';
  component: AgentPluginMcp;
};

const optionLimit = 64;
const serverNamePattern = /^[a-z\d.-]+\/[a-z\d._-]+$/iu;
const npmPackagePattern = /^(?:@[a-z\d][a-z\d._-]*\/)?[a-z\d][a-z\d._-]*$/u;
const npmVersionPattern =
  /^\d+\.\d+\.\d+(?:-[a-z\d-]+(?:\.[a-z\d-]+)*)?(?:\+[a-z\d-]+(?:\.[a-z\d-]+)*)?$/iu;
const pypiPackagePattern = /^[a-z\d](?:[a-z\d._-]*[a-z\d])?$/iu;
const pypiVersionPattern =
  /^(?:\d+!)?\d+(?:\.\d+)*(?:(?:a|b|rc)\d+)?(?:\.post\d+)?(?:\.dev\d+)?(?:\+[a-z\d]+(?:[._-][a-z\d]+)*)?$/iu;
const argumentName = /^--?[a-zA-Z0-9][a-zA-Z0-9._-]*$/u;
const argumentBytes = 48 * 1024;
const argumentInputBytes = 12_288;
// npm exec can serialize the application arguments through a shell and Windows batch shims.
const configurableArgumentText = /^[\p{L}\p{M}\p{N} ._,:/@=+-]+$/u;

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, maximum: number): value is string =>
  typeof value === 'string' &&
  !!value &&
  value.length <= maximum &&
  !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value);
const unsupported = (reason: UnavailableReason): OptionStatus => ({
  status: 'unsupported',
  reason,
});

function httpsEndpoint(value: string) {
  if (!/^https:\/\/[^/?#]+/iu.test(value) || /[\s\\?#{}]/u.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {
    // Malformed server URLs are not launchable options.
  }
  return undefined;
}

function credentialDeclaration(value: unknown): McpRegistryCredentialHeader | undefined {
  if (
    !object(value) ||
    typeof value.name !== 'string' ||
    value.default !== undefined ||
    (value.choices !== undefined && (!Array.isArray(value.choices) || value.choices.length))
  )
    return;
  const header = value.name.toLowerCase();
  if (!isMcpRegistryCredentialHeader(header)) return;
  if (value.value === undefined && value.variables === undefined) {
    const declaredAccessId = header === 'cf-access-client-id' && value.isRequired === true;
    if (header !== 'authorization' && (value.isSecret === true || declaredAccessId)) return header;
    return;
  }
  if (!text(value.value, 128)) return;
  const variable = (
    header === 'authorization' ? /^Bearer \{([a-z_][a-z\d_]*)\}$/iu : /^\{([a-z_][a-z\d_]*)\}$/iu
  ).exec(value.value)?.[1];
  if (!variable) return;
  if (value.variables !== undefined) {
    if (
      !object(value.variables) ||
      Object.keys(value.variables).length !== 1 ||
      !Object.hasOwn(value.variables, variable)
    )
      return;
    const input = value.variables[variable];
    if (
      !object(input) ||
      input.value !== undefined ||
      input.default !== undefined ||
      (input.choices !== undefined && (!Array.isArray(input.choices) || input.choices.length))
    )
      return;
  }
  return header;
}

function omittedRegistryInput(input: unknown, namePattern: RegExp) {
  return (
    object(input) &&
    input.isRequired === false &&
    text(input.name, 128) &&
    namePattern.test(input.name) &&
    input.value === undefined &&
    input.default === undefined &&
    input.variables === undefined &&
    (input.choices === undefined || (Array.isArray(input.choices) && input.choices.length === 0))
  );
}

function omittedRegistryInputs(value: unknown, namePattern: RegExp) {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= optionLimit &&
      value.every((input) => omittedRegistryInput(input, namePattern)))
  );
}

function remoteCredentials(value: unknown): McpRegistryCredential | false | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > optionLimit) return false;
  const names = new Set<string>();
  const credentials: McpRegistryCredentialHeader[] = [];
  for (const input of value) {
    if (!object(input) || typeof input.name !== 'string' || !mcpHeaderName.test(input.name))
      return false;
    const name = input.name.toLowerCase();
    if (names.has(name)) return false;
    names.add(name);
    if (omittedRegistryInput(input, mcpHeaderName)) continue;
    const header = credentialDeclaration(input);
    if (!header) return false;
    credentials.push(header);
  }
  if (!credentials.length) return;
  const declared = credentials.length === 1 ? credentials[0] : credentials.sort();
  return isMcpRegistryCredential(declared) ? declared : false;
}

export function registryHostMirrors(read: McpEnvironmentReader = readMcpHostEnvironment) {
  const mirror = (name: string) => {
    const value = read(name);
    if (!value) return undefined;
    const result = httpsEndpoint(value);
    if (!result || result.length > 512) throw Error('registry_host_mirror_invalid');
    return result;
  };
  return {
    npm: mirror('KITE_MARKETPLACE_NPM_REGISTRY'),
    pypi: mirror('KITE_MARKETPLACE_PYPI_INDEX'),
  };
}

export function registryHostLaunch(
  input: AgentPluginStdio,
  mirrors: ReturnType<typeof registryHostMirrors>,
) {
  const args = [...input.args];
  if (input.command === 'npx' && mirrors.npm) args[2] = `--registry=${mirrors.npm}`;
  if (input.command === 'uvx' && mirrors.pypi) args[3] = mirrors.pypi;
  return { ...input, args };
}

function resolveRemote(value: unknown, name: string): OptionStatus {
  if (!object(value) || value.type !== 'streamable-http')
    return unsupported('registry_transport_unsupported');
  if (!text(value.url, 2048) || !/^https:\/\/[^/?#]+/iu.test(value.url))
    return unsupported('registry_remote_url_invalid');
  if (/[{}]/u.test(value.url))
    return { status: 'needs-config', reason: 'registry_remote_config_required' };
  const endpoint = httpsEndpoint(value.url);
  if (!endpoint) return unsupported('registry_remote_url_invalid');
  const registryCredential = remoteCredentials(value.headers);
  if (registryCredential === false)
    return { status: 'needs-config', reason: 'registry_remote_config_required' };
  return {
    status: 'ready',
    component: {
      name,
      transport: 'streamable-http',
      endpoint,
      ...(registryCredential ? { registryCredential } : {}),
    },
  };
}

function defaultIndex(value: unknown, kind: 'npm' | 'pypi') {
  if (value === undefined) return true;
  if (!text(value, 255)) return false;
  const endpoint = httpsEndpoint(value);
  return kind === 'npm'
    ? endpoint === 'https://registry.npmjs.org/'
    : endpoint === 'https://pypi.org/' ||
        ['https://pypi.org/simple', 'https://pypi.org/simple/'].includes(endpoint ?? '');
}

function literalArgumentSyntax(value: string) {
  return !/[{}]/u.test(value) && !mcpSecretName.test(/^--?([^=]+)=/u.exec(value)?.[1] ?? '');
}

function packageLiteral(value: unknown): value is string {
  return text(value, 8192) && literalArgumentSyntax(value);
}

function packageArgumentValue(
  input: RegistryPackageArgumentInput,
  value: unknown,
): value is string {
  if (!text(value, 2048) || !value.trim() || !configurableArgumentText.test(value)) return false;
  const start = value.trimStart();
  if (
    /^(?:[/\\]|(?:\.\.?|~)[/\\]|[a-z]:[/\\]|file:)/iu.test(start) ||
    (!input.name && start.startsWith('-'))
  )
    return false;
  if (input.format === 'boolean' && value !== 'true' && value !== 'false') return false;
  if (
    input.format === 'number' &&
    (!/^[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/u.test(value) || !Number.isFinite(Number(value)))
  )
    return false;
  return !input.choices || input.choices.includes(value);
}

function packageArgumentInput(
  value: unknown,
  index: number,
): RegistryPackageArgumentInput | undefined {
  if (!object(value)) return;
  const { id, name, valueHint, format, choices } = value;
  if (
    id !== `argument-${index}` ||
    Object.keys(value).some(
      (key) => !['id', 'name', 'valueHint', 'format', 'choices'].includes(key),
    ) ||
    (format !== 'string' && format !== 'number' && format !== 'boolean') ||
    (name !== undefined
      ? !text(name, 128) ||
        !argumentName.test(name) ||
        mcpSecretName.test(name) ||
        valueHint !== undefined
      : !text(valueHint, 128) ||
        !valueHint.trim() ||
        /[{}]/u.test(valueHint) ||
        mcpSecretName.test(valueHint))
  )
    return;
  const input: RegistryPackageArgumentInput = {
    id,
    ...(typeof name === 'string' ? { name } : { valueHint: valueHint as string }),
    format,
  };
  if (choices === undefined) return input;
  if (
    !Array.isArray(choices) ||
    !choices.length ||
    choices.length > optionLimit ||
    new Set(choices).size !== choices.length ||
    !choices.every((choice) => packageArgumentValue(input, choice))
  )
    return;
  return { ...input, choices: [...choices] };
}

function validPackageArgumentPlan(plan: readonly RegistryPackageArgument[]) {
  if (
    !plan.some((step) => 'input' in step) ||
    Buffer.byteLength(JSON.stringify(plan)) > argumentBytes
  )
    return false;
  const fixedNames = new Set<string>();
  const inputNames = new Set<string>();
  for (const step of plan) {
    if ('literal' in step) {
      if (!configurableArgumentText.test(step.literal)) return false;
      const name = step.literal.split('=', 1)[0]!.toLowerCase();
      if (argumentName.test(name)) fixedNames.add(name);
    } else if (step.input.name) {
      const name = step.input.name.toLowerCase();
      if (inputNames.has(name)) return false;
      inputNames.add(name);
    }
  }
  return [...inputNames].every((name) => !fixedNames.has(name));
}

function packageArguments(
  value: unknown,
):
  | { args: string[]; plan?: readonly RegistryPackageArgument[] }
  | 'registry_package_arguments_invalid'
  | 'registry_package_config_required' {
  if (value === undefined) return { args: [] };
  if (!Array.isArray(value) || value.length > optionLimit)
    return 'registry_package_arguments_invalid';
  const args: string[] = [];
  const plan: RegistryPackageArgument[] = [];
  for (const input of value) {
    if (!object(input)) return 'registry_package_arguments_invalid';
    let flag: string | undefined;
    if (input.type === 'named') {
      if (!text(input.name, 128) || !argumentName.test(input.name))
        return 'registry_package_arguments_invalid';
      flag = input.name;
    } else if (input.type !== 'positional') return 'registry_package_arguments_invalid';
    const hint = flag ?? input.valueHint;
    const value = input.value ?? input.default;
    if (
      input.isSecret === true ||
      (typeof hint === 'string' && mcpSecretName.test(hint)) ||
      input.variables !== undefined ||
      input.format === 'filepath' ||
      (typeof value === 'string' && !literalArgumentSyntax(value))
    )
      return 'registry_package_config_required';
    if (value === undefined) {
      if (input.isRequired !== true) continue;
      if (
        (input.isSecret !== undefined && input.isSecret !== false) ||
        (input.isRepeated !== undefined && input.isRepeated !== false)
      )
        return 'registry_package_config_required';
      const field = packageArgumentInput(
        {
          id: `argument-${plan.length}`,
          ...(flag ? { name: flag } : { valueHint: input.valueHint }),
          format: input.format === undefined ? 'string' : input.format,
          choices: input.choices,
        },
        plan.length,
      );
      if (!field) return 'registry_package_config_required';
      plan.push({ input: field });
      continue;
    }
    if (!text(value, 8192) || input.isRepeated === true)
      return 'registry_package_arguments_invalid';
    const argument = flag ? `${flag}=${value}` : value;
    if (argument.length > 8192) return 'registry_package_arguments_invalid';
    args.push(argument);
    plan.push({ literal: argument });
  }
  if (plan.length === args.length)
    return Buffer.byteLength(JSON.stringify(args)) <= argumentBytes
      ? { args }
      : 'registry_package_arguments_invalid';
  return validPackageArgumentPlan(plan) ? { args: [], plan } : 'registry_package_arguments_invalid';
}

function readPackageArgumentPlan(value: unknown): readonly RegistryPackageArgument[] | undefined {
  if (!Array.isArray(value) || value.length > optionLimit) return;
  const plan: RegistryPackageArgument[] = [];
  for (const step of value) {
    if (!object(step) || Object.keys(step).length !== 1) return;
    if (Object.hasOwn(step, 'literal')) {
      if (!packageLiteral(step.literal)) return;
      plan.push({ literal: step.literal });
    } else {
      if (!Object.hasOwn(step, 'input')) return;
      const input = packageArgumentInput(step.input, plan.length);
      if (!input) return;
      plan.push({ input });
    }
  }
  return validPackageArgumentPlan(plan) ? plan : undefined;
}

export function registryPackageArgumentFields(
  component: AgentPluginMcp,
): readonly RegistryPackageArgumentInput[] {
  return (
    component.registryPackageArguments?.flatMap((step) => ('input' in step ? [step.input] : [])) ??
    []
  );
}

/** Materialize only declared application arguments after the already verified launcher prefix. */
export function resolveRegistryPackageArguments(
  component: AgentPluginMcp,
  values: unknown,
): AgentPluginStdio | undefined {
  const { stdio, registryPackageArguments } = component;
  if (!registryPackageArguments || !stdio) return stdio;
  if (!object(values)) return;
  const prototype = Object.getPrototypeOf(values);
  if (prototype !== Object.prototype && prototype !== null) return;
  const expected = registryPackageArgumentFields(component);
  if (Reflect.ownKeys(values).length !== expected.length) return;
  const captured: Record<string, string> = Object.create(null);
  for (const input of expected) {
    const descriptor = Object.getOwnPropertyDescriptor(values, input.id);
    if (!descriptor?.enumerable || !packageArgumentValue(input, descriptor.value)) return;
    captured[input.id] = descriptor.value;
  }
  if (Buffer.byteLength(JSON.stringify(captured)) > argumentInputBytes) return;
  const args = registryPackageArguments.map((step) => {
    if ('literal' in step) return step.literal;
    const value = captured[step.input.id]!;
    return step.input.name ? `${step.input.name}=${value}` : value;
  });
  if (
    !args.every((arg) => configurableArgumentText.test(arg)) ||
    Buffer.byteLength(JSON.stringify(args)) > argumentBytes
  )
    return;
  return { ...stdio, args: [...stdio.args, ...args] };
}

function sealedPackageEnvironment(
  value: unknown,
): readonly RegistryPackageEnvironmentField[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) return;
  const names = new Set<string>();
  const fields: RegistryPackageEnvironmentField[] = [];
  for (const field of value) {
    if (
      !object(field) ||
      Object.keys(field).sort().join(',') !== 'name,secret' ||
      !isRegistryApplicationEnvironmentName(field.name) ||
      typeof field.secret !== 'boolean' ||
      (!field.secret && mcpSecretName.test(field.name)) ||
      names.has(field.name.toUpperCase())
    )
      return;
    names.add(field.name.toUpperCase());
    fields.push({ name: field.name, secret: field.secret });
  }
  return fields;
}

function packageEnvironment(
  value: unknown,
): readonly RegistryPackageEnvironmentField[] | undefined {
  if (omittedRegistryInputs(value, /^[a-z_][a-z\d_]*$/iu)) return [];
  if (!Array.isArray(value) || value.length > optionLimit) return;
  const fields = [];
  const names = new Set<string>();
  for (const declaration of value) {
    if (!object(declaration) || typeof declaration.name !== 'string') return;
    const folded = declaration.name.toUpperCase();
    if (names.has(folded)) return;
    names.add(folded);
    if (omittedRegistryInputs([declaration], /^[a-z_][a-z\d_]*$/iu)) continue;
    if (
      declaration.isRequired !== true ||
      (declaration.isSecret !== undefined && typeof declaration.isSecret !== 'boolean') ||
      (declaration.format !== undefined && declaration.format !== 'string') ||
      declaration.value !== undefined ||
      declaration.default !== undefined ||
      declaration.variables !== undefined ||
      (declaration.choices !== undefined &&
        (!Array.isArray(declaration.choices) || declaration.choices.length !== 0))
    )
      return;
    fields.push({
      name: declaration.name,
      secret: declaration.isSecret === true || mcpSecretName.test(declaration.name),
    });
  }
  return sealedPackageEnvironment(fields);
}

function resolvePackage(
  value: Record<string, unknown>,
  kind: 'npm' | 'pypi',
  name: string,
): OptionStatus {
  if (!object(value.transport) || value.transport.type !== 'stdio')
    return unsupported('registry_transport_unsupported');
  const { identifier, version } = value;
  const packagePattern = kind === 'npm' ? npmPackagePattern : pypiPackagePattern;
  const versionPattern = kind === 'npm' ? npmVersionPattern : pypiVersionPattern;
  if (
    !text(identifier, 214) ||
    !packagePattern.test(identifier) ||
    (kind === 'pypi' && /^python(?:\d+(?:\.\d+)?)?$/iu.test(identifier)) ||
    !text(version, 128) ||
    !versionPattern.test(version)
  )
    return unsupported('registry_package_version_invalid');
  if (!defaultIndex(value.registryBaseUrl, kind))
    return unsupported('registry_package_index_unsupported');
  if (value.fileSha256 !== undefined) return unsupported('registry_package_integrity_unsupported');
  const command = kind === 'npm' ? 'npx' : 'uvx';
  if (
    (value.runtimeHint !== undefined && value.runtimeHint !== command) ||
    (value.runtimeArguments !== undefined &&
      (!Array.isArray(value.runtimeArguments) || value.runtimeArguments.length > 0))
  )
    return unsupported('registry_runtime_arguments_unsupported');
  const environment = packageEnvironment(value.environmentVariables);
  if (environment === undefined)
    return { status: 'needs-config', reason: 'registry_package_config_required' };
  const args = packageArguments(value.packageArguments);
  if (args === 'registry_package_config_required') return { status: 'needs-config', reason: args };
  if (typeof args === 'string') return unsupported(args);
  const launcherArgs =
    kind === 'npm'
      ? [
          '--yes',
          '--ignore-scripts',
          '--registry=https://registry.npmjs.org/',
          '--',
          `${identifier}@${version}`,
        ]
      : [
          '--no-config',
          '--no-python-downloads',
          '--default-index',
          'https://pypi.org/simple',
          '--from',
          `${identifier}==${version}`,
          '--',
          identifier,
        ];
  return {
    status: 'ready',
    component: {
      name,
      transport: 'stdio',
      stdio: { command, args: [...launcherArgs, ...args.args], env: {} },
      ...(args.plan ? { registryPackageArguments: args.plan } : {}),
      ...(environment.length ? { registryPackageEnvironment: environment } : {}),
    },
  };
}

/** Maps an exact Registry server response to inert options for the managed MCP installer. */
export function resolveRegistryMcpOptions(
  server: unknown,
  expected: { serverName: string; version: string },
): RegistryMcpOption[] {
  const { serverName, version } = expected;
  if (
    !object(server) ||
    !text(serverName, 200) ||
    !serverNamePattern.test(serverName) ||
    !text(version, 255) ||
    server.name !== serverName ||
    server.version !== version
  )
    throw Error('registry_server_revision_mismatch');
  const name = serverName.split('/')[1]!.slice(0, 128);
  const options = new Map<string, RegistryMcpOption>();
  const add = (kind: RegistryOptionKind, status: OptionStatus) => {
    const id = createHash('sha256')
      .update(JSON.stringify([serverName, version, kind, status]))
      .digest('hex');
    options.set(id, { id, kind, ...status });
  };
  for (const [key, choices] of [
    ['remotes', server.remotes],
    ['packages', server.packages],
  ] as const) {
    if (choices === undefined) continue;
    if (!Array.isArray(choices) || choices.length > optionLimit) {
      add('other', unsupported('registry_distribution_unavailable'));
      continue;
    }
    for (const value of choices as unknown[]) {
      if (key === 'remotes') {
        add(
          object(value) && value.type === 'streamable-http' ? 'streamable-http' : 'other',
          resolveRemote(value, name),
        );
      } else if (object(value) && (value.registryType === 'npm' || value.registryType === 'pypi')) {
        add(value.registryType, resolvePackage(value, value.registryType, name));
      } else add('other', unsupported('registry_distribution_unavailable'));
    }
  }
  if (!options.size) add('other', unsupported('registry_distribution_unavailable'));
  return [...options.values()];
}

/** Recover the bounded, immutable declaration accepted by the host at installation. */
export function registryInspection(value: unknown): AgentPluginPackage & {
  context: RegistryPluginContext;
  revision: string;
  format: 'registry';
  metadataPaths: readonly [];
} {
  const fail = (): never => {
    throw Error('registry_server_revision_mismatch');
  };
  if (!object(value)) return fail();
  const { registryUrl, serverName, version, optionId, kind, component } = value;
  if (
    !text(registryUrl, 512) ||
    !httpsEndpoint(registryUrl) ||
    !text(serverName, 200) ||
    !serverNamePattern.test(serverName) ||
    !text(version, 255) ||
    !text(optionId, 64) ||
    !/^[a-f0-9]{64}$/u.test(optionId) ||
    (kind !== 'streamable-http' && kind !== 'npm' && kind !== 'pypi') ||
    !object(component)
  )
    return fail();
  const name = serverName.split('/')[1]!.slice(0, 128);
  let normalized: AgentPluginMcp;
  if (kind === 'streamable-http') {
    if (
      component.transport !== kind ||
      !text(component.endpoint, 2048) ||
      component.registryPackageArguments !== undefined ||
      component.registryPackageEnvironment !== undefined
    )
      return fail();
    const endpoint = httpsEndpoint(component.endpoint);
    const credential = component.registryCredential;
    if (!endpoint || (credential !== undefined && !isMcpRegistryCredential(credential)))
      return fail();
    normalized = {
      name,
      transport: 'streamable-http',
      endpoint,
      ...(credential ? { registryCredential: credential } : {}),
    };
  } else {
    if (
      component.transport !== 'stdio' ||
      !object(component.stdio) ||
      !Array.isArray(component.stdio.args)
    )
      return fail();
    const args: unknown[] = component.stdio.args;
    const reference = args[kind === 'npm' ? 4 : 5];
    if (!text(reference, 350)) return fail();
    const delimiter = kind === 'npm' ? reference.lastIndexOf('@') : reference.indexOf('==');
    if (delimiter < 1) return fail();
    const identifier = reference.slice(0, delimiter);
    const packageVersion = reference.slice(delimiter + (kind === 'npm' ? 1 : 2));
    const parsed = resolvePackage(
      { identifier, version: packageVersion, transport: { type: 'stdio' } },
      kind,
      name,
    );
    if (parsed.status !== 'ready' || !parsed.component.stdio) return fail();
    const launch = parsed.component.stdio;
    const rest = args.slice(launch.args.length);
    if (
      component.stdio.command !== launch.command ||
      JSON.stringify(args.slice(0, launch.args.length)) !== JSON.stringify(launch.args) ||
      rest.length > optionLimit ||
      !rest.every(packageLiteral)
    )
      return fail();
    const declared = component.registryPackageArguments;
    if (declared === undefined) {
      normalized = { ...parsed.component, stdio: { ...launch, args: args as string[] } };
    } else {
      const plan = readPackageArgumentPlan(declared);
      if (!plan || rest.length || component.registryCredential !== undefined) return fail();
      normalized = { ...parsed.component, registryPackageArguments: plan };
    }
    if (component.registryPackageEnvironment !== undefined) {
      const environment = sealedPackageEnvironment(component.registryPackageEnvironment);
      if (!environment || component.registryCredential !== undefined) return fail();
      normalized = { ...normalized, registryPackageEnvironment: environment };
    }
  }
  const payload = { status: 'ready', component: normalized };
  const expected = createHash('sha256')
    .update(JSON.stringify([serverName, version, kind, payload]))
    .digest('hex');
  if (optionId !== expected) return fail();
  const context: RegistryPluginContext = {
    registryUrl,
    serverName,
    version,
    optionId,
    kind,
    component: normalized,
  };
  return {
    context,
    revision: createHash('sha256')
      .update(JSON.stringify([registryUrl, optionId]))
      .digest('hex')
      .slice(0, 40),
    format: 'registry',
    metadataPaths: [],
    manifest: { name, version },
    skills: [],
    mcp: [normalized],
    diagnostics: [],
  };
}
