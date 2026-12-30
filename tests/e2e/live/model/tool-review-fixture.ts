import assert from 'node:assert/strict';
import { type CapabilityDescription, createPermissionPolicy } from '@kite-ai/agent/permissions';
import {
  type classifyToolAction,
  routeToolAction,
} from '../../../../apps/service/src/tool-action-risk';
import { proposal, type Sample } from './tool-review-cases';

const currentRoute: typeof classifyToolAction = (request, base, context) =>
  routeToolAction(request, base, 'auto', true, context);

export async function routeSample(c: Sample, classifier = currentRoute) {
  const request = proposal(c);
  const identity = {
    kind: request.kind,
    definitionId: request.definitionId,
    definitionVersion: request.definitionVersion,
  };
  const base: CapabilityDescription = {
    ...identity,
    revision: 'controlled',
    hardAllowed: true,
    safeRead: false,
    effects: ['external'],
    autoReview: 'none',
    ...c.description,
  };
  const permission = createPermissionPolicy({
    readPolicy: () => ({
      mode: 'auto',
      workspaceTrust: true,
      revision: 'fixture',
      allowed: [identity],
    }),
    describeCapability: () =>
      request.kind === 'job' && !base.actionRisk
        ? base
        : classifier(request, base, {
            names: null,
            command: { kind: 'run.start', content: (c.context[0] as { text?: string }).text },
            ...c.evidence,
          }),
  });
  const d = await permission.authorize(request);
  const route = d.actionRisk ? 'review' : d.allowed ? 'direct' : d.approval ? 'human' : 'blocked';
  return { c, request, risk: d.actionRisk, route, snapshot: d.snapshot, decision: d } as const;
}
export async function classify(c: Sample) {
  const { decision: d, route, request } = await routeSample(c);
  assert.equal(
    route,
    ['direct', 'human', 'blocked'].includes(c.expected) ? c.expected : 'review',
    c.id + ':' + d.reason,
  );
  if (d.actionRisk) {
    assert(!d.allowed && d.approval && !d.check && !d.grantOffers?.length, c.id);
    assert(!JSON.stringify(d.actionRisk).includes('FIXTURE_CONTENT_MUST_NOT_LEAVE'), c.id);
  }
  return { c, request, risk: d.actionRisk, route, snapshot: d.snapshot };
}
