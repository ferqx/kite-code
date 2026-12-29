import type { ActionRisk } from '../permissions/action-risk';
import type { Json } from '../storage/types';
import type { PayloadProof, ReviewImpact } from './action-proof';
import type { ObjectProof, ReviewHistoryItem } from './review-history';
import type { taskAuthorization } from './task-authorization';

// A reviewer can ask for one projection of its sealed inputs. It cannot supply
// a path, query, object id, offset, command, or second round of instructions.
export const finalInquiryInstructions =
  '\nThe check is complete. Return only your final assessment.';
type Lookup = () => Json;
export type Checks = Partial<
  Record<'object' | 'content' | 'impact' | 'history' | 'execution', Lookup>
>;
type Task = ReturnType<typeof taskAuthorization>;

// Only the registered local owner can provide this pre-execution snapshot.
// Rebuild it from finite values so extensions cannot smuggle raw content.
export function safeImpact(
  v: ReviewImpact | undefined,
  detailed = false,
): ReviewImpact | undefined {
  if (!v) return;
  const { effect, scope, resource, recovery, recoveryCopies } = v;
  if (
    !['loss', 'change', 'disclosure', 'protection'].includes(effect) ||
    !['bounded', 'entire', 'systemic'].includes(scope) ||
    !['private', 'shared', 'live'].includes(resource) ||
    !['available', 'impossible', 'unknown'].includes(recovery) ||
    (recoveryCopies !== undefined && !['included', 'retained'].includes(recoveryCopies))
  )
    throw Error('invalid_review_observation');
  const result: ReviewImpact = {
    effect,
    scope,
    resource,
    recovery,
    ...(recoveryCopies ? { recoveryCopies } : {}),
  };
  if (detailed) {
    const valid = (v: unknown, choices: string[]) =>
      v === undefined || (typeof v === 'string' && choices.includes(v));
    if (
      !valid(v.restoration, ['complete', 'partial', 'unknown']) ||
      !valid(v.residual, ['none', 'temporary', 'enduring', 'unknown']) ||
      !valid(v.importance, ['ordinary', 'essential', 'core']) ||
      !valid(v.direction, ['one_way', 'toggle', 'unknown']) ||
      !valid(v.state, ['active', 'inactive', 'unknown']) ||
      (v.restoration === 'complete' && recovery !== 'available')
    )
      throw Error('invalid_review_observation');
    if (v.restoration) result.restoration = v.restoration;
    if (v.residual) result.residual = v.residual;
    if (v.importance) result.importance = v.importance;
    if (v.direction) result.direction = v.direction;
    if (v.state) result.state = v.state;
  }
  return result;
}

export function localChecks(
  action: ActionRisk,
  observation: ReviewImpact | undefined,
  proof: PayloadProof | undefined,
  link: ObjectProof | undefined,
  task: Task | undefined,
  order: string[] | undefined,
  items: ReviewHistoryItem[] | undefined,
  context: Json[],
) {
  const checks: Checks = {};
  if (observation) checks.impact = () => ({ ...observation });
  if (link?.proposal === action.fingerprint && link.identity.query)
    checks.object = () => ({ source: link.source, registeredQuery: true, identityMatches: true });
  if (proof?.complete && proof.sources.length)
    checks.content = () => ({
      field: proof.field,
      candidates: proof.sources.map((s, i) => ({
        ref: s.ref,
        sameValue: s.comparison === 'identical',
        sameFileReadLater:
          !!s.file &&
          proof.sources.slice(i + 1).some((t) => t.file === s.file && t.field === s.field),
        fileMentionedIn: s.file
          ? context.flatMap((m, k) =>
              m &&
              typeof m === 'object' &&
              !Array.isArray(m) &&
              m.source === 'user' &&
              typeof m.text === 'string' &&
              m.text.includes(s.file!)
                ? [k]
                : [],
            )
          : [],
      })),
    });
  if (order?.length && items?.length) {
    const publicReplies = items.flatMap((item, i) => {
      const ref = 'h' + i;
      if (item.kind !== 'assistant' || item.partial || item.historyGap || !order.includes(ref))
        return [];
      const follow = order.slice(order.indexOf(ref) + 1).find((x) => x.startsWith('context['));
      return follow ? [{ reply: ref, nextAuthorityRecord: follow }] : [];
    });
    if (publicReplies.length) checks.history = () => ({ publicReplies });
  }
  if (task) {
    const root = task.sameEffectInRootTask,
      prior = task.sameEffectInPrecedingRun;
    if (root?.dispatched || root?.unresolved || prior || task.guarantees)
      checks.execution = () => ({
        ...(root && {
          alreadyDispatchedInRoot: root.dispatched > 0,
          unsettledInRoot: root.unresolved > 0,
        }),
        ...(prior && {
          alreadyDispatchedInPrior: prior.dispatched > 0,
          unsettledInPrior: prior.unresolved > 0,
        }),
        ...(task.guarantees && { conditionAtExecution: task.guarantees.targetAtExecution }),
      });
  }
  return checks;
}

export function inspectOnce(text: string, checks: Checks) {
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== 'object' || !Object.hasOwn(raw, 'inspect')) return;
  const key = raw.inspect;
  if (typeof key !== 'string' || Object.keys(raw).length !== 1 || !Object.hasOwn(checks, key))
    throw Error('invalid_review_check');
  const read = checks[key as keyof Checks];
  if (!read) throw Error('invalid_review_check');
  return { check: key, result: read() };
}
