import { BrowserAnnotationIcon, Button } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import type { NativeBrowserLoadFailure } from './native-browser-bridge';

const advice: Record<NativeBrowserLoadFailure['kind'], readonly string[]> = {
  get dns() {
    return [
      displayText('activity', 'checkTheUrlSpelling'),
      displayText('activity', 'checkNetworkAndDnsSettings'),
    ] as const;
  },
  get connection() {
    return [
      displayText('activity', 'checkNetworkConnection'),
      displayText('activity', 'checkProxyAndFirewallOrTryLater'),
    ] as const;
  },
  get timeout() {
    return [
      displayText('activity', 'checkNetworkConnection'),
      displayText('activity', 'siteSlowToRespondTryLater'),
    ] as const;
  },
  get offline() {
    return [
      displayText('activity', 'checkThatTheDeviceIsOnline'),
      displayText('activity', 'reloadAfterReconnecting'),
    ] as const;
  },
  get certificate() {
    return [
      displayText('activity', 'checkDeviceDateAndTime'),
      displayText('activity', 'askSiteAdministratorToVerifyCertificate'),
    ] as const;
  },
  get secure_connection() {
    return [
      displayText('activity', 'checkProxyOrNetworkSettings'),
      displayText('activity', 'askSiteAdministratorToVerifyHttpsSettings'),
    ] as const;
  },
  get other() {
    return [
      displayText('activity', 'checkNetworkConnection'),
      displayText('activity', 'checkProxyFirewallAndDnsSettings'),
    ] as const;
  },
};

export function NativeBrowserError({
  url,
  failure,
  canReload,
  onReload,
}: {
  url: string;
  failure?: NativeBrowserLoadFailure;
  canReload: boolean;
  onReload(): void;
}) {
  const uiText = useTranslation('activity');

  let target = url;
  try {
    target = new URL(url).host;
  } catch {}
  const kind = failure?.kind ?? 'other';
  return (
    <section className="native-browser-error" role="alert" aria-label={uiText('pageLoadFailed')}>
      <div className="native-browser-error-body">
        <span className="native-browser-error-icon" aria-hidden="true">
          <BrowserAnnotationIcon returnToPage />
        </span>
        <h2>{uiText('cannotReachThisSite')}</h2>
        <p>
          {kind === 'certificate'
            ? uiText('cannotVerifySiteCertificate')
            : kind === 'secure_connection'
              ? uiText('cannotEstablishASecureConnection')
              : uiText('cannotLoad')}
          <span className="native-browser-error-target">{target}</span>
        </p>
        <div className="native-browser-error-advice">
          <p>{uiText('try')}</p>
          <ul>
            {advice[kind].map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
        {failure?.code && <p className="native-browser-error-code">{failure.code}</p>}
        <div className="native-browser-error-actions">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onReload}
            disabled={!canReload}
          >
            {uiText('reload')}
          </Button>
          {!canReload && <p>{uiText('reloadWhenPageControlIsConfirmed')}</p>}
        </div>
      </div>
    </section>
  );
}
