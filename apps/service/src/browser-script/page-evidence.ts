import type { Json } from '@kite-ai/agent/extensions';
import { AccessibleDocument } from './accessibility';
import { auditOptions, auditView, headingLevels } from './accessibility-audit';
import { denied } from './inputs';
import type { OwnedDocumentPort } from './page-driver';

type Observation = Pick<
  ReturnType<AccessibleDocument['observe']>,
  'snapshot' | 'refs' | 'truncated'
>;

// Only summarize the same bounded AX projection the page driver exposes.
// Missing landmarks are hints about this view, never a conformance verdict.
export function accessibilityEvidence(view: Observation): Json {
  return auditView(view, auditOptions(undefined));
}

export async function pageEvidence(
  port: OwnedDocumentPort,
  kind: 'a11y' | 'vitals',
  signal: AbortSignal,
  options?: Json,
): Promise<Json> {
  signal.throwIfAborted();
  // Timing capture belongs exclusively to the isolated desktop test fixture.
  if (kind !== 'a11y') denied('browser_api_unavailable');
  const selected = auditOptions(options);
  const before = await port.read(signal);
  signal.throwIfAborted();
  const raw = await port.send('Accessibility.getFullAXTree', {}, signal, before.navigation);
  signal.throwIfAborted();
  const after = await port.read(signal);
  signal.throwIfAborted();
  if (before.navigation !== after.navigation || before.url !== after.url)
    denied('browser_page_observation_changed');
  const view = new AccessibleDocument().observe(raw, after);
  return auditView(
    view,
    selected,
    selected.rules.includes('heading_order') ? headingLevels(raw) : [],
  );
}
