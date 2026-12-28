import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shellOutputGapMessage, shellOutputPreview } from '@kite-ai/trajectory';
import { observationSliceMs, observeShell } from '../execution-runtime/observation';
import type {
  Extension,
  JobDefinition,
  Json,
  OperationRef,
  PublicExecution,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../extensions';
import { canonicalJson } from '../json';
import { modelCursor, readModelCursor } from '../model-cursor';
import { compatibleAccessSchema } from '../shell-access';
import { parseShellCommandInput, shellOperationKey, validShellOutputTokens } from '../shell-input';
import { AgentError } from '../storage/types';
import { bindObservationOnlyExecutor } from '../tool-behavior';
import {
  createGitWorktreeTool,
  type GitWorktreeToolOptions,
  gitWorktreeRecordDefinition,
} from './git-worktree';
import { completeForegroundShell, reconcileShellCancellation } from './shell-foreground';
import { retainShellOutput } from './shell-output';

export interface ShellToolsOptions {
  readonly job: JobDefinition;
  readonly listening?: (
    sessionId: string,
    executionId: string,
  ) => Promise<{ address: string; port: number }[] | undefined>;
  /** Only trusted scope-aware host assembly registers this optional request. */
  readonly permissionsSchema?: Json;
  readonly computer?: ToolDefinition;
  readonly windows?: true;
  readonly windowsNativeGitBash?: true;
  readonly outputCollection?: true;
  readonly classifyPresentation?: (command: string) => Promise<'exploration' | 'standalone'>;
  /** Internal workers consume a machine-readable frame rather than a Shell preview. */
  readonly preserveJobOutput?: (input: Json) => boolean;
  readonly gitWorktree?: GitWorktreeToolOptions;
}
/** The source client uses built assets; it never executes a project-selected TS worker. */
export function gitWorktreeAssetDirectory(): string {
  if (!import.meta.url.endsWith('.js'))
    return fileURLToPath(new URL('../../dist/tools/git-worktree', import.meta.url));
  const module = dirname(fileURLToPath(import.meta.url));
  return join(basename(module) === 'tools' ? module : join(module, 'tools'), 'git-worktree');
}
const idSchema = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_.-]+$' };
const object = <T extends Record<string, Json>>(properties: T, required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const contentType = 'application/vnd.kite.shell-reference+json';
const counterType = 'application/vnd.kite.shell-session-counter+json';
const sessionIdSchema = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const yieldSchema = { type: 'integer', minimum: 0, maximum: observationSliceMs };
const foregroundWaitMs = 120_000;
const backgroundWaitMs = 1_000;
const outputPreviewTokens = 10_000;
function args(input: Json): Record<string, Json> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new AgentError('invalid_shell_arguments');
  return input;
}
function text(input: Record<string, Json>, key: string): string {
  if (typeof input[key] !== 'string' || !input[key])
    throw new AgentError('invalid_shell_arguments');
  return input[key];
}
function result(details: Json): ToolResult {
  return { outcome: 'succeeded', content: canonicalJson(details), details };
}
function savedOutput(
  outcome: ToolResult['outcome'],
  details: Record<string, Json>,
  ref: OperationRef,
  input: Json,
  context: ToolContext,
): ToolResult {
  if (!ref.executionId) throw new AgentError('shell_output_conflict');
  const preview = shellOutputPreview(
    details,
    ref.executionId,
    args(input).max_output_tokens,
    context.modelInputTokenLimit,
  );
  if (!preview) throw new AgentError('shell_output_conflict');
  const receipt = { ...details };
  delete receipt.output;
  return {
    outcome,
    content: preview.text,
    details: {
      ...receipt,
      outputFormat: 'model-preview',
      outputLimited: preview.limited,
      outputGaps: preview.gaps.map(({ stream, droppedBytes }) => ({ stream, droppedBytes })),
    },
  };
}
function missingReference(shellId: string | number): ToolResult {
  return {
    outcome: 'failed',
    content: `Shell session ${shellId} is unavailable in this conversation. Use the session_id returned by exec_command. This lookup did not start or stop a command.`,
    details: { code: 'shell_reference_not_found', shellId },
  };
}
async function reference(
  context: ToolContext,
  key: string | number,
): Promise<{ ref: OperationRef } | null> {
  const record = await context.records.get(
    typeof key === 'number' ? `shell-session/${key}` : `shell/${key}`,
  );
  if (!record || record.contentType !== contentType || record.contentVersion !== 1) return null;
  return { ref: args(record.value).ref as unknown as OperationRef };
}
async function registerSession(context: ToolContext, ref: OperationRef): Promise<number> {
  const key = 'shell-session-counter';
  for (;;) {
    context.signal.throwIfAborted();
    const prior = await context.records.get(key);
    const sessionId = Number(prior?.value ?? 0) + 1;
    if (!Number.isSafeInteger(sessionId)) throw new AgentError('shell_session_limit');
    try {
      await context.records.write({
        key,
        expectedRevision: prior?.revision ?? null,
        contentType: counterType,
        contentVersion: 1,
        value: sessionId,
      });
    } catch (error) {
      if (error instanceof AgentError && error.code === 'record_revision_conflict') continue;
      throw error;
    }
    await context.records.write({
      key: `shell-session/${sessionId}`,
      expectedRevision: null,
      contentType,
      contentVersion: 1,
      value: { ref: ref as unknown as Json },
    });
    return sessionId;
  }
}
const isTerminal = (execution: PublicExecution) =>
  ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status);

async function waitSession(context: ToolContext, ref: OperationRef, duration: number | undefined) {
  if (duration === undefined) return observeShell(context.operations.waitAny, ref, context.signal);
  if (duration > 0) {
    try {
      return await context.operations.wait(ref, { timeoutMs: duration, signal: context.signal });
    } catch (error) {
      if (!(error instanceof AgentError) || error.code !== 'wait_timeout') throw error;
    }
  }
  const execution = await context.operations.get(ref);
  if (!execution) throw new AgentError('shell_unverifiable');
  return execution;
}

async function sessionOutput(
  input: {
    context: ToolContext;
    ref: OperationRef;
    sessionId: number;
    args: Record<string, Json>;
  } & (
    | { starter: PublicExecution; reconciled?: true }
    | { waitMs: number | undefined; listening?: ShellToolsOptions['listening'] }
  ),
): Promise<ToolResult> {
  const { context, ref, sessionId, args: parameters } = input;
  let afterSeq = '0';
  let offset = 0;
  let backlog = false;
  if ('waitMs' in input) {
    const priorDetails = (previous?: PublicExecution) =>
      (previous?.result as { details?: Record<string, Json> } | null)?.details;
    const matches = (previous: PublicExecution) =>
      (previous.definitionId === 'shell.execute' || previous.definitionId === 'shell.read') &&
      priorDetails(previous)?.session_id === sessionId;
    const receipts = await context.readDecisionToolResults?.(matches);
    const prior = receipts?.find(({ execution }) => matches(execution))?.execution;
    const position = priorDetails(prior)?.outputPosition as
      | { afterSeq: string; offset: number }
      | undefined;
    if (position) {
      ({ afterSeq, offset } = position);
      backlog = priorDetails(prior)?.has_more === true;
    }
  }
  let listeners: { address: string; port: number }[] | undefined;
  const outputStart = { afterSeq, offset };
  const pageOptions = { afterSeq, limit: 200 };
  const { execution, page } =
    'waitMs' in input && context.operations.waitForOutput
      ? await context.operations.waitForOutput(ref, {
          ...pageOptions,
          timeoutMs: backlog ? 0 : input.waitMs,
          listening:
            input.listening &&
            (async () => {
              listeners = await input.listening!(ref.sessionId, ref.executionId!);
              return !!listeners?.length;
            }),
        })
      : {
          execution:
            'starter' in input
              ? input.starter
              : await waitSession(context, ref, backlog ? 0 : input.waitMs),
          page: await context.operations.readOutput(ref, pageOptions),
        };
  let remaining = Math.max(
    4,
    Math.min(
      Number(parameters.max_output_tokens ?? outputPreviewTokens),
      context.modelInputTokenLimit ?? outputPreviewTokens,
    ) * 4,
  );
  const output: string[] = [];
  const streams = { stdout: [] as string[], stderr: [] as string[] };
  let streamGap = false;
  const saveOutput = (text: string, stream: string, gapLength: number) => {
    output.push(text);
    if (stream !== 'stdout' && stream !== 'stderr') return;
    if (gapLength > 0) streamGap = true;
    const data = text.slice(gapLength);
    if (data) streams[stream].push(data);
  };
  // A storage page is not a model-output budget. Stay within the first
  // snapshot, even if new output arrives while reading its remaining pages.
  let items = page.items;
  pages: for (;;) {
    const before = afterSeq;
    for (const part of items) {
      if (part.executionId !== ref.executionId) throw new AgentError('shell_output_conflict');
      const gap =
        part.droppedBytes !== '0' && (part.stream === 'stdout' || part.stream === 'stderr')
          ? `${shellOutputGapMessage({ stream: part.stream, droppedBytes: part.droppedBytes })}\n`
          : '';
      const content = gap + part.content;
      const text = content.slice(offset);
      const gapLength = Math.max(0, gap.length - offset);
      if (Buffer.byteLength(text) > remaining) {
        const characters: string[] = [];
        for (const character of text) {
          const size = Buffer.byteLength(character);
          if (size > remaining) break;
          characters.push(character);
          remaining -= size;
          offset += character.length;
        }
        saveOutput(characters.join(''), part.stream, gapLength);
        break pages;
      }
      remaining -= Buffer.byteLength(text);
      saveOutput(text, part.stream, gapLength);
      afterSeq = part.throughSeq;
      offset = 0;
    }
    if (!remaining || before === afterSeq || BigInt(afterSeq) >= BigInt(page.highWaterSeq)) break;
    if (!('reconciled' in input && input.reconciled)) context.signal.throwIfAborted();
    ({ items } = await context.operations.readOutput(ref, {
      ...pageOptions,
      afterSeq,
      upperSeq: page.highWaterSeq,
    }));
  }
  const terminal = isTerminal(execution);
  const hasMore = offset > 0 || BigInt(afterSeq) < BigInt(page.highWaterSeq);
  const original = execution.result as { content?: string; details?: Record<string, Json> } | null;
  const reconciled = 'reconciled' in input && input.reconciled;
  const exitCode =
    reconciled && execution.status === 'cancelled' ? undefined : original?.details?.exitCode;
  const failure =
    original?.details?.supervisorFailure ?? original?.details?.code ?? original?.content;
  const visible = {
    session_id: sessionId,
    status: execution.status,
    terminal,
    has_more: hasMore,
    output: output.join(''),
    ...(!terminal && listeners?.length ? { listeners } : {}),
    ...(terminal && typeof exitCode === 'number' ? { exit_code: exitCode } : {}),
    ...(terminal && typeof failure === 'string' && /^[a-z][a-z0-9_]{1,127}$/.test(failure)
      ? { error_code: failure }
      : {}),
    ...('starter' in input ? { execution_id: context.executionId } : {}),
  };
  return {
    outcome:
      'starter' in input && terminal ? (execution.status as ToolResult['outcome']) : 'succeeded',
    content: canonicalJson(visible),
    details: {
      ...visible,
      ref: ref as unknown as Json,
      execution: execution as unknown as Json,
      ...(streams.stdout.length ? { stdout: streams.stdout.join('') } : {}),
      ...(streams.stderr.length ? { stderr: streams.stderr.join('') } : {}),
      ...(hasMore || streamGap ? { truncated: true } : {}),
      outputStart,
      outputPosition: { afterSeq, offset },
    },
  };
}
async function reconcileNumericSession(
  context: ToolContext,
  ref: OperationRef,
  sessionId: number,
  parameters: Record<string, Json>,
  detached: boolean,
): Promise<ToolResult> {
  const execution = await reconcileShellCancellation(ref, context, detached);
  if (execution) {
    try {
      return await sessionOutput({
        context,
        ref,
        sessionId,
        args: parameters,
        starter: execution,
        reconciled: true,
      });
    } catch {
      // A missing or inconsistent output page cannot undo an exact terminal receipt.
    }
  }
  const original = execution?.result as { details?: Record<string, Json> } | null;
  const terminal = !!execution && isTerminal(execution);
  const exitCode =
    terminal && execution.status !== 'cancelled' ? original?.details?.exitCode : undefined;
  const visible = {
    session_id: sessionId,
    execution_id: context.executionId,
    status: execution?.status ?? 'outcome_unknown',
    terminal,
    has_more: true,
    output: '',
    ...(typeof exitCode === 'number' ? { exit_code: exitCode } : {}),
    ...(!execution ? { error_code: 'shell_cancellation_unconfirmed' } : {}),
  };
  return {
    outcome: terminal
      ? (execution.status as ToolResult['outcome'])
      : execution
        ? 'succeeded'
        : 'outcome_unknown',
    content: canonicalJson(visible),
    details: {
      ...visible,
      ref: ref as unknown as Json,
      ...(execution
        ? {
            execution: execution as unknown as Json,
            outputPosition: { afterSeq: '0', offset: 0 },
            truncated: true,
          }
        : { code: 'shell_cancellation_unconfirmed' }),
    },
  };
}

/** Pure registrations. Only the ordinary Job.start path may start a process. */
export function createShellExtension(options: ShellToolsOptions): Extension {
  const { preserveJobOutput } = options;
  const unbuffered = new WeakSet<Parameters<JobDefinition['observe']>[0]>();
  const job = Object.freeze({
    ...options.job,
    ...(preserveJobOutput
      ? {
          async start(input: Json, context: Parameters<JobDefinition['start']>[1]) {
            const preserve = preserveJobOutput(input);
            const handle = await options.job.start(input, context);
            if (preserve) unbuffered.add(handle);
            return handle;
          },
        }
      : {}),
    observe: (handle: Parameters<JobDefinition['observe']>[0]) =>
      unbuffered.has(handle)
        ? options.job.observe(handle)
        : retainShellOutput(options.job.observe(handle)),
    inputSchema: structuredClone(options.job.inputSchema),
    ...(options.job.resources ? { resources: structuredClone(options.job.resources) } : {}),
  });
  if (job.id !== 'shell.command') throw new AgentError('invalid_shell_job');
  const worktreeGuidance = [
    ...(options.gitWorktree
      ? [
          'For isolated changes, especially when another session has a draft in the same checkout, prefer git_worktree to create and enter a separate checkout before writing. If it is not listed, use search_tools with name "git_worktree" when available. Call git_worktree alone with {"action":"create"} and omit path for the managed directory. Confirm entry before editing. If isolation fails, stop and report the blocker without writing to the original checkout.',
        ]
      : []),
    'If the session must stay in its current checkout, use git worktree add only at an authorized durable path. Confirm success and the checkout root before editing. Set workdir to that absolute root on each command and use absolute file paths there. This does not grant access. Never bypass a denial or repeat an uncertain creation.',
  ].join(' ');
  const scopeGuidance = options.windowsNativeGitBash
    ? ' Eligible Auto calls use restricted workspace execution. Calls that require the installed Git Bash with ordinary Windows user file and network access follow the authorization policy for that scope.'
    : options.permissionsSchema
      ? ' The host manages file and network access. Check prior effects before retrying.'
      : '';
  const windowsGuidance = options.windows
    ? [
        'On Windows, resolve paths and perform file deletions or moves in the same shell. In PowerShell, use native cmdlets such as Remove-Item or Move-Item with -LiteralPath. Pass paths as arguments instead of building command strings.',
        'Before any recursive delete or move, verify that each resolved absolute target is within the intended workspace or a target directory explicitly authorized by the user.',
        'For a background helper or service started with PowerShell Start-Process, use -WindowStyle Hidden unless the user explicitly requests a visible interactive window.',
        'Kite stops remaining child processes when the command exits. Run helpers, flush changes, and close them within the same command. Reopen saved files in later Jobs.',
        options.windowsNativeGitBash
          ? ''
          : 'Bidirectional local named pipes may be denied under workspace_write. Prefer a supported single-process or standalone batch mode.',
        'After a sharing violation, verify what was saved and wait for the file to be released before retrying.',
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  const outputGuidance = options.outputCollection
    ? 'KITE_OUTPUT_DIR belongs to the current Job. Use KITE_SCRATCH_DIR when available for intermediate files across calls. Never stage a scratch path. Keep the verified final file in the workspace or user-requested destination. If KITE_DOCUMENTS_BUN and KITE_DOCUMENTS_HELPER are available, the helper can publish a saved file using stage --input <saved-file> in a separate command after validation. Keep document creation, validation, and other shell commands out of that delivery invocation. It copies the saved file into KITE_OUTPUT_DIR and returns its actual absolutePath and a Markdown-ready absolute path in markdownTarget. Report the saved location with [filename](<markdownTarget>), using that value exactly. Otherwise resolve the actual absolute path in Shell before reporting it and copy the saved file to KITE_OUTPUT_DIR. Files from a failed Job are not delivered.'
    : '';
  const outputTokens = {
    type: 'integer',
    minimum: 1,
    description:
      'Model output preview budget in tokens (default 10000). The selected model can impose a lower budget.',
  };
  const schema = (foreground: boolean) => ({
    ...object(
      {
        key: {
          ...idSchema,
          description:
            'A new unique key for each new execution. Do not reuse an earlier key for a different command or a new execution. To recover an earlier result, use shell_read with that key instead of running it again.',
        },
        command: {
          type: 'string',
          ...(foreground ? { description: 'Required shell command.' } : {}),
          minLength: 1,
          maxLength: 262144,
        },
        workdir: {
          type: 'string',
          minLength: 1,
          maxLength: 4096,
          pattern: '^[^\\u0000]+$',
          description:
            'Working directory for this command, absolute or relative to the Session execution root. Defaults to that root. Neither workdir nor cd changes the default for later calls.',
        },
        description: {
          type: 'string',
          description: 'Optional one-sentence purpose saved with the call.',
        },
        cancellation: {
          enum: ['attached', 'detached'],
          description:
            'Defaults to attached: cancelling the parent also cancels this command. Detached commands keep an independent lifecycle within the original task.',
        },
        ...(foreground
          ? {
              max_output_tokens: outputTokens,
              yield_time_ms: yieldSchema,
              background: {
                type: 'boolean',
                default: false,
                description:
                  'Use for a persistent service or to do independent work while this command runs. Run the supervised command directly.',
              },
              execution_timeout_ms: {
                type: 'integer',
                minimum: 1,
                maximum: 3600000,
                description:
                  'Foreground execution deadline in milliseconds, excluding approval and resource queues. Omit for no deadline. Expiry requests cancellation of the original command and waits for its actual stop result. Not supported with background:true.',
              },
              timeoutMs: {
                type: 'integer',
                minimum: 1,
                maximum: 3600000,
                description:
                  'Execution deadline in milliseconds. Expiry requests cancellation and waits for original stop evidence.',
              },
            }
          : {}),
        ...(options.permissionsSchema
          ? {
              permissions: options.permissionsSchema,
              access: compatibleAccessSchema(),
              filesystem: { enum: ['workspace_write', 'full_access'] },
              network: { enum: ['none', 'internet', 'local', 'public'] },
            }
          : {}),
      },
      foreground ? ['command'] : ['key', 'command'],
    ),
  });
  const executeSchema = schema(true);
  const { command, workdir, description, background } = executeSchema.properties;
  async function launch(
    input: Json,
    context: ToolContext,
    kind: 'execute' | 'launch',
  ): Promise<
    | ToolResult
    | {
        accepted: true;
        shellId: string;
        shell_id: string;
        execution_id: string;
        ref: Json;
        presentation: 'exploration' | 'standalone';
      }
  > {
    const inputArgs = args(input),
      key = shellOperationKey(inputArgs.key, context.executionId),
      command = text(inputArgs, 'command');
    const parsed = parseShellCommandInput(input, kind, !!options.permissionsSchema);
    if (!parsed)
      return {
        outcome: 'failed',
        content:
          'invalid_shell_arguments: No command was started. Do not combine background:true with a foreground execution deadline.',
        details: { code: 'invalid_shell_arguments' },
      };
    const presentation = (await options.classifyPresentation?.(command)) ?? 'standalone';
    let ref: OperationRef;
    try {
      ref = await context.operations.ensure({
        key,
        request: {
          kind: 'job',
          definitionId: job.id,
          definitionVersion: job.version,
          input: {
            command,
            ...(parsed.workdir ? { workdir: parsed.workdir } : {}),
            ...(parsed.access ? { access: parsed.access } : {}),
            ...(parsed.permissions !== undefined ? { permissions: parsed.permissions } : {}),
          },
        },
        cancellation: parsed.cancellation === 'detached' ? 'detached' : 'attached',
      });
    } catch (error) {
      if (!(error instanceof AgentError) || error.code !== 'operation_conflict') throw error;
      // ensure rejects the conflicting identity before creating a Command or Job.
      return {
        outcome: 'failed' as const,
        content: `The shell_id "${key}" already belongs to another request. This call did not start a new command. Use shell_read with this shell_id to inspect the original operation. Do not restart an unknown or completed command to recover its result.`,
        details: { code: 'operation_conflict', shellId: key },
      };
    }
    const saved = { ref: ref as unknown as Json },
      prior = await context.records.get(`shell/${key}`);
    if (prior) {
      if (canonicalJson(prior.value) !== canonicalJson(saved))
        throw new AgentError('shell_reference_conflict');
    } else
      await context.records.write({
        key: `shell/${key}`,
        expectedRevision: null,
        contentType,
        contentVersion: 1,
        value: saved,
      });
    return {
      accepted: true,
      shellId: key,
      shell_id: key,
      execution_id: context.executionId,
      ref: ref as unknown as Json,
      presentation,
    };
  }
  return {
    id: 'builtin.shell',
    version: '1',
    apiMajor: 1,
    jobs: [job],
    records: [
      { contentType, contentVersion: 1, schema: object({ ref: { type: 'object' } }, ['ref']) },
      { contentType: counterType, contentVersion: 1, schema: sessionIdSchema },
      ...(options.gitWorktree ? [gitWorktreeRecordDefinition] : []),
    ],
    tools: [
      ...(options.computer ? [options.computer] : []),
      ...(options.gitWorktree ? [createGitWorktreeTool(options.gitWorktree)] : []),
      {
        id: 'shell.execute',
        model: {
          name: 'exec_command',
          snakeCase: true,
          parameterNames: { command: 'cmd' },
          inputSchema: object({ command, workdir, description, background: background! }, [
            'command',
          ]),
        },
        version: '1',
        description: [
          'Run one supervised shell command. Always pass the complete command in `cmd`, e.g. {"cmd":"git status --short"}. All other arguments are optional.',
          `By default wait for completion for up to ${foregroundWaitMs / 1000} seconds. A running command keeps its session.${scopeGuidance}`,
          'Use background:true for a service or independent parallel work, e.g. {"cmd":"npm run dev","background":true}. Continue other work without polling. Use a returned service URL when ready.',
          'Use poll_command with the same numeric session_id only when you need the result to proceed, need to verify readiness, or need to read remaining output when has_more:true. On success with terminal:true and has_more:false, continue the task without polling.',
          'Use terminate_session with the same session_id to stop an active command. A poll continues the original command; a new exec_command starts separate work. Use execution_id as planning evidence. Commands follow parent cancellation.',
          'For portable offline JavaScript use kite run task.js. Use kite run task.js input.txt > output.txt for named files and a new output. No Node, modules or network. Use kite get URL for a single public HTTPS or loopback HTTP text request. For project scripts pass exact GET URLs as arguments, e.g. node read.mjs https://example.org/data. Use kite run task.cjs for a standalone Node program with built-in modules, files[name] and stdout. For offline Python use kite run task.py with files[name] and stdout. For scoped text GET requests use kite run task.py --fetch URL, then fetch(sys.argv[1]) inside the script. Use kite run main.mjs --project for an offline read-only copy of project JS and installed dependencies with stdout only. Use kite dev dist --node for a server.cjs HTTP JSON service under api/.',
          worktreeGuidance,
          windowsGuidance,
          outputGuidance,
        ]
          .filter(Boolean)
          .join('\n\n'),
        inputSchema: {
          ...executeSchema,
          not: {
            properties: { background: { const: true } },
            required: ['background', 'execution_timeout_ms'],
          },
        },
        async execute(input, context) {
          const parsed = parseShellCommandInput(input, 'execute', !!options.permissionsSchema);
          if (!parsed)
            return {
              outcome: 'failed',
              content:
                'invalid_shell_arguments: No command was started. Check the command and its arguments.',
              details: { code: 'invalid_shell_arguments' },
            };
          const launched = await launch(input, context, 'execute');
          if ('outcome' in launched) return launched;
          const yieldMs = args(input).yield_time_ms;
          // An internal execution deadline must stop the original Job. A
          // model's observation wait only yields its current session state.
          if (
            parsed.timeoutMs === null &&
            (typeof yieldMs === 'number' || context.readDecisionToolResults)
          ) {
            const ref = launched.ref as unknown as OperationRef;
            const sessionId = await registerSession(context, ref);
            const parameters = args(input);
            try {
              const completed = await sessionOutput({
                context,
                ref,
                sessionId,
                starter:
                  typeof yieldMs === 'number'
                    ? await waitSession(context, ref, yieldMs)
                    : await observeShell(
                        context.operations.waitAny,
                        ref,
                        context.signal,
                        parsed.background ? backgroundWaitMs : foregroundWaitMs,
                      ),
                args: parameters,
              });
              context.signal.throwIfAborted();
              return completed;
            } catch (error) {
              if (!context.signal.aborted) throw error;
              return reconcileNumericSession(
                context,
                ref,
                sessionId,
                parameters,
                parsed.cancellation === 'detached',
              );
            }
          }
          if (parsed.background) return result(launched);
          const ref = launched.ref as unknown as OperationRef;
          const completed = await completeForegroundShell(
            ref,
            context,
            parsed.timeoutMs ?? undefined,
            launched.presentation,
          );
          const details: Record<string, Json> = {
            ...args(completed.details ?? {}),
            shell_id: launched.shell_id,
            execution_id: launched.execution_id,
          };
          if (details.output !== undefined)
            return savedOutput(completed.outcome, details, ref, input, context);
          if (completed.content !== canonicalJson(completed.details ?? null))
            return {
              ...completed,
              content: `${completed.content}\nShell handle: ${canonicalJson({ shell_id: launched.shell_id, execution_id: launched.execution_id })}`,
              details,
            };
          return { ...completed, content: canonicalJson(details), details };
        },
      },
      {
        id: 'shell.launch',
        model: { name: 'shell_launch', snakeCase: true, hidden: true },
        version: '1',
        description: `Start one supervised command. ${worktreeGuidance} Acceptance is not completion. execution_id identifies the original Tool call for evidence and plan progress; shell_id is its compact handle for shell_read, shell_wait and shell_stop. Copy returned identities exactly.${scopeGuidance}`,
        inputSchema: schema(false),
        async execute(input, context) {
          const launched = await launch(input, context, 'launch');
          return 'outcome' in launched ? launched : result(launched);
        },
      },
      bindObservationOnlyExecutor({
        id: 'shell.read',
        model: {
          name: 'poll_command',
          snakeCase: true,
          parameterNames: { shellId: 'session_id', yield_time_ms: 'wait_ms' },
          inputSchema: object(
            {
              shellId: sessionIdSchema,
              yield_time_ms: {
                ...yieldSchema,
                description:
                  'Omit to wait until completion or readiness. Only specify a limit for a timed check.',
              },
              max_output_tokens: outputTokens,
            },
            ['shellId'],
          ),
        },
        version: '1',
        description:
          'Wait for the original command to finish or a managed service to publish its address. Pass only session_id when waiting for a result, even for very long tasks. The runtime waits through progress without repeated calls. Set wait_ms only for a deliberate time limit (0 for an immediate snapshot). Unread pages return immediately. Use has_more to drain output and terminal to check completion. Reuse a service address already returned. Background commands can also return listeners when a TCP socket is bound. Verify application readiness separately.',
        inputSchema: object(
          {
            shellId: { anyOf: [idSchema, sessionIdSchema] },
            yield_time_ms: yieldSchema,
            cursor: { type: 'string', minLength: 1, maxLength: 4096 },
            limit: { type: 'integer', minimum: 1, maximum: 200 },
            max_output_tokens: outputTokens,
          },
          ['shellId'],
        ),
        async execute(input, context) {
          const inputArgs = args(input);
          if (
            inputArgs.max_output_tokens !== undefined &&
            !validShellOutputTokens(inputArgs.max_output_tokens)
          )
            throw new AgentError('invalid_shell_arguments');
          const shellId =
            typeof inputArgs.shellId === 'number' ? inputArgs.shellId : text(inputArgs, 'shellId');
          const resolved = await reference(context, shellId);
          if (!resolved) return missingReference(shellId);
          const { ref } = resolved;
          if (typeof shellId === 'number')
            return sessionOutput({
              context,
              ref,
              sessionId: shellId,
              listening: options.listening,
              waitMs:
                typeof inputArgs.yield_time_ms === 'number' ? inputArgs.yield_time_ms : undefined,
              args: inputArgs,
            });
          const execution = await context.operations.get(ref);
          if (!execution) throw new AgentError('shell_unverifiable');
          const scope = { kind: 'shell_output', ref: ref as unknown as Json };
          const position =
            inputArgs.cursor === undefined ? {} : args(readModelCursor(inputArgs.cursor, scope));
          if (
            Object.keys(position).some((key) => !['afterSeq', 'upperSeq'].includes(key)) ||
            Object.values(position).some(
              (value) => typeof value !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(value),
            )
          )
            throw new AgentError('invalid_cursor');
          const output = await context.operations.readOutput(ref, {
            ...position,
            ...(typeof inputArgs.limit === 'number' ? { limit: inputArgs.limit } : {}),
          });
          const afterSeq = output.items.reduce(
            (latest, item) => (BigInt(item.throughSeq) > BigInt(latest) ? item.throughSeq : latest),
            String(position.afterSeq ?? '0'),
          );
          const upperSeq = String(position.upperSeq ?? output.highWaterSeq);
          const caughtUp = BigInt(afterSeq) >= BigInt(upperSeq);
          const details = {
            ref: ref as unknown as Json,
            execution: execution as unknown as Json,
            output: output as unknown as Json,
            next_cursor: modelCursor(scope, { afterSeq, ...(caughtUp ? {} : { upperSeq }) }),
            caught_up: caughtUp,
            terminal: ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(
              execution.status,
            ),
          };
          return savedOutput('succeeded', details, ref, input, context);
        },
      }),
      {
        id: 'shell.wait',
        model: {
          name: 'shell_wait',
          hidden: true,
          snakeCase: true,
          parameterNames: { timeoutMs: 'wait_ms' },
        },
        version: '1',
        description:
          'Wait for this exact command for up to wait_ms milliseconds (0–30000; default 30000). Timeout returns its current durable state and does not stop the command.',
        inputSchema: object(
          { shellId: idSchema, timeoutMs: { type: 'integer', minimum: 0, maximum: 30000 } },
          ['shellId'],
        ),
        async execute(input, context) {
          const inputArgs = args(input);
          const shellId = text(inputArgs, 'shellId');
          const resolved = await reference(context, shellId);
          if (!resolved) return missingReference(shellId);
          const { ref } = resolved;
          try {
            const execution = await context.operations.wait(ref, {
              signal: context.signal,
              timeoutMs: typeof inputArgs.timeoutMs === 'number' ? inputArgs.timeoutMs : 30000,
            });
            return result({ ref: ref as unknown as Json, execution: execution as unknown as Json });
          } catch (error) {
            if (!(error instanceof AgentError) || error.code !== 'wait_timeout') throw error;
            const execution = await context.operations.get(ref);
            if (!execution) throw new AgentError('shell_unverifiable');
            return result({
              timedOut: true,
              ref: ref as unknown as Json,
              execution: execution as unknown as Json,
            });
          }
        },
      },
      {
        id: 'shell.stop',
        model: {
          name: 'terminate_session',
          snakeCase: true,
          parameterNames: { shellId: 'session_id' },
          inputSchema: object({ shellId: sessionIdSchema }, ['shellId']),
        },
        version: '1',
        description:
          'Request cancellation of the original command by its numeric session_id and observe the result. A nonterminal response requires further polling of the same session.',
        inputSchema: object(
          {
            shellId: { anyOf: [idSchema, sessionIdSchema] },
          },
          ['shellId'],
        ),
        async execute(input, context) {
          const inputArgs = args(input);
          const shellId =
            typeof inputArgs.shellId === 'number' ? inputArgs.shellId : text(inputArgs, 'shellId');
          const resolved = await reference(context, shellId);
          if (!resolved) return missingReference(shellId);
          const { ref } = resolved;
          if (!context.operations.cancel) throw new AgentError('shell_stop_unavailable');
          const commandId = `shell-stop-${context.executionId}`;
          const receipt = await context.operations.cancel(ref, { commandId });
          if (typeof shellId === 'number') {
            const execution = await waitSession(context, ref, 30000);
            const visible = {
              session_id: shellId,
              status: execution.status,
              terminal: isTerminal(execution),
              cancel_requested: true,
            };
            return {
              outcome: execution.status === 'outcome_unknown' ? 'outcome_unknown' : 'succeeded',
              content: canonicalJson(visible),
              details: {
                ...visible,
                cancelRequested: true,
                command_id: commandId,
                cancellation_execution_id: context.executionId,
                ref: ref as unknown as Json,
                execution: execution as unknown as Json,
              },
            };
          }
          return result({
            cancelRequested: true,
            command_id: commandId,
            cancellation_execution_id: context.executionId,
            receipt: (receipt as unknown as Json) ?? null,
            ref: ref as unknown as Json,
            execution: (await context.operations.get(ref)) as unknown as Json,
          });
        },
      },
    ],
  };
}
export {
  inspectGitCheckout,
  inspectGitCheckoutObservation,
  inspectWorktreeExecutionRoot,
} from './git-worktree/execution-root';
export { createShellToolBehaviors } from './shell-approval';
