import { homedir } from 'node:os';
import { join } from 'node:path';
import { readConfigurationFile, updateConfigurationFile } from './files';
import { ConfigurationError, type JsonObject } from './types';

function enabled(document: JsonObject) {
  const value = document.sandbox;
  if (value === undefined) return undefined;
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    typeof value.enabled !== 'boolean'
  )
    throw new ConfigurationError('invalid_configuration');
  return value.enabled;
}

/** Host-only preference. Never take a path from a workspace or renderer. */
export function saveWindowsSandboxEnabled(
  value: boolean,
  path = join(homedir(), '.kite-code', 'kite-code.jsonc'),
) {
  const target = { path, windowsPathPolicy: 'private' as const };
  const current = readConfigurationFile(target);
  if (enabled(current.value) === value) return;
  updateConfigurationFile({
    ...target,
    ifMatch: current.etag,
    operations: [{ kind: 'set', path: ['sandbox', 'enabled'], value }],
    validateCandidate: enabled,
  });
}
