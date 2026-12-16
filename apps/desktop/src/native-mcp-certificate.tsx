import { Button, Input } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { type ComponentProps, useRef, useState } from 'react';

// Only public PEM is accepted. Keep unconfirmed material out of the draft.
function McpCertificate({
  disabled,
  onChange,
  endpoint,
}: {
  disabled: boolean;
  onChange?: (value: string) => void;
  endpoint: string;
}) {
  const t = useTranslation('settings');
  const [cert, setCert] = useState<{ der: string; fingerprint: string }>();
  const [accepted, setAccepted] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const generation = useRef(0);
  return (
    <details>
      <summary>{t('mcpAdvancedTrust')}</summary>
      <p>{t('mcpCertificate')}</p>
      <textarea
        ref={input}
        disabled={disabled}
        aria-label={t('mcpCertificate')}
        autoComplete="off"
        spellCheck={false}
        maxLength={9000}
        onChange={async (event) => {
          const target = event.currentTarget;
          const run = ++generation.current;
          setAccepted(false);
          setCert(undefined);
          onChange?.('');
          const pem = target.value.trim();
          target.setCustomValidity(pem ? t('mcpCertificateInvalid') : '');
          if (!pem) return;
          const der = /^-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----$/
            .exec(pem)?.[1]
            ?.replace(/\s/g, '');
          if (!der || der.length > 8192) return;
          try {
            const data = Uint8Array.from(atob(der), (c) => c.charCodeAt(0));
            const hash = await crypto.subtle.digest('SHA-256', data);
            if (generation.current === run)
              setCert({
                der,
                fingerprint: Array.from(new Uint8Array(hash), (x) =>
                  x.toString(16).padStart(2, '0'),
                ).join(':'),
              });
          } catch {}
        }}
      />
      {cert && (
        <>
          <p style={{ overflowWrap: 'anywhere' }}>
            {endpoint} · SHA-256 {cert.fingerprint}
          </p>
          <Button
            type="button"
            disabled={disabled || accepted}
            onClick={() => {
              input.current?.setCustomValidity('');
              setAccepted(true);
              onChange?.(cert.der);
            }}
          >
            {accepted ? '✓ ' : ''}
            {t('mcpTrust')}
          </Button>
        </>
      )}
      {accepted && cert && <input type="hidden" name="mcpCertificate" value={cert.der} />}
    </details>
  );
}

// Changing the destination discards any prior trust confirmation. The owner
// chooses the URL rules and whether the address is editable.
export function McpEndpointField({
  endpoint,
  label,
  onCertificate,
  fieldClass,
  ...input
}: Omit<ComponentProps<typeof Input>, 'id' | 'disabled'> & {
  id: string;
  disabled: boolean;
  endpoint?: string;
  label: string;
  fieldClass?: string;
  onCertificate?: (der: string) => void;
}) {
  return (
    <>
      <label className={fieldClass} htmlFor={input.id}>
        {label}
        <Input autoComplete="off" spellCheck={false} {...input} />
      </label>
      {endpoint?.startsWith('https://') && (
        <McpCertificate
          key={endpoint}
          endpoint={endpoint}
          disabled={input.disabled}
          onChange={onCertificate}
        />
      )}
    </>
  );
}
