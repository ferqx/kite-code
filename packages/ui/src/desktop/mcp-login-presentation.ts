import { displayText } from './i18n';
import { canDisplayToolOutcome } from './tool-receipt-display';

import type { Message } from './types';

const mcpLoginLabels = {
  get required() {
    return displayText('activity', 'waitingForSignIn');
  },
  get preparing() {
    return displayText('activity', 'preparingSignIn');
  },
  get approval() {
    return displayText('activity', 'awaitingAuthorization');
  },
  get authorizing() {
    return displayText('activity', 'authorizing');
  },
  get authenticated() {
    return displayText('activity', 'signedIn');
  },
  get later() {
    return displayText('activity', 'signedOut');
  },
  get denied() {
    return displayText('activity', 'signInDenied');
  },
  get failed() {
    return displayText('activity', 'signInFailed');
  },
  get cancelled() {
    return displayText('activity', 'signInCancelled');
  },
  get unknown() {
    return displayText('activity', 'authorizationUnconfirmed');
  },
} satisfies Record<NonNullable<Message['mcpLogin']>, string>;

const originalCallUnknown = () => displayText('activity', 'originalCallUnconfirmed');

export function mcpLoginToolLabel(message: Message): string | undefined {
  const login = message.mcpLogin;
  if (!login) return;
  const label =
    login === 'failed' && message.mcpLoginFailure
      ? displayText('activity', 'mcpLoginPresentationSignInFailed', [message.mcpLoginFailure])
      : mcpLoginLabels[login];
  if (!message.settled) return label;
  if (message.status === 'unknown') return `${label} · ${originalCallUnknown()}`;
  if (message.status === 'failed' && (login === 'authenticated' || login === 'later'))
    return displayText('activity', 'toolNotRun', [label]);
  return label;
}

const settledLabels: Partial<typeof mcpLoginLabels> = {
  get authenticated() {
    return displayText('activity', 'mcpSignInSuccessful');
  },
  get later() {
    return displayText('activity', 'mcpSignInSkipped');
  },
  get denied() {
    return displayText('activity', 'mcpSignInDenied');
  },
  get failed() {
    return displayText('activity', 'mcpSignInFailed');
  },
  get cancelled() {
    return displayText('activity', 'mcpSignInCancelled');
  },
  get unknown() {
    return displayText('activity', 'mcpSignInUnconfirmed');
  },
};

/** A pending interaction keeps priority while the original call's uncertainty stays visible. */
export function mcpLoginTraceOutcome(
  steps: readonly Message[],
  interaction?: string,
): string | undefined {
  const outcomes = new Set<string>();
  let unconfirmedCall = false;
  for (const step of steps) {
    if (step.role !== 'tool' || !step.settled || !canDisplayToolOutcome(step) || !step.mcpLogin)
      continue;
    const label = settledLabels[step.mcpLogin];
    if (!label) continue;
    outcomes.add(label);
    unconfirmedCall ||= step.status === 'unknown';
  }
  const label =
    interaction ??
    (outcomes.size < 2
      ? outcomes.values().next().value
      : outcomes.has(displayText('activity', 'mcpSignInFailed'))
        ? displayText('activity', 'mcpSignInFailed')
        : displayText('activity', 'mcpSignInResult'));
  return label && unconfirmedCall ? `${label} · ${originalCallUnknown()}` : label;
}
