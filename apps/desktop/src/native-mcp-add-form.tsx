import type { McpAuthMode } from '@kite-ai/plugins/releases';
import { Button, Input } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { type RefObject, useRef } from 'react';
import type { NativeUserMcpOperation } from './mcp-bridge';
import { NativeSettingsSelect } from './native-settings-select';

type Row = { id: number; key: string; value: string };
export type McpAddDraft = {
  name: string;
  transport: 'http' | 'stdio';
  url: string;
  command: string;
  cwd: string;
  mode?: McpAuthMode;
  bearerTokenEnv: string;
  args: Row[];
  env: Row[];
  envPassthrough: Row[];
  headers: Row[];
  headersFromEnv: Row[];
};
export const emptyMcpDraft = (): McpAddDraft => ({
  name: '',
  transport: 'http',
  url: '',
  command: '',
  cwd: '',
  mode: 'auto',
  bearerTokenEnv: '',
  args: [],
  env: [],
  envPassthrough: [],
  headers: [],
  headersFromEnv: [],
});
const variable = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const secret = /secret|token|api.?key|password|credential|authorization|cookie/i;
const reservedEnv = /proxy|^(?:LD_|DYLD_|NODE_|BUN_)|^(?:COMSPEC|PATHEXT)$/i;
const reservedKey = /^(?:__proto__|prototype|constructor)$/;
const header = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;
const reservedHeader =
  /^(?:host|content-length|content-type|accept|connection|transfer-encoding|proxy-.*|mcp-.*)$/i;
const fail = (code: string): never => {
  throw new Error(code);
};

export function mcpDraftEntry(
  draft: McpAddDraft,
): Extract<NativeUserMcpOperation, { kind: 'add' }>['entry'] {
  const pairs = (rows: Row[], kind: 'env' | 'headers' | 'headersFromEnv') => {
    const entries = rows
      .filter((row) => row.key || row.value)
      .map((row) => [row.key.trim(), row.value] as const);
    const keys = entries.map(([key]) => (kind === 'env' ? key : key.toLowerCase()));
    if (new Set(keys).size !== keys.length)
      fail(kind === 'env' ? 'mcp_environment_duplicate' : 'mcp_headers_duplicate');
    for (const [key, value] of entries) {
      if (
        !key ||
        reservedKey.test(key) ||
        (kind === 'env'
          ? !variable.test(key) || reservedEnv.test(key)
          : !header.test(key) || reservedHeader.test(key))
      )
        fail(kind === 'env' ? 'mcp_environment_invalid' : 'mcp_headers_invalid');
      if (kind !== 'headersFromEnv' && secret.test(key)) fail('mcp_secret_requires_environment');
      if (kind === 'headersFromEnv' && (!variable.test(value) || reservedKey.test(value)))
        fail('mcp_environment_invalid');
      if (
        Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
        value.includes('${')
      )
        fail('mcp_form_value_invalid');
    }
    return Object.fromEntries(entries);
  };
  if (draft.transport === 'stdio') {
    const args = draft.args.map((row) => row.value).filter((value) => value !== '');
    const env = pairs(draft.env, 'env');
    const envPassthrough = draft.envPassthrough.map((row) => row.value.trim()).filter(Boolean);
    if (
      envPassthrough.some(
        (name) => !variable.test(name) || reservedEnv.test(name) || reservedKey.test(name),
      )
    )
      fail('mcp_environment_invalid');
    if (
      new Set(envPassthrough).size !== envPassthrough.length ||
      envPassthrough.some((name) => Object.hasOwn(env, name))
    )
      fail('mcp_environment_duplicate');
    if (
      args.some(
        (value) =>
          Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
          value.includes('${'),
      )
    )
      fail('mcp_arguments_invalid');
    return {
      type: 'stdio',
      command: draft.command.trim(),
      ...(args.length ? { args } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      ...(envPassthrough.length ? { envPassthrough } : {}),
      ...(draft.cwd.trim() ? { cwd: draft.cwd.trim() } : {}),
    };
  }
  const mode = draft.mode ?? 'auto';
  const headers = pairs(draft.headers, 'headers'),
    headersFromEnv = pairs(draft.headersFromEnv, 'headersFromEnv');
  const bearerTokenEnv = mode === 'auto' || mode === 'bearer' ? draft.bearerTokenEnv.trim() : '';
  if (mode === 'bearer' && !bearerTokenEnv) fail('mcp_environment_invalid');
  if (
    (mode === 'apiKey' || mode === 'custom') &&
    !Object.keys(headersFromEnv).length &&
    (mode === 'apiKey' || !Object.keys(headers).length)
  )
    fail('mcp_headers_invalid');
  if (bearerTokenEnv && (!variable.test(bearerTokenEnv) || reservedKey.test(bearerTokenEnv)))
    fail('mcp_environment_invalid');
  const names = [
    ...Object.keys(headers),
    ...Object.keys(headersFromEnv),
    ...(bearerTokenEnv ? ['Authorization'] : []),
  ].map((name) => name.toLowerCase());
  if (new Set(names).size !== names.length) fail('mcp_headers_duplicate');
  return {
    type: 'http',
    url: draft.url.trim(),
    ...(mode === 'none' || mode === 'oauth' ? { auth: { type: mode } } : {}),
    ...(bearerTokenEnv ? { bearerTokenEnv } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
    ...(Object.keys(headersFromEnv).length ? { headersFromEnv } : {}),
  };
}

function FormRows({
  kind,
  rows,
  onChange,
  disabled,
  addLabel,
  help,
}: {
  kind: 'argument' | 'environmentVariables' | 'passVariables' | 'headers' | 'headerFromEnvironment';
  rows: Row[];
  onChange(rows: Row[]): void;
  disabled: boolean;
  addLabel: string;
  help?: string;
}) {
  const settingsCopy = useTranslation('settings');

  const label = settingsCopy(kind);
  const pair =
    kind === 'environmentVariables' || kind === 'headers' || kind === 'headerFromEnvironment';
  const placeholder =
    kind === 'argument'
      ? 'argumentValue'
      : kind === 'headers' || kind === 'environmentVariables'
        ? 'value'
        : 'variableName';
  const add = useRef<HTMLButtonElement>(null);
  return (
    <section className="provider-form-section mcp-form-rows" aria-label={label}>
      <h4>{label}</h4>
      <Button
        ref={add}
        type="button"
        className="provider-button mcp-form-add"
        disabled={disabled || rows.length >= 64}
        onClick={() =>
          onChange([
            ...rows,
            { id: Math.max(0, ...rows.map((row) => row.id)) + 1, key: '', value: '' },
          ])
        }
      >
        ＋ {addLabel}
      </Button>
      {rows.map((row, index) => (
        <div className={`mcp-form-row${pair ? ' is-pair' : ''}`} key={row.id}>
          {pair && (
            <Input
              aria-label={settingsCopy('item0Name1', { 0: String(label), 1: String(index + 1) })}
              placeholder={settingsCopy('key')}
              disabled={disabled}
              value={row.key}
              onChange={(event) =>
                onChange(
                  rows.map((value) =>
                    value.id === row.id ? { ...value, key: event.target.value } : value,
                  ),
                )
              }
            />
          )}
          <Input
            aria-label={`${label}${pair ? settingsCopy('value') : ''} ${index + 1}`}
            placeholder={settingsCopy(placeholder)}
            disabled={disabled}
            value={row.value}
            onChange={(event) =>
              onChange(
                rows.map((value) =>
                  value.id === row.id ? { ...value, value: event.target.value } : value,
                ),
              )
            }
          />
          <Button
            type="button"
            className="provider-button"
            disabled={disabled}
            aria-label={settingsCopy('remove01', { 0: String(label), 1: String(index + 1) })}
            onClick={() => {
              onChange(rows.filter((value) => value.id !== row.id));
              add.current?.focus();
            }}
          >
            {settingsCopy('delete')}
          </Button>
        </div>
      ))}
      {help && <p className="provider-field-help">{help}</p>}
    </section>
  );
}

export function NativeMcpAddFields({
  draft,
  onChange,
  disabled,
  nameField,
  addressField,
  fieldError,
  fieldId,
}: {
  draft: McpAddDraft;
  onChange(draft: McpAddDraft): void;
  disabled: boolean;
  nameField: RefObject<HTMLInputElement | null>;
  addressField: RefObject<HTMLInputElement | null>;
  fieldError?: 'name' | 'address';
  fieldId: string;
}) {
  const settingsCopy = useTranslation('settings');

  const update = <K extends keyof McpAddDraft>(key: K, value: McpAddDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const mode = draft.mode ?? 'auto';
  return (
    <>
      <section className="provider-form-section">
        <h4>{settingsCopy('connectionDetails')}</h4>
        <div className="provider-form-grid mcp-connection-fields">
          <label className="provider-field" htmlFor={`${fieldId}-name`}>
            {settingsCopy('name')}
            <Input
              id={`${fieldId}-name`}
              ref={nameField}
              aria-label={settingsCopy('name')}
              placeholder={settingsCopy('mcpServerName')}
              disabled={disabled}
              value={draft.name}
              aria-invalid={fieldError === 'name'}
              onChange={(event) => update('name', event.target.value)}
            />
          </label>
          <label className="provider-field" htmlFor={`${fieldId}-transport`}>
            {settingsCopy('type')}
            <NativeSettingsSelect
              id={`${fieldId}-transport`}
              aria-label={settingsCopy('type')}
              disabled={disabled}
              value={draft.transport}
              onValueChange={(value) => update('transport', value as 'http' | 'stdio')}
              options={[
                { value: 'stdio', label: settingsCopy('localSTDIOCommand') },
                { value: 'http', label: settingsCopy('streamableHTTP') },
              ]}
            />
          </label>
          <label className="provider-field" htmlFor={`${fieldId}-address`}>
            {draft.transport === 'http' ? 'URL' : settingsCopy('launchCommand')}
            <Input
              autoComplete="off"
              spellCheck={false}
              id={`${fieldId}-address`}
              ref={addressField}
              aria-label={settingsCopy('urlOrCommand')}
              disabled={disabled}
              value={draft.transport === 'http' ? draft.url : draft.command}
              aria-invalid={fieldError === 'address'}
              onChange={(event) =>
                update(draft.transport === 'http' ? 'url' : 'command', event.target.value)
              }
              placeholder={
                draft.transport === 'http'
                  ? 'https://mcp.example.com/mcp'
                  : settingsCopy('npxOrFullExecutablePath')
              }
            />
          </label>
        </div>
        {draft.transport === 'stdio' && (
          <p className="provider-field-help">{settingsCopy('separateArgumentsForNpxAddY')}</p>
        )}
      </section>
      {draft.transport === 'stdio' ? (
        <>
          <FormRows
            kind="argument"
            rows={draft.args}
            onChange={(rows) => update('args', rows)}
            disabled={disabled}
            addLabel={settingsCopy('addArgument')}
          />
          <FormRows
            kind="environmentVariables"
            rows={draft.env}
            onChange={(rows) => update('env', rows)}
            disabled={disabled}
            addLabel={settingsCopy('addVariable')}
            help={settingsCopy('useVariableNamesBelowForSecrets')}
          />
          <FormRows
            kind="passVariables"
            rows={draft.envPassthrough}
            onChange={(rows) => update('envPassthrough', rows)}
            disabled={disabled}
            addLabel={settingsCopy('mcpAddFormAddVariable')}
            help={settingsCopy('passListedSystemVariablesWithoutEntering')}
          />
          <section className="provider-form-section">
            <label className="provider-field" htmlFor={`${fieldId}-cwd`}>
              {settingsCopy('workingFolder')}
              <Input
                id={`${fieldId}-cwd`}
                aria-label={settingsCopy('workingFolder')}
                placeholder={settingsCopy('egCodeOptional')}
                disabled={disabled}
                value={draft.cwd}
                onChange={(event) => update('cwd', event.target.value)}
              />
            </label>
          </section>
        </>
      ) : (
        <>
          <section className="provider-form-section">
            <div className="provider-form-grid mcp-auth-fields">
              <label className="provider-field" htmlFor={`${fieldId}-auth`}>
                {settingsCopy('mcpAuthMode')}
                <NativeSettingsSelect
                  id={`${fieldId}-auth`}
                  aria-label={settingsCopy('mcpAuthMode')}
                  disabled={disabled}
                  value={mode}
                  onValueChange={(value) =>
                    onChange({
                      ...draft,
                      mode: value as McpAuthMode,
                      bearerTokenEnv: '',
                      headersFromEnv:
                        value === 'apiKey' ? [{ id: 0, key: 'X-API-Key', value: '' }] : [],
                    })
                  }
                  options={[
                    { value: 'auto', label: settingsCopy('mcpAutomatic') },
                    { value: 'none', label: settingsCopy('mcpNoAuth') },
                    { value: 'oauth', label: 'OAuth' },
                    { value: 'bearer', label: 'Bearer' },
                    { value: 'apiKey', label: 'API Key' },
                    { value: 'custom', label: settingsCopy('mcpCustomHeaders') },
                  ]}
                />
              </label>
              {(mode === 'auto' || mode === 'bearer') && (
                <label className="provider-field" htmlFor={`${fieldId}-bearer`}>
                  {settingsCopy('bearerTokenVariable')}
                  <Input
                    id={`${fieldId}-bearer`}
                    aria-label={settingsCopy('bearerTokenVariable')}
                    placeholder={settingsCopy('mcpbearertokenOptional')}
                    disabled={disabled}
                    value={draft.bearerTokenEnv}
                    onChange={(event) => update('bearerTokenEnv', event.target.value)}
                  />
                </label>
              )}
            </div>
            {(mode === 'auto' || mode === 'bearer') && (
              <p className="provider-field-help">{settingsCopy('enterTokenVariableNameReadOn')}</p>
            )}
          </section>
          <FormRows
            kind="headers"
            rows={draft.headers}
            onChange={(rows) => update('headers', rows)}
            disabled={disabled}
            addLabel={settingsCopy('addHeader')}
            help={settingsCopy('useVariablesBelowForSensitiveHeaders')}
          />
          {mode !== 'none' && mode !== 'oauth' && (
            <FormRows
              kind="headerFromEnvironment"
              rows={draft.headersFromEnv}
              onChange={(rows) => update('headersFromEnv', rows)}
              disabled={disabled}
              addLabel={settingsCopy('mcpAddFormAddVariable')}
            />
          )}
        </>
      )}
    </>
  );
}
