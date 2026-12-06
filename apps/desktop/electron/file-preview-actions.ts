import { randomUUID } from 'node:crypto';
import { lstat, rename, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { FilePreviewCopyAction } from '../src/file-preview-actions';
import { launchDesktopProcess, openEditor } from './editor';
import type { LocalFilePreview } from './local-file-preview';
import type { NativeProcessOwner } from './native-processes';
import { canOpenOutputInApp, createOutputCopyPath } from './output-files';
import type { NativeUploadedFilePreview } from './uploaded-file-preview';

export type PreviewFileHost = {
  downloadsDirectory(): string;
  showItemInFolder(path: string): void;
  openPath(path: string): Promise<string>;
  openExternal(url: string): Promise<void>;
  vscodeExecutable(): Promise<string>;
};

export async function openPreviewFile(
  action: FilePreviewCopyAction,
  path: string,
  host: PreviewFileHost,
  processes: NativeProcessOwner,
  check: () => void,
) {
  check();
  if (action === 'reveal') {
    host.showItemInFolder(path);
    return;
  }
  if (action === 'default') {
    if (!canOpenOutputInApp(basename(path))) throw Error('output_open_in_app_unsupported');
    if (await host.openPath(path)) throw Error('output_open_in_app_failed');
    return;
  }
  const directory = dirname(path);
  try {
    if (action === 'vscode' && process.platform !== 'linux') {
      const vscodeExecutable =
        process.platform === 'win32' ? await host.vscodeExecutable() : undefined;
      check();
      await openEditor('vscode', path, processes, undefined, {
        openUrl: host.openExternal,
        vscodeExecutable,
      });
    } else if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot ?? '';
      if (!isAbsolute(systemRoot)) throw Error('preview_application_unavailable');
      const system = join(systemRoot, 'System32');
      if (action === 'wsl') {
        const distro = processes.start(
          join(system, 'reg.exe'),
          [
            'query',
            'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss',
            '/v',
            'DefaultDistribution',
          ],
          { windowsHide: true, stdio: 'ignore' },
          {
            timeoutMs: 3000,
            timeoutError: 'preview_application_unavailable',
            launchError: 'preview_application_unavailable',
          },
        );
        if ((await distro.result) !== 0) throw Error('preview_application_unavailable');
      }
      check();
      // Start a visible system console. A detached Electron child with ignored stdio
      // cannot supply an interactive console on Windows.
      const argumentsList = action === 'wsl' ? '' : " -ArgumentList '/d'";
      const command = processes.start(
        join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$ErrorActionPreference = 'Stop'; Start-Process -FilePath $env:KITE_PREVIEW_TERMINAL -WorkingDirectory $env:KITE_PREVIEW_DIRECTORY${argumentsList}`,
        ],
        {
          cwd: system,
          env: {
            ...process.env,
            KITE_PREVIEW_TERMINAL: join(system, action === 'wsl' ? 'wsl.exe' : 'cmd.exe'),
            KITE_PREVIEW_DIRECTORY: directory,
          },
          windowsHide: true,
          stdio: 'ignore',
        },
        {
          timeoutMs: 10_000,
          timeoutError: 'preview_application_unavailable',
          launchError: 'preview_application_unavailable',
        },
      );
      if ((await command.result) !== 0) throw Error('preview_application_unavailable');
    } else if (action === 'terminal' && process.platform === 'darwin') {
      const command = processes.start(
        '/usr/bin/open',
        ['-a', 'Terminal', '--', directory],
        { stdio: 'ignore' },
        {
          timeoutMs: 10_000,
          timeoutError: 'preview_application_unavailable',
          launchError: 'preview_application_unavailable',
        },
      );
      if ((await command.result) !== 0) throw Error('preview_application_unavailable');
    } else if (action !== 'wsl' && process.platform === 'linux') {
      const executable = {
        vscode: 'code',
        terminal: 'x-terminal-emulator',
      }[action];
      await launchDesktopProcess(
        join('/usr/bin', executable),
        action === 'terminal' ? [] : ['--', path],
        action === 'terminal' ? directory : '/usr/bin',
      );
    } else throw Error('preview_application_unavailable');
  } catch {
    check();
    throw Error('preview_application_unavailable');
  }
}

export async function savePreviewOriginal(
  file: LocalFilePreview | NativeUploadedFilePreview,
  pick: (name: string) => Promise<string | undefined>,
  check: () => void,
) {
  await file.verifyAccess();
  check();
  const destination = await pick(file.name);
  if (!destination) return;
  check();
  file.check();
  if ('assertSeparateDestination' in file) file.assertSeparateDestination(destination);
  const temporary = join(dirname(destination), `.kite-preview-save-${randomUUID()}.tmp`);
  try {
    await file.materialize(temporary, undefined, true);
    file.check();
    const existing = await lstat(destination).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing && !existing.isFile()) throw Error('preview_save_destination');
    check();
    file.check();
    if ('assertSeparateDestination' in file) file.assertSeparateDestination(destination);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

export async function operateUploadedPreviewCopy(
  file: NativeUploadedFilePreview,
  host: PreviewFileHost,
  perform: (path: string) => Promise<void>,
) {
  await file.verifyAccess();
  const destination = await createOutputCopyPath(host.downloadsDirectory(), file.name);
  try {
    await file.materialize(destination);
    await file.verifyAccess();
    await perform(destination);
  } catch (error) {
    await rm(destination, { force: true }).catch(() => {});
    await rmdir(dirname(destination)).catch(() => {});
    throw error;
  }
}
