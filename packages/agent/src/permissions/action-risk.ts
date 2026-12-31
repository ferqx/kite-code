import { createHash } from 'node:crypto';
import { canonicalJson } from '../json';
import type { Json } from '../storage/types';
import type { Hazard } from './shell-risk-types';

export interface ActionRisk {
  readonly domain:
    | 'files'
    | 'images'
    | 'mcp'
    | 'web'
    | 'image-generation'
    | 'worktree'
    | 'delegation'
    | 'browser'
    | 'computer';
  readonly operation: string;
  readonly reasons: Hazard[];
  /** Bounded, host-selected observations. Never fall back to raw tool arguments. */
  readonly facts: Json;
  readonly floor: 'low' | 'medium' | 'high' | 'critical';
  readonly explicit: boolean;
  readonly incomplete: boolean;
  /** Identifiers supplied only by the proposed action, without host corroboration. */
  readonly unverifiedTargets?: string[];
  /** Internal provenance, only set by a registered adapter for a classified observation. */
  readonly observation?: 'registered-query';
  /** Private subset of the native mutation stamp. Never sent to a reviewer. */
  readonly fileTarget?: { device: string; inode: string };
  /** Private frozen read identity, compared locally with a native publication receipt. */
  readonly fileReadTarget?: {
    path: string;
    hash: string;
    size: number;
    device: string;
    inode: string;
  };
  /** Private host-verified current backup; projected only against the original read receipt. */
  readonly fileBackup?: { path: string; bytes: number; sourceHash: string; stamp: string };
  readonly fingerprint: string;
  readonly effect: string;
}

export type ActionBinding = Pick<ActionRisk, 'domain' | 'fingerprint' | 'effect'>;

const digest = (value: Json) => createHash('sha256').update(canonicalJson(value)).digest('hex');

export function actionRisk(
  domain: ActionRisk['domain'],
  operation: string,
  facts: Json,
  reasons: Hazard[],
  options: {
    floor?: ActionRisk['floor'];
    explicit?: boolean;
    incomplete?: boolean;
    unverifiedTargets?: string[];
    effect?: Json;
    identity?: Json;
    fileTarget?: ActionRisk['fileTarget'];
    fileReadTarget?: ActionRisk['fileReadTarget'];
    fileBackup?: ActionRisk['fileBackup'];
  } = {},
): ActionRisk {
  const effect = digest(options.effect ?? { domain, operation, facts });
  const proposal = {
    domain,
    operation,
    facts,
    reasons,
    floor: options.floor ?? 'low',
    explicit: !!options.explicit,
    incomplete: !!options.incomplete,
    // An empty list means no identifiers were recoverable for a dynamic
    // action. Omission means no independent target check was requested.
    ...(options.unverifiedTargets !== undefined
      ? { unverifiedTargets: options.unverifiedTargets }
      : {}),
    effect,
    ...(options.fileTarget ? { fileTarget: options.fileTarget } : {}),
    ...(options.fileReadTarget ? { fileReadTarget: options.fileReadTarget } : {}),
    ...(options.fileBackup ? { fileBackup: options.fileBackup } : {}),
  };
  return { ...proposal, fingerprint: digest({ ...proposal, identity: options.identity ?? null }) };
}

export function actionBinding({ domain, effect, fingerprint }: ActionRisk): ActionBinding {
  return { domain, effect, fingerprint };
}

/** A risk declaration can only narrow the matching registered definition. */
export function supportsAction(
  domain: ActionRisk['domain'],
  kind: string,
  id: string,
  version: string,
): boolean {
  if (kind === 'job') return domain === 'computer' && id === 'computer.action' && version === '1';
  if (kind !== 'tool') return false;
  if (domain === 'files')
    return (
      (id === 'files.write' && version === '3') ||
      (id === 'files.edit' && version === '2') ||
      (id === 'files.read' && version === '5')
    );
  if (domain === 'mcp' && /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(id))
    return /^[a-f0-9]{64}$/.test(version);
  if (version !== '1') return false;
  switch (domain) {
    case 'images':
      return id === 'files.view_images';
    case 'browser':
      return ['browser.click', 'browser.fill', 'browser.control'].includes(id);
    case 'image-generation':
      return id === 'image.generate';
    case 'mcp':
      return [
        'mcp.resources.list',
        'mcp.resources.read',
        'mcp.prompts.list',
        'mcp.prompts.get',
        'mcp.catalogue.refresh',
      ].includes(id);
    case 'web':
      return id === 'web_fetch' || id === 'web.search';
    case 'worktree':
      return id === 'git.worktree';
    case 'delegation':
      return ['task.spawn', 'task.message', 'task.follow_up'].includes(id);
    default:
      return false;
  }
}
