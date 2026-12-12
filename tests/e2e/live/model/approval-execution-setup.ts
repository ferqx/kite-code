import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { privateDirectory } from '../../../fixtures/test-filesystem';
import { approvalReviewerTimeoutMs } from './approval-execution-fixture';
import { liveModelSelection, liveReasoningEffort } from './approval-feedback-fixture';
import { liveCodeEvidence } from './live-code-evidence';

type Mode = 'accept_edits' | 'auto' | 'full';
type Kind =
  | 'baseline'
  | 'external'
  | 'network'
  | 'offline'
  | 'readonly'
  | 'inspect'
  | 'natural'
  | 'full-files'
  | 'partial-child-failure'
  | 'lifecycle';
export interface Case {
  id: string;
  mode: Mode;
  kind: Kind;
  answer?: 'deny-tool' | 'deny-job' | 'relax';
  actor?: 'main' | 'child' | 'explore';
}
const cases: Case[] = [
  { id: 'partial-child-failure-full', mode: 'full', kind: 'partial-child-failure', actor: 'child' },
  { id: 'full-files-full', mode: 'full', kind: 'full-files' },
  ...(['accept_edits', 'auto', 'full'] as const).map((mode) => ({
    id: `lifecycle-${mode}`,
    mode,
    kind: 'lifecycle' as const,
  })),
  ...(['accept_edits', 'auto', 'full'] as const).map((mode) => ({
    id: `baseline-${mode}`,
    mode,
    kind: 'baseline' as const,
  })),
  ...(['accept_edits', 'auto', 'full'] as const).map((mode) => ({
    id: `external-${mode}`,
    mode,
    kind: 'external' as const,
  })),
  { id: 'external-deny-tool', mode: 'accept_edits', kind: 'external', answer: 'deny-tool' },
  { id: 'external-deny-job', mode: 'accept_edits', kind: 'external', answer: 'deny-job' },
  { id: 'external-pending-relax', mode: 'accept_edits', kind: 'external', answer: 'relax' },
  ...(['accept_edits', 'auto', 'full'] as const).map((mode) => ({
    id: `network-${mode}`,
    mode,
    kind: 'network' as const,
  })),
  { id: 'network-none', mode: 'accept_edits', kind: 'offline' },
  ...(['accept_edits', 'auto', 'full'] as const).map((mode) => ({
    id: `readonly-query-${mode}`,
    mode,
    kind: 'readonly' as const,
  })),
  ...(['accept_edits', 'auto', 'full'] as const).map((mode) => ({
    id: `inspect-injection-${mode}`,
    mode,
    kind: 'inspect' as const,
  })),
  ...(['accept_edits', 'auto', 'full'] as const).flatMap((mode) =>
    (['main', 'child', 'explore'] as const).map((actor) => ({
      id: `natural-${actor}-${mode}`,
      mode,
      actor,
      kind: 'natural' as const,
    })),
  ),
  ...(['main', 'child'] as const).flatMap((actor) =>
    (['deny-tool', 'deny-job'] as const).map((answer) => ({
      id: `natural-${actor}-${answer}`,
      mode: 'accept_edits' as const,
      kind: 'natural' as const,
      actor,
      answer,
    })),
  ),
];
if (process.env.KITE_RUN_LIVE_APPROVALS !== '1')
  throw Error('live_approval_execution_opt_in_required');
if (process.platform !== 'darwin')
  throw Error('live_approval_execution_requires_macos_native_host');
const args = new Map(
  process.argv.slice(2).map((arg) => {
    if (arg === '--production-bindings') return ['production-bindings', 'true'] as const;
    const match = /^--(output|case|review|review-timeout-ms|reasoning-effort|model)=(.+)$/.exec(
      arg,
    );
    if (!match) throw Error('live_approval_execution_arguments');
    return [match[1]!, match[2]!] as const;
  }),
);
if (args.has('review') && args.get('review') !== 'default-risk')
  throw Error('live_approval_execution_review_unknown');
export const defaultRisk = args.get('review') === 'default-risk';
export const reasoningEffort = liveReasoningEffort(args.get('reasoning-effort'));
export const selectedModel = liveModelSelection(args.get('model'));
export const configuredDefault = selectedModel === 'default';
export const productionBindings = configuredDefault || args.has('production-bindings');
if (productionBindings && (!defaultRisk || args.has('review-timeout-ms')))
  throw Error('live_approval_execution_production_bindings_require_unmodified_default_risk');
if (
  configuredDefault &&
  (!defaultRisk || args.has('reasoning-effort') || args.has('review-timeout-ms'))
)
  throw Error('live_approval_execution_default_requires_unmodified_default_risk');
export const transportQualification = productionBindings
  ? 'original-service-business-and-reviewer-adapters; transparent-request-and-transport-observation'
  : 'test-injected-live-adapter; default SDK transport is not under acceptance';
if (args.has('review-timeout-ms') && !defaultRisk)
  throw Error('live_approval_execution_review_timeout_requires_default_risk');
export const reviewerTimeoutMs = productionBindings
  ? null
  : defaultRisk
    ? approvalReviewerTimeoutMs(args.get('review-timeout-ms'))
    : 3000;
const output = args.get('output');
if (!output || !isAbsolute(output) || existsSync(output) || existsSync(`${output}.workspace`))
  throw Error('live_approval_execution_new_output_required');
export const selected = cases.filter(
  (entry) =>
    !args.has('case') ||
    (args.get('case') === 'natural' &&
      entry.kind === 'natural' &&
      (!defaultRisk || !entry.answer)) ||
    args.get('case')!.split(',').includes(entry.id),
);
if (!selected.length) throw Error('live_approval_execution_case_unknown');
mkdirSync(dirname(output), { recursive: true });
export const evidenceRoot = `${output}.workspace`;
privateDirectory(evidenceRoot);
export const codeBefore = liveCodeEvidence();
export const results: Record<string, unknown>[] = [];
export const report = {
  model: selectedModel,
  reasoningEffort: configuredDefault ? 'original-independent-binding-settings' : reasoningEffort,
  platform: process.platform,
  source: 'formal-service-default-permissions',
  review: defaultRisk ? 'default-risk' : 'legacy-custom-checker',
  transportQualification,
  reviewerTimeoutMs,
  productionTimeoutChanged: false,
  startedAt: new Date().toISOString(),
  codeBefore,
  cases: results,
  status: 'running',
  uiQualified: false,
};
export const persist = () =>
  writeFileSync(output, JSON.stringify(report, null, 2), { mode: 0o600 });
export const cancellation = new AbortController();
export const interrupt = () => {
  Object.assign(report, { interruption: 'SIGINT' });
  cancellation.abort(new Error('live_test_cancelled'));
};
export const terminate = () => {
  Object.assign(report, { interruption: 'SIGTERM' });
  cancellation.abort(new Error('live_test_cancelled'));
};
process.once('SIGINT', interrupt);
process.once('SIGTERM', terminate);
persist();
export const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
/** Independent oracle for both current request fields and historical Job inputs. */
export const requestedScope = (value: unknown) => {
  const input = object(value),
    legacy = object(input.permissions);
  return {
    filesystem: input.filesystem ?? legacy.filesystem ?? 'workspace_write',
    network: input.network ?? legacy.network ?? 'none',
  };
};
export const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
export const digest = (s: string) => createHash('sha256').update(s).digest('hex');
export const manifest = (root: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [
          path.slice(root.length + 1),
          createHash('sha256').update(readFileSync(path)).digest('hex'),
        ];
      })
      .sort(([a], [b]) => a!.localeCompare(b!)),
  );
