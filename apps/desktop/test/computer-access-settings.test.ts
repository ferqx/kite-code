import { expect, test } from 'bun:test';
import {
  computerAccessOpener,
  withComputerAccessSettings,
} from '../electron/computer-access-settings';

test('only an explicit denied macOS computer enable opens the fixed privacy pane', async () => {
  const input = {
    enabled: true,
    skillId: 'computer-use',
    expectedStoreId: 'store',
    revision: 'revision',
  };
  const urls: string[] = [];
  const external = async (url: string) => {
    urls.push(url);
  };
  const open = computerAccessOpener(async () => false, external);
  await computerAccessOpener(async () => true, external)();
  const denied = Object.assign(Error('computer_access_required'), {
    code: 'computer_access_required',
  });
  const save = async () => {
    throw denied;
  };
  const enable = withComputerAccessSettings(save, open, 'darwin')!;
  await expect(enable({ ...input, enabled: false })).rejects.toBe(denied);
  await expect(enable({ ...input, skillId: 'browser-use' })).rejects.toBe(denied);
  expect(withComputerAccessSettings(save, open, 'win32')).toBe(save);
  await withComputerAccessSettings(async () => {}, open, 'darwin')!(input);
  expect(urls).toEqual([]);
  await expect(enable(input)).rejects.toBe(denied);
  expect(urls).toEqual([
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility',
  ]);
  await expect(
    withComputerAccessSettings(
      save,
      async () => {
        throw Error('open_failed');
      },
      'darwin',
    )!(input),
  ).rejects.toBe(denied);
});
