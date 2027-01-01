import type { Json, ToolResult } from '../../extensions';

import { browserScriptResultBytes } from './executor/limits';

export const scriptResultBytes = browserScriptResultBytes;

const recoveries: Record<string, string> = {
  browser_batch_arguments:
    'Check the batch plan against the browser skill. Inspect any existing progress before continuing.',
  browser_batch_plan_changed:
    'Read browser.batch.status(name). Resume only the original unchanged plan. Do not rename it to retry.',
  browser_batch_document_changed:
    'The original document changed. Check browser.batch.status(name) and observe the original destination. Never replay uncertain work.',
  browser_batch_duplicate_input:
    'This operation was already reserved. Inspect the original receipt without replaying.',
  browser_batch_not_found:
    'No checkpoint was found under this name. Do not infer that an action was not sent.',
  browser_batch_write_required:
    'Batch writes require explicit user authority and allowWrite. Do not repeat prior effects.',
  browser_user_action_required:
    'A verification step needs the user. Release the exact page with browser.handoff({result}) and wait for a new user message.',
  browser_page_observation_changed:
    'The read was invalidated by a page change. Read the original selected tab again. Do not repeat any preceding input.',
  browser_page_read_stale:
    'The read was invalidated by a page change. Read the original selected tab again. Do not repeat any preceding input.',
  browser_stale_element:
    'Read the selected tab again with tab.snapshot(). Choose a fresh ref from that same view.',
  browser_scroll_arguments:
    'Use await tab.scroll("down",600) with up/down/left/right and 1 to 2000 pixels. Check the effect using tab.snapshot().',
  browser_scroll_target_unavailable:
    'No unique visible scroll target. Inspect the page and focus the intended pane only if authorized. Do not repeat the same scroll.',
  browser_wait_timeout_invalid:
    'tab.waitForText(text, timeoutMs) takes 1 to 300000 ms. Recheck the original page and wait only if still needed.',
  browser_locator_name_invalid:
    'Use the exact accessible name as a string (1 to 1000 characters), never a regex. For a user-provided next URL use tab.navigate(url) on the original tab.',
  browser_locator_not_found:
    'Read view.text and view.elements from one fresh tab.snapshot(). Check the actual role and name.',
  browser_locator_ambiguous:
    'Inspect the matches. Use a unique ref from the same view only if verified.',
  browser_locator_incomplete: 'The view is truncated. Stop if you cannot verify a unique target.',
  browser_tab_stale:
    'After waiting_for_user, stop until the user asks to continue. Otherwise match the exact original in a fresh browser.tabs.list(), pass its current id to browser.tabs.resume(id) for a held tab when the user wants to continue; otherwise browser.tabs.select(id), and read tab.snapshot(). Never reuse an expired id.',
  browser_page_selection_required:
    'Use browser.tabs.list(). Select the exact original tab with browser.tabs.select(id), then read tab.snapshot().',
  browser_resume_observation_required:
    'Take a fresh successful snapshot of the exact resumed original before any further input or navigation.',
  browser_page_binding_required:
    'Use browser.tabs.select(id) on the exact listed candidate, then read tab.snapshot().',
  browser_page_dialog_pending:
    'A dialog has paused the current input. List tab.dialogs() and answer only a currently authorized dialogRef before reading, switching tabs or releasing control. Do not repeat the input. If no decision is authorized, stop and report the pending decision.',
  browser_image_stale:
    'Observe the original tab again. Only a fresh screenshot can supply coordinates.',
  browser_tab_filter_invalid:
    'Invalid tab list filter. No page was opened or changed. Inspect browser.tabs.list() without a filter and match the exact original. Do not guess an address or replay input.',
  browser_capture_failed:
    'If still authorized, inspect the original tab with tab.snapshot(). The failed capture has no usable image.',
  browser_api_arguments: 'Check arguments against the scripted browser API before continuing.',
  browser_observation_page_limit: 'Provide a nonempty list of known URLs for observePages.',
  browser_observation_image_limit:
    'Use at most four images across this script. The rejected list did not navigate.',
  browser_observation_stopped:
    'Read the stopped item. Check the original tab, or hand off if user action is required.',
  browser_script_result_limit:
    'Return the requested facts in smaller portions; do not replay earlier actions merely to recover output.',
  browser_wait_failed: 'Inspect the original tab for the actual result. Do not repeat the input.',
};

// The browser controller returns these failures before dispatch. A
// transport error after dispatch carries an unknown outcome instead.
const refusedInputs = new Set([
  'browser_action_not_dispatched',
  'browser_scroll_target_unavailable',
  'browser_user_action_required',
  'browser_element_not_editable',
  'browser_element_not_interactive',
  'browser_element_not_checkable',
  'browser_element_unavailable',
  'browser_element_disabled',
  'browser_stale_element',
  'browser_control_arguments_invalid',
  'browser_control_not_owned',
  'browser_page_pointer_stale',
  'browser_page_transfer_invalid',
  'browser_page_upload_cancelled',
  'browser_page_upload_dialog_failed',
  'browser_page_upload_invalid',
  'browser_page_upload_limit',
  'browser_page_upload_sensitive',
  'browser_tab_close_blocked',
  'browser_tab_close_cancelled',
  'browser_page_webmcp_denied',
  'browser_page_webmcp_unavailable',
  'browser_page_surface_blocked',
  'browser_page_surface_declined',
  'browser_page_background_required',
]);

function record(value: Json | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

/** Informational evidence from the exact acknowledged link input, not a
 * navigation grant, business success or permission to repeat the click. */
export function linkNavigationReceipt(value: Json | undefined): Record<string, Json> | undefined {
  const v = record(value);
  const status = v?.status;
  if (status !== 'unchanged' && status !== 'changed' && status !== 'unavailable') return undefined;
  if (status === 'unavailable') return { status };
  const safe = (address: Json | undefined) => {
    if (typeof address !== 'string' || address.length > 8192) return undefined;
    try {
      const url = new URL(address);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
        return undefined;
      return url;
    } catch {
      return undefined;
    }
  };
  const destination = safe(v?.destination),
    observed = safe(v?.observedUrl);
  if (!destination || !observed || destination.origin !== observed.origin)
    return { status: status === 'changed' ? 'changed' : 'unavailable' };
  return { status, destination: destination.href, observedUrl: observed.href };
}

// Only project the host's operation name. Never serialize the target,
// typed values or a page/script's own claims about what happened.
function inputKind(op: Record<string, Json> | undefined) {
  if (!op || op.inputDispatched === false) return;
  if (op.definitionId === 'browser.click') return 'click';
  if (op.definitionId === 'browser.fill') return 'fill';
  if (op.definitionId === 'browser.scroll') return 'scroll';
  if (
    op.definitionId === 'browser.control' &&
    ![
      'wait',
      'waitFor',
      'inspect',
      'highlight',
      'webMcpList',
      'webMcpResult',
      'locate',
      'frame',
      'frameRead',
      'pageImage',
      'download',
      'waitForDownload',
      'a11y',
      'pdf',
      'dialogs',
    ].includes(String(op.action))
  )
    return typeof op.action === 'string' ? op.action : 'control';
  return undefined;
}

export function scriptInputReceipt(operations: readonly Json[]) {
  const confirmedInputs: string[] = [];
  const partialInputs: { action: string; keyReleaseSkipped: true }[] = [];
  let lastLinkNavigation: Record<string, Json> | undefined;
  for (const value of operations) {
    const operation = record(value);
    if (operation?.outcome !== 'succeeded') continue;
    const kind = inputKind(operation);
    if (kind === 'click')
      lastLinkNavigation = linkNavigationReceipt(operation?.linkNavigation) ?? lastLinkNavigation;
    if (kind === 'press' && operation.keyReleaseSkipped === true)
      partialInputs.push({ action: kind, keyReleaseSkipped: true });
    else if (kind) confirmedInputs.push(kind);
  }
  return {
    ...(confirmedInputs.length ? { confirmedInputs } : {}),
    ...(partialInputs.length ? { partialInputs } : {}),
    ...(lastLinkNavigation ? { lastLinkNavigation } : {}),
  };
}

export function scriptFailure(result: ToolResult): ToolResult {
  const details = record(result.details);
  const original = record(details?.original);
  const staleImage =
    original?.adapterAttempted === false &&
    original.code === 'permission_denied' &&
    original.reason === 'browser_image_stale';
  const code = staleImage
    ? 'browser_image_stale'
    : (record(details?.diagnostic)?.code ?? details?.code ?? result.content);
  const error =
    details?.failureKind === 'evaluation' && result.content !== 'browser_script_result_limit'
      ? 'browser_script_evaluation'
      : typeof code === 'string' && /^(?:desktop_)?browser_[a-z0-9_]+$/.test(code)
        ? code
        : 'browser_script_failed';
  const actions = Array.isArray(details?.operations) ? details.operations.map(record) : [];
  const unknown =
    result.outcome === 'outcome_unknown' ||
    actions.some((op) => op?.outcome === 'outcome_unknown' || op?.outcome === 'pending');
  const inputs = actions.filter(inputKind);
  const uncertain = inputs.some(
    (op) =>
      op?.outcome !== 'succeeded' &&
      !(
        op?.outcome === 'failed' &&
        op === actions.at(-1) &&
        (record(details?.original)?.adapterAttempted === false || refusedInputs.has(error))
      ),
  );
  const actionExecuted =
    unknown || uncertain ? 'unknown' : inputs.some((op) => op?.outcome === 'succeeded');
  const phase = details?.releaseConfirmed === true ? record(details.browserTask)?.phase : undefined;
  const released = phase === 'finish' || phase === 'handoff' || phase === 'ended';
  const waiting = error === 'browser_waiting_for_user' || phase === 'handoff';
  const last = actions.at(-1);
  const successfulRead = (op: ReturnType<typeof record>) =>
    op?.outcome === 'succeeded' &&
    (op.definitionId === 'browser.snapshot' ||
      (op.definitionId === 'browser.control' &&
        (op.action === 'frame' || op.action === 'frameRead')));
  const invalidFrameRead =
    error === 'browser_control_arguments_invalid' &&
    last?.definitionId === 'browser.control' &&
    last.action === 'frameRead' &&
    last.outcome === 'failed' &&
    actions.slice(0, -1).every(successfulRead);
  const stoppedBeforeInput =
    error === 'browser_execution_failed' &&
    details?.executorStopped === true &&
    details.releaseConfirmed !== true &&
    record(details.browserTask)?.phase === 'active' &&
    Array.isArray(details.operations) &&
    actions.every(successfulRead);
  const recovery =
    unknown || uncertain || released || waiting || result.outcome !== 'failed'
      ? undefined
      : stoppedBeforeInput && !actionExecuted
        ? 'This script stopped without dispatching input. Inspect the exact original tab with a fresh snapshot. Use the browser wait methods for pending content. Do not replay earlier inputs or reopen the page.'
        : invalidFrameRead && !actionExecuted
          ? 'The child read arguments were invalid. Inspect the same frame again. Child locators act directly in that document. They have no top-level ref. Continue only unfinished work. Never replay input.'
          : error === 'browser_script_evaluation'
            ? /^ReferenceError: .+ is not defined/.test(result.content)
              ? 'Variables declared in a return cell or previous environment are out of scope. Use browser.tabs.list(), select the exact original tab and take a fresh snapshot. Continue only unfinished work.'
              : 'Check the script error and confirmed results. Continue only unfinished work on the original tab.'
            : recoveries[error];
  return {
    ...result,
    content: JSON.stringify({
      error,
      actionExecuted,
      ...(result.outcome === 'failed' &&
      [
        'browser_page_navigation_connection_refused',
        'browser_page_navigation_name_not_resolved',
      ].includes(error)
        ? { navigationDispatched: true }
        : {}),
      recoverable: !!recovery,
      ...scriptInputReceipt(details && Array.isArray(details.operations) ? details.operations : []),
      ...(released ? { released: true } : {}),
      ...(waiting ? { state: 'waiting_for_user' } : {}),
      recovery: waiting
        ? 'The original page is with the user. Stop. Resume only on a new explicit user request, never by polling.'
        : released
          ? 'Control was already released. Report the script error and confirmed actions. Do not reacquire or replay.'
          : (recovery ??
            'Stop and report the limitation. Preserve previous effects and any unresolved outcome.'),
      replayAllowed: false,
      ...(actions.length
        ? {
            operations: actions.map((op) => [
              op?.action ?? op?.definitionId,
              op?.definitionId === 'browser.open' && op.outcome === 'succeeded'
                ? 'accepted'
                : op?.outcome,
            ]),
          }
        : {}),
      ...(details?.observations ? { observations: details.observations } : {}),
      ...(details?.output ? { output: details.output } : {}),
      ...(!recovery || details?.failureKind === 'evaluation' ? { message: result.content } : {}),
    }),
  };
}
