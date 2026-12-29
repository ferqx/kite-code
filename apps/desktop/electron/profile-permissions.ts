import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';
import { nativeText } from './native-copy';
import type { WindowsProfilePermissionIssue } from './windows-access';

type PermissionDialogs = (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>;

/** Trusted startup only. No renderer request, recursive ACL reset or business I/O. */
export async function ensureDesktopProfilePermissions(input: {
  readonly dataRoot: string;
  readonly inspect: () => WindowsProfilePermissionIssue | undefined;
  readonly show: PermissionDialogs;
  readonly active?: () => boolean;
}): Promise<boolean> {
  for (;;) {
    if (input.active?.() === false) return false;
    let issue: WindowsProfilePermissionIssue | undefined;
    try {
      issue = input.inspect();
    } catch (error) {
      if (errorCode(error) === 'windows_access_close_unknown') throw error;
      const result = await input.show({
        type: 'error',
        title: nativeText('kiteCannotAccessDataSafely'),
        message: nativeText('couldNotVerifyDataFolderPermissions'),
        detail: `${nativeText('dataFolder')}${input.dataRoot}\n\n${nativeText('closeClientsBeforeRetry')}`,
        buttons: [nativeText('quit'), nativeText('checkAgain')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (input.active?.() === false || result.response !== 1) return false;
      continue;
    }
    if (!issue) return true;
    if (issue.accessFailure) {
      const result = await input.show({
        type: 'error',
        title: nativeText('kiteCannotAccessDataSafely'),
        message: nativeText(
          issue.accessFailure === 'busy' ? 'startupFileBusy' : 'startupAccessDenied',
        ),
        detail: `${nativeText('affectedPath')}${issue.path}`,
        buttons: [nativeText('quit'), nativeText('checkAgain')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (input.active?.() === false || result.response !== 1) return false;
      continue;
    }
    const result = await input.show({
      type: 'warning',
      title: nativeText('kiteDataPermissionIssue'),
      message: nativeText('dataFolderPermissionsDoNotMeetSecurityRequirements'),
      detail: `${nativeText('affectedPath')}${issue.path}\n\n${nativeText('onlyTheCurrentUserMayAccessKiteData')}\n\n${
        issue.repairable
          ? `${nativeText('permissionRepairNotice')}\n\n${nativeText('permissionBackup')}${issue.backupPath}`
          : nativeText('theIssueMayInvolveMoreThanExtraRead')
      }`,
      buttons: issue.repairable
        ? [nativeText('quit'), nativeText('backUpAndRepairPermissions'), nativeText('checkAgain')]
        : [nativeText('quit'), nativeText('checkAgain')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (input.active?.() === false || result.response === 0) return false;
    if (result.response === (issue.repairable ? 2 : 1)) continue;
    if (!issue.repairable || result.response !== 1) return false;
    try {
      issue.repair();
    } catch (error) {
      // Unknown close keeps the native owner. Never admit a replacement startup.
      if (errorCode(error) === 'windows_access_close_unknown') throw error;
      const code = errorCode(error);
      const result = await input.show({
        type: 'error',
        title: nativeText('kitePermissionRepairIncomplete'),
        message:
          code === 'owner_busy'
            ? nativeText('permissionRepairBusy')
            : code === 'windows_profile_permission_repair_unknown'
              ? nativeText('permissionChangesHaveNotBeenVerified')
              : nativeText('couldNotBackUpOrRepairPermissions'),
        detail: `${nativeText('affectedPath')}${issue.path}\n\n${nativeText('closeClientsBeforeRepair')}\n\n${nativeText('keepThePermissionBackupIfCreated')}${issue.backupPath}`,
        buttons: [nativeText('quit'), nativeText('checkAgain')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (input.active?.() === false || result.response !== 1) return false;
    }
  }
}
function errorCode(error: unknown): string {
  return error instanceof Error ? String(Reflect.get(error, 'code') ?? error.message) : '';
}
