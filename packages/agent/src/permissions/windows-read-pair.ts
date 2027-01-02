import { lstatSync, realpathSync } from 'node:fs';
import { type JobContext, type JobDefinition, type JobHandle, JobStartError } from '../extensions';
import type { JsonSelection, ReadLaunch } from './workspace-shell-read';

function unchanged({ file, device, inode }: JsonSelection) {
  try {
    const stat = lstatSync(file, { bigint: true });
    return (
      stat.isFile() &&
      stat.nlink === 1n &&
      stat.size <= 8388608n &&
      stat.dev.toString() === device &&
      stat.ino.toString() === inode &&
      realpathSync.native(file) === file
    );
  } catch {
    return false;
  }
}

// Bound the whitespace a deeply nested input could add before formatting it in the host.
function project(value: unknown, indent: number) {
  const compact = JSON.stringify(value);
  let remaining = 8388608 - Buffer.byteLength(compact) - 1;
  let depth = 0;
  for (const match of compact.matchAll(/"(?:[^"\\]|\\.)*"|[[\]{},]/gu)) {
    const c = match[0][0];
    if (c === '"') continue;
    if (c === '[' || c === '{') depth++;
    if (c === ']' || c === '}') depth--;
    remaining -= 2 + depth * indent;
    if (remaining < 0) throw Error();
  }
  return JSON.stringify(value, null, indent) + '\n';
}

// One logical Shell Job, sequential, independently confined invocations.
// Only the host's literal read planner can supply the steps. Never run its source as a fallback.
export function windowsReadSequence<T extends ReadLaunch>(
  job: JobDefinition,
  plan: T,
  bindings: Map<string, T>,
): JobDefinition {
  const steps = plan.steps!;
  let active: JobHandle | undefined;
  let pending: Promise<JobHandle> | undefined;
  let cancelled = false;
  let context: JobContext;
  async function startPart(index: number) {
    const { command, usesRipgrep, pinRipgrep, git, gitArgv, selection } = steps[index]!;
    if (selection && !unchanged(selection))
      throw new JobStartError(undefined, 'json_input_changed');
    bindings.set(context.executionId, {
      ...plan,
      command,
      usesRipgrep,
      pinRipgrep,
      git: git && plan.git ? { ...plan.git, ...(gitArgv ? { argv: gitArgv } : {}) } : undefined,
      continuation: index > 0,
    });
    try {
      active = await job.start({ command }, context);
      return active;
    } catch (error) {
      if (error instanceof JobStartError && error.handle) active = error.handle;
      throw error;
    } finally {
      bindings.delete(context.executionId);
    }
  }
  return {
    ...job,
    start(_input, ctx) {
      context = ctx;
      return startPart(0);
    },
    async *observe(handle) {
      let index = 0;
      while (true) {
        const selected = steps[index]!.selection;
        const chunks: string[] = [];
        let bytes = 0;
        let complete = false;
        for await (const event of job.observe(handle)) {
          if (selected && event.type === 'output' && event.stream === 'stdout') {
            bytes += Buffer.byteLength(event.content);
            if (bytes <= 8388608) chunks.push(event.content);
            continue;
          }
          if (selected && event.type === 'output_dropped' && event.stream === 'stdout')
            bytes = Infinity;
          if (event.type !== 'terminal') {
            yield event;
            continue;
          }
          const { outcome, details } = event.result;
          const ordinary =
            event.supervision === 'ended' &&
            details &&
            typeof details === 'object' &&
            !Array.isArray(details) &&
            details.cleanupConfirmed === true &&
            typeof details.executionCwd === 'string' &&
            typeof details.exitCode === 'number' &&
            (outcome === 'succeeded' || outcome === 'failed');
          if (ordinary && selected && outcome === 'succeeded') {
            try {
              if (!unchanged(selected) || bytes > 8388608) throw Error();
              const data = JSON.parse(chunks.join('').replace(/^\uFEFF/, ''));
              const projected = selected.fields.length
                ? Object.fromEntries(selected.fields.map(([key, field]) => [key, data[field!]]))
                : data;
              const content = project(projected, Number(selected.indent));
              if (Buffer.byteLength(content) > 8388608) throw Error();
              yield { type: 'output', stream: 'stdout', content };
            } catch {
              yield {
                type: 'terminal',
                supervision: 'ended',
                result: { outcome: 'failed', content: 'json_projection_failed' },
              };
              return;
            }
          }
          index++;
          while (outcome !== 'succeeded' && steps[index]?.operator === '&&') index++;
          if (!ordinary || index >= steps.length) {
            yield event;
            return;
          }
          await job.dispose(handle);
          active = undefined;
          if (cancelled || context.signal.aborted) {
            yield {
              type: 'terminal',
              supervision: 'ended',
              result: { outcome: 'cancelled', content: 'cancelled' },
            };
            return;
          }
          let next: JobHandle;
          try {
            pending = startPart(index);
            next = await pending;
          } catch (error) {
            if (error instanceof JobStartError && error.handle) {
              for await (const failed of job.observe(error.handle)) {
                if (
                  steps[index]?.selection &&
                  failed.type === 'output' &&
                  failed.stream === 'stdout'
                )
                  continue;
                yield failed;
              }
              return;
            }
            if (!(error instanceof JobStartError)) throw error;
            yield {
              type: 'terminal',
              supervision: 'ended',
              result: {
                outcome: context.signal.aborted ? 'cancelled' : 'failed',
                content: error.message,
              },
            };
            return;
          } finally {
            pending = undefined;
          }
          handle = next;
          complete = true;
          break;
        }
        if (!complete) return;
      }
    },
    async cancel() {
      cancelled = true;
      if (pending) await pending.catch(() => {});
      return active ? job.cancel(active) : { status: 'stopped' };
    },
    async dispose() {
      if (active) await job.dispose(active);
    },
  };
}
