import { spawn } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nativeText } from './native-copy';
import type { NativeProcessOwner } from './native-processes';
import { openFromWindowsDesktop, windowsDesktopUrlLimit } from './windows-desktop-shell';

function checkFilePath(supplied: string) {
  if (
    !supplied ||
    Buffer.byteLength(supplied, 'utf8') > 8192 ||
    [...supplied].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code <= 0x1f || code === 0x7f;
    })
  )
    throw new Error(nativeText('invalidFileTarget'));
}

function regularFileTarget(path: string): string {
  try {
    const target = realpathSync.native(path);
    if (statSync(target).isFile()) return target;
  } catch {
    throw new Error(nativeText('theFileIsMissingOrUnavailable'));
  }
  throw new Error(nativeText('theTargetIsNotARegularFile'));
}

/** Paths from tool receipts are still checked against the producing project's root. */
export function editorFileTarget(workspace: string, supplied: string): string {
  checkFilePath(supplied);
  let root: string;
  try {
    root = realpathSync.native(workspace);
  } catch {
    throw new Error(nativeText('projectUnavailable'));
  }
  if (root !== workspace) throw new Error(nativeText('theProjectPathChangedReconnectToContinue'));
  if (supplied.split(process.platform === 'win32' ? /[/\\]/ : '/').includes('..'))
    throw new Error(nativeText('filePathsCannotIncludeParentDirectoryReferences'));
  const target = regularFileTarget(isAbsolute(supplied) ? supplied : resolve(root, supplied));
  const fromRoot = relative(root, target);
  if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot))
    throw new Error(nativeText('onlyRegularFilesInThisProjectCanBe'));
  return target;
}

/** A clicked Markdown link may name a local file outside the project. */
export function messageFileTarget(workspace: string, supplied: string): string {
  checkFilePath(supplied);
  if (
    process.platform === 'win32' &&
    (/^[/\\]{2}/.test(supplied) || supplied.replace(/^[a-z]:[/\\]/i, '').includes(':'))
  )
    throw new Error(nativeText('chooseALocalRegularFile'));
  const target = regularFileTarget(resolve(workspace, supplied));
  accessSync(target, constants.R_OK);
  return target;
}

export type EditorHandoff = {
  openUrl(url: string): Promise<void>;
  vscodeExecutable?: string;
};

function vscodeFileUrl(target: string, line?: number): string {
  const { host, pathname } = pathToFileURL(target);
  const path = host ? `//${host}${pathname}` : pathname;
  return `vscode://file${path}${line === undefined ? '' : `:${line}:1`}`;
}

export async function launchDesktopProcess(executable: string, args: string[], cwd: string) {
  const child = spawn(executable, args, {
    cwd,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  await new Promise<void>((accept, reject) => {
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      accept();
    });
  });
}

export async function openEditor(
  editor: 'vscode' | 'zed' | 'textedit',
  target: string,
  processes: NativeProcessOwner,
  line?: number,
  handoff?: EditorHandoff,
): Promise<void> {
  if (process.platform === 'win32' && editor === 'vscode') {
    const registered = handoff?.vscodeExecutable;
    if (!registered || !isAbsolute(registered) || basename(registered).toLowerCase() !== 'code.exe')
      throw Error(nativeText('fileEditorUnavailable'));
    const executable = realpathSync.native(registered);
    if (basename(executable).toLowerCase() !== 'code.exe' || !statSync(executable).isFile())
      throw Error(nativeText('fileEditorUnavailable'));
    const url = vscodeFileUrl(target, line);
    // Windows external protocol handoffs are limited to 2,081 URL characters.
    if (url.length <= windowsDesktopUrlLimit) {
      await openFromWindowsDesktop(processes, url);
    } else {
      // An encoded file path can exceed the URL limit while its argv still fits.
      const argumentsLine =
        line === undefined
          ? `--reuse-window -- "${target}"`
          : `--reuse-window --goto -- "${target}:${line}:1"`;
      await openFromWindowsDesktop(processes, executable, argumentsLine, dirname(executable));
    }
    return;
  }
  if (process.platform === 'darwin' && editor === 'vscode' && line !== undefined && handoff) {
    await handoff.openUrl(vscodeFileUrl(target, line));
    return;
  }
  if (process.platform !== 'darwin')
    throw new Error(nativeText('openingAnExternalEditorHasNotBeenVerified'));
  const application = {
    vscode: 'Visual Studio Code',
    zed: 'Zed',
    textedit: 'TextEdit',
  }[editor];
  const running = processes.start(
    '/usr/bin/open',
    ['-a', application, '--', target],
    { stdio: 'ignore', windowsHide: true },
    {
      timeoutMs: 10_000,
      timeoutError: nativeText('editorLaunchTimedOut'),
      launchError: nativeText('couldNotStartEditor'),
    },
  );
  const code = await running.result;
  if (code !== 0) throw new Error(nativeText('fileOpenFailed'));
}
