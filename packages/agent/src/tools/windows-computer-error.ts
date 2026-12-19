import type { Json } from '../extensions';

// agent-desktop 1.4.1 error_code.rs and docs/json-output.md. Native messages,
// recovery hints and platform details can include window titles, input or paths.
const reasons = new Map([
  ['PERM_DENIED', 'Access was denied.'],
  ['ELEMENT_NOT_FOUND', 'The control was not found.'],
  [
    'APP_NOT_FOUND',
    'The application identifier could not be resolved. This does not establish whether the app is installed.',
  ],
  ['ACTION_FAILED', 'The native action failed.'],
  ['ACTION_NOT_SUPPORTED', 'The target does not support this action.'],
  ['STALE_REF', 'The control reference is stale.'],
  ['AMBIGUOUS_TARGET', 'The target could not be identified uniquely.'],
  ['WINDOW_NOT_FOUND', 'The requested window was not found.'],
  ['PLATFORM_NOT_SUPPORTED', 'This operation is unavailable on this platform.'],
  ['TIMEOUT', 'The native operation timed out.'],
  ['INVALID_ARGS', 'The desktop program rejected the arguments.'],
  ['NOTIFICATION_NOT_FOUND', 'The notification was not found.'],
  ['SNAPSHOT_NOT_FOUND', 'The saved snapshot was not found.'],
  ['SANDBOX_NOT_FOUND', 'The sandbox was not found.'],
  ['POLICY_DENIED', 'The interaction policy blocked the operation.'],
  ['APP_UNRESPONSIVE', 'The application did not respond.'],
  ['TREE_TOO_LARGE', 'The accessibility tree exceeded the snapshot limit.'],
  ['INTERNAL', 'The desktop program encountered an internal error.'],
  ['TEXT_DROPPED', 'Some input text was dropped.'],
]);

const kinds = new Set([
  'inline_disclosure_unproven',
  'lease_unavailable',
  'shows_menu',
  'opens_dialog',
  'opens_popup',
  'pointer_required',
  'focus',
  'identity_not_unique',
  'identity_unproven',
  'saved_ref_ambiguous',
  'native_window_owner_changed',
  'post_action_verification',
  'target_disabled_app_inactive',
  'value_exceeds_read_limit',
  'lease_directory_untrusted',
  'focus_unreadable',
  'screen_locked',
]);

// Only fixed action/route labels from the native foreground gate and Windows adapter.
const routes = new Set([
  'click',
  'set-value',
  'launch',
  'focus',
  'InvokePattern.Invoke',
  'LegacyIAccessible.DoDefaultAction',
  'LegacyIAccessible.Select',
  'LegacyIAccessible.SetValue',
  'RangeValuePattern.SetValue',
  'SelectionItemPattern.Select',
  'TogglePattern.Toggle',
  'UIElement.SetFocus',
  'ValuePattern.SetValue',
  'ExpandCollapsePattern.Collapse',
  'ExpandCollapsePattern.Expand',
  'ScrollItemPattern.ScrollIntoView',
  'ScrollPattern.Scroll',
  'SendInput.click',
  'Win32.EM_REPLACESEL',
  'Win32.TCM_SETCURFOCUS',
  'Win32.CB_SETCURSEL',
  'VirtualizedItemPattern.Realize',
]);

function fields(raw: Json | undefined): Record<string, Json> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

export function windowsComputerError(error: Json): string {
  const raw = fields(error);
  const code = typeof raw.code === 'string' && reasons.has(raw.code) ? raw.code : 'failed';
  const native = fields(raw.details);
  const details: Record<string, Json> = {};
  if (typeof native.kind === 'string' && kinds.has(native.kind)) details.kind = native.kind;
  if (code === 'POLICY_DENIED') {
    if (native.check === 'foreground') details.check = 'foreground';
    if (
      typeof native.effect === 'string' &&
      ['focus_steal', 'cursor_move', 'clipboard_write'].includes(native.effect)
    )
      details.effect = native.effect;
    if (typeof native.foreground_effect === 'boolean')
      details.foreground_effect = native.foreground_effect;
    if (Array.isArray(native.mechanisms)) {
      const labels = native.mechanisms
        .slice(0, 4)
        .filter((v) => typeof v === 'string' && routes.has(v));
      if (labels.length) details.mechanisms = labels;
    }
  }
  const disposition = fields(raw.disposition);
  const delivery =
    typeof disposition.delivery === 'string' &&
    ['not_delivered', 'delivery_uncertain', 'delivered_unverified', 'delivered_verified'].includes(
      disposition.delivery,
    )
      ? disposition.delivery
      : 'unknown';
  const retry =
    disposition.retry === 'unsafe'
      ? 'unsafe'
      : delivery === 'not_delivered' && disposition.retry === 'safe'
        ? 'safe'
        : 'unknown';
  const reason =
    code === 'ACTION_FAILED' &&
    raw.message === 'The Chromium tree is still thin after its accessibility build settled'
      ? 'Chromium did not publish enough accessibility controls to inspect the window.'
      : details.kind === 'inline_disclosure_unproven'
        ? 'Cannot confirm an inline panel. Menus and possible focus changes are blocked.'
        : details.kind === 'lease_unavailable'
          ? 'The desktop interaction lock is unavailable.'
          : details.foreground_effect === true
            ? 'The interaction policy blocked an action that would affect the foreground.'
            : (reasons.get(code) ?? 'The desktop program reported an error.');
  return `computer_native_${code} ${reason} ${JSON.stringify({ details, disposition: { delivery, retry } })}`;
}
