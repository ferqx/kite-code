import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { initializeDesktopBuildEnvironment } from '../../../scripts/development/windows-desktop-environment';

function buildWindowsDisclosure(service: string, directory: string) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !['LINK', '_LINK_', 'CL', '_CL_'].includes(key.toUpperCase()),
    ),
  );
  initializeDesktopBuildEnvironment({ env });
  const object = join(directory, 'windows-disclosure.obj');
  const executable = join(directory, 'kite-disclosure.exe');
  try {
    const result = Bun.spawnSync(
      [
        env.KITE_WINDOWS_MSVC!,
        '/nologo',
        '/MT',
        '/std:c++17',
        '/utf-8',
        '/EHsc',
        '/O2',
        `/Fo${object}`,
        `/Fe${executable}`,
        join(service, 'native', 'windows-disclosure.cc'),
        '/link',
        'user32.lib',
        'ole32.lib',
        'oleaut32.lib',
        'uiautomationcore.lib',
        '/Brepro',
      ],
      { env, stdout: 'inherit', stderr: 'inherit' },
    );
    if (result.exitCode !== 0) throw Error('windows_disclosure_build_failed');
    return executable;
  } finally {
    rmSync(object, { force: true });
  }
}

export const skillInstallerScripts = 'packages/agent/assets/skills/skill-installer/scripts';

export function desktopBin(service: string) {
  const expected = JSON.parse(readFileSync(join(service, 'package.json'), 'utf8')).devDependencies[
    'agent-desktop'
  ];
  for (const root of [service, resolve(service, '../..')]) {
    const directory = join(root, 'node_modules/agent-desktop');
    const manifest = join(directory, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    if (pkg.name === 'agent-desktop' && pkg.version === expected) return join(directory, 'bin');
    break;
  }
  throw Error(
    `Missing or outdated agent-desktop@${expected}. Run bun install --frozen-lockfile at the repository root.`,
  );
}

/** Bundle once per service generation. The launcher uses the host runtime, never PATH. */
export async function buildSkillCli(output: string, service = resolve(import.meta.dir, '..')) {
  const scripts = resolve(service, '../..', skillInstallerScripts);
  const directory = resolve(output, 'skill-cli');
  mkdirSync(directory, { recursive: true });
  const build = await Bun.build({
    entrypoints: [join(scripts, 'main.ts')],
    outdir: directory,
    naming: 'main.mjs',
    target: 'node',
    packages: 'bundle',
    plugins: [
      {
        name: 'skill-cli-jsonc',
        setup(builder) {
          builder.onResolve({ filter: /^jsonc-parser$/ }, () => ({
            path: Bun.resolveSync('jsonc-parser/lib/esm/main.js', scripts),
          }));
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, 'skill_cli_build_failed');
  const windows = process.platform === 'win32';
  const launcher = join(directory, windows ? 'kite-skill-cli.exe' : 'kite-skill-cli');
  if (windows) {
    const cfg = Bun.spawnSync(['rustc', '--print', 'cfg']);
    const target = cfg.stdout.toString().match(/^target_env="(gnu|msvc)"\r?$/m)?.[1];
    if (!target) throw Error('skill_cli_linker_unsupported');
    const result = Bun.spawnSync(
      [
        'rustc',
        '--edition=2021',
        '-O',
        '-C',
        'linker=rust-lld',
        '-C',
        target === 'msvc' ? 'link-arg=/timestamp:0' : 'link-arg=--no-insert-timestamp',
        '--remap-path-prefix',
        `${scripts}=C:\\kite-source`,
        join(scripts, 'launcher.rs'),
        '-o',
        launcher,
      ],
      { stderr: 'inherit' },
    );
    if (result.exitCode !== 0) throw Error('skill_cli_launcher_build_failed');
  } else {
    writeFileSync(
      launcher,
      `#!/bin/sh
set -eu
unset NODE_PATH NODE_OPTIONS NODE_COMPILE_CACHE BUN_OPTIONS
script="\${0%/*}/main.mjs"
runtime=$1
shift
case "$runtime" in
  /*/bun) exec "$runtime" --no-install --no-env-file "$script" "$@" ;;
  /*) export ELECTRON_RUN_AS_NODE=1 ;;
  *) exit 2 ;;
esac
exec "$runtime" --no-global-search-paths "$script" "$@"
`,
    );
    chmodSync(launcher, 0o755);
  }
  const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const desktop: Record<string, string> = {};
  if (
    ['darwin', 'linux', 'win32'].includes(process.platform) &&
    ['x64', 'arm64'].includes(process.arch)
  ) {
    const bin = desktopBin(service);
    if (windows && process.arch === 'x64')
      desktop['kite-disclosure.exe'] = digest(buildWindowsDisclosure(service, directory));
    const suffix = `-${process.platform}-${process.arch}`;
    const names = ['agent-desktop'];
    if (process.platform === 'darwin') names.push('agent-desktop-macos-helper');
    if (process.platform === 'linux') names.push('agent-desktop-linux-clipboard-owner');
    for (const name of names) {
      const ext = windows ? '.exe' : '';
      const source = join(bin, name + suffix + ext);
      const hash = digest(source);
      if (hash !== readFileSync(`${source}.sha256`, 'utf8').trim())
        throw Error('desktop_digest_invalid');
      const target = join(directory, name + ext);
      writeFileSync(target, readFileSync(source));
      chmodSync(target, 0o755);
      desktop[name + ext] = hash;
    }
    writeFileSync(
      join(directory, 'agent-desktop-LICENSE'),
      readFileSync(join(service, '../../packages/agent/assets/skills/office/LICENSE')),
    );
  }
  writeFileSync(
    join(directory, 'manifest.json'),
    JSON.stringify({
      desktop,
      launcher: digest(launcher),
      script: digest(join(directory, 'main.mjs')),
    }),
  );
}

if (import.meta.main) await buildSkillCli(process.argv[2] ?? 'dist');
