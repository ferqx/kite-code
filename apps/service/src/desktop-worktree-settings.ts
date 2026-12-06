import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AgentError } from '@kite-ai/agent';
import {
  captureTemporaryWorktreeRoots,
  inspectTemporaryWorktreeTarget,
  verifyStartupWorktreePrivateDirectory,
} from '@kite-ai/agent/permissions/shell';
import type { Store } from '@kite-ai/agent/storage';
import { defaultWindowsPathSecurity } from '@kite-ai/agent/windows-path-security';
import { z } from 'zod';

export const desktopWorktreeSettingsPath = '/internal/desktop/worktree-settings';
const id = z.string().min(1).max(128);
const path = z.string().min(1).max(4096);
export const desktopWorktreeSettingsSchema = z.strictObject({
  kind: z.literal('settings.general.worktree'),
  storeId: id,
  customDirectory: path.nullable(),
  defaultDirectory: path,
});
export const desktopWorktreeSaveSchema = z.strictObject({
  expectedStoreId: id,
  directory: path.nullable(),
});

function contains(root: string, path: string) {
  const remainder = relative(root, path);
  return !isAbsolute(remainder) && remainder !== '..' && !remainder.startsWith(`..${sep}`);
}

export function createDesktopWorktreeSettings(store: Store, protectedPaths: readonly string[]) {
  const privateHome = join(homedir(), '.kite-code');
  const defaultDirectory = join(privateHome, 'worktrees');
  const protectedRoots = [privateHome, ...protectedPaths];
  let writing = Promise.resolve();

  async function validate(value: string) {
    const invalid = () => new AgentError('desktop_worktree_directory_invalid');
    if (
      !isAbsolute(value) ||
      /[\p{Cc}]/u.test(value) ||
      (process.platform === 'win32' &&
        (!/^[a-z]:[\\/]/iu.test(value) || /[<>:"|?*]/u.test(value.slice(2))))
    )
      throw invalid();
    const candidate = resolve(value);
    if (relative(defaultDirectory, candidate) === '') return null;
    if (
      candidate === dirname(candidate) ||
      protectedRoots.some((root) => contains(root, candidate) || contains(candidate, root))
    )
      throw invalid();
    try {
      const roots = await captureTemporaryWorktreeRoots({
        platform: process.platform,
        temporaryDirectory: tmpdir(),
        environment: process.env,
      });
      if (await inspectTemporaryWorktreeTarget(candidate, roots)) throw invalid();
      const entry = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (entry) {
        verifyStartupWorktreePrivateDirectory(candidate);
        await access(candidate, constants.W_OK);
        return await realpath(candidate);
      }

      const parent = dirname(candidate);
      const windows = defaultWindowsPathSecurity();
      if (windows) windows.verifyScopeDirectory(parent);
      else verifyStartupWorktreePrivateDirectory(parent);
      await access(parent, constants.W_OK);
      return join(await realpath(parent), relative(parent, candidate));
    } catch {
      throw invalid();
    }
  }

  const facts = (storeId: string, directory: string | null) => ({
    kind: 'settings.general.worktree' as const,
    storeId,
    customDirectory: directory,
    defaultDirectory,
  });
  async function readDirectory(storeId: string) {
    await writing;
    return store.readDesktopWorktreeDirectory(storeId);
  }
  return {
    async read(storeId: string) {
      return facts(storeId, await readDirectory(storeId));
    },
    save(storeId: string, directory: string | null) {
      const saved = writing.then(async () => {
        const normalized = directory === null ? null : await validate(directory);
        await store.saveDesktopWorktreeDirectory(storeId, normalized);
        return facts(storeId, normalized);
      });
      writing = saved.then(
        () => {},
        () => {},
      );
      return saved;
    },
    async readCustomRoot(storeId: string) {
      const directory = await readDirectory(storeId);
      return directory === null ? undefined : ((await validate(directory)) ?? undefined);
    },
  };
}

export type DesktopWorktreeSettingsPort = ReturnType<typeof createDesktopWorktreeSettings>;
