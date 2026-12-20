import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';

function accountFolders() {
  if (process.platform === 'darwin') {
    const { homedir } = userInfo();
    return { homedir, appData: join(homedir, 'Library', 'Application Support') };
  }
  if (process.platform !== 'win32') throw Error('evaluation_platform_unsupported');
  // Chromium can use Windows known folders independently of APPDATA and USERPROFILE.
  const shell = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const [homedir, appData] = execFileSync(
    shell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Environment]::GetFolderPath('UserProfile'); [Environment]::GetFolderPath('ApplicationData')",
    ],
    { encoding: 'utf8', windowsHide: true },
  ).split(/\r?\n/);
  if (!homedir || !appData) throw Error('evaluation_account_folders_unavailable');
  return { homedir, appData };
}

export function prepareEvaluation(args: string[], account: { homedir: string; appData: string }) {
  const [launcher] = args;
  if (args.length !== 1 || !launcher || !isAbsolute(launcher))
    throw Error('evaluation_requires_absolute_launcher_path');
  const executable = realpathSync(launcher);
  if (!isAbsolute(account.homedir) || !isAbsolute(account.appData))
    throw Error('evaluation_account_folders_unavailable');
  for (const path of [join(account.homedir, '.kite-code'), join(account.appData, 'kite-native')]) {
    if (lstatSync(path, { throwIfNoEntry: false }))
      throw Error('evaluation_requires_clean_system_account');
  }
  const home = mkdtempSync(join(realpathSync(account.homedir), 'kite-evaluation-'));
  const cwd = join(home, 'workspace');
  mkdirSync(cwd, { mode: 0o700 });
  writeFileSync(join(home, '.kite-evaluation'), join(home, '.kite-code', 'unified-agent'), {
    flag: 'wx',
    mode: 0o600,
  });
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: join(home, '.codex'),
    XDG_CONFIG_HOME: join(home, '.config'),
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8',
  };
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot || 'C:\\Windows';
    Object.assign(env, {
      SystemRoot: root,
      WINDIR: root,
      PATH: join(root, 'System32'),
      APPDATA: join(home, 'Roaming'),
      LOCALAPPDATA: join(home, 'Local'),
      TEMP: home,
      TMP: home,
    });
  }
  return { executable, cwd, env };
}

if (import.meta.main) {
  const { executable, cwd, env } = prepareEvaluation(process.argv.slice(2), accountFolders());
  console.error('Evaluation home', env.HOME);
  const child = Bun.spawn([executable], { cwd, env, stdio: ['ignore', 'inherit', 'inherit'] });
  process.exitCode = await child.exited;
}
