import { release } from 'node:os';
import {
  diagnosticReasons,
  type TrajectoryDiagnostic,
  trajectoryDiagnosticSchema,
} from '@kite-ai/trajectory';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;
type Diagnostic = TrajectoryDiagnostic;
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function decode(value: unknown) {
  try {
    return typeof value === 'string' ? record(JSON.parse(value)) : {};
  } catch {
    return {};
  }
}
function stage(reason: Diagnostic['reason'], action: Diagnostic['action']): Diagnostic['stage'] {
  if (reason === 'permission_denied' || reason === 'policy_denied') return 'authorization';
  if (reason === 'invalid_arguments') return 'dispatch';
  if (
    reason === 'interface_changed' ||
    reason === 'user_active' ||
    reason === 'snapshot_required' ||
    reason?.startsWith('file_') ||
    reason?.startsWith('document_')
  )
    return 'validate';
  if (
    reason === 'saved_content_mismatch' ||
    reason === 'editor_content_changed' ||
    reason === 'input_unconfirmed' ||
    reason === 'native_save_unconfirmed'
  )
    return 'verify';
  if (
    reason?.includes('window') ||
    reason?.includes('application') ||
    reason?.includes('matching') ||
    reason === 'ambiguous_target' ||
    reason === 'control_not_found' ||
    reason === 'not_running' ||
    reason === 'stale_reference'
  )
    return 'target';
  if (reason?.includes('save') || action === 'save') return 'save';
  if (action === 'snapshot' || action === 'status') return 'observe';
  if (action === 'set-value') return 'input';
  return 'execute';
}
const kernelMajor = Number(release().split('.')[0]);
export function jobDiagnostic(db: SqliteOperations, row: Row): Diagnostic | undefined {
  if (
    row.adapter_id !== 'shell.command' ||
    !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(String(row.state))
  )
    return;
  const auth = decode(row.dispatch_authorization_json);
  const data = record(record(record(record(auth.snapshot).data).current).data);
  const cap = record(data.capability);
  const desktop =
    cap.kind === 'job' && typeof cap.desktopApplication === 'string' && cap.macosGuiShell === true;
  const intent = decode(row.intent_json);
  const cmd = typeof intent.command === 'string' ? intent.command : '';
  const action = desktop
    ? trajectoryDiagnosticSchema.shape.action.safeParse(
        /^(?:"\$KITE_AGENT_DESKTOP"|computer_execute) ([a-z-]+) --app /.exec(cmd)?.[1] ?? 'other',
      ).data
    : undefined;
  const details = record(decode(row.result_json).details);
  const common: Diagnostic = {
    platform:
      process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux'
        ? process.platform
        : 'other',
    arch: process.arch === 'arm64' || process.arch === 'x64' ? process.arch : 'other',
    kernelMajor: trajectoryDiagnosticSchema.shape.kernelMajor.safeParse(kernelMajor).data,
    adapter: desktop ? 'desktop' : 'shell',
    action,
    stage: 'execute',
    mode: trajectoryDiagnosticSchema.shape.mode.safeParse(data.mode).data,
    authorization: record(auth.grant).grantId
      ? 'reused'
      : auth.checkExecutionId
        ? 'reviewed'
        : auth.allowed === true
          ? 'direct'
          : 'unknown',
    exitCode: trajectoryDiagnosticSchema.shape.exitCode.safeParse(details.exitCode).data,
  };
  if (details.code === 'permission_denied' && details.adapterAttempted === false) {
    return { ...common, stage: 'authorization', reason: 'permission_denied', attempted: false };
  }
  if (!desktop && !cmd.startsWith('computer_execute ') && !cmd.startsWith('"$KITE_AGENT_DESKTOP" '))
    return common;
  // Consume only a complete, bounded receipt from this execution at commit time.
  const chunks = db.rows(
    "SELECT substr(content,1,32769) AS body,is_gap FROM execution_output WHERE execution_id=? AND stream='stdout' AND seq<=? ORDER BY seq LIMIT 5",
    row.id!,
    row.output_seq!,
  );
  const raw = chunks.map((c) => String(c.body)).join('');
  const receipt =
    chunks.length < 5 && raw.length <= 32768 && !chunks.some((c) => Number(c.is_gap))
      ? decode(raw)
      : {};
  const code = record(receipt.error).code;
  const reason =
    code === 'INVALID_ARGS'
      ? 'invalid_arguments'
      : desktop && diagnosticReasons.some((r) => r === receipt.reason)
        ? (receipt.reason as Diagnostic['reason'])
        : !Object.keys(receipt).length
          ? 'missing_output'
          : undefined;
  const verification =
    desktop && receipt.diskVerified === true && (action === 'open' || action === 'save')
      ? 'disk_verified'
      : desktop &&
          typeof receipt.editorValue === 'string' &&
          receipt.delivery === 'delivered_verified'
        ? 'editor_readback'
        : desktop && receipt.requested === 'save'
          ? 'save_requested'
          : reason
            ? 'unconfirmed'
            : undefined;
  return {
    ...common,
    stage:
      verification === 'disk_verified' || verification === 'editor_readback'
        ? 'verify'
        : stage(reason, action),
    reason,
    verification,
    windows: desktop && Array.isArray(receipt.windows) ? receipt.windows.length : undefined,
    buttons: desktop && Array.isArray(receipt.buttons) ? receipt.buttons.length : undefined,
    fields: desktop && Array.isArray(receipt.fields) ? receipt.fields.length : undefined,
    accessibility:
      desktop && action === 'status'
        ? trajectoryDiagnosticSchema.shape.accessibility.safeParse(receipt.accessibility).data
        : undefined,
    operation: desktop
      ? trajectoryDiagnosticSchema.shape.operation.safeParse(receipt.operation).data
      : undefined,
    retry: desktop
      ? trajectoryDiagnosticSchema.shape.retry.safeParse(receipt.retry).data
      : undefined,
    attempted: desktop && typeof receipt.attempted === 'boolean' ? receipt.attempted : undefined,
    delivery: desktop
      ? trajectoryDiagnosticSchema.shape.delivery.safeParse(receipt.delivery).data
      : undefined,
  };
}
