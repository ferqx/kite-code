import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { worktreeConfigurationIdentity } from '../../permissions/worktree-authorization';
import {
  digest,
  jsonObject,
  parseGitWorktreeRequest,
  resolveToolWorktreeTarget,
  validateFrame,
  validatePlan,
  validateResolvedWorktreeTarget,
} from '../../tools/git-worktree/protocol';
import type { Store } from '../port';
import { AgentError } from '../types';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;
type Prepare = Parameters<Store['prepareSessionExecutionRoot']>[0];

/** Only the original dispatched create, its trusted current record, and its exact settled Job can enter. */
export function verifiedCreatedExecutionRoot(
  db: SqliteOperations,
  execution: Row,
  source: Prepare['source'],
  target: Prepare['target'],
) {
  const fail = (): never => {
    throw new AgentError('execution_root_target_invalid');
  };
  const sessionId = String(execution.session_id);
  const executionId = String(execution.id);
  const originStore = String(execution.origin_store_id);
  const input = parseGitWorktreeRequest(JSON.parse(String(execution.intent_json)), executionId);
  if (!input || input.action !== 'create') return fail();
  const key = `git-worktree/${input.key}`;
  const row = db.row(
    `SELECT json FROM extension_record WHERE extension_id='builtin.shell' AND scope_kind='session'
    AND scope_id=? AND key=? AND origin_store_id=? AND fork_provenance_json IS NULL
    AND content_type='application/vnd.kite.git-worktree-operation+json' AND content_version=1`,
    sessionId,
    key,
    originStore,
  );
  const record: unknown = row && JSON.parse(String(row.json));
  if (
    !jsonObject(record) ||
    record.schemaVersion !== 1 ||
    record.autoEnter !== true ||
    record.ownerExecutionId !== executionId ||
    record.phase !== 'completed' ||
    !jsonObject(record.stableResult) ||
    record.stableResult.outcome !== 'succeeded' ||
    !jsonObject(record.stableResult.details) ||
    !validatePlan(record.plan) ||
    record.plan.action !== 'create' ||
    !jsonObject(record.steps) ||
    !jsonObject(record.steps.mutation) ||
    !jsonObject(record.steps.mutation.ref)
  )
    return fail();
  const { plan } = record;
  const path = fileURLToPath(target.rootUri);
  const sourceCwd = fileURLToPath(source.rootUri);
  const details = record.stableResult.details;
  const checkout = details.checkoutIdentity;
  const ref = record.steps.mutation.ref;
  const job =
    typeof ref.executionId === 'string'
      ? db.row('SELECT * FROM execution WHERE id=?', ref.executionId)
      : null;
  const auth = JSON.parse(String(execution.dispatch_authorization_json));
  const requestDigest = digest({ input, sourceCwd });
  const token = digest({ sessionId, executionId, key, requestDigest });
  const frameDetails = { ...details };
  delete frameDetails.key;
  delete frameDetails.operation;
  if (
    record.requestDigest !== requestDigest ||
    digest(record.request) !== digest(input) ||
    !auth?.allowed ||
    !worktreeConfigurationIdentity(auth.snapshot) ||
    worktreeConfigurationIdentity(auth.snapshot) !== record.configurationIdentity ||
    plan.sourceCwd !== sourceCwd ||
    plan.targetPath !== path ||
    record.planDigest !== digest(plan) ||
    target.requestedPath !== path ||
    path !== details.path ||
    (input.path !== undefined
      ? resolve(input.path) !== path
      : !validateResolvedWorktreeTarget(record.resolvedTarget) ||
        record.resolvedTarget.path !== path ||
        resolveToolWorktreeTarget({
          defaultRoot: record.resolvedTarget.defaultRoot,
          sourceCwd,
          sessionId,
          key: input.key,
        }) !== path) ||
    !validateFrame(
      {
        protocolVersion: 1,
        operationToken: token,
        phase: 'create',
        businessOutcome: 'succeeded',
        details: frameDetails,
      },
      { operationToken: token, phase: 'create' },
    ) ||
    details.key !== input.key ||
    !jsonObject(details.operation) ||
    details.operation.ownerExecutionId !== executionId ||
    digest(details.operation.ref) !== digest(ref) ||
    !jsonObject(checkout) ||
    checkout.dev !== target.identity.dev ||
    checkout.ino !== target.identity.ino ||
    !job ||
    job.kind !== 'job' ||
    job.adapter_id !== 'shell.command' ||
    job.definition_version !== '1' ||
    job.state !== 'succeeded' ||
    !job.dispatched ||
    job.parent_execution_id !== executionId ||
    job.session_id !== sessionId ||
    job.origin_store_id !== originStore ||
    job.root_work_command_id !== execution.root_work_command_id ||
    job.root_work_seq !== execution.root_work_seq ||
    job.origin_command_id !== ref.commandId ||
    ref.originStoreId !== originStore ||
    ref.sessionId !== sessionId ||
    ref.extensionId !== 'builtin.shell' ||
    ref.key !== `git-worktree-${digest({ token, kind: 'mutation' })}`
  )
    return fail();
  return details;
}
