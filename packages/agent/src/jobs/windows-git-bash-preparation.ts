import { stageWindowsGitBash } from './windows-git-bash';

type Stage = typeof stageWindowsGitBash;

/** Only the prepared path is shared; it is never proof that a launch is still valid. */
export function createWindowsGitBashPreparation(stage: Stage = stageWindowsGitBash) {
  type Result = Awaited<ReturnType<Stage>>;
  let current: { key: string; work: Promise<Result> } | undefined;
  return {
    async prepare(
      stateRoot: string,
      compatibility: string,
      shell: string,
      validate?: (candidate: Result) => void,
      signal?: AbortSignal,
    ): Promise<Result> {
      signal?.throwIfAborted();
      const key = JSON.stringify([stateRoot, compatibility, shell]);
      const lookup = async (mayRefresh: boolean): Promise<Result> => {
        signal?.throwIfAborted();
        let entry = current;
        const reused = entry?.key === key;
        if (!entry || !reused) {
          const work = Promise.resolve().then(() => stage(stateRoot, compatibility, shell));
          const pending = { key, work };
          current = entry = pending;
          void work.catch(() => {
            if (current === pending) current = undefined;
          });
        }
        const result = await waitForPreparation(entry.work, signal);
        signal?.throwIfAborted();
        try {
          validate?.(result);
        } catch (error) {
          // An observed change invalidates only this candidate. One refresh
          // may recover, but still has to match the original authorization.
          if (current === entry) current = undefined;
          if (reused && mayRefresh) return lookup(false);
          throw error;
        }
        return result;
      };
      return lookup(true);
    },
  };
}

function waitForPreparation<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    void work.then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export const windowsGitBashPreparation = createWindowsGitBashPreparation();
