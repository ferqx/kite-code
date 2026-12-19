import type { NativeCaller } from './native-caller';

type SetEnabled = NonNullable<NativeCaller['setUserSkillEnabled']>;

export const computerAccessUrl =
  'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility';

export function computerAccessOpener(
  guide: () => Promise<boolean>,
  open: (url: string) => Promise<void>,
) {
  return async () => {
    if (!(await guide().catch(() => false))) await open(computerAccessUrl);
  };
}

export function withComputerAccessSettings(
  save: SetEnabled | undefined,
  open: () => Promise<void>,
  platform = process.platform,
): SetEnabled | undefined {
  if (!save || platform !== 'darwin') return save;
  return async (input) => {
    try {
      await save(input);
    } catch (error) {
      if (
        input.enabled &&
        input.skillId === 'computer-use' &&
        error instanceof Error &&
        'code' in error &&
        error.code === 'computer_access_required'
      ) {
        try {
          await open();
        } catch {
          // Keep the permission failure and manual navigation instructions.
        }
      }
      throw error;
    }
  };
}
