import { isDeepStrictEqual } from 'node:util';
import { limitShellOutput, shellOutputGapMessage } from '@kite-ai/trajectory';
import { canonicalJson } from './json';
import { modelExecutionId } from './model-identifier';
import { parseShellCommandInput, shellOperationKey } from './shell-input';
import type { ExecutionRecord, Json } from './storage/types';
import { failureOutcomeExplanation, toolFailurePresentation } from './tool-failure-presentation';

const object = (value: unknown): Record<string, Json> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : undefined;
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'outcome_unknown']);
const commandCandidateSources = new Map([
  ['path', 'Job PATH'],
  ['user_app_paths', 'user Windows App Paths'],
  ['machine_app_paths', 'machine Windows App Paths'],
  ['configured_directory', 'configured tool directory'],
  ['workspace', 'current workspace'],
]);

function appendCommandLookup(lines: string[], value: Json | undefined) {
  const lookup = object(value);
  if (typeof lookup?.name !== 'string' || lookup.name.length > 128) return;
  lines.push(`A command lookup in this Shell call did not resolve ${JSON.stringify(lookup.name)}.`);
  const candidates = Array.isArray(lookup.candidates) ? lookup.candidates : [];
  for (const value of candidates.slice(0, 8)) {
    const item = object(value);
    const source = typeof item?.source === 'string' && commandCandidateSources.get(item.source);
    if (source && typeof item?.path === 'string' && item.path.length <= 1024)
      lines.push(`Candidate from ${source}: ${JSON.stringify(item.path)}.`);
  }
  lines.push(
    'If the program is still required, check the executable and its runtime in a separate Shell call before considering installation. Use the absolute path for any candidate you check.',
  );
}

function shellDenial(operation: ExecutionRecord, observed: Record<string, Json>) {
  const result = object(operation.result);
  const details = object(result?.details);
  if (
    operation.status !== 'failed' ||
    operation.authorization?.dispatched !== false ||
    observed.status !== 'failed' ||
    !isDeepStrictEqual(operation.result, observed.result) ||
    details?.adapterAttempted !== false
  )
    return;
  if (details.automaticShellDenial === true && typeof details.reason === 'string')
    return details.reason;
  if (result?.content !== 'approval_denied') return;
  const human = operation.authorization.human;
  return human?.state === 'answered' && human.decision === 'deny'
    ? 'The user denied this command. It was not executed. Do not resubmit it or bypass the refusal.'
    : 'Approval was denied for this command. It was not executed. Do not bypass the refusal.';
}

// Only a verified terminal receipt may describe the second process. The
// original reference describes the first process and stays immutable.
export function shellRecoveryGuidance(operation: ExecutionRecord, observed?: Record<string, Json>) {
  if (
    !terminal.has(operation.status) ||
    operation.definitionId !== 'shell.command' ||
    operation.authorization?.dispatched !== true ||
    (observed &&
      (operation.status !== observed.status ||
        !isDeepStrictEqual(operation.result, observed.result)))
  )
    return;
  const summary = object(object(object(operation.result)?.details)?.sandboxRecovery);
  const grant = object(summary?.requested);
  const preparation =
    summary?.firstExitCode === null &&
    object(operation.reference)?.preparation === 'project_view_limit';
  if (!summary || !grant || (!preparation && !Number.isSafeInteger(summary.firstExitCode))) return;
  const first = preparation
    ? 'The project exceeded the private copy budget. No command ran during preparation.'
    : 'The first sandboxed process stopped with exit code ' + summary.firstExitCode + '.';
  if (summary.state === 'launch_unconfirmed')
    return (
      first +
      ' The second launch could not be confirmed. Verify process state and existing effects before continuing.'
    );
  if (summary.state === 'not_repeated') {
    const reason = typeof summary.reason === 'string' ? summary.reason : '';
    const message =
      reason === 'shell_recovery_scratch_changed'
        ? 'Scratch files changed during the first attempt. Verify the existing artifacts, keep completed edits and run only the failed step separately with a fresh output path.'
        : reason === 'shell_recovery_output_exists'
          ? 'The first process already produced files. Check those outputs before continuing.'
          : reason === 'shell_review_target_changed' || reason === 'shell_workdir_changed'
            ? 'The authorization or target changed. Check the current task and affected files.'
            : reason === 'shell_review_timeout'
              ? 'The independent review timed out. Check existing effects and continue independent work.'
              : typeof summary.recommendation === 'string' && !/^shell_\w+$/.test(reason)
                ? reason + ' ' + summary.recommendation
                : 'No valid approval for another launch was confirmed. Check existing effects and narrow the operation.';
    return (
      first +
      (grant.kind !== 'native' &&
      object(object(operation.reference)?.confinement)?.network === 'none'
        ? ' This scope blocks localhost connections and listeners.'
        : '') +
      (preparation ? ' No process was started. ' : ' No second process was started. ') +
      message +
      (object(operation.input)?.workdir === '$KITE_SCRATCH_DIR'
        ? ' Verify required inputs exist and are nonempty. Printed output is not a file. Prefer a narrower operation using existing artifacts.'
        : '') +
      ' Do not repeat the same command or bypass the restriction.'
    );
  }
  if (summary.state !== 'repeated') return;
  const access =
    grant.kind === 'native'
      ? 'outside Seatbelt with the current user’s file and network access' +
        (grant.macosSession === 'current_user_login' ? ' in the current macOS login session' : '') +
        (grant.bundledRuntimeAccess === 'current_user'
          ? ', including possible writes to bundled Kite runtime files'
          : '')
      : 'inside Seatbelt with ' +
        [
          grant.network === 'local_ip'
            ? 'local IP listening (potentially on all interfaces) and loopback connections'
            : grant.network === 'localhost'
              ? 'outbound loopback connections'
              : grant.network === 'public_https'
                ? 'filtered public HTTPS access'
                : '',
          grant.installationRead ? 'read-only access to one installation file' : '',
          grant.executableTemp === true ? 'execution in a fresh private temporary directory' : '',
        ]
          .filter(Boolean)
          .join(' and ');
  return (
    first +
    (preparation
      ? ' One independently approved command ran '
      : ' One independently approved repeat ran ') +
    access +
    (preparation
      ? '.'
      : '. Output includes both attempts. The final status belongs to the second process.') +
    (operation.status === 'succeeded'
      ? ''
      : ' Check existing effects before continuing. No further automatic repeat is available.')
  );
}

function shellFailureGuidance(operation: ExecutionRecord, observed: Record<string, Json>) {
  if (
    operation.status !== 'failed' ||
    operation.authorization?.dispatched !== true ||
    observed.status !== 'failed' ||
    !isDeepStrictEqual(operation.result, observed.result)
  )
    return;
  const original = object(object(observed.result)?.details);
  if (original?.code === 'project_changes_not_published' && original.exitCode === 0) {
    const prefix =
      'The command exited successfully in a private copy. Its changes were not saved to the workspace. ';
    switch (original.publicationFailure) {
      case 'storage':
        return (
          prefix +
          'The storage volume ran out of space or quota. Check available space before continuing.'
        );
      case 'limit':
        return (
          prefix +
          'The file count or directory depth exceeded the copy or save budget. Check existing files and reduce the batch.'
        );
      case 'conflict':
        return (
          prefix +
          'An input or destination changed. Recheck the current files before making further edits.'
        );
      case 'structure':
        return (
          prefix +
          'The batch included a deletion or unsupported directory change. Check the destination layout.'
        );
      case 'unsupported':
        return (
          prefix +
          'The batch included a file or change that cannot be published from this copy. Check the intended outputs.'
        );
      default:
        return (
          prefix +
          'Check the destination before continuing. Do not report the private copy as a saved file.'
        );
    }
  }
  const scope = object(object(operation.reference)?.confinement);
  if (
    !scope ||
    !['read_only', 'workspace_write', 'full_access'].includes(String(scope.filesystem)) ||
    (scope.network !== 'none' && scope.network !== 'internet')
  )
    return;
  const applied =
    scope.backend === 'macos-seatbelt' &&
    (scope.networkAccess === 'public' || scope.networkAccess === 'localhost')
      ? `The command ran with ${scope.networkAccess === 'public' ? 'public HTTPS proxy access' : 'loopback connections only, without listeners'}.`
      : `The command ran with filesystem:${JSON.stringify(scope.filesystem)} and network:${JSON.stringify(scope.network)}.`;
  if (
    scope.backend === 'macos-gui-user-process' &&
    scope.gui === true &&
    scope.filesystem === 'full_access' &&
    scope.network === 'internet'
  )
    return original?.processTreeStopped === true
      ? `${applied} The graphical command ran with the current macOS user’s desktop access.`
      : `${applied} Verify the original graphical process cleanup and saved effects before requesting another execution.`;
  if (scope.backend === 'macos-seatbelt' && scope.subprocesses === 'coalition_owned') {
    if (scope.filesystem === 'read_only') return;
    const network =
      scope.network === 'none'
        ? ' This scope blocks localhost connections and listeners. A program may report EADDRINUSE for a denied listen.'
        : '';
    const cleanup =
      original?.processTreeStopped === true
        ? ''
        : ' Verify the original process cleanup and saved effects before requesting another execution.';
    return `${applied}${network} The managed macOS Shell restricts desktop services even with external file and network access.${cleanup}`;
  }
  if (
    !['windows-restricted-token-job', 'windows-full-job', 'windows-native-git-bash-job'].includes(
      String(scope.backend),
    )
  )
    return;
  if (original?.cleanupConfirmed !== true || original.processTreeStopped !== true)
    return `${applied} Verify the original process cleanup and saved effects before requesting another execution.`;
  if (scope.backend !== 'windows-restricted-token-job' || scope.filesystem !== 'workspace_write')
    return applied;
  return `${applied} Check saved effects first. Prefer a single-process alternative if the diagnostics confirm a blocked helper or named pipe. For an authorized text request, use kite get with the exact URL, including localhost and its port for a local service.`;
}

type ShellResultInput = {
  execution: ExecutionRecord;
  result: Record<string, Json>;
  operation: ExecutionRecord;
  starter: ExecutionRecord;
};

function identifiedShellResult(input: ShellResultInput) {
  const { execution, result, operation, starter } = input;
  const details = object(result.details);
  const ref = object(details?.ref);
  if (
    !details ||
    !ref ||
    (details.execution_id !== undefined && details.execution_id !== starter.id) ||
    operation.kind !== 'job' ||
    operation.definitionId !== 'shell.command' ||
    operation.definitionVersion !== '1' ||
    starter.kind !== 'tool' ||
    starter.definitionVersion !== '1' ||
    !['shell.execute', 'shell.launch'].includes(starter.definitionId) ||
    operation.parentExecutionId !== starter.id ||
    operation.originStoreId !== execution.originStoreId ||
    operation.sessionId !== execution.sessionId ||
    starter.originStoreId !== execution.originStoreId ||
    starter.sessionId !== execution.sessionId ||
    ref.executionId !== operation.id ||
    ref.commandId !== operation.originCommandId ||
    ref.extensionId !== 'builtin.shell' ||
    ref.sessionId !== execution.sessionId ||
    ref.originStoreId !== execution.originStoreId ||
    ref.key !== shellOperationKey(object(starter.input)?.key, starter.id)
  )
    return;
  const started = parseShellCommandInput(
    starter.input,
    starter.definitionId === 'shell.execute' ? 'execute' : 'launch',
    true,
  );
  const operated = parseShellCommandInput(operation.input, 'job', true);
  if (
    !started ||
    !operated ||
    started.command !== operated.command ||
    started.workdir !== operated.workdir ||
    started.gui !== operated.gui ||
    !isDeepStrictEqual(started.permissions ?? null, operated.permissions ?? null)
  )
    return;
  const sessionId = details.session_id;
  const numericSession =
    typeof sessionId === 'number' && Number.isSafeInteger(sessionId) && sessionId > 0;
  if (['shell.execute', 'shell.launch'].includes(execution.definitionId)) {
    if (starter.id !== execution.id) return;
  } else if (numericSession) {
    const original = object(object(starter.result)?.details);
    if (
      execution.definitionId !== 'shell.read' ||
      object(execution.input)?.shellId !== sessionId ||
      original?.session_id !== sessionId ||
      !isDeepStrictEqual(original.ref, ref)
    )
      return;
  } else if (
    !['shell.read', 'shell.wait', 'shell.stop'].includes(execution.definitionId) ||
    object(execution.input)?.shellId !== ref.key
  )
    return;
  const observed = object(details.execution);
  if (
    observed &&
    (observed.id !== operation.id ||
      observed.kind !== 'job' ||
      observed.definitionId !== 'shell.command' ||
      observed.sessionId !== operation.sessionId ||
      observed.originStoreId !== operation.originStoreId)
  )
    return;
  return { details, ref, observed, numericSession };
}

/** A numeric receipt must bind to the exact original Job and match its retained public content. */
function numericShellResult(
  input: ShellResultInput,
  identity: ReturnType<typeof identifiedShellResult>,
) {
  if (!identity?.numericSession) return;
  const { details, observed } = identity;
  const { execution, result, starter } = input;
  const sessionId = details.session_id as number;
  const starting = execution.definitionId === 'shell.execute';
  if (
    (starting ? details.execution_id !== starter.id : execution.definitionId !== 'shell.read') ||
    !observed ||
    typeof details.status !== 'string' ||
    details.status !== observed.status ||
    details.terminal !== terminal.has(details.status) ||
    typeof details.has_more !== 'boolean' ||
    typeof details.output !== 'string'
  )
    return;
  const receipt = {
    session_id: sessionId,
    ...(starting ? { execution_id: starter.id } : {}),
    status: details.status,
    terminal: details.terminal,
    has_more: details.has_more,
    output: details.output,
    ...(Array.isArray(details.listeners) ? { listeners: details.listeners } : {}),
    ...(typeof details.exit_code === 'number' ? { exit_code: details.exit_code } : {}),
    ...(typeof details.error_code === 'string' ? { error_code: details.error_code } : {}),
  };
  if (result.content !== canonicalJson(receipt)) return;
  return { details, observed, receipt, starting };
}

export function verifiedNumericShellResult(input: ShellResultInput) {
  return numericShellResult(input, identifiedShellResult(input));
}

// Compress only adjacent complete lines in the model copy. Counts include
// the retained line. The original receipt and cursor remain byte-exact.
function repeatedLines(text: string) {
  if (text.length < 256) return;
  const lines = text.split('\n');
  const kept: string[] = [];
  const counts: { line: number; total: number }[] = [];
  for (let i = 0; i < lines.length - 1; ) {
    const line = lines[i]!;
    let next = i + 1;
    while (next < lines.length - 1 && lines[next] === line) next++;
    const total = next - i;
    if (total >= 3 && (total - 1) * (line.length + 1) >= 128) {
      kept.push(line);
      counts.push({ line: kept.length, total });
    } else {
      for (let j = i; j < next; j++) kept.push(line);
    }
    i = next;
  }
  if (!counts.length) return;
  kept.push(lines.at(-1)!);
  return { output: kept.join('\n'), repeated_output_lines: counts };
}

/** Model presentation only. Callers must verify the frozen builtin registration.
 * Match the exact original operation before using its authorization observations.
 * The native receipt remains durable; only the model's copy is bounded here.
 */
export function formatShellResult(
  input: ShellResultInput & { modelTokenLimit?: number },
): string | undefined {
  const { execution, result, operation, starter } = input;
  const identity = identifiedShellResult(input);
  if (!identity) return;
  const { details, ref, observed, numericSession } = identity;
  if (numericSession) {
    const verified = numericShellResult(input, identity);
    if (!verified) return;
    const { observed, receipt, starting } = verified;
    const recovery = shellRecoveryGuidance(operation, observed);
    let guidance =
      recovery ?? shellDenial(operation, observed) ?? shellFailureGuidance(operation, observed);
    if (
      starting &&
      execution.status === 'succeeded' &&
      result.outcome === 'succeeded' &&
      details.status === 'succeeded' &&
      !details.has_more &&
      operation.status === 'succeeded' &&
      isDeepStrictEqual(operation.result, observed.result)
    )
      guidance =
        (recovery ? recovery + ' ' : '') +
        'The command succeeded and all retained output has been delivered. Continue without polling this session.';
    else if (
      starting &&
      details.status === 'running' &&
      details.stderr &&
      object(starter.input)?.background === true
    )
      guidance =
        'The command is still running. These diagnostics are provisional and automatic recovery may still be in progress. If you need the outcome, use poll_command on this session before deciding whether to stop or restart.';
    else if (
      !starting &&
      details.status === 'running' &&
      !details.listeners &&
      !details.has_more &&
      !details.output
    )
      guidance =
        'No new output was available at this poll and the command was still running. Use any readiness information already returned to continue. Poll again when you need newer output or the exit status.';
    if (
      receipt.terminal &&
      !receipt.has_more &&
      (receipt.status === 'failed' || receipt.status === 'succeeded') &&
      operation.status === receipt.status &&
      operation.authorization?.dispatched !== false &&
      isDeepStrictEqual(operation.result, observed.result)
    ) {
      const lines: string[] = [];
      const original = object(object(observed.result)?.details);
      if (
        original?.projectCopy === true &&
        (receipt.status === 'failed' ||
          /EPERM|ENOENT|Permission denied|No such file/i.test(receipt.output))
      )
        lines.push(
          'This command ran in an isolated project copy. Missing or inaccessible paths here do not establish that the workspace files are absent.',
        );
      appendCommandLookup(lines, original?.commandLookup);
      if (lines.length) guidance = [guidance, ...lines].filter(Boolean).join('\n');
    }
    const compact =
      receipt.terminal && !receipt.has_more && !details.truncated
        ? repeatedLines(receipt.output)
        : undefined;
    return guidance || compact
      ? canonicalJson({ ...receipt, ...compact, ...(guidance ? { guidance } : {}) })
      : undefined;
  }
  const savedPreview = details.outputFormat === 'model-preview';
  if (
    !savedPreview &&
    (details.stdout !== undefined || details.stderr !== undefined || details.output !== undefined)
  )
    return;
  if (savedPreview) {
    if (
      !['shell.execute', 'shell.read'].includes(execution.definitionId) ||
      typeof result.content !== 'string' ||
      typeof details.outputLimited !== 'boolean' ||
      ['stdout', 'stderr', 'output'].some((key) => details[key] !== undefined)
    )
      return;
  } else {
    try {
      if (!isDeepStrictEqual(object(JSON.parse(String(result.content))), details)) return;
    } catch {
      return;
    }
  }
  const lines: string[] = [];
  const handle = `shell_id: ${JSON.stringify(ref.key)}`;
  if (details.accepted === true && !observed) {
    lines.push(
      'The command was accepted for background execution. Completion has not been confirmed.',
      'Inspect the original recorded execution for its later status and retained output. Do not start another command to change how it is observed.',
    );
  } else if (observed) {
    const status = String(observed.status);
    if (!['planned', 'dispatching', 'running', ...terminal].includes(status)) return;
    const originalResult = object(observed.result);
    const originalDetails = object(originalResult?.details);
    const sameTerminal =
      terminal.has(status) &&
      operation.status === status &&
      isDeepStrictEqual(operation.result, observed.result);
    const denied = shellDenial(operation, observed);
    if (denied) lines.push(denied);
    else if (status === 'outcome_unknown') {
      lines.push(
        'The command result could not be confirmed. It may still be running or have produced effects. Do not restart it to recover its result.',
      );
    } else if (details.timedOut === true && execution.definitionId === 'shell.execute') {
      lines.push('The command exceeded its execution deadline and cancellation was requested.');
    } else if (status === 'failed') {
      lines.push('The command failed.');
    } else if (status === 'cancelled') {
      lines.push('The command was cancelled. Earlier changes are not rolled back by cancellation.');
    } else if (status === 'succeeded') {
      lines.push('The command finished.');
    } else
      lines.push(
        `Recorded command status: ${status === 'planned' ? 'queued' : status === 'dispatching' ? 'starting' : status}.`,
      );
    if (details.cancelRequested === true)
      lines.push(
        'A stop was requested; this request alone does not confirm that the command stopped.',
      );
    if (details.timedOut === true && execution.definitionId === 'shell.wait')
      lines.push('The wait timed out. This wait did not stop the command.');
    if (Number.isSafeInteger(originalDetails?.exitCode))
      lines.push(`Exit code: ${originalDetails!.exitCode}.`);
    const failureGuidance =
      shellRecoveryGuidance(operation, observed) ?? shellFailureGuidance(operation, observed);
    if (failureGuidance) lines.push(failureGuidance);
    if (sameTerminal && (status === 'succeeded' || status === 'failed'))
      appendCommandLookup(lines, originalDetails?.commandLookup);
    if (sameTerminal && originalDetails?.processTreeStopped === true)
      lines.push('The command and its supervised processes have stopped.');
    if (
      sameTerminal &&
      originalDetails?.cleanupConfirmed === true &&
      originalDetails.processTreeStopped === true
    )
      lines.push(
        'This command’s process scope has ended. Any state held only in those processes is no longer available. Complete each dependent edit, save and close sequence within one running command. Reopen the saved workspace file from disk in the next call before further edits or delivery.',
      );
    const policy = operation.authorization?.policy;
    if (sameTerminal && policy?.reason === 'timeout_continue')
      lines.push(
        'The approval check timed out. Execution continued under the current policy without a review decision.',
      );
    else if (sameTerminal && policy?.reason === 'reused_approval')
      lines.push('An existing approval was reused for this command.');
    else if (
      sameTerminal &&
      !denied &&
      [operation, starter].some(
        (record) =>
          record.authorization?.human?.state === 'answered' &&
          record.authorization.human.accepted === true &&
          record.authorization.human.decision === 'approve',
      )
    )
      lines.push('The user approved this command.');
    else if (
      sameTerminal &&
      !denied &&
      [operation, starter].some(
        (record) =>
          record.authorization?.check?.status === 'succeeded' &&
          record.authorization.check.decision === 'approve_once',
      )
    )
      lines.push('The risk review allowed this command.');
    if (
      status === 'failed' &&
      !denied &&
      originalResult &&
      originalResult.content !== 'Shell failed'
    ) {
      const explanation = toolFailurePresentation({
        result: originalResult,
        notDispatched:
          sameTerminal &&
          operation.authorization?.dispatched === false &&
          originalDetails?.adapterAttempted === false,
        ...(sameTerminal && typeof originalDetails?.reason === 'string'
          ? { reason: originalDetails.reason }
          : {}),
        ...(sameTerminal &&
        operation.authorization?.check?.status === 'succeeded' &&
        operation.authorization.check.decision === 'reject' &&
        operation.authorization.check.reason === originalDetails?.reason
          ? { reviewRejection: operation.authorization.check.reason, reviewOperation: 'shell' }
          : {}),
      });
      if (explanation) lines.push(explanation);
    }
  } else return;
  lines.push(`execution_id: ${JSON.stringify(modelExecutionId(starter.id))}`, handle);
  const missingBytes =
    typeof details.droppedBytes === 'string' && /^[1-9]\d*$/.test(details.droppedBytes)
      ? details.droppedBytes
      : undefined;
  let cursorLine: string | undefined;
  if (details.output !== undefined || (execution.definitionId === 'shell.read' && savedPreview)) {
    if (
      typeof details.next_cursor !== 'string' ||
      typeof details.caught_up !== 'boolean' ||
      typeof details.terminal !== 'boolean'
    )
      return;
    cursorLine = `Output cursor: ${JSON.stringify({ cursor: details.next_cursor, caught_up: details.caught_up, terminal: details.terminal })}`;
  }
  const gaps: string[] = [];
  if (savedPreview && details.outputGaps !== undefined) {
    if (!Array.isArray(details.outputGaps)) return;
    for (const raw of details.outputGaps) {
      const gap = object(raw);
      if (
        !gap ||
        (gap.stream !== 'stdout' && gap.stream !== 'stderr') ||
        !(
          gap.droppedBytes === null ||
          (typeof gap.droppedBytes === 'string' && /^[1-9]\d*$/.test(gap.droppedBytes))
        )
      )
        return;
      gaps.push(shellOutputGapMessage({ stream: gap.stream, droppedBytes: gap.droppedBytes }));
    }
  }
  const preview = savedPreview
    ? limitShellOutput(
        String(result.content),
        input.modelTokenLimit ?? Number.POSITIVE_INFINITY,
        gaps,
      )
    : undefined;
  if (preview?.text) {
    lines.push('', preview.text);
    if (preview.limited || details.outputLimited === true)
      lines.push('Inspect the original execution for its retained output.');
  }
  if (cursorLine) lines.push(cursorLine);
  if (execution.definitionId === 'shell.stop' && details.cancellation_execution_id === execution.id)
    lines.push(`cancellation_execution_id: ${JSON.stringify(modelExecutionId(execution.id))}`);
  if (missingBytes) lines.push(`Collection omitted ${missingBytes} output bytes.`);
  if (
    details.truncated === true ||
    (typeof details.droppedBytes === 'string' && details.droppedBytes !== '0')
  )
    lines.push(
      'This output is incomplete. Inspect the original execution for retained output; do not rerun the command.',
    );
  if (result.outcome === 'outcome_unknown' && observed?.status !== 'outcome_unknown')
    lines.push(failureOutcomeExplanation('outcome_unknown')!);
  return lines.join('\n');
}
