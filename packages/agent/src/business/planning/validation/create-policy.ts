import type { ConditionReadContext, Json, PublicExecution } from '../../../extensions';
import { AgentError } from '../../../storage/types';
import type { PlanFile, PlanFiles } from '../files';
import { decode, digest, object, type PlanningOptions, schema, string, text } from './shared';

export function createPolicy(
  inputOptions: PlanningOptions = {},
  planFiles?: PlanFiles,
  readExecutionInput?: (executionId: string) => Promise<Json>,
  isReadOnlyShell?: (input: Json, execution: Readonly<PublicExecution>) => Promise<boolean>,
  isReadOnlyGitWorktree?: (execution: Readonly<PublicExecution>, input: Json) => Promise<boolean>,
) {
  if (Object.keys(inputOptions).some((key) => !['completionGuidance', 'requirePlan'].includes(key)))
    throw new AgentError('planning_options_unavailable');
  async function isShellSearch(
    read: ConditionReadContext,
    boundary: import('../../../extensions').NecessaryConditionContext['boundary'],
  ) {
    if (
      !isReadOnlyShell ||
      boundary.sessionId !== read.sessionId ||
      !readExecutionInput ||
      !boundary.executionId ||
      boundary.definitionVersion !== '1' ||
      !(
        (boundary.kind === 'tool' &&
          ['shell.execute', 'shell.launch'].includes(boundary.definitionId ?? '')) ||
        (boundary.kind === 'job' && boundary.definitionId === 'shell.command')
      )
    )
      return false;
    const actual = await read.getExecution(boundary.executionId);
    if (
      !actual ||
      actual.sessionId !== read.sessionId ||
      actual.sessionId !== boundary.sessionId ||
      actual.runId !== boundary.runId ||
      actual.attempt !== boundary.attempt ||
      actual.kind !== boundary.kind ||
      actual.definitionId !== boundary.definitionId ||
      actual.definitionVersion !== boundary.definitionVersion
    )
      return false;
    const input = await readExecutionInput(actual.id);
    return (await digest(input)) === actual.inputDigest && (await isReadOnlyShell(input, actual));
  }
  async function isGitWorktreeList(
    read: ConditionReadContext,
    boundary: import('../../../extensions').NecessaryConditionContext['boundary'],
  ) {
    if (
      !isReadOnlyGitWorktree ||
      boundary.sessionId !== read.sessionId ||
      !readExecutionInput ||
      !boundary.executionId ||
      boundary.definitionVersion !== '1' ||
      !(
        (boundary.kind === 'tool' && boundary.definitionId === 'git.worktree') ||
        (boundary.kind === 'job' && boundary.definitionId === 'shell.command')
      )
    )
      return false;
    const actual = await read.getExecution(boundary.executionId);
    if (
      !actual ||
      actual.id !== boundary.executionId ||
      actual.sessionId !== read.sessionId ||
      actual.sessionId !== boundary.sessionId ||
      actual.runId !== boundary.runId ||
      actual.attempt !== boundary.attempt ||
      actual.kind !== boundary.kind ||
      actual.definitionId !== boundary.definitionId ||
      actual.definitionVersion !== boundary.definitionVersion
    )
      return false;
    const input = await readExecutionInput(actual.id);
    if ((await digest(input)) !== actual.inputDigest) return false;
    // These observations carry no dispatch authority. The trusted Host must still
    // identify this exact mixed Tool action or canonical readonly worker launch.
    const frozenInput = structuredClone(input);
    const freeze = (value: Json): void => {
      if (value && typeof value === 'object') {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
      }
    };
    freeze(frozenInput);
    return (
      (await isReadOnlyGitWorktree(Object.freeze(structuredClone(actual)), frozenInput)) === true
    );
  }
  async function isFileEdit(
    read: ConditionReadContext,
    boundary: import('../../../extensions').NecessaryConditionContext['boundary'],
  ) {
    if (
      !planFiles ||
      !readExecutionInput ||
      boundary.kind !== 'tool' ||
      !boundary.executionId ||
      boundary.sessionId !== read.sessionId ||
      !['files.write', 'files.edit'].includes(boundary.definitionId ?? '') ||
      !(
        boundary.definitionVersion === '2' ||
        (boundary.definitionId === 'files.write' && boundary.definitionVersion === '3')
      )
    )
      return false;
    const actual = await read.getExecution(boundary.executionId);
    if (
      !actual ||
      actual.runId !== boundary.runId ||
      actual.definitionId !== boundary.definitionId ||
      actual.definitionVersion !== boundary.definitionVersion
    )
      return false;
    const input = await readExecutionInput(boundary.executionId);
    if ((await digest(input)) !== actual.inputDigest) return false;
    const current = decode(await read.records.get('plan.current'));
    const plan = current ? decode(await read.records.get(string(current.key))) : null;
    if (
      !plan?.file ||
      decode(await read.records.get('plan.file.publication'))?.state === 'pending' ||
      object(input).path !== planFiles.path(plan.file as unknown as PlanFile)
    )
      return false;
    return true;
  }
  const options = Object.freeze({ ...inputOptions });
  const management = new Set([
    'planning.read',
    'planning.write',
    'planning.review',
    'planning.update',
  ]);
  const existingWorkTools = new Set([
    'shell.read',
    'shell.stop',
    'task.events',
    'task.list',
    'task.interrupt',
  ]);
  const planInput = schema(
    {
      planId: text,
      expectedVersion: { type: ['integer', 'null'], minimum: 1 },
      title: text,
      body: text,
      steps: { type: 'array', minItems: 1, items: schema({ id: text, title: text }) },
      fileBase: {
        anyOf: [
          { type: 'null' },
          schema({
            hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            size: { type: 'integer', minimum: 0 },
            device: text,
            inode: text,
          }),
        ],
        description:
          'Only for deliberate reconciliation of an externally changed plan: pass the fresh complete file baseline. Null is create-only recovery of a missing file. Approval remains separate.',
      },
    },
    ['planId', 'expectedVersion', 'title', 'body', 'steps'],
  );
  return {
    planFiles,
    planInput,
    management,
    isShellSearch,
    isGitWorktreeList,
    isFileEdit,
    existingWorkTools,
    options,
  };
}
