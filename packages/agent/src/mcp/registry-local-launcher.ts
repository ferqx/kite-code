import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  isRegistryApplicationEnvironmentName,
  registryApplicationStageVariable,
} from '../config/mcp-entry';
import { registryLocalStartupFailure } from './errors';
import { prepareRegistryNpm } from './registry-npm-launch';
import { prepareRegistryPypi } from './registry-pypi-launch';

type RegistryLaunchBase = {
  name: string;
  version: string;
  stagingRoot: string;
  index: string;
  cache: string;
  environmentNames: readonly string[];
};
export type RegistryNpmLaunchSpec = RegistryLaunchBase & { kind: 'npm'; npmCli: string };
export type RegistryPypiLaunchSpec = RegistryLaunchBase & {
  kind: 'pypi';
  uv: string;
  python: string;
};
type LaunchSpec = RegistryNpmLaunchSpec | RegistryPypiLaunchSpec;
type InstallInvocation = {
  command: string;
  args: string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
};
export type RegistryLocalLaunchContext = {
  stage: string;
  installerEnv: Readonly<Record<string, string>>;
  runInstaller(invocation: InstallInvocation): Promise<void>;
};
export type RegistryLocalApp = { command: string; args: string[] };

const baseEnvironment = [
  'PATH',
  'SYSTEMROOT',
  'WINDIR',
  'HOME',
  'USERPROFILE',
  'TMP',
  'TEMP',
  'TMPDIR',
  'PLUGIN_ROOT',
  'PLUGIN_DATA',
];
const npmName = /^(?:@[a-z\d][a-z\d._-]*\/)?[a-z\d][a-z\d._-]*$/u;
const npmVersion =
  /^\d+\.\d+\.\d+(?:-[a-z\d-]+(?:\.[a-z\d-]+)*)?(?:\+[a-z\d-]+(?:\.[a-z\d-]+)*)?$/iu;
const pypiName = /^[a-z\d](?:[a-z\d._-]*[a-z\d])?$/iu;
const pypiVersion =
  /^(?:\d+!)?\d+(?:\.\d+)*(?:(?:a|b|rc)\d+)?(?:\.post\d+)?(?:\.dev\d+)?(?:\+[a-z\d]+(?:[._-][a-z\d]+)*)?$/iu;
const invalid = (): never => {
  throw Error('registry_local_launch_invalid');
};

class RegistryDependencyError extends Error {}

function launchSpecification(raw: string): LaunchSpec {
  if (raw.length > 8192) return invalid();
  const value = JSON.parse(raw) as LaunchSpec;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const { kind, name, version, stagingRoot, index, cache, environmentNames } = value;
  const keys = ['kind', 'name', 'version', 'stagingRoot', 'index', 'cache', 'environmentNames'];
  if (
    (kind !== 'npm' && kind !== 'pypi') ||
    typeof name !== 'string' ||
    name.length > 214 ||
    typeof version !== 'string' ||
    version.length > 128 ||
    typeof stagingRoot !== 'string' ||
    !isAbsolute(stagingRoot) ||
    typeof cache !== 'string' ||
    !isAbsolute(cache) ||
    typeof index !== 'string' ||
    index.length > 512 ||
    !Array.isArray(environmentNames) ||
    environmentNames.length > 16 ||
    !environmentNames.every(isRegistryApplicationEnvironmentName) ||
    new Set(environmentNames.map((name) => name.toUpperCase())).size !== environmentNames.length
  )
    return invalid();
  const url = new URL(index);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.href !== index
  )
    return invalid();
  if (kind === 'npm') {
    if (
      !npmName.test(name) ||
      !npmVersion.test(version) ||
      typeof value.npmCli !== 'string' ||
      !isAbsolute(value.npmCli)
    )
      return invalid();
    keys.push('npmCli');
  } else {
    if (
      !pypiName.test(name) ||
      /^python(?:\d+(?:\.\d+)?)?$/iu.test(name) ||
      !pypiVersion.test(version) ||
      typeof value.uv !== 'string' ||
      !isAbsolute(value.uv) ||
      typeof value.python !== 'string' ||
      !isAbsolute(value.python)
    )
      return invalid();
    keys.push('uv', 'python');
  }
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key)))
    return invalid();
  return value;
}

function ownedDirectory(path: string) {
  const state = lstatSync(path, { bigint: true });
  if (!state.isDirectory() || state.isSymbolicLink() || relative(path, realpathSync.native(path)))
    return invalid();
  return state;
}

function runChild(invocation: InstallInvocation, inherit: boolean) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: invocation.cwd,
      env: invocation.env,
      shell: false,
      windowsHide: true,
      stdio: inherit ? 'inherit' : 'ignore',
    });
    const deadline = inherit
      ? undefined
      : setTimeout(() => {
          try {
            child.kill();
          } catch {
            /* The guardian still owns the exact process tree. */
          }
          reject(Error('registry_local_dependency_install_timeout'));
        }, 45_000);
    child.once('error', (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(deadline);
      resolve(code ?? 1);
    });
  });
}

async function launch(raw: string, applicationArgs: string[]) {
  const spec = launchSpecification(raw);
  const ownedStage = process.env[registryApplicationStageVariable];
  delete process.env[registryApplicationStageVariable];
  if (ownedStage !== undefined && !/^install-[a-z\d]{6}$/iu.test(ownedStage)) return invalid();
  const configured: Record<string, string> = Object.create(null);
  for (const name of spec.environmentNames) {
    const value = process.env[name];
    delete process.env[name];
    if (!value || value.length > 8192 || value.includes('\0')) return invalid();
    configured[name] = value;
  }
  if (
    applicationArgs.length > 128 ||
    applicationArgs.some((value) => value.length > 8192 || value.includes('\0'))
  )
    return invalid();
  const appCwd = process.cwd();
  const applicationEnv: Record<string, string> = {};
  for (const name of baseEnvironment) {
    const value = process.env[name];
    if (value !== undefined) applicationEnv[name] = value;
  }
  const root = ownedDirectory(spec.stagingRoot);
  const stage = ownedStage
    ? join(spec.stagingRoot, ownedStage)
    : mkdtempSync(join(spec.stagingRoot, 'install-'));
  const original = ownedDirectory(stage);
  let dispatched = false;
  let installerClosed = true;
  try {
    const home = join(stage, 'home');
    const temp = join(stage, 'temp');
    for (const path of [home, temp]) mkdirSync(path, { mode: 0o700 });
    const systemRoot = applicationEnv.SYSTEMROOT;
    const installerEnv = Object.freeze({
      PATH: [dirname(process.execPath), ...(systemRoot ? [join(systemRoot, 'System32')] : [])].join(
        delimiter,
      ),
      ...(systemRoot ? { SYSTEMROOT: systemRoot, WINDIR: systemRoot } : {}),
      HOME: home,
      USERPROFILE: home,
      TMP: temp,
      TEMP: temp,
      TMPDIR: temp,
    });
    const context: RegistryLocalLaunchContext = {
      stage,
      installerEnv,
      async runInstaller(invocation) {
        if (
          Object.keys(invocation.env).some((name) =>
            spec.environmentNames.some(
              (configured) => configured.toUpperCase() === name.toUpperCase(),
            ),
          )
        )
          return invalid();
        installerClosed = false;
        let status: number;
        try {
          status = await runChild(invocation, false);
        } catch {
          throw new RegistryDependencyError();
        }
        installerClosed = true;
        if (status !== 0) throw new RegistryDependencyError();
      },
    };
    let app: RegistryLocalApp;
    try {
      app =
        spec.kind === 'npm'
          ? await prepareRegistryNpm(spec, context)
          : await prepareRegistryPypi(spec, context);
    } catch (error) {
      return error instanceof RegistryDependencyError
        ? registryLocalStartupFailure.dependencies.exit
        : registryLocalStartupFailure.entry.exit;
    }
    dispatched = true;
    const exit = await runChild(
      {
        command: app.command,
        args: [...app.args, ...applicationArgs],
        cwd: appCwd,
        env: { ...applicationEnv, ...configured },
      },
      true,
    );
    // An application exit has no authority to report a failure in the trusted preparation stage.
    return exit === 0 ? 0 : 1;
  } finally {
    // The managed connection reclaims its directory only after the guardian confirms the tree ended.
    if (!ownedStage && !dispatched && installerClosed) {
      const currentRoot = ownedDirectory(spec.stagingRoot);
      const current = ownedDirectory(stage);
      if (
        root.dev !== currentRoot.dev ||
        root.ino !== currentRoot.ino ||
        original.dev !== current.dev ||
        original.ino !== current.ino ||
        relative(dirname(stage), spec.stagingRoot) ||
        !/^install-[a-z\d]+$/iu.test(basename(stage))
      )
        invalid();
      rmSync(stage, { recursive: true, maxRetries: 3, retryDelay: 100 });
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    process.exitCode = await launch(process.argv[2] ?? '', process.argv.slice(3));
  } catch {
    process.stderr.write('registry_local_launch_failed\n');
    process.exitCode = 1;
  }
}
