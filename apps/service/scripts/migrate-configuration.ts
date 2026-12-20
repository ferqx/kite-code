import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  ConfigurationError,
  type CredentialBackend,
  createCredentialVault,
  createOsCredentialBackend,
  type JsonObject,
  migrateConfigurationFile,
  readConfigurationFile,
} from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { projectSettings } from '../src/configuration-document';
import { createUserConfiguration } from '../src/user-configuration';
import { searchCredentialHint } from '../src/web-search-configuration';
import {
  check,
  convertMcp,
  convertModels,
  convertSelection,
  MigrationError,
  record,
  type SecretImport,
} from './legacy-configuration';

type Options = {
  home: string;
  profile?: string;
  project?: string;
  apply?: boolean;
  backend?: (namespace: string) => CredentialBackend;
};
function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  check(!stat || stat.isDirectory(), '配置目录不是普通目录');
  return path;
}
function move(raw: JsonObject, target: JsonObject, keys: string[]) {
  for (const key of keys) {
    if (raw[key] === undefined) continue;
    check(target[key] === undefined, '重复字段 ' + key);
    target[key] = raw[key]!;
    delete raw[key];
  }
}

function prepare(raw: JsonObject, preferences: JsonObject, names: string[], project: boolean) {
  const agent = record(raw.agent ?? {}, 'agent');
  move(raw, agent, ['compression', 'autoApproval', 'maxSubagents', 'webSearch']);
  convertSelection(raw, agent, names, project);
  let imports: SecretImport[] = [];
  if (!project) {
    const ui = record(raw.ui ?? {}, 'ui');
    move(raw, ui, ['language', 'theme', 'colorPreset', 'interactionMode']);
    for (const key of ['language', 'theme', 'colorPreset'])
      if (preferences[key] !== undefined && ui[key] === undefined) ui[key] = preferences[key]!;
    if (Object.keys(ui).length) raw.ui = ui;
    if (raw.webFetch !== undefined) {
      const network = record(raw.network ?? {}, 'network');
      move(raw, network, ['webFetch']);
      raw.network = network;
    }
    if (Array.isArray(raw.searchProviders)) {
      const entries: JsonObject = Object.create(null);
      for (const v of raw.searchProviders) {
        const { id, ...entry } = record(v, 'searchProviders');
        check(typeof id === 'string' && !Object.hasOwn(entries, id), 'searchProviders.id');
        entries[id] = entry;
      }
      raw.searchProviders = entries;
    }
    if (agent.webSearch) {
      const search = record(agent.webSearch, 'webSearch');
      if (search.bindingId !== undefined) {
        check(search.providerId === undefined, 'webSearch.providerId');
        search.providerId = search.bindingId;
        delete search.bindingId;
      }
    }
    imports = convertModels(raw, agent);
  }
  if (Object.keys(agent).length) raw.agent = agent;
  return imports;
}

function chooseProfile(root: string, requested?: string) {
  const production = directory(join(root, 'unified-agent'));
  const dev = directory(join(root, 'development'));
  const standard = directory(join(production, 'default'));
  const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
  if (!requested && exists(dev) && exists(standard)) {
    throw new MigrationError('检测到两套 Profile，请传 --profile development 或 --profile default');
  }
  const profile = requested ?? (exists(standard) ? 'default' : 'development');
  check(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(profile), '--profile');
  return selectProfile({ dataRoot: profile === 'development' ? root : production, profile });
}

export async function migrate(options: Options) {
  const root = directory(join(realpathSync(options.home), '.kite-code'));
  const project = options.project ? realpathSync(resolve(options.project)) : undefined;
  check(!project || !options.profile, '--project 和 --profile 请分开执行');
  const target = project ? directory(join(project, '.kite-code')) : root;
  check(!project || target !== root, '用户目录不能作为项目迁移');
  const policy = project ? 'scope' : 'private';
  const read = (path: string) => readConfigurationFile({ path, windowsPathPolicy: policy });
  const main = read(join(target, 'kite-code.jsonc'));
  const mcp = read(join(target, 'mcp.json'));
  const profile = project ? undefined : chooseProfile(root, options.profile);
  const legacy = profile ? directory(profile.profilePath) : undefined;
  const source = project && !main.exists ? read(join(project, 'kite-agent.jsonc')) : main;
  const mcpSource = legacy && !mcp.exists ? read(join(legacy, 'mcp.json')) : mcp;
  const preferences =
    legacy && !main.value.ui
      ? read(join(directory(join(legacy, 'ui')), 'preferences.jsonc'))
      : undefined;
  const mainValue = structuredClone(source.value);
  const definition = convertMcp(mcpSource.value, !!project);
  const names = Object.keys(definition.mcpServers);
  const references = [...names];
  if (project && Array.isArray(mainValue.mcp)) {
    const global = readConfigurationFile({
      path: join(root, 'mcp.json'),
      windowsPathPolicy: 'private',
    });
    references.push(...Object.keys(record(global.value.mcpServers ?? {}, 'mcpServers')));
  }
  const imports = prepare(mainValue, preferences?.value ?? {}, references, !!project);
  const validate = () =>
    project ? projectSettings(mainValue) : createUserConfiguration(main.path).normalize(mainValue);
  validate();
  const same = (a: JsonObject, b: JsonObject) =>
    isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
  const changeMain = !same(main.value, mainValue);
  let changeMcp = mcpSource.exists && (!mcp.exists || !same(mcp.value, definition));
  if (mcp.exists && !changeMcp) {
    try {
      readConfigurationFile({ path: mcp.path, windowsPathPolicy: policy, strictJson: true });
    } catch (error) {
      if (!(error instanceof ConfigurationError && error.code === 'invalid_json')) throw error;
      changeMcp = true;
    }
  }
  const files = [...(changeMain ? [main.path] : []), ...(changeMcp ? [mcp.path] : [])];
  const backupDirectory = join(root, '.config-migration-backups');
  const result = {
    profile: profile?.profile,
    files,
    backupDirectory,
    credentials: imports.length,
    servers: names.length,
  };
  if (!files.length || !options.apply) return result;
  // The old vault remains intact. Only new references become reachable from the new file.
  const backend =
    options.backend ??
    ((accountNamespace) => createOsCredentialBackend({ service: 'kite-agent', accountNamespace }));
  const created: string[] = [];
  let published = false;
  const vault =
    profile && imports.length
      ? createCredentialVault({ backend: backend('profile-' + profile.profileAccessKey) })
      : undefined;
  const current = (doc: ReturnType<typeof read>) =>
    check(read(doc.path).etag === doc.etag, '文件已改变，请重新预览');
  const checkSources = () => {
    directory(target);
    if (legacy) directory(legacy);
    if (source !== main) current(source);
    if (mcpSource !== mcp) current(mcpSource);
    if (preferences) current(preferences);
  };
  try {
    if (vault) {
      const old = createCredentialVault({ backend: backend('user-models') });
      for (const item of imports) {
        const key = item.inline ?? (await old.resolve(item.reference!));
        const { id } = await vault.put(key);
        created.push(id);
        check((await vault.resolve(id)) === key, '系统凭据库校验失败');
        item.provider.credentialRef = id;
        const hint = searchCredentialHint(item.provider.baseURL, id, key);
        if (hint) item.provider.searchCredential = { ...hint };
        else delete item.provider.searchCredential;
      }
      validate();
    }
    current(main);
    current(mcp);
    checkSources();
    // Publish restrictions before making newly imported services discoverable.
    let currentMain = main;
    if (changeMain) {
      currentMain = migrateConfigurationFile({
        path: main.path,
        ifMatch: main.etag,
        windowsPathPolicy: policy,
        value: mainValue,
        backupDirectory,
        checkSources: () => {
          checkSources();
          current(mcp);
        },
      });
      published = true;
    }
    if (changeMcp)
      migrateConfigurationFile({
        path: mcp.path,
        ifMatch: mcp.etag,
        windowsPathPolicy: policy,
        value: definition,
        backupDirectory,
        checkSources: () => {
          checkSources();
          current(currentMain);
        },
      });
    return result;
  } catch (error) {
    if (published) throw new MigrationError('主文件已保存，MCP 文件未确认。请检查文件并重新预览');
    if (
      vault &&
      !(error instanceof ConfigurationError && error.code === 'configuration_publication_uncertain')
    ) {
      for (const id of created) await vault.revoke(id);
    }
    throw error;
  }
}

function diagnostic(error: unknown) {
  if (error instanceof MigrationError) return error.message;
  if (!(error instanceof ConfigurationError)) return '请检查配置格式、目录权限和系统凭据库';
  if (error.code === 'credential_unavailable')
    return '无法读取原模型密钥或写入目标系统凭据库。请在原设备的对应系统账户下解锁凭据库后重试。';
  if (error.code === 'configuration_publication_uncertain')
    return '写入结果待核实，请检查文件和备份后重新预览。';
  if (error.code === 'invalid_jsonc') return 'JSONC 文法错误或存在重复键，请检查原配置文件。';
  if (error.code === 'invalid_configuration') {
    // Only report known section names. Parser messages can include user data.
    const section = error.message.split(' ')[1]?.split('.')[0];
    const known = [
      'ui',
      'network',
      'providers',
      'agent',
      'searchProviders',
      'skillSources',
      'features',
      'autoReview',
      'compaction',
      'permissions',
      'localDebug',
      'sessionLogging',
      'telemetry',
    ];
    return (
      '存在不支持的字段或字段类型错误' +
      (section && known.includes(section) ? '（' + section + '）' : '') +
      '，请核对原配置。'
    );
  }
  return error.code;
}

if (import.meta.main) {
  const usage =
    'bun run config:migrate [--apply] [--profile development|default|名称] [--project 项目根目录]';
  try {
    const options: Options = { home: homedir() };
    const args = process.argv.slice(2);
    while (args.length) {
      const arg = args.shift();
      if (arg === '--help') {
        console.log(usage);
        process.exit(0);
      } else if (arg === '--apply' || arg === '--dry-run') {
        check(options.apply === undefined, usage);
        options.apply = arg === '--apply';
      } else if (arg === '--profile' || arg === '--project') {
        const key = arg === '--profile' ? 'profile' : 'project';
        const v = args.shift();
        check(!options[key] && v && !v.startsWith('--'), usage);
        options[key] = v;
      } else throw new MigrationError(usage);
    }
    const result = await migrate(options);
    console.log(options.apply ? '迁移执行完成' : '仅预览，未写入文件或凭据');
    if (result.profile) console.log('Profile', result.profile);
    if (!result.files.length) console.log('没有需要迁移的配置');
    else {
      for (const file of result.files) console.log(file);
      console.log('模型凭据数量', result.credentials, 'MCP 服务数量', result.servers);
      console.log('被替换文件的私有备份目录', result.backupDirectory);
      console.log('旧文件和备份可能包含密钥，请勿上传。MCP 授权仍需在本机核对。');
      if (!options.apply) console.log('退出 Kite 后，加 --apply 执行迁移。');
    }
  } catch (error) {
    console.error('迁移停止', diagnostic(error));
    process.exitCode = 1;
  }
}
