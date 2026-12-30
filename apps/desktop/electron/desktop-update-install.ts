import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { posix, win32 } from 'node:path';

export function updateTarget(platform: string, root: string) {
  if (platform === 'win32') {
    if (
      !win32.isAbsolute(root) ||
      !/\\resources\\app(?:-update)?\\releases\\[a-f0-9]{64}$/iu.test(root)
    )
      return;
    return { kind: 'windows' as const, root };
  }
  if (
    platform !== 'darwin' ||
    !posix.isAbsolute(root) ||
    !root.endsWith('.app/Contents/Resources/native') ||
    root.startsWith('/Volumes/')
  )
    return;
  const bundle = posix.resolve(root, '../../..');
  return {
    kind: 'macos' as const,
    bundle,
    helper: posix.join(bundle, 'Contents/MacOS/KiteUpdate'),
  };
}

export type UpdateTarget = NonNullable<ReturnType<typeof updateTarget>>;

export function installedUpdateTarget(root: string) {
  const target = updateTarget(process.platform, root);
  if (target?.kind === 'macos') {
    try {
      accessSync(target.helper, constants.X_OK);
      accessSync(posix.dirname(target.bundle), constants.W_OK);
    } catch {
      return;
    }
  }
  return target;
}

export function updateCommand(
  target: UpdateTarget,
  path: string,
  version: string,
  hash: string,
  pid: number,
) {
  return target.kind === 'windows'
    ? { file: path, args: ['--update-and-restart', String(pid), version, target.root] }
    : { file: target.helper, args: [String(pid), version, path, hash] };
}

export async function installDesktopUpdate(
  target: UpdateTarget,
  path: string,
  version: string,
  hash: string,
) {
  if (target.kind !== 'windows') throw Error('mac_update_not_prepared');
  const { file, args } = updateCommand(target, path, version, hash, process.pid);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: win32.dirname(path),
      windowsHide: true,
      detached: true,
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
