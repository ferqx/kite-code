import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { canonicalJson } from '../../json';
import { privateDirectory } from '../../maintenance/files';
import { AgentError } from '../../storage/types';
import type { FileBaseline } from '../../tools/files';
import { createWorkspaceFiles } from '../../tools/files';
import { isPlanWorkingFilePath, planVersionFileName } from '../../tools/session-output-path';

/** Persisted relative locator; approval still belongs exclusively to Planning records. */
export interface PlanFile {
  path: string;
  hash: string;
  size: number;
}
export interface PlanFiles {
  describe(input: {
    storeId: string;
    sessionId: string;
    planId: string;
    version: number;
    body: string;
    previous: PlanFile | null;
  }): PlanFile;
  publish(file: PlanFile, body: string, recover: boolean): Promise<void>;
  verify(file: PlanFile, body: string): Promise<void>;
  verifyBase(file: PlanFile | null, base: FileBaseline | null): Promise<void>;
  path(file: PlanFile): string;
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const missing = (error: unknown) => error instanceof AgentError && error.code === 'ENOENT';

/** Host-selected Profile, with the same no-link native IO and complete baseline as file tools. */
export function createPlanFiles(profilePath: string): PlanFiles {
  const root = resolve(profilePath);
  function path(file: PlanFile) {
    if (
      !isPlanWorkingFilePath(file.path) ||
      !/^[a-f0-9]{64}$/.test(file.hash) ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0
    )
      throw new AgentError('plan_file_invalid');
    return join(root, ...file.path.split('/'));
  }
  async function read(file: PlanFile) {
    const target = path(file);
    const files = createWorkspaceFiles({ root: dirname(target), strictReads: true });
    try {
      return await files.read(basename(target));
    } finally {
      await files.close();
    }
  }
  return {
    path,
    describe(input) {
      const session = hash(input.sessionId);
      const plan = hash(input.planId);
      let store = hash(input.storeId);
      if (input.previous) {
        path(input.previous);
        const parts = input.previous.path.split('/');
        if (parts[2] !== session || parts[4] !== plan) throw new AgentError('plan_file_invalid');
        // A restored record keeps its original Store directory within this Session.
        store = parts[1]!;
      }
      if (!Number.isSafeInteger(input.version) || input.version < 1)
        throw new AgentError('plan_file_invalid');
      return {
        path: `files/${store}/${session}/plans/${plan}/${planVersionFileName(input.version)}`,
        hash: hash(input.body),
        size: Buffer.byteLength(input.body),
      };
    },
    async verify(file, body) {
      const actual = await read(file);
      if (
        actual.content !== body ||
        actual.baseline.hash !== file.hash ||
        actual.baseline.size !== file.size
      )
        throw new AgentError('plan_file_changed');
    },
    async verifyBase(file, base) {
      const actual = file
        ? await read(file).catch((error: unknown) => {
            if (missing(error)) return null;
            throw error;
          })
        : null;
      if (
        canonicalJson(actual ? { ...actual.baseline } : null) !==
        canonicalJson(base ? { ...base } : null)
      )
        throw new AgentError('file_baseline_conflict');
    },
    async publish(file, body, recover) {
      const target = path(file);
      const name = basename(target);
      // Creation runs only inside the already-authorized Planning mutation, never during a query.
      privateDirectory(dirname(target), true);
      const files = createWorkspaceFiles({ root: dirname(target), strictReads: true });
      try {
        if (recover) {
          try {
            const actual = await files.read(name);
            if (
              actual.content === body &&
              actual.baseline.hash === file.hash &&
              actual.baseline.size === file.size
            )
              return;
            throw new AgentError('plan_file_changed');
          } catch (error) {
            if (!missing(error)) throw error;
            // A legacy pending target can also name a previous version's file.
            if (name === 'plan.md') throw new AgentError('plan_file_missing');
          }
        }
        const written = await files.write({ path: name, content: body, base: null });
        if (written.baseline.hash !== file.hash || written.baseline.size !== file.size)
          throw new AgentError('plan_file_publish_unknown');
      } finally {
        await files.close();
      }
    },
  };
}
