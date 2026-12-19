import type { PermissionModeState, WorkspaceTrustState } from '@kite-ai/client';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { displayText, useTranslation } from './desktop/i18n';

import { Button } from './desktop/ui';

function permissionLabel(mode: PermissionModeState['mode']) {
  return {
    accept_edits: displayText('interaction', 'requestApproval'),
    auto: displayText('interaction', 'automaticReview'),
    full: displayText('interaction', 'fullAccess'),
  }[mode];
}

function keyboardClick(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (!event.repeat && !event.currentTarget.disabled) event.currentTarget.click();
  }
}

export type PermissionFacts = {
  readonly mode: PermissionModeState;
  readonly trust: WorkspaceTrustState;
};
export type PermissionSubmissionNotice = {
  readonly commandId: string;
  readonly phase: 'saved' | 'submitting' | 'applied' | 'unknown' | 'failed';
  readonly error?: string;
};
/** Facts are public projections; callbacks belong to the admitted Native host. */
export function PermissionPanel(props: {
  facts?: PermissionFacts;
  busy?: boolean;
  onSetMode?: (mode: PermissionModeState['mode'], makeDefault: boolean) => Promise<unknown>;
  onSetTrust?: (trusted: boolean) => Promise<unknown>;
  onRefresh?: () => Promise<unknown>;
}) {
  const key = props.facts ? JSON.stringify(props.facts) : 'unavailable';
  return <PermissionChoices key={key} {...props} />;
}
function PermissionChoices({
  facts,
  busy = false,
  onSetMode,
  onSetTrust,
  onRefresh,
}: Parameters<typeof PermissionPanel>[0]) {
  const localize = useTranslation('interaction');

  const [mode, setMode] = useState<PermissionModeState['mode'] | ''>('');
  const [makeDefault, setDefault] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [submitted, setSubmitted] = useState(false);
  const running = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const child = !!facts && facts.mode.sessionId !== facts.mode.scopeSessionId;
  const disabled = busy || pending || submitted || child;
  async function submit(action: () => Promise<unknown>) {
    if (disabled || running.current) return;
    running.current = true;
    setPending(true);
    setError(undefined);
    try {
      await action();
      if (alive.current) setSubmitted(true);
    } catch {
      if (alive.current) {
        setSubmitted(true);
        setError(localize('applicationUnconfirmedCheckTheOriginalReceiptOr'));
      }
    } finally {
      running.current = false;
      if (alive.current) setPending(false);
    }
  }
  if (!facts) return <p>{localize('permissionControlsUnavailableReadOnly')}</p>;
  return (
    <section aria-label={localize('permissionsAndWorkspaceTrust')}>
      <p>
        {localize('currentMode')}
        {facts.mode.mode}
        {localize('default')}
        {facts.mode.defaultMode}
      </p>
      <p>
        {localize('chat')}
        {facts.mode.sessionId}
        {localize('scope')}
        {facts.mode.scopeSessionId}
        {localize('version')}
        {facts.mode.revision} / {facts.mode.defaultRevision}
      </p>
      {child && <p>{localize('subchatsInheritPermissionsFromTheRootChat')}</p>}
      {!onSetMode && <p>{localize('modeIsReadOnly')}</p>}
      {onSetMode && !child && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (mode) void submit(() => onSetMode(mode, makeDefault));
          }}
        >
          <fieldset disabled={disabled}>
            <legend>{localize('choosePermissionMode')}</legend>
            {(['accept_edits', 'auto', 'full'] as const).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="permission-mode"
                  value={value}
                  checked={mode === value}
                  onChange={() => setMode(value)}
                />
                {permissionLabel(value)}
              </label>
            ))}
            <label>
              <input
                type="checkbox"
                checked={makeDefault}
                onChange={(event) => setDefault(event.target.checked)}
              />
              {localize('useAsDefaultForFutureChats')}
            </label>
            <Button type="submit" onKeyDown={keyboardClick} disabled={!mode}>
              {localize('saveMode')}
            </Button>
          </fieldset>
        </form>
      )}
      <p>
        {localize('workspace')}
        {facts.trust.workspaceId}
        {localize('trust')}
        {facts.trust.status}
        {localize('version')}
        {facts.trust.revision}
      </p>
      <p>
        {localize('workspaceDigest')}
        {facts.trust.canonicalIdentity}
      </p>
      <p>
        {localize('additionalReadScope')}
        {facts.trust.externalReadScopeDigest}
      </p>
      <ul>
        {facts.trust.readScopes.map((scope, index) => (
          <li key={index}>
            {scope.kind}：{scope.description}
          </li>
        ))}
      </ul>
      <p>{localize('trustOnlyCoversTheDisplayedProjectAnd')}</p>
      {onSetTrust && !child ? (
        <fieldset disabled={disabled}>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            {localize('iVerifiedTheWorkspaceAndReadScope')}
          </label>
          <div className="actions">
            <Button
              type="button"
              onKeyDown={keyboardClick}
              disabled={!confirmed}
              onClick={() => void submit(() => onSetTrust(true))}
            >
              {localize('trustDisplayedScope')}
            </Button>
            <Button
              type="button"
              onKeyDown={keyboardClick}
              onClick={() => void submit(() => onSetTrust(false))}
            >
              {localize('revokeWorkspaceTrust')}
            </Button>
          </div>
        </fieldset>
      ) : (
        <p>{localize('trustIsReadOnly')}</p>
      )}
      {pending && <p role="status">{localize('submittingOriginalChoice')}</p>}
      {submitted && !error && (
        <p role="status">{localize('receiptReceivedPreSubmissionStateShownReload')}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {onRefresh && (
        <Button
          type="button"
          disabled={busy || pending}
          onClick={() => {
            void onRefresh().catch(() => {
              if (alive.current) setError(localize('reloadFailedOriginalStateAndChoiceRetained'));
            });
          }}
        >
          {localize('reloadPermissions')}
        </Button>
      )}
    </section>
  );
}
export function PermissionSubmissionStatus({
  submission,
}: {
  submission: PermissionSubmissionNotice;
}) {
  const localize = useTranslation('interaction');

  const labels = {
    saved: localize('choiceSaved'),
    submitting: localize('submitting'),
    applied: localize('choiceApplied'),
    unknown: localize('unverifiedCheckOriginalChoiceOnly'),
    failed: localize('notAppliedReloadAndSelectAgain'),
  };
  return (
    <p role={submission.phase === 'failed' ? 'alert' : 'status'}>
      {labels[submission.phase]} · {submission.commandId}
      {submission.error ? ` · ${submission.error}` : ''}
    </p>
  );
}

export type PermissionGrantFacts = {
  readonly observationId: number;
  readonly page: import('@kite-ai/client').PermissionGrantPage;
};
/** This directory reports accepted grants, and never treats its projection as permission. */
export function PermissionGrantsPanel(props: {
  facts?: PermissionGrantFacts;
  busy?: boolean;
  compact?: boolean;
  reading?: boolean;
  onRead?: () => Promise<unknown>;
  onNext?: () => Promise<unknown>;
  onClear?: (observationId: number) => Promise<unknown>;
}) {
  const key = props.facts
    ? `${props.facts.page.storeId}/${props.facts.page.sessionId}/${props.facts.observationId}`
    : 'unavailable';
  return <GrantDirectory key={key} {...props} />;
}
function GrantDirectory({
  facts,
  busy = false,
  compact = false,
  reading = false,
  onRead,
  onNext,
  onClear,
}: Parameters<typeof PermissionGrantsPanel>[0]) {
  const localize = useTranslation('interaction');

  const [confirmed, setConfirmed] = useState(false),
    [pending, setPending] = useState(false),
    [submitted, setSubmitted] = useState(false),
    [error, setError] = useState(false);
  const running = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const disabled = busy || pending || submitted || reading;
  async function clear() {
    if (!facts || !onClear || !confirmed || disabled || running.current) return;
    const observed = facts.observationId;
    running.current = true;
    setPending(true);
    try {
      await onClear(observed);
      if (alive.current) setSubmitted(true);
    } catch {
      if (alive.current) {
        setError(true);
        setSubmitted(true);
      }
    } finally {
      running.current = false;
      if (alive.current) setPending(false);
    }
  }
  return (
    <section aria-label={localize('currentChatGrants')} aria-busy={reading}>
      {facts ? (
        <>
          {!compact && (
            <>
              <p>
                {localize('originalStore')}
                {facts.page.storeId}
                {localize('actualChat')}
                {facts.page.sessionId}
                {localize('grantVersion')}
                {facts.page.revision}
              </p>
              <p>{localize('includesChatGrantsAndSharedWorkspaceCommand')}</p>
            </>
          )}
          {facts.page.items.length === 0 && <p>{localize('noGrantsOnThisPage')}</p>}
          <ul>
            {facts.page.items.map(({ seq, grant }) => (
              <li key={grant.id}>
                <p>{grant.presentation.label}</p>
                {grant.presentation.details
                  .filter((detail) => !compact || !/^(Session|Tools?|Definition):/u.test(detail))
                  .map((detail, index) => (
                    <p key={index}>{detail}</p>
                  ))}
                {!compact && (
                  <>
                    <p>
                      {localize('rule')} {grant.ruleId} {localize('contract')} {grant.contractId}
                    </p>
                    <pre>{JSON.stringify(grant.scope, null, 2)}</pre>
                    <p>
                      {grant.bindings
                        .map(
                          (binding) =>
                            `${binding.kind} ${binding.definitionId}@${binding.definitionVersion}`,
                        )
                        .join(' · ')}
                    </p>
                    <p>
                      {grant.kind} · {grant.definitionId}@{grant.definitionVersion}
                    </p>
                    <p>
                      {localize('permissionsChat')} {grant.sessionId}{' '}
                      {localize('permissionsWorkspace')} {grant.workspaceId}{' '}
                      {localize('permissionsOriginalStore')} {grant.originStoreId}{' '}
                      {localize('sequence')} {seq}
                    </p>
                    <p>
                      {localize('approval')} {grant.interactionId} {localize('decisionVersion')}{' '}
                      {grant.decisionRevision} {localize('originalExecution')} {grant.executionId}
                    </p>
                    <p>
                      {localize('permissionsInputDigest')} {grant.inputDigest}
                      {localize('scopeDigest', { 0: String(grant.scopeDigest) })}
                    </p>
                  </>
                )}
              </li>
            ))}
          </ul>
          {facts.page.nextAfterSeq !== null && onNext && (
            <Button type="button" disabled={pending} onClick={() => void onNext().catch(() => {})}>
              {localize('nextGrantsPage')}
            </Button>
          )}
          {onClear ? (
            <fieldset disabled={disabled}>
              <p>{localize('clearsAllGrantsForThisChatIncluding')}</p>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                {compact ? localize('iCheckedTheScope') : localize('iCheckedScopeAndGrantVersion')}
              </label>
              <Button
                type="button"
                disabled={!confirmed}
                onKeyDown={keyboardClick}
                onClick={() => void clear()}
              >
                {localize('clearChatAndWorkspacePrefixGrants')}
              </Button>
            </fieldset>
          ) : (
            <p>{localize('grantsAreReadOnly')}</p>
          )}
        </>
      ) : reading ? null : (
        <p>
          {compact
            ? localize('cannotReadGrantsRefreshAndRetry')
            : localize('grantsUnverifiedReadOnly')}
        </p>
      )}
      {pending && <p role="status">{localize('submittingOriginalClearRequest')}</p>}
      {submitted && !error && <p role="status">{localize('receiptReceivedReloadGrants')}</p>}
      {error && <p role="alert">{localize('clearingUnconfirmedCheckTheOriginalReceiptOnly')}</p>}
      {onRead && (
        <Button
          type="button"
          disabled={pending || reading}
          onClick={() => void onRead().catch(() => {})}
        >
          {compact ? localize('refreshGrants') : localize('readChatGrants')}
        </Button>
      )}
    </section>
  );
}
