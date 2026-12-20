import { setImmediate as yieldToHost } from 'node:timers/promises';
import {
  captureWindowsGitBashRuntime,
  type InstalledWindowsGitBashRuntime,
  stageWindowsGitBash,
} from './windows-git-bash';

/** Startup owns the copy. Each binding gets a waiter, never a second writer. */
export function createWindowsGitBashPreparation<T>(
  stage: (root: string, compatibility: string, shell: string) => Promise<T>,
) {
  let current: { key: string; work: Promise<T> } | undefined;
  const active = new Map<Promise<T>, string>();
  return {
    async drain(stateRoot: string) {
      await Promise.allSettled(
        [...active].filter(([, root]) => root === stateRoot).map(([work]) => work),
      );
    },
    start(
      stateRoot: string,
      compatibility: string,
      shell: string,
      matches?: (value: T) => boolean,
    ) {
      const key = JSON.stringify([stateRoot, compatibility, shell]);
      function begin() {
        const work = yieldToHost().then(() => stage(stateRoot, compatibility, shell));
        current = { key, work };
        active.set(work, stateRoot);
        // Existing waiters see the original failure. A new binding can retry.
        void work.then(
          () => active.delete(work),
          () => {
            active.delete(work);
            if (current?.work === work) current = undefined;
          },
        );
        return work;
      }
      const prior = current?.key === key ? current.work : undefined;
      // Only a new binding can refresh a successful but obsolete generation.
      // Existing commands keep their original waiter, including on failure.
      const work = !prior
        ? begin()
        : !matches
          ? prior
          : prior.then((value) => {
              if (matches(value)) return value;
              if (current?.work === prior) return begin();
              return current?.key === key ? current.work : value;
            });
      if (prior && matches) {
        // A refresh can begin after shutdown snapshots the active generations.
        active.set(work, stateRoot);
        void work.then(
          () => active.delete(work),
          () => active.delete(work),
        );
      }
      return (signal?: AbortSignal) => waitForPreparation(work, signal);
    },
  };
}

async function waitForPreparation<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers<never>();
  const onAbort = () => cancelled.reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([work, cancelled.promise]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

const preparation = createWindowsGitBashPreparation(async (root, compatibility, shell) => {
  const staged = await stageWindowsGitBash(root, compatibility, shell);
  const runtime = await captureWindowsGitBashRuntime(
    staged.shell,
    staged.fullShell,
    undefined,
    staged.manifestDigest,
  );
  return { ...staged, runtime };
});

export const windowsGitBashPreparation = {
  drain: preparation.drain,
  start(
    root: string,
    compatibility: string,
    shell: string,
    binding?: {
      native: InstalledWindowsGitBashRuntime;
      compatibilityDigest: string;
    },
  ) {
    return preparation.start(
      root,
      compatibility,
      shell,
      binding &&
        (({ sourceDigests }) =>
          sourceDigests.get(compatibility) === binding.compatibilityDigest &&
          binding.native.launchIdentities.every(
            ({ canonical, digest }) => sourceDigests.get(canonical) === digest,
          )),
    );
  },
};
