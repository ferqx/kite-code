import { createHash } from 'node:crypto';
import { dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { frozenModelInputLimit } from '@kite-ai/agent/context-estimate';
import { mcpToolTitle } from '@kite-ai/agent/mcp-entry';
import { agentWorkExecutionId } from '@kite-ai/agent/task';
import { ClientError, type Execution, type Message, type Run } from '@kite-ai/client';
import { canonicalSerialize } from '@kite-ai/trajectory';
import {
  nativeMcpLoginFailureCopy,
  nativeMcpToolLoginReceipt,
} from '../src/native-mcp-auth-status';
import {
  desktopShell,
  desktopShellFailure,
  shellJobDeniedBeforeStart,
} from '../src/native-shell-receipt';
import {
  mcpSnapshotLabel,
  type NativeShellInput,
  type NativeShellOutputPosition,
  type NativeToolMessageFact,
  nativeAgentDispatchIds,
  nativeAgentWaitDispatchIds,
  nativeAgentWaitErrors,
  nativeAgentWaitHasEmptyInput,
  nativeShellApplicationName,
  nativeShellCommandChunkBytes,
} from '../src/tool-messages-bridge';
import {
  nativeComputerDescription,
  nativeComputerScript,
  nativeToolDisplayTarget,
  nativeToolRequestTarget,
} from '../src/tool-request-target';
import { nativeMcpServerName } from './mcp-tool-label';
import { nativeText } from './native-copy';
import { numericShellStopReceipt } from './numeric-shell-stop-receipt';
import { nativeLocalToolImageType, nativeMcpImageReceipt, nativeToolImages } from './tool-images';

function receiptImages(execution: Execution) {
  try {
    return nativeToolImages(execution);
  } catch (error) {
    // A damaged generated attachment must not suppress its receipt or its
    // neighbours. Grant no preview, and leave the original reader fail-closed.
    if (
      ((execution.definitionId === 'image.generate' && execution.definitionVersion === '1') ||
        nativeMcpImageReceipt(execution)) &&
      error instanceof ClientError &&
      error.code === 'tool_images_invalid'
    )
      return [];
    throw error;
  }
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

// A script can run without a page, and a tab listing can succeed with no
// tabs. Use the host's operation receipts, never model output or a URL.
const pageOperations = new Set([
  'browser.open',
  'browser.navigate',
  'browser.snapshot',
  'browser.image',
  'browser.click',
  'browser.fill',
  'browser.scroll',
  'browser.control',
]);

function usedBrowserPage(execution: Execution, details: Record<string, unknown> | undefined) {
  if (
    execution.definitionVersion !== '1' ||
    (execution.definitionId !== 'browser.execute' &&
      !execution.definitionId.startsWith('browser.structured.')) ||
    !Array.isArray(details?.operations)
  )
    return false;
  return details.operations.some((item) => {
    const operation = object(item);
    return (
      operation?.outcome === 'succeeded' &&
      typeof operation.executionId === 'string' &&
      !!operation.executionId &&
      typeof operation.definitionId === 'string' &&
      pageOperations.has(operation.definitionId)
    );
  });
}

// Only the execution owner can supply this top-level field. Script values,
// console output, page text and the operation purpose are untrusted data.
function browserTaskReceipt(
  execution: Execution,
  details: Record<string, unknown> | undefined,
): NativeToolMessageFact['browserTask'] {
  if (execution.definitionId !== 'browser.execute' || execution.definitionVersion !== '1') return;
  const task = object(details?.browserTask);
  const uuid = (s: unknown): s is string =>
    typeof s === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
  if (
    !task ||
    !uuid(task.id) ||
    !Array.isArray(task.pages) ||
    task.pages.length > 32 ||
    !task.pages.every(uuid) ||
    !Array.isArray(details?.operations)
  )
    return;
  const { phase } = task;
  if (phase !== 'active') {
    if (phase !== 'handoff' && phase !== 'finish' && phase !== 'ended') return;
    const last = object(details.operations.at(-1));
    const outcome = object(execution.result)?.outcome;
    // A script can fail after the host has already released the exact tab.
    // Only the host's cleanup confirmation plus the final close can prove it.
    const confirmed =
      (execution.status === 'succeeded' && outcome === 'succeeded') ||
      (execution.status === 'failed' && outcome === 'failed' && details.releaseConfirmed === true);
    if (
      !confirmed ||
      last?.definitionId !== 'browser.close' ||
      last.outcome !== 'succeeded' ||
      typeof last.executionId !== 'string' ||
      !last.executionId
    )
      return;
  }
  const { handoffPage } = task;
  if (handoffPage !== undefined) {
    if (phase !== 'handoff' || !uuid(handoffPage) || !task.pages.includes(handoffPage)) return;
    return { id: task.id, pages: task.pages, phase, handoffPage };
  }
  return { id: task.id, pages: task.pages, phase };
}

export function nativePlanWriteFile(execution: Execution) {
  const receipt = object(execution.result);
  const path = object(receipt?.details)?.filePath;
  if (
    execution.definitionId === 'planning.write' &&
    execution.definitionVersion === '1' &&
    execution.status === 'succeeded' &&
    receipt?.outcome === 'succeeded' &&
    typeof path === 'string' &&
    path.length <= 4096 &&
    !/\p{Cc}/u.test(path)
  )
    return path.split(/[\\/]/).at(-1)?.trim() || undefined;
  return undefined;
}
const worktreeErrnos = new Set([
  'EACCES',
  'EPERM',
  'ENOENT',
  'ENOTDIR',
  'ENOEXEC',
  'EAGAIN',
  'ENOMEM',
  'EMFILE',
  'ENFILE',
  'E2BIG',
  'EINVAL',
  'EIO',
  'ENOSPC',
  'EROFS',
  'EBUSY',
  'EEXIST',
  'ENOTEMPTY',
  'ELOOP',
  'ENAMETOOLONG',
  'ETXTBSY',
  'ECANCELED',
]);

function worktreeFailure(
  execution: Execution,
  run: Run | undefined,
  details: Record<string, unknown> | undefined,
): NativeToolMessageFact['worktreeFailure'] {
  if (
    execution.definitionId !== 'git.worktree' ||
    execution.definitionVersion !== '1' ||
    !['failed', 'outcome_unknown'].includes(execution.status) ||
    !details ||
    run?.id !== execution.runId ||
    run.sessionId !== execution.sessionId ||
    run.originStoreId !== execution.originStoreId
  )
    return;
  const tools = object(run.configuration)?.tools;
  const registrations = Array.isArray(tools)
    ? tools.map(object).filter((tool) => tool?.id === 'git.worktree' && tool.version === '1')
    : [];
  if (registrations.length !== 1 || registrations[0]?.extensionId !== 'builtin.shell') return;
  const mutation =
    execution.status !== 'outcome_unknown' &&
    typeof details.mutation === 'string' &&
    ['not_started', 'completed', 'partial', 'unknown'].includes(details.mutation)
      ? (details.mutation as NonNullable<NativeToolMessageFact['worktreeFailure']>['mutation'])
      : 'unknown';
  if (details.failure === undefined && details.code === 'git_operation_failed')
    return { category: 'unclassified', mutation };
  if (
    details.failure === undefined &&
    details.code === 'permission_denied' &&
    execution.status === 'failed' &&
    details.adapterAttempted === false &&
    details.dispatchCommitted === false
  )
    return {
      category: 'authorization_denied',
      mutation: details.mutation === undefined ? 'not_started' : mutation,
    };
  const failure = object(details.failure);
  if (
    !failure ||
    Object.keys(failure).some(
      (key) => !['category', 'errno', 'exitCode', 'cleanupUnconfirmed'].includes(key),
    ) ||
    typeof failure.category !== 'string' ||
    !['process_start', 'permission_denied', 'git_command', 'verification'].includes(
      failure.category,
    ) ||
    (failure.errno !== undefined &&
      (typeof failure.errno !== 'string' || !worktreeErrnos.has(failure.errno))) ||
    (failure.exitCode !== undefined &&
      (!Number.isInteger(failure.exitCode) ||
        Number(failure.exitCode) < -2147483648 ||
        Number(failure.exitCode) > 2147483647 ||
        failure.exitCode === 0)) ||
    (failure.cleanupUnconfirmed !== undefined && failure.cleanupUnconfirmed !== true) ||
    (failure.category === 'git_command' && failure.exitCode === undefined)
  )
    return;
  return {
    category: failure.category as NonNullable<NativeToolMessageFact['worktreeFailure']>['category'],
    mutation,
    ...(failure.errno === undefined ? {} : { errno: failure.errno as string }),
    ...(failure.exitCode === undefined ? {} : { exitCode: failure.exitCode as number }),
    ...(failure.cleanupUnconfirmed === true ? { cleanupUnconfirmed: true } : {}),
  };
}
const source = (message: Message) =>
  message.originMessage
    ? { sessionId: message.originMessage.sessionId, runId: message.originMessage.runId }
    : { sessionId: message.sessionId, runId: message.runId };

function callInput(
  message: Message,
  definitionId: string,
  messages: Iterable<Message>,
  sessionId: string,
) {
  if (!message.toolCallId) return undefined;
  const original = source(message);
  const calls = [...messages].flatMap((candidate) => {
    const origin = source(candidate);
    return candidate.role === 'assistant' &&
      candidate.sessionId === sessionId &&
      candidate.originMessage?.storeId === message.originMessage?.storeId &&
      origin.sessionId === original.sessionId &&
      origin.runId === original.runId &&
      BigInt(candidate.seq) < BigInt(message.seq)
      ? (candidate.toolCalls ?? [])
          .filter((call) => call.id === message.toolCallId)
          .map((call) => ({ candidate, call }))
      : [];
  });
  // Readiness cannot hide an observed duplicate of the original call.
  if (
    calls.length !== 1 ||
    calls[0]!.candidate.status !== 'complete' ||
    calls[0]!.candidate.contentFormat === 'unsupported' ||
    calls[0]!.call.name !== definitionId
  )
    return undefined;
  try {
    return object(JSON.parse(calls[0]!.call.arguments));
  } catch {
    return undefined;
  }
}
function shellInput(
  execution: Execution,
  input: Record<string, unknown> | undefined,
  offset: number,
): NativeShellInput | undefined {
  const declaredOperation = execution.definitionId.slice('shell.'.length);
  if (
    execution.definitionVersion !== '1' ||
    !execution.definitionId.startsWith('shell.') ||
    !['execute', 'launch', 'read', 'wait', 'stop'].includes(declaredOperation)
  ) {
    if (offset) throw new ClientError('tool_message_command_offset_invalid');
    return;
  }
  const original = object(execution.toolInput);
  const operation =
    declaredOperation === 'execute' &&
    input?.background === true &&
    (!original || original.background === true)
      ? 'launch'
      : declaredOperation;
  const commandOperation = operation === 'execute' || operation === 'launch';
  const shellId = input?.[commandOperation ? 'key' : 'shellId'];
  const fact: NativeShellInput = {
    operation: operation as NativeShellInput['operation'],
    ...(typeof shellId === 'string' &&
    (!original || original[commandOperation ? 'key' : 'shellId'] === shellId)
      ? { shellId }
      : {}),
    ...((operation === 'read' || operation === 'stop') &&
    typeof shellId === 'number' &&
    Number.isSafeInteger(shellId) &&
    shellId > 0 &&
    original?.shellId === shellId
      ? { sessionId: shellId }
      : {}),
  };
  const command = commandOperation ? input?.command : undefined;
  if (
    typeof command !== 'string' ||
    !command ||
    [...command].length > 262144 ||
    (original &&
      (original.command !== command ||
        original.key !== shellId ||
        original.background !== input?.background ||
        original.description !== input?.description))
  ) {
    if (offset) throw new ClientError('tool_message_command_offset_invalid');
    return fact;
  }
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > command.length ||
    (offset > 0 &&
      /[\uDC00-\uDFFF]/.test(command[offset] ?? '') &&
      /[\uD800-\uDBFF]/.test(command[offset - 1] ?? ''))
  )
    throw new ClientError('tool_message_command_offset_invalid');
  let fragment = '',
    bytes = 0;
  for (const point of command.slice(offset)) {
    // Bound both original UTF-8 and JSON escaping, so 32 fragments fit one IPC page.
    const size = Buffer.byteLength(JSON.stringify(point)) - 2;
    if (bytes + size > nativeShellCommandChunkBytes) break;
    fragment += point;
    bytes += size;
  }
  const guiApplicationName =
    declaredOperation === 'execute' && original?.gui === input?.gui
      ? nativeShellApplicationName(original?.gui)
      : undefined;
  const guiPurpose =
    offset === 0 &&
    declaredOperation === 'execute' &&
    original?.gui === input?.gui &&
    typeof original?.description === 'string'
      ? original.description
          .slice(0, 512)
          .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
          .replace(/[\uD800-\uDBFF]$/u, '')
          .replace(/\s+/gu, ' ')
          .trim()
      : undefined;
  return {
    ...fact,
    ...(guiApplicationName ? { guiApplicationName } : {}),
    ...(guiPurpose ? { guiPurpose } : {}),
    command: fragment,
    commandOffset: offset,
    commandNextOffset: offset + fragment.length < command.length ? offset + fragment.length : null,
  };
}

/** Original live request facts only. This never projects a Tool or Job outcome. */
export function nativeLiveShellInputFact(
  execution: Execution,
  commandOffset = 0,
): NativeToolMessageFact | undefined {
  if (
    execution.kind !== 'tool' ||
    !execution.originStoreId ||
    !execution.runId ||
    !execution.toolCallId
  )
    return;
  const input = object(execution.toolInput);
  const shell = shellInput(execution, input, commandOffset);
  if (!shell) return;
  return {
    messageId: `native-execution:${execution.id}`,
    executionId: execution.id,
    definitionId: execution.definitionId,
    definitionVersion: execution.definitionVersion,
    status: execution.status,
    resultRevision: execution.resultRevision,
    target: nativeToolRequestTarget(input, execution.definitionId, execution.definitionVersion),
    shellInput: shell,
    inputSource: {
      storeId: execution.originStoreId,
      sessionId: execution.sessionId,
      runId: execution.runId,
      toolCallId: execution.toolCallId,
    },
  };
}

function savedToolInput(
  execution: Execution,
  message: Message,
  messages: readonly Message[],
  sessionId: string,
) {
  if (
    !message.toolCallId ||
    execution.toolCallId !== message.toolCallId ||
    (nativeToolRequestTarget(
      execution.toolInput,
      execution.definitionId,
      execution.definitionVersion,
    ) === undefined &&
      !(
        execution.definitionVersion === '1' &&
        (execution.definitionId.startsWith('shell.') ||
          execution.definitionId === 'ask_user' ||
          execution.definitionId === 'task.spawn' ||
          execution.definitionId === 'task.follow_up')
      ))
  )
    return;
  const original = source(message);
  const scoped = messages.filter((candidate) => {
    const origin = source(candidate);
    return (
      candidate.role === 'assistant' &&
      candidate.sessionId === sessionId &&
      candidate.originMessage?.storeId === message.originMessage?.storeId &&
      origin.sessionId === original.sessionId &&
      origin.runId === original.runId &&
      BigInt(candidate.seq) < BigInt(message.seq)
    );
  });
  // A visible conflicting or ambiguous call is never an omission fallback.
  if (
    scoped.some((candidate) => candidate.toolCalls?.some((call) => call.id === message.toolCallId))
  )
    return;
  // Exact Tool input is already a public request fact. Independent Model history
  // may still be incomplete; it cannot hide this request or invent another one.
  return object(execution.toolInput);
}
function askQuestions(input: Record<string, unknown> | undefined) {
  const items = input?.questions;
  if (!Array.isArray(items) || items.length < 1 || items.length > 3) return [];
  const questions = items.flatMap((value, index) => {
    const question = object(value);
    return typeof question?.question === 'string' && question.question.trim()
      ? [{ id: `q${index + 1}`, question: question.question.trim() }]
      : [];
  });
  return questions.length === items.length ? questions : [];
}

function ask(
  input: Record<string, unknown> | undefined,
  content: string,
  savedInput: Record<string, unknown> | undefined,
) {
  let result: Record<string, unknown> | undefined;
  try {
    result = object(JSON.parse(content));
  } catch {
    return;
  }
  if (!result) return;
  const callQuestions = askQuestions(input);
  const savedQuestions = askQuestions(savedInput);
  const questions =
    !savedQuestions.length || isDeepStrictEqual(callQuestions, savedQuestions) ? callQuestions : [];
  if (result.cancelled === true && Object.keys(result).length === 1)
    return { questions, cancelled: true };
  const answers = object(result.answers);
  if (
    Object.keys(result).length !== 2 ||
    typeof result.answer !== 'string' ||
    !answers ||
    !Object.keys(answers).length ||
    (questions.length &&
      (Object.keys(answers).length !== questions.length ||
        questions.some((question) => !Object.hasOwn(answers, question.id))))
  )
    return;
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (!/^q[1-3]$/.test(key)) return;
    if (typeof value === 'string') labels[key] = value;
    else if (
      Array.isArray(value) &&
      value.length >= 1 &&
      value.length <= 5 &&
      value.every((label) => typeof label === 'string')
    )
      labels[key] = value.join(', ');
    else return;
  }
  return { questions, summary: result.answer, answers: labels };
}

export function nativeToolMessageEligible(
  message: Message,
): message is Message & { sourceIds: [string] } {
  return (
    message.role === 'tool' &&
    message.status === 'complete' &&
    message.sourceIds?.length === 1 &&
    message.contentFormat !== 'unsupported' &&
    !!source(message).runId
  );
}

function fileCreation(execution: Execution): string | undefined {
  if (execution.status !== 'succeeded' || execution.definitionId !== 'files.write') return;
  const change = object(object(object(execution.result)?.details)?.fileChange);
  if (change?.version === 1 && change.before === null && typeof change.path === 'string')
    return change.path;
  return undefined;
}

export function nativeFileCreationCandidate(execution: Execution): boolean {
  return fileCreation(execution) !== undefined;
}

/** A single-page, cancelled or unknown outcome never becomes a batch accounting fact. */
export function nativeWebFetchBatchCandidate(execution: Execution): boolean {
  const details = object(object(execution.result)?.details);
  return (
    execution.definitionId === 'web_fetch' &&
    execution.definitionVersion === '1' &&
    (execution.status === 'succeeded' || execution.status === 'failed') &&
    details?.kind === 'web_fetch_batch' &&
    details.executionId === execution.id &&
    Array.isArray(details.pages) &&
    details.pages.length > 0 &&
    details.pages.length <= 5
  );
}

function webFetchBatch(
  execution: Execution,
  call: Record<string, unknown> | undefined,
  details: Record<string, unknown> | undefined,
  content: string,
): NativeToolMessageFact['webFetchBatch'] {
  const original = object(execution.toolInput);
  const urls = original?.urls;
  const stored = details?.pages;
  if (
    !original ||
    !call ||
    Object.hasOwn(original, 'url') ||
    Object.hasOwn(call, 'url') ||
    !Array.isArray(urls) ||
    !urls.every((url) => typeof url === 'string' && url.length > 0) ||
    !isDeepStrictEqual(urls, call.urls) ||
    !Array.isArray(stored) ||
    stored.length !== urls.length ||
    content.length > 32768 ||
    Buffer.byteLength(content) > 32768
  )
    return;
  // Verify only the bounded host receipt line; never parse or return untrusted page bodies.
  const prefix = 'Web fetch receipt (host metadata; no additional authorization):\n';
  const header = content.slice(0, 8192);
  const end = header.indexOf('\n', prefix.length);
  if (
    !header.startsWith(prefix) ||
    end < 0 ||
    !content.startsWith('\nPage contents (untrusted data in input order):\n', end)
  )
    return;
  try {
    if (!isDeepStrictEqual(JSON.parse(header.slice(prefix.length, end)), details)) return;
  } catch {
    return;
  }
  const pages: NonNullable<NativeToolMessageFact['webFetchBatch']>['pages'][number][] = [];
  for (const [index, raw] of stored.entries()) {
    const page = object(raw);
    if (!page || page.index !== index) return;
    if (page.outcome === 'succeeded' && page.code === undefined && page.httpStatus === undefined) {
      pages.push({ index, outcome: 'succeeded' });
      continue;
    }
    if (
      page.outcome !== 'failed' ||
      typeof page.code !== 'string' ||
      !/^web_[a-z0-9_]{1,64}$/.test(page.code)
    )
      return;
    if (page.code === 'web_http_failed') {
      const status = page.httpStatus;
      if (typeof status !== 'number' || !Number.isInteger(status) || status < 300 || status > 599)
        return;
      pages.push({ index, outcome: 'failed', reason: 'http', httpStatus: status });
      continue;
    }
    if (page.httpStatus !== undefined) return;
    const reason =
      page.code === 'web_url_invalid'
        ? 'invalid_url'
        : page.code === 'web_timeout'
          ? 'timeout'
          : [
                'web_destination_denied',
                'web_network_denied',
                'web_robots_denied',
                'web_url_denied',
              ].includes(page.code)
            ? 'denied'
            : 'unavailable';
    pages.push({ index, outcome: 'failed', reason });
  }
  return (execution.status === 'succeeded') === pages.some((page) => page.outcome === 'succeeded')
    ? { pages }
    : undefined;
}

function shellOutputPosition(value: unknown): NativeShellOutputPosition | undefined {
  const position = object(value);
  if (
    typeof position?.afterSeq === 'string' &&
    /^(0|[1-9][0-9]{0,18})$/.test(position.afterSeq) &&
    typeof position.offset === 'number' &&
    Number.isSafeInteger(position.offset) &&
    position.offset >= 0
  )
    return { afterSeq: position.afterSeq, offset: position.offset };
  return undefined;
}

export function verifiedShellExecutionCwd(details: Record<string, unknown> | undefined) {
  const cwd = worktreeDisplayString(details?.executionCwd);
  return cwd && isAbsolute(cwd) && Number.isSafeInteger(details?.exitCode) ? cwd : undefined;
}

/** Read only from the already authenticated Tool or native Job result. */
export function worktreeObservationIdentity(result: Record<string, unknown> | undefined) {
  const identity = result?.worktreeObservation;
  return typeof identity === 'string' && /^[a-f0-9]{64}$/.test(identity) ? identity : undefined;
}

export function shellEnvironmentEvidence(cwd: string, result: Record<string, unknown> | undefined) {
  const checkoutIdentity = worktreeObservationIdentity(result);
  return { cwd, ...(checkoutIdentity && { checkoutIdentity }) };
}
function numericShellReceipt(
  execution: Execution,
  shell: NativeShellInput,
  call: Record<string, unknown> | undefined,
  details: Record<string, unknown>,
  content: string,
):
  | Pick<NativeToolMessageFact, 'shellSession' | 'shellOutputReceipt' | 'shellExecutionEnvironment'>
  | undefined {
  const starter = shell.operation === 'execute' || shell.operation === 'launch';
  if (!starter && shell.operation !== 'read') return;
  const ref = object(details.ref);
  const job = object(details.execution);
  const jobResult = object(job?.result);
  const jobDetails = object(jobResult?.details);
  const start = shellOutputPosition(details.outputStart);
  const end = shellOutputPosition(details.outputPosition);
  const status = job?.status as NonNullable<
    NativeToolMessageFact['shellOutputReceipt']
  >['jobStatus'];
  const terminal = ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(String(status));
  const sessionId = details.session_id;
  if (
    typeof sessionId !== 'number' ||
    !Number.isSafeInteger(sessionId) ||
    sessionId < 1 ||
    !end ||
    (details.outputStart !== undefined && !start) ||
    (start &&
      (BigInt(start.afterSeq) > BigInt(end.afterSeq) ||
        (start.afterSeq === end.afterSeq && start.offset > end.offset))) ||
    (!terminal && !['planned', 'dispatching', 'running'].includes(String(status))) ||
    details.terminal !== terminal ||
    details.status !== status ||
    typeof details.has_more !== 'boolean' ||
    typeof details.output !== 'string' ||
    ref?.extensionId !== 'builtin.shell' ||
    typeof ref.key !== 'string' ||
    !ref.key ||
    ref.sessionId !== execution.sessionId ||
    ref.originStoreId !== execution.originStoreId ||
    typeof ref.commandId !== 'string' ||
    !ref.commandId ||
    !job ||
    typeof job.id !== 'string' ||
    !job.id ||
    job.id !== ref.executionId ||
    job.originCommandId !== ref.commandId ||
    job.sessionId !== ref.sessionId ||
    job.originStoreId !== ref.originStoreId ||
    (starter &&
      (job.rootWorkCommandId !== execution.rootWorkCommandId ||
        job.rootWorkSeq !== execution.rootWorkSeq)) ||
    job.kind !== 'job' ||
    job.definitionId !== 'shell.command' ||
    job.definitionVersion !== '1' ||
    typeof job.parentExecutionId !== 'string' ||
    !job.parentExecutionId ||
    job.id === job.parentExecutionId ||
    (terminal && (jobResult?.outcome !== status || typeof jobResult?.content !== 'string')) ||
    (details.exit_code !== undefined &&
      (!terminal ||
        !Number.isSafeInteger(details.exit_code) ||
        details.exit_code !== jobDetails?.exitCode)) ||
    (details.stdout !== undefined && typeof details.stdout !== 'string') ||
    (details.stderr !== undefined && typeof details.stderr !== 'string') ||
    (details.truncated !== undefined && typeof details.truncated !== 'boolean') ||
    (starter
      ? details.execution_id !== execution.id ||
        job.parentExecutionId !== execution.id ||
        !shell.command ||
        execution.status !== (terminal ? status : 'succeeded')
      : execution.status !== 'succeeded' ||
        details.execution_id !== undefined ||
        shell.sessionId !== sessionId ||
        call?.shellId !== sessionId)
  )
    return;
  // These stream copies are auxiliary details; the model-visible receipt contains `output` only.
  const {
    ref: _ref,
    execution: _job,
    outputStart: _start,
    outputPosition: _end,
    stdout: _stdout,
    stderr: _stderr,
    truncated: _truncated,
    ...visible
  } = details;
  if (!isDeepStrictEqual(JSON.parse(content), visible)) return;
  const cwd =
    status === 'succeeded' || status === 'failed'
      ? verifiedShellExecutionCwd(jobDetails)
      : undefined;
  return {
    ...(cwd && !job.forkProvenance
      ? { shellExecutionEnvironment: shellEnvironmentEvidence(cwd, jobResult) }
      : {}),
    shellSession: {
      sessionId,
      jobExecutionId: job.id,
      starterExecutionId: job.parentExecutionId,
      terminal,
      ...(start ? { start } : {}),
      end,
    },
    shellOutputReceipt: {
      jobStatus: status,
      ...(starter && shellJobDeniedBeforeStart(job, details)
        ? { deniedBeforeStart: true as const }
        : {}),
      failureReason: desktopShellFailure(status, jobResult),
      ...(typeof details.exit_code === 'number' ? { exitCode: details.exit_code } : {}),
      outputComplete: terminal && !details.has_more && details.truncated !== true,
    },
  };
}

/** Accept only a host receipt produced by the exact numeric stop call. */
export function nativeLegacyShellOutput(execution: Execution) {
  const details = object(object(execution.result)?.details);
  return (
    execution.definitionVersion === '1' &&
    ['shell.execute', 'shell.read'].includes(execution.definitionId) &&
    !!details &&
    details.outputFormat !== 'model-preview' &&
    typeof details.session_id !== 'number' &&
    (typeof details.stdout === 'string' || typeof details.stderr === 'string' || !!details.output)
  );
}

function reconciledToolReceiptContent(
  execution: Execution,
  message: Message,
  result: Record<string, unknown>,
): string | undefined {
  if (
    execution.status !== 'outcome_unknown' ||
    !execution.toolCallId ||
    execution.toolCallId !== message.toolCallId ||
    result.code !== 'recovery_outcome_unknown' ||
    result.evidenceSource !== 'owner_lost' ||
    typeof result.reconciliationCommandId !== 'string' ||
    !result.reconciliationCommandId
  )
    return;
  const content =
    typeof result.content === 'string'
      ? result.content
      : 'The original tool outcome could not be confirmed after interruption. Verify the original effect before repeating the operation.';
  return canonicalSerialize({ ...result, outcome: 'outcome_unknown', content });
}

export function nativeAgentDisplayName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096) return;
  const name = value
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return [...name].slice(0, 120).join('') || undefined;
}

/** The reader can recognize candidate receipts before fetching their exact original Run. */
export function nativeAgentSpawnBeforeStart(
  execution: Execution,
):
  | Pick<NativeToolMessageFact, 'agentSpawnInputRejected' | 'agentSpawnCancelledBeforeStart'>
  | undefined {
  if (
    execution.kind !== 'tool' ||
    execution.definitionId !== 'task.spawn' ||
    execution.definitionVersion !== '1'
  )
    return;
  const result = object(execution.result);
  const input = object(execution.toolInput);
  if (
    execution.status === 'failed' &&
    execution.authorization?.dispatched === false &&
    input &&
    !Object.hasOwn(input, 'message') &&
    typeof object(input.parameters)?.message === 'string' &&
    result?.outcome === 'failed' &&
    result.content === 'invalid_tool_arguments'
  ) {
    const details = object(result.details);
    if (
      details?.code === 'invalid_tool_arguments' &&
      Object.keys(details).length === 2 &&
      (details.schemaError === "#/required: must have required property 'message'" ||
        details.schemaError ===
          'The required message field belongs at the top level. Move it out of parameters and omit the parameters object.')
    ) {
      const name = nativeAgentDisplayName(input.task_name);
      return { agentSpawnInputRejected: { reason: 'nested_message', ...(name ? { name } : {}) } };
    }
  }
  if (
    execution.status !== 'cancelled' ||
    result?.outcome !== 'cancelled' ||
    typeof result.content !== 'string'
  )
    return;
  const receipt = {
    accepted: true,
    error: {
      code: 'operation_cancelled',
      message: 'The Agent assignment was accepted and stopped before the child started.',
      next_action: 'none',
    },
  };
  if (
    isDeepStrictEqual(result.details, {
      ...receipt,
      diagnostic: { code: 'agent_start_cancelled_after_admission' },
    }) &&
    matchesAgentReceipt(result.content, receipt)
  ) {
    const name = nativeAgentDisplayName(input?.taskName);
    return { agentSpawnCancelledBeforeStart: name ? { name } : {} };
  }
  return undefined;
}

function matchesAgentReceipt(content: string, receipt: Record<string, unknown>): boolean {
  try {
    return isDeepStrictEqual(JSON.parse(content), receipt);
  } catch {
    return false;
  }
}

function agentReceiptDispatchId(details: Record<string, unknown>, content: string) {
  if (typeof details.work_ref !== 'string' || !matchesAgentReceipt(content, details)) return;
  try {
    return agentWorkExecutionId(details.work_ref);
  } catch {
    // An unsupported work reference cannot identify an original dispatch.
    return undefined;
  }
}

const runningOrQueued = (state: unknown): state is 'queued' | 'running' =>
  state === 'queued' || state === 'running';

/** The calling layer verifies the original Tool, definition, Run and saved Tool message. */
function nativeAgentControlReceipt(
  definitionId: string,
  input: Record<string, unknown> | undefined,
  details: Record<string, unknown> | undefined,
  content: string,
): NativeToolMessageFact['agentControl'] {
  if (!details) return;
  const { agent_id, target, state, mode, outcome } = details;
  const selected = input?.agentId;
  if (
    typeof selected !== 'string' ||
    details.accepted !== true ||
    typeof agent_id !== 'string' ||
    !agent_id ||
    agent_id.length > 128 ||
    (/^a[1-9][0-9]{0,18}$/u.test(selected)
      ? target !== selected
      : agent_id !== selected || target !== undefined)
  )
    return;
  const dispatchId = agentReceiptDispatchId(details, content);
  if (!dispatchId) return;
  const identity = {
    childSessionId: agent_id,
    dispatchId,
    ...(typeof target === 'string' ? { target } : {}),
  };
  if (
    definitionId === 'task.follow_up' &&
    (mode === 'steer' || mode === 'new_turn') &&
    (runningOrQueued(state) || (mode === 'steer' && state === 'waiting'))
  )
    return { kind: 'follow_up', mode, state, ...identity };
  if (
    definitionId === 'task.interrupt' &&
    ((outcome === 'cancel_requested' && (runningOrQueued(state) || state === 'waiting')) ||
      (outcome === 'idle' && state === 'idle'))
  )
    return { kind: 'interrupt', outcome, state, ...identity };
  return undefined;
}

function agentWaitReceiptDetails(
  details: Record<string, unknown>,
  content: string,
): Record<string, unknown> | undefined {
  const { agentEventObservation: _observation, ...visible } = details;
  return matchesAgentReceipt(content, visible) ? visible : undefined;
}

function agentWaitReceiptDispatchIds(dispatches: unknown): readonly string[] | undefined {
  if (!Array.isArray(dispatches) || dispatches.length > 200) return;
  const ids: string[] = [];
  try {
    for (const value of dispatches) {
      const dispatch = object(value);
      if (
        typeof dispatch?.work_ref !== 'string' ||
        typeof dispatch.status !== 'string' ||
        ![
          'planned',
          'dispatching',
          'running',
          'succeeded',
          'failed',
          'cancelled',
          'outcome_unknown',
        ].includes(dispatch.status)
      )
        return;
      ids.push(agentWorkExecutionId(dispatch.work_ref));
    }
  } catch {
    return;
  }
  return nativeAgentDispatchIds(ids);
}

function agentWaitCompletions(
  details: Record<string, unknown>,
  dispatchIds: readonly string[] | undefined,
): NativeToolMessageFact['agentWaitCompletions'] {
  const { events } = details;
  if (!Array.isArray(events) || !events.length || events.length > 200) return;
  const requested = dispatchIds && new Set(dispatchIds);
  const completions: NonNullable<NativeToolMessageFact['agentWaitCompletions']>[number][] = [];
  const seen = new Set<string>();
  let previous = 0n;
  try {
    for (const value of events) {
      const event = object(value);
      if (!event || typeof event.seq !== 'string' || !/^[1-9][0-9]{0,18}$/u.test(event.seq)) return;
      const seq = BigInt(event.seq);
      if (seq <= previous || seq > 9223372036854775807n) return;
      previous = seq;
      if (event.kind === 'message') continue;
      const status = event.outcome;
      if (
        event.kind !== 'completed' ||
        typeof event.work_ref !== 'string' ||
        (status !== 'succeeded' &&
          status !== 'failed' &&
          status !== 'cancelled' &&
          status !== 'outcome_unknown')
      )
        return;
      const executionId = agentWorkExecutionId(event.work_ref);
      if ((requested && !requested.has(executionId)) || seen.has(executionId)) return;
      seen.add(executionId);
      completions.push({ executionId, status, seq: event.seq });
    }
  } catch {
    return;
  }
  return completions.length ? completions : undefined;
}

export function nativeMessageMatchesStoredText(
  message: Message,
  content: unknown,
): content is string {
  return (
    typeof content === 'string' &&
    (message.deferredText
      ? Buffer.byteLength(content) === Number(message.deferredText.bytes) &&
        createHash('sha256').update(content).digest('hex') === message.deferredText.sha256
      : content === message.content)
  );
}

/** Pure presentation facts from the exact saved tool Execution and its receipt. */
type WorktreeSummary = NonNullable<NativeToolMessageFact['worktreeSummary']>;

function worktreeDisplayString(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.trim() &&
    Buffer.byteLength(value) <= 384 &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
    ? value
    : undefined;
}

function worktreeEffectivePath(details: Record<string, unknown>): string | undefined {
  const uri = worktreeDisplayString(object(details.executionRoot)?.effectiveRootUri);
  if (details.cwdChanged !== true || !uri) return;
  try {
    const url = new URL(uri);
    if (url.protocol === 'file:' && !url.search && !url.hash && !url.username && !url.password)
      return worktreeDisplayString(fileURLToPath(url));
  } catch {
    // An invalid or non-local URI must not become a display path.
  }
  return undefined;
}

function worktreeSummary(
  action: WorktreeSummary['action'],
  details: Record<string, unknown>,
): WorktreeSummary {
  const summary: WorktreeSummary = { action };
  if (action === 'create' && details.activationStatus === 'unconfirmed')
    summary.entryUnconfirmed = true;
  if (action === 'use' || action === 'exit') {
    const path = worktreeEffectivePath(details);
    if (path) summary.path = path;
    return summary;
  }

  let originalAction = action;
  if (action === 'observe') {
    const original = object(details.original_result);
    const originalDetails = object(original?.details);
    const outcome = original?.outcome;
    const observedAction = originalDetails?.action;
    if (
      (observedAction !== 'list' && observedAction !== 'create' && observedAction !== 'remove') ||
      (outcome !== 'succeeded' &&
        outcome !== 'failed' &&
        outcome !== 'cancelled' &&
        outcome !== 'outcome_unknown')
    ) {
      return summary;
    }
    summary.originalAction = observedAction;
    summary.originalOutcome = outcome;
    if (outcome !== 'succeeded' || !originalDetails) return summary;
    originalAction = observedAction;
    details = originalDetails;
  }
  if (originalAction === 'list') {
    if (
      Array.isArray(details.worktrees) &&
      details.worktrees.every((entry) => typeof object(entry)?.path === 'string')
    ) {
      summary.count = details.worktrees.length;
      const paths = details.worktrees.slice(0, 6).flatMap((entry) => {
        const path = worktreeDisplayString(object(entry)?.path);
        return path ? [path] : [];
      });
      if (paths.length > 0) summary.paths = paths;
    }
  } else {
    const path = worktreeDisplayString(details.path);
    const head = worktreeDisplayString(details.head);
    const branch = details.branch === null ? null : worktreeDisplayString(details.branch);
    if (path) summary.path = path;
    if (action === 'create' && path && path === worktreeEffectivePath(details))
      summary.entered = true;
    if (head) summary.head = head;
    if (branch !== undefined) summary.branch = branch;
  }
  return summary;
}

export function nativeToolMessageFact({
  execution,
  run,
  message,
  messages,
  sessionId,
  commandOffset = 0,
  includeAgentMessageBody = false,
}: {
  execution: Execution;
  run?: Run;
  message: Message;
  messages: Iterable<Message>;
  sessionId: string;
  commandOffset?: number;
  includeAgentMessageBody?: boolean;
}): NativeToolMessageFact | undefined {
  if (!nativeToolMessageEligible(message)) return undefined;
  const origin = source(message);
  if (
    execution.id !== message.sourceIds[0] ||
    !execution.originStoreId ||
    (message.originMessage && execution.originStoreId !== message.originMessage.storeId) ||
    execution.sessionId !== origin.sessionId ||
    execution.runId !== origin.runId
  )
    throw new ClientError('tool_message_identity_mismatch');
  const storedResult = object(execution.result);
  if (
    execution.kind !== 'tool' ||
    !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status) ||
    !storedResult
  )
    return undefined;
  let content = storedResult.content;
  if (
    storedResult.outcome !== execution.status ||
    !nativeMessageMatchesStoredText(message, content)
  ) {
    // Closing recovered history can add a normalized unknown receipt for the original execution.
    content = reconciledToolReceiptContent(execution, message, storedResult);
    if (!nativeMessageMatchesStoredText(message, content)) return undefined;
  }
  const result: Record<string, unknown> & { content: string } = {
    ...storedResult,
    outcome: execution.status,
    content,
  };
  const history = [...messages];
  let call =
    callInput(message, execution.definitionId, history, sessionId) ??
    savedToolInput(execution, message, history, sessionId);
  if (execution.toolCallId !== undefined && execution.toolCallId !== message.toolCallId)
    call = undefined;
  const originalTaskInput = object(execution.toolInput);
  const expectedTarget = nativeToolRequestTarget(
    execution.toolInput,
    execution.definitionId,
    execution.definitionVersion,
  );
  if (
    call &&
    execution.toolInput !== undefined &&
    !execution.definitionId.startsWith('shell.') &&
    (nativeToolRequestTarget(call, execution.definitionId, execution.definitionVersion) !==
      expectedTarget ||
      nativeComputerDescription(call, execution.definitionId, execution.definitionVersion) !==
        nativeComputerDescription(
          execution.toolInput,
          execution.definitionId,
          execution.definitionVersion,
        ) ||
      nativeComputerScript(call, execution.definitionId, execution.definitionVersion) !==
        nativeComputerScript(
          execution.toolInput,
          execution.definitionId,
          execution.definitionVersion,
        ))
  )
    call = undefined;
  const details = object(result.details);
  const computerAction =
    execution.definitionId === 'computer.execute' &&
    execution.definitionVersion === '1' &&
    execution.status === 'succeeded' &&
    call
      ? object(details?.computerAction)
      : undefined;
  // Companion calls have their own receipt for the one atomic publication.
  const fileEditBatchMember =
    execution.definitionId === 'files.edit' &&
    execution.definitionVersion === '2' &&
    execution.authorization?.dispatched !== true &&
    !execution.authorization?.human &&
    typeof execution.toolCallId === 'string' &&
    execution.toolCallId === message.toolCallId &&
    details?.kind === 'file_edit_batch@1' &&
    typeof details.leaderExecutionId === 'string' &&
    details.leaderExecutionId !== '' &&
    details.leaderExecutionId !== execution.id &&
    typeof details.digest === 'string' &&
    /^[a-f0-9]{64}$/.test(details.digest);
  const mcpSearch =
    execution.definitionId === 'mcp.tools.search' &&
    execution.definitionVersion === '1' &&
    (details?.source === 'frozen_selected_mcp_catalogue' || details?.source === 'selected_tools') &&
    Array.isArray(details.items)
      ? {
          items: details.items.slice(0, 50).flatMap((value) => {
            const item = object(value);
            const local =
              details.source === 'selected_tools' &&
              !item?.serverId &&
              (item?.source === 'builtin' || item?.source === 'plugin');
            const rawName = local ? item?.modelName : item?.remoteName;
            const name = typeof rawName === 'string' ? rawName.trim() : '';
            const server = typeof item?.serverName === 'string' ? item.serverName.trim() : '';
            if (!name || (!server && !local)) return [];
            const description =
              typeof item?.description === 'string'
                ? item.description.trim().replace(/\s+/gu, ' ').slice(0, 300)
                : '';
            return [
              {
                name: (!local && mcpToolTitle({ title: item?.title })) || name.slice(0, 128),
                server: server.slice(0, 128),
                ...(description && description !== `External MCP tool: ${name}`
                  ? { description }
                  : {}),
              },
            ];
          }),
          incomplete: details.complete === false || details.items.length > 50,
        }
      : undefined;
  const mcpLogin = nativeMcpToolLoginReceipt(execution, result.content, details);
  const mcpLoginFailure = nativeMcpLoginFailureCopy(mcpLogin, details);
  const worktreeIssue = worktreeFailure(execution, run, details);
  const configuration = object(run?.configuration);
  const registered = Array.isArray(configuration?.tools)
    ? configuration.tools
        .map(object)
        .filter(
          (tool) =>
            tool?.id === execution.definitionId && tool.version === execution.definitionVersion,
        )
    : [];
  const webBatch =
    nativeWebFetchBatchCandidate(execution) &&
    execution.toolCallId &&
    execution.toolCallId === message.toolCallId &&
    run?.id === execution.runId &&
    run.sessionId === execution.sessionId &&
    run.originStoreId === execution.originStoreId &&
    registered.length === 1 &&
    registered[0]?.extensionId === 'builtin.web'
      ? webFetchBatch(execution, call, details, result.content)
      : undefined;
  const fileMissing =
    execution.definitionId === 'files.read' &&
    ['4', '5'].includes(execution.definitionVersion) &&
    execution.status === 'succeeded' &&
    run?.id === execution.runId &&
    run.sessionId === execution.sessionId &&
    run.originStoreId === execution.originStoreId &&
    registered.length === 1 &&
    registered[0]?.extensionId === 'builtin.files' &&
    typeof call?.path === 'string' &&
    details?.path === call.path &&
    details.exists === false &&
    Object.keys(details).every((key) =>
      ['path', 'exists', 'fileScope', 'workspaceCheckpoint'].includes(key),
    ) &&
    Object.keys(result).every((key) => ['outcome', 'content', 'details'].includes(key)) &&
    result.content === `File does not exist: ${JSON.stringify(call.path)}.`;
  const createdPath = fileCreation(execution);
  const fileCreated =
    createdPath !== undefined &&
    run?.id === execution.runId &&
    run.sessionId === execution.sessionId &&
    run.originStoreId === execution.originStoreId &&
    registered.length === 1 &&
    registered[0]?.extensionId === 'builtin.files' &&
    createdPath === call?.path;
  const registeredAgentTool =
    execution.definitionVersion === '1' &&
    run?.id === execution.runId &&
    run.sessionId === execution.sessionId &&
    run.originStoreId === execution.originStoreId &&
    registered.length === 1 &&
    registered[0]?.extensionId === 'builtin.task';
  const registeredAgentMessage = registeredAgentTool && execution.definitionId === 'task.message';
  const originalAgentTool =
    registeredAgentTool &&
    !message.originMessage &&
    message.sessionId === sessionId &&
    execution.toolCallId !== undefined &&
    execution.toolCallId === message.toolCallId;
  const originalAgentControl =
    originalAgentTool &&
    !!execution.toolCallId &&
    ['task.follow_up', 'task.interrupt'].includes(execution.definitionId);
  const recipient = registeredAgentMessage ? object(details?.agentMessageRecipient) : undefined;
  const verifiedRecipient =
    recipient &&
    Object.keys(recipient).length === 3 &&
    typeof recipient.name === 'string' &&
    recipient.name.length <= 4096 &&
    typeof recipient.seq === 'string' &&
    /^[1-9][0-9]{0,18}$/u.test(recipient.seq) &&
    expectedTarget === `a${recipient.seq}` &&
    typeof recipient.duplicateName === 'boolean'
      ? recipient
      : undefined;
  // A title that sanitizes to empty must not invalidate an exact delivery receipt.
  const recipientName =
    typeof verifiedRecipient?.name === 'string'
      ? verifiedRecipient.name.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim()
      : '';
  const namedRecipient =
    verifiedRecipient && recipientName
      ? `${recipientName}${verifiedRecipient.duplicateName ? ` #${verifiedRecipient.seq}` : ''}`
      : undefined;
  const agentMessageAccepted =
    registeredAgentMessage &&
    execution.status === 'succeeded' &&
    details?.accepted === true &&
    details.delivery === 'queued' &&
    Object.keys(details).every(
      (key) =>
        key === 'accepted' ||
        key === 'delivery' ||
        (key === 'agentMessageRecipient' && verifiedRecipient !== undefined),
    ) &&
    Object.keys(result).every((key) => ['outcome', 'content', 'details'].includes(key)) &&
    result.content === '{"accepted":true,"delivery":"queued"}';
  const savedMessageBody = originalTaskInput?.content;
  const agentMessageText =
    (registeredAgentMessage ||
      (originalAgentControl && execution.definitionId === 'task.follow_up')) &&
    execution.toolCallId &&
    execution.toolCallId === message.toolCallId &&
    typeof savedMessageBody === 'string' &&
    call?.content === savedMessageBody &&
    (registeredAgentMessage || call?.agentId === originalTaskInput?.agentId) &&
    Buffer.byteLength(savedMessageBody) <= 1048576
      ? savedMessageBody
      : undefined;
  const messagePreview = agentMessageText?.slice(0, 2048).replace(/[\uD800-\uDBFF]$/u, '');
  const agentControl =
    originalAgentControl && execution.status === 'succeeded'
      ? nativeAgentControlReceipt(
          execution.definitionId,
          originalTaskInput,
          details,
          result.content,
        )
      : undefined;
  const assignment =
    execution.definitionId === 'task.spawn'
      ? originalTaskInput?.prompt
      : originalTaskInput?.content;
  const originalAgentSpawn = originalAgentTool && execution.definitionId === 'task.spawn';
  const originalAgentDispatch = originalAgentSpawn || originalAgentControl;
  const agentSpawnBeforeStart = originalAgentSpawn
    ? nativeAgentSpawnBeforeStart(execution)
    : undefined;
  const unstartedAgentSpawn =
    !agentSpawnBeforeStart?.agentSpawnInputRejected ||
    (call && isDeepStrictEqual(call, originalTaskInput))
      ? agentSpawnBeforeStart
      : undefined;
  const originalAgentAdmission =
    originalAgentDispatch &&
    execution.definitionId !== 'task.interrupt' &&
    execution.status === 'succeeded' &&
    details?.accepted === true;
  const admissionError = object(details?.error);
  const agentDispatchAcceptanceUnknown =
    originalAgentDispatch &&
    execution.status === 'failed' &&
    details?.accepted === null &&
    typeof admissionError?.message === 'string' &&
    Object.keys(admissionError).length === 3 &&
    ((admissionError.code === 'receipt_unverifiable' &&
      admissionError.next_action === 'inspect_original') ||
      (admissionError.code === 'recovery_required' &&
        admissionError.next_action === 'request_recovery')) &&
    matchesAgentReceipt(result.content, {
      accepted: null,
      error: admissionError,
    });
  const agentAssignment =
    originalAgentAdmission &&
    typeof assignment === 'string' &&
    Buffer.byteLength(assignment) <= 16_384
      ? assignment
      : undefined;
  const agentSpawnDispatchId =
    originalAgentAdmission &&
    originalAgentSpawn &&
    details &&
    runningOrQueued(details.state) &&
    typeof details.agent_id === 'string' &&
    details.agent_id
      ? agentReceiptDispatchId(details, result.content)
      : undefined;
  const agentSpawnName = agentSpawnDispatchId
    ? nativeAgentDisplayName(originalTaskInput?.taskName)
    : undefined;
  const display = execution.agentSpawnDisplay;
  const agentSpawnIcon =
    display &&
    display.dispatchId === agentSpawnDispatchId &&
    display.childSessionId === details?.agent_id
      ? {
          identity: JSON.stringify([execution.originStoreId, display.childSessionId]),
          slot: display.iconSlot,
        }
      : undefined;
  const registeredAgentWait = registeredAgentTool && execution.definitionId === 'task.events';
  const originalAgentWait = registeredAgentWait && originalAgentTool && !!execution.toolCallId;
  let agentWaitDispatchIds = originalAgentWait
    ? nativeAgentWaitDispatchIds(originalTaskInput)
    : undefined;
  let agentWait: NativeToolMessageFact['agentWait'];
  let waitCompletions: NativeToolMessageFact['agentWaitCompletions'];
  if (registeredAgentWait && execution.status === 'succeeded') {
    const reason = details?.reason;
    if (
      (reason === 'events' ||
        reason === 'completed' ||
        reason === 'input' ||
        reason === 'message' ||
        reason === 'timeout') &&
      Array.isArray(details?.events) &&
      details.events.length <= 200
    ) {
      agentWait = {
        reason,
        events: details.events.length,
        ...(details.history_gap === true ? { historyGap: true } : {}),
      };
      if (
        originalAgentWait &&
        (agentWaitDispatchIds || !Object.hasOwn(originalTaskInput ?? {}, 'dispatchIds'))
      ) {
        const receipt = agentWaitReceiptDetails(details, result.content);
        if (receipt) {
          const effectiveScope =
            nativeAgentWaitHasEmptyInput(originalTaskInput) && Object.hasOwn(receipt, 'dispatches');
          if (effectiveScope)
            agentWaitDispatchIds = agentWaitReceiptDispatchIds(receipt.dispatches);
          if (!effectiveScope || agentWaitDispatchIds)
            waitCompletions = agentWaitCompletions(receipt, agentWaitDispatchIds);
        }
      }
    }
  } else if (registeredAgentWait && execution.status === 'failed') {
    const error = object(details?.error);
    const code = nativeAgentWaitErrors.find((candidate) => candidate === error?.code);
    if (code && typeof error?.message === 'string' && typeof error.next_action === 'string') {
      try {
        if (isDeepStrictEqual(object(JSON.parse(result.content))?.error, error))
          agentWait = { reason: 'failed', code };
      } catch {
        // Keep the original result when the receipt does not have the recognized envelope.
      }
    }
  }
  let shell = shellInput(execution, call, commandOffset);
  let shellResultVerified = false;
  let shellJobExecutionId: string | undefined;
  let shellSession: NativeToolMessageFact['shellSession'];
  let shellStop: NativeToolMessageFact['shellStop'];
  let shellOutputReceipt: NativeToolMessageFact['shellOutputReceipt'];
  let shellExecutionEnvironment: NativeToolMessageFact['shellExecutionEnvironment'];
  if (shell && details && typeof details.session_id === 'number') {
    try {
      const stopped = numericShellStopReceipt(execution, shell, details, result.content);
      if (stopped) {
        shellStop = stopped.shellStop;
        shellOutputReceipt = stopped.shellOutputReceipt;
        shellResultVerified = true;
      }
      const numeric = numericShellReceipt(execution, shell, call, details, result.content);
      if (numeric) {
        shellSession = numeric.shellSession;
        shellOutputReceipt = numeric.shellOutputReceipt;
        if (!message.originMessage && execution.authorization?.dispatched === true)
          shellExecutionEnvironment = numeric.shellExecutionEnvironment;
        shellResultVerified = true;
        if (
          shellSession &&
          shellSession.starterExecutionId === execution.id &&
          !shellSession.terminal
        )
          shellJobExecutionId = shellSession.jobExecutionId;
      }
    } catch {
      // Preserve the original result if the numeric receipt cannot be verified.
    }
  }
  if (shell && details && typeof details.session_id !== 'number') {
    try {
      const ref = object(details.ref);
      // New calls do not supply a key. Only the exact saved builtin receipt can
      // supply its returned handle; live inputs never invent the internal key.
      const returnedShellId =
        execution.definitionId === 'shell.execute' &&
        call &&
        !Object.hasOwn(call, 'key') &&
        shell.command !== undefined &&
        typeof details.shell_id === 'string'
          ? details.shell_id
          : undefined;
      const shellId = shell.shellId ?? returnedShellId;
      const savedPreview = details.outputFormat === 'model-preview';
      shellResultVerified =
        !!shellId &&
        ref?.key === shellId &&
        ref.extensionId === 'builtin.shell' &&
        ref.sessionId === execution.sessionId &&
        ref.originStoreId === execution.originStoreId &&
        typeof ref.commandId === 'string' &&
        !!ref.commandId &&
        typeof ref.executionId === 'string' &&
        !!ref.executionId &&
        (savedPreview || isDeepStrictEqual(JSON.parse(result.content), details));
      if (savedPreview && shellResultVerified) {
        const job = object(details.execution);
        const jobResult = object(job?.result);
        const jobDetails = object(jobResult?.details);
        const status = job?.status as NonNullable<
          NativeToolMessageFact['shellOutputReceipt']
        >['jobStatus'];
        const isTerminal = ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(
          String(status),
        );
        shellResultVerified =
          ['execute', 'read'].includes(shell.operation) &&
          [
            'planned',
            'dispatching',
            'running',
            'succeeded',
            'failed',
            'cancelled',
            'outcome_unknown',
          ].includes(String(status)) &&
          job?.id === ref?.executionId &&
          job?.sessionId === ref?.sessionId &&
          job?.originStoreId === ref?.originStoreId &&
          job?.kind === 'job' &&
          job.definitionId === 'shell.command' &&
          job.definitionVersion === '1' &&
          (!isTerminal ||
            (jobResult?.outcome === status && typeof jobResult?.content === 'string')) &&
          typeof details.outputLimited === 'boolean' &&
          ['stdout', 'stderr', 'output'].every((key) => details[key] === undefined) &&
          (shell.operation === 'execute'
            ? isTerminal &&
              execution.status ===
                (details.timedOut === true && status === 'cancelled' ? 'failed' : status)
            : typeof details.next_cursor === 'string' &&
              typeof details.caught_up === 'boolean' &&
              typeof details.terminal === 'boolean');
        if (shellResultVerified)
          shellOutputReceipt = {
            jobStatus: status,
            failureReason: desktopShellFailure(status, jobResult),
            ...(Number.isSafeInteger(jobDetails?.exitCode)
              ? { exitCode: Number(jobDetails?.exitCode) }
              : {}),
            ...(typeof details.timedOut === 'boolean' ? { timedOut: details.timedOut } : {}),
            outputComplete:
              shell.operation === 'execute' &&
              details.truncated === false &&
              details.outputLimited === false,
          };
      }
      if (shellResultVerified && !shell.shellId) shell = { ...shell, shellId };
      if (
        shellResultVerified &&
        shell.operation === 'launch' &&
        execution.status === 'succeeded' &&
        details.accepted === true &&
        details.shellId === shellId &&
        typeof ref?.executionId === 'string'
      )
        shellJobExecutionId = ref.executionId;
    } catch {
      // Original non-JSON failures retain their existing body reader and error text.
    }
  }
  const decisionRefresh =
    execution.status === 'failed' &&
    execution.authorization?.dispatched === false &&
    details?.adapterAttempted === false &&
    details.dispatchCommitted === false &&
    ['context_refresh_required', 'capability_refresh_required'].includes(String(details.code)) &&
    result.content === details.code
      ? (details.code as 'context_refresh_required' | 'capability_refresh_required')
      : undefined;
  const requestedTokens = (originalTaskInput ?? call)?.max_output_tokens;
  const modelTokenLimit =
    run?.id === execution.runId &&
    run.sessionId === execution.sessionId &&
    run.originStoreId === execution.originStoreId
      ? frozenModelInputLimit(run.configuration)
      : undefined;
  const legacyShellOutput = shellResultVerified && nativeLegacyShellOutput(execution);
  const requestTarget = nativeToolRequestTarget(
    shell && ['execute', 'launch'].includes(shell.operation) && shell.command === undefined
      ? undefined
      : call,
    execution.definitionId,
    execution.definitionVersion,
  );
  const mcpServerId = object(call)?.serverId;
  const connection = object(details?.operationRef);
  const mcpConnected =
    execution.definitionId === 'mcp.connect' &&
    execution.definitionVersion === '1' &&
    execution.status === 'succeeded' &&
    result.outcome === 'succeeded' &&
    typeof mcpServerId === 'string' &&
    mcpServerId === object(execution.toolInput)?.serverId &&
    details?.serverId === mcpServerId &&
    typeof details.configDigest === 'string' &&
    /^[a-f0-9]{64}$/.test(details.configDigest) &&
    connection?.sessionId === execution.sessionId &&
    connection?.originStoreId === execution.originStoreId &&
    connection?.extensionId === 'builtin.mcp' &&
    typeof connection.executionId === 'string' &&
    connection.executionId.length > 0
      ? {
          connected: true as const,
          name: nativeMcpServerName(run, execution, mcpServerId, details.configDigest),
        }
      : undefined;
  const planPath = details?.filePath;
  const planLocation =
    typeof planPath === 'string' &&
    planPath.trim() &&
    planPath.length <= 4096 &&
    !/\p{Cc}/u.test(planPath)
      ? planPath
      : undefined;
  const planReadTarget =
    execution.definitionId === 'planning.read' &&
    execution.definitionVersion === '1' &&
    execution.status === 'succeeded'
      ? planLocation?.split(/[\\/]/).at(-1) ||
        (details?.current === null && details.plan === null ? nativeText('noPlanYet') : undefined)
      : undefined;
  const planReadFile =
    planReadTarget && planLocation && typeof object(details?.plan)?.body === 'string';
  const planWriteTarget = nativePlanWriteFile(execution);
  const planReviewSkipped =
    execution.definitionId === 'planning.review' &&
    execution.definitionVersion === '1' &&
    execution.status === 'succeeded' &&
    details?.status === 'not_approved' &&
    details.decision === 'deny' &&
    object(result.control)?.kind === 'stop_work';
  const reinspection =
    execution.definitionId === 'files.reinspect_images' &&
    execution.definitionVersion === '1' &&
    execution.status === 'succeeded'
      ? nativeImageReinspection(execution, result, call)
      : undefined;
  const input = object(execution.toolInput);
  const failureAction = typeof input?.action === 'string' ? input.action : undefined;
  const worktreeAction =
    execution.definitionId === 'git.worktree' &&
    execution.definitionVersion === '1' &&
    run?.id === execution.runId &&
    run.sessionId === execution.sessionId &&
    run.originStoreId === execution.originStoreId &&
    registered.length === 1 &&
    registered[0]?.extensionId === 'builtin.shell' &&
    details?.action === failureAction &&
    ['list', 'create', 'remove', 'observe', 'use', 'exit'].includes(failureAction ?? '')
      ? (failureAction as NativeToolMessageFact['worktreeAction'])
      : undefined;
  const failureOperation =
    execution.status !== 'failed' || execution.definitionVersion !== '1'
      ? undefined
      : execution.definitionId === 'git.worktree' &&
          failureAction &&
          ['list', 'create', 'remove', 'observe', 'use', 'exit'].includes(failureAction)
        ? failureAction
        : execution.definitionId === 'browser.structured.tabs' &&
            failureAction &&
            ['list', 'new', 'select', 'close'].includes(failureAction)
          ? failureAction
          : execution.definitionId === 'files.reinspect_images' && input?.list === true
            ? 'list'
            : execution.definitionId === 'browser.structured.wait' &&
                details?.code === 'browser_native_request_timeout'
              ? 'timeout'
              : undefined;
  const browserTask = browserTaskReceipt(execution, details);
  const mutationPath = object(details?.fileChange)?.path ?? object(details?.fileOutput)?.path;
  const localMutation =
    (execution.definitionId === 'files.edit' || execution.definitionId === 'files.write') &&
    execution.status === 'succeeded' &&
    execution.authorization?.dispatched === true &&
    run?.id === execution.runId &&
    run.sessionId === execution.sessionId &&
    run.originStoreId === execution.originStoreId &&
    registered.length === 1 &&
    registered[0]?.extensionId === 'builtin.files' &&
    !message.originMessage &&
    typeof mutationPath === 'string' &&
    mutationPath === originalTaskInput?.path;
  const fact: NativeToolMessageFact = {
    messageId: message.id,
    ...(browserTask
      ? { browserTask }
      : execution.definitionId === 'browser.execute' &&
          execution.definitionVersion === '1' &&
          (execution.status === 'succeeded' || execution.status === 'failed') &&
          result.outcome === execution.status &&
          Array.isArray(details?.operations) &&
          details.operations.length === 0
        ? { browserNoPage: true }
        : {}),
    ...(failureOperation ? { failureOperation } : {}),
    ...(execution.executionRootEpoch !== undefined && {
      executionRootEpoch: execution.executionRootEpoch,
    }),
    ...(shellExecutionEnvironment ? { shellExecutionEnvironment } : {}),
    ...(localMutation
      ? isAbsolute(mutationPath)
        ? { shellExecutionEnvironment: shellEnvironmentEvidence(dirname(mutationPath), result) }
        : { shellExecutionEnvironmentReset: true as const }
      : {}),
    ...(worktreeAction ? { worktreeAction } : {}),
    ...(worktreeAction &&
    details &&
    execution.status === 'succeeded' &&
    result.outcome === 'succeeded'
      ? { worktreeSummary: worktreeSummary(worktreeAction, details) }
      : {}),
    executionId: execution.id,
    ...mcpSnapshotLabel(execution),
    definitionId: execution.definitionId,
    definitionVersion: execution.definitionVersion,
    status: execution.status,
    resultRevision: execution.resultRevision,
    ...(execution.definitionVersion === '1' &&
    execution.status === 'succeeded' &&
    result.outcome === 'succeeded' &&
    usedBrowserPage(execution, details) &&
    ((execution.definitionId === 'browser.structured.wait' &&
      object(details?.value)?.state === 'pending') ||
      (execution.definitionId === 'browser.execute' && details?.waitExpired === true))
      ? { browserWaitExpired: true }
      : {}),
    ...(usedBrowserPage(execution, details) ? { browserPageReceipt: true } : {}),
    ...(planReadFile ? { planReadFile: true } : {}),
    ...(planWriteTarget ? { planWriteFile: true } : {}),
    ...(planReviewSkipped ? { planReviewSkipped: true } : {}),
    ...(result.modelImages !== undefined ||
    nativeMcpImageReceipt(execution) ||
    (execution.definitionId === 'image.generate' && execution.status === 'succeeded')
      ? { images: receiptImages(execution) }
      : {}),
    ...reinspection,
    ...(decisionRefresh ? { decisionRefresh } : {}),
    ...(fileEditBatchMember && execution.status === 'succeeded' && details.code === undefined
      ? { fileEditBatchAppliedMember: true }
      : {}),
    ...(fileEditBatchMember && execution.status === 'failed' && details.code === 'approval_denied'
      ? { fileEditBatchRejectedMember: true }
      : {}),
    ...(mcpLogin ? { mcpLogin } : {}),
    ...(mcpLoginFailure ? { mcpLoginFailure } : {}),
    ...(fileMissing ? { fileMissing: true } : {}),
    ...(fileCreated ? { fileCreated: true } : {}),
    ...(agentMessageAccepted ? { agentMessageAccepted: true } : {}),
    ...(agentMessageAccepted && namedRecipient ? { agentMessageRecipient: namedRecipient } : {}),
    ...(messagePreview === undefined
      ? {}
      : {
          agentMessageBody: {
            text: messagePreview,
            truncated: messagePreview.length !== agentMessageText!.length,
          },
          ...(includeAgentMessageBody
            ? { agentMessageFullBody: Buffer.from(agentMessageText!, 'utf8').toString('base64') }
            : {}),
        }),
    ...(agentWait ? { agentWait } : {}),
    ...(agentWaitDispatchIds ? { agentWaitDispatchIds } : {}),
    ...(waitCompletions ? { agentWaitCompletions: waitCompletions } : {}),
    ...(agentAssignment !== undefined ? { agentAssignment } : {}),
    ...unstartedAgentSpawn,
    ...(agentSpawnDispatchId
      ? {
          agentSpawnDispatchId,
          ...(agentSpawnIcon ? { agentSpawnIcon } : {}),
          agentSpawnState: details?.state === 'running' ? 'running' : 'queued',
          ...(agentSpawnName ? { agentSpawnName } : {}),
        }
      : {}),
    ...(agentControl ? { agentControl } : {}),
    ...(agentDispatchAcceptanceUnknown ? { agentDispatchAcceptanceUnknown: true } : {}),
    ...(webBatch ? { webFetchBatch: webBatch } : {}),
    ...(mcpConnected ? { mcpConnection: mcpConnected } : {}),
    ...(mcpSearch ? { mcpSearch } : {}),
    ...(execution.definitionId === 'search_tools' &&
    execution.definitionVersion === 'unavailable' &&
    execution.status === 'failed' &&
    result.content === 'invalid_tool_arguments' &&
    (details?.schemaError === 'limit must be an integer between 1 and 20.' ||
      details?.schemaError === 'limit must be an integer between 1 and 100.')
      ? { searchLimit: details.schemaError.endsWith('100.') ? (100 as const) : (20 as const) }
      : {}),
    ...(execution.definitionId === 'computer.execute'
      ? {
          ...(typeof computerAction?.kind === 'string' &&
          typeof computerAction.target === 'string' &&
          computerAction.target.length <= 1024 &&
          [
            'none',
            'click',
            'point',
            'doubleClick',
            'rightClick',
            'scroll',
            'press',
            'wait',
            'drag',
            'setValue',
            'save',
            'open',
            'launch',
            'snapshot',
            'status',
          ].includes(computerAction.kind)
            ? { computerAction: { kind: computerAction.kind, target: computerAction.target } }
            : {}),
          computerDescription: nativeComputerDescription(
            call,
            execution.definitionId,
            execution.definitionVersion,
          ),
          computerScript: nativeComputerScript(
            call,
            execution.definitionId,
            execution.definitionVersion,
          ),
        }
      : {}),
    target:
      planWriteTarget ??
      planReadTarget ??
      nativeToolDisplayTarget(requestTarget, execution, run) ??
      (registeredAgentMessage ? expectedTarget : undefined) ??
      // An exact successful builtin receipt proves the parent default was resolved.
      (agentMessageAccepted &&
      originalTaskInput &&
      Object.keys(originalTaskInput).length === 1 &&
      typeof originalTaskInput.content === 'string'
        ? 'parent'
        : undefined),
    ...(expectedTarget !== undefined && requestTarget === undefined && !registeredAgentMessage
      ? { inputPending: true }
      : {}),
    ...(shell ? { shellInput: shell } : {}),
    ...((shell?.shellId || shell?.sessionId) &&
    call &&
    execution.toolCallId === message.toolCallId &&
    execution.toolCallId
      ? {
          inputSource: {
            storeId: execution.originStoreId!,
            sessionId: execution.sessionId,
            runId: execution.runId!,
            toolCallId: execution.toolCallId,
          },
        }
      : {}),
    ...(shellResultVerified ? { shellResultVerified: true } : {}),
    ...(shellJobExecutionId ? { shellJobExecutionId } : {}),
    ...(shellSession ? { shellSession } : {}),
    ...(shellStop ? { shellStop } : {}),
    ...(shellOutputReceipt ? { shellOutputReceipt } : {}),
    ...(legacyShellOutput
      ? {
          shellOutputLimit: {
            ...(typeof requestedTokens === 'number' ? { requestedTokens } : {}),
            ...(modelTokenLimit === undefined ? {} : { modelTokenLimit }),
          },
        }
      : {}),
    ...(worktreeIssue ? { worktreeFailure: worktreeIssue } : {}),
    ...(!message.originMessage && execution.authorization
      ? { authorization: execution.authorization }
      : {}),
    ...(execution.definitionId === 'ask_user' &&
    execution.definitionVersion === '1' &&
    execution.status === 'succeeded'
      ? { ask: ask(call, result.content, object(execution.toolInput)) }
      : {}),
  };
  if (message.deferredText && shell && commandOffset === 0) {
    const projected = desktopShell(fact, result.content);
    if (
      projected &&
      (projected.output !== undefined || projected.jobStatus || projected.accepted)
    ) {
      fact.shellDisplay = {
        output: projected.output ?? '',
        failureReason: projected.failureReason,
        jobStatus: projected.jobStatus,
        exitCode: projected.exitCode,
        timedOut: projected.timedOut,
        outputComplete: projected.outputComplete,
        accepted: projected.accepted,
        cancelRequested: projected.cancelRequested,
      };
    } else if (
      !shellResultVerified &&
      execution.status !== 'succeeded' &&
      !/^[\s\uFEFF]*[[{]/u.test(result.content)
    ) {
      fact.shellDisplay = { output: '', failureReason: result.content };
    } else {
      fact.shellOutputError = true;
    }
  }
  return fact;
}

/** These summary facts carry no image handles or preview authority. */
function nativeImageReinspection(
  execution: Execution,
  result: Record<string, unknown>,
  call: Record<string, unknown> | undefined,
): Pick<NativeToolMessageFact, 'reinspectedImages' | 'imageSourcesListed'> | undefined {
  let content: Record<string, unknown> | undefined;
  try {
    content = object(JSON.parse(String(result.content)));
  } catch {
    return;
  }
  if (
    call?.list === true &&
    Array.isArray(content?.sources) &&
    (content.nextBeforeSeq === null || typeof content.nextBeforeSeq === 'string')
  )
    return { imageSourcesListed: true };
  const images = result.modelImages;
  if (
    content?.kind === 'selected_original_images' &&
    Array.isArray(content.ordinals) &&
    Array.isArray(images) &&
    images.length > 0 &&
    images.length <= 4 &&
    images.length === content.ordinals.length &&
    isDeepStrictEqual(images, result.artifactRefs) &&
    images.every((image) => {
      const ref = object(image),
        scope = object(ref?.scope);
      return (
        nativeLocalToolImageType(ref?.mediaType) !== undefined &&
        scope?.kind === 'execution' &&
        scope.id === execution.id
      );
    })
  )
    return { reinspectedImages: images.length };
  return undefined;
}
