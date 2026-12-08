import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  loadWindowsAccess,
  type WindowsProfilePermissionIssue,
} from '../../apps/desktop/electron/windows-access';
import { releaseErrorCode } from '../release/release-arguments';

export async function confirmInTerminal(message: string, nonInteractive: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error(nonInteractive);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise<boolean>((resolve) => {
    const finish = (accepted: boolean) => {
      resolve(accepted);
      terminal.close();
    };
    terminal.once('close', () => finish(false));
    terminal.once('SIGINT', () => finish(false));
    terminal.question(message, (answer) =>
      finish(['y', 'yes'].includes(answer.trim().toLowerCase())),
    );
  });
}

export async function repairDevelopmentWindowsPermissions(
  inspect: () => WindowsProfilePermissionIssue | undefined,
  confirm: (issue: WindowsProfilePermissionIssue) => Promise<boolean>,
): Promise<void> {
  let issue = inspect();
  while (issue) {
    if (!issue.repairable) throw Error('store_access_denied');
    if (!(await confirm(issue))) throw Error('native_profile_permissions_cancelled');
    issue.repair();
    const next = inspect();
    if (next?.path === issue.path) throw Error('windows_profile_permission_repair_failed');
    issue = next;
  }
}

if (import.meta.main) {
  let affectedPath: string | undefined;
  try {
    const [path, sha256, ...extra] = process.argv.slice(2);
    if (!path || !sha256 || extra.length) throw Error('desktop_development_arguments_invalid');
    const access = loadWindowsAccess({ path, sha256 });
    await repairDevelopmentWindowsPermissions(
      () => {
        const issue = access.profilePermissions(join(homedir(), '.kite-code'), 'development');
        affectedPath = issue?.path ?? affectedPath;
        return issue;
      },
      ({ path, backupPath }) =>
        confirmInTerminal(
          `[desktop:dev] Extra read permissions on:\n${path}\nOriginal permissions will be saved to:\n${backupPath}\nBack up permissions and remove the extra read grants? [y/N] `,
          'development_profile_permissions_confirmation_required',
        ),
    );
  } catch (error) {
    const code = releaseErrorCode(error, 'store_access_denied');
    process.stderr.write(`${code}\n`);
    if (affectedPath) process.stderr.write(`Affected path: ${affectedPath}\n`);
    if (code === 'development_profile_permissions_confirmation_required')
      process.stderr.write(
        'Run bun run desktop:dev in an interactive terminal to review the Windows permissions repair.\n',
      );
    else if (code === 'store_access_denied')
      process.stderr.write(
        'Check ownership and private permissions for the development data before retrying.\n',
      );
    else if (code === 'owner_busy')
      process.stderr.write('Close other Kite clients using this data directory, then retry.\n');
    process.exitCode = 1;
  }
}
