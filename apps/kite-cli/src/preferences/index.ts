import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  ConfigurationError,
  readConfigurationFile,
  updateConfigurationFile,
} from '@kite-ai/agent/config';
/**
 * Preferences owned by the terminal client.  These values are deliberately
 * independent from the Service's provider/configuration authority: a TUI can
 * change its language, theme, colour preset, and interaction-mode preference
 * without opening the Runtime Store or creating a second Host.
 */
export type LanguagePreference = 'system' | 'zh-CN' | 'en-US';
export type InteractionModePreference = 'accept_edits' | 'auto' | 'full';
export type ThemeName = 'dark' | 'light';

interface ClientPreferences {
  readonly language?: LanguagePreference;
  readonly interactionMode?: InteractionModePreference;
  readonly theme?: ThemeName;
  readonly colorPreset?: string;
}

function clientConfigPath(): string {
  // When supplied by the release/test composition KITE_CODE_HOME is the exact
  // Kite code root. The fallback remains an OS-home presentation preference;
  // neither path is a Service identity input in this CLI-only module.
  const root = process.env.KITE_CODE_HOME ?? join(homedir(), '.kite-code');
  return join(root, 'kite-code.jsonc');
}

function readPreferences(path = clientConfigPath()): ClientPreferences | undefined {
  try {
    const value = readConfigurationFile({ path, windowsPathPolicy: 'private' }).value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const record = (value as { ui?: Record<string, unknown> }).ui;
    if (!record) return undefined;
    return {
      ...(record.language === 'system' || record.language === 'zh-CN' || record.language === 'en-US'
        ? { language: record.language }
        : {}),
      ...(record.interactionMode === 'accept_edits' ||
      record.interactionMode === 'auto' ||
      record.interactionMode === 'full'
        ? { interactionMode: record.interactionMode }
        : {}),
      ...(record.theme === 'dark' || record.theme === 'light' ? { theme: record.theme } : {}),
      ...(typeof record.colorPreset === 'string' && record.colorPreset.length <= 64
        ? { colorPreset: record.colorPreset }
        : {}),
    };
  } catch {
    return undefined;
  }
}

function writePreference(key: keyof ClientPreferences, value: string): boolean {
  const path = clientConfigPath();
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const doc = readConfigurationFile({ path, windowsPathPolicy: 'private' });
      updateConfigurationFile({
        path,
        windowsPathPolicy: 'private',
        ifMatch: doc.etag,
        operations: [{ kind: 'set', path: ['ui', key], value }],
      });
      return true;
    } catch (error) {
      if (
        !(error instanceof ConfigurationError) ||
        !['configuration_conflict', 'configuration_busy'].includes(error.code)
      )
        return false;
      Bun.sleepSync(5);
    }
  }
  return false;
}

export function loadUserLanguage(): LanguagePreference {
  return readPreferences()?.language ?? 'system';
}

export function saveUserLanguage(language: LanguagePreference): boolean {
  return writePreference('language', language);
}

export function loadUserInteractionMode(): InteractionModePreference {
  return readPreferences()?.interactionMode ?? 'auto';
}

export function saveInteractionMode(mode: InteractionModePreference): boolean {
  return writePreference('interactionMode', mode);
}

export function loadTheme(workspace?: string): ThemeName {
  void workspace;
  return readPreferences()?.theme ?? 'dark';
}

export function loadColorPreset(workspace?: string): string {
  void workspace;
  return readPreferences()?.colorPreset ?? 'blue';
}

export function saveColorPreset(preset: string): boolean {
  return writePreference('colorPreset', preset);
}

export function sessionExportPath(timestamp: string): string {
  return join(dirname(clientConfigPath()), `session-${timestamp}.md`);
}

/** Stable presentation-only default used by CLI code when no service config is available. */
export function defaultClientCheckpointPath(): string {
  return join(dirname(clientConfigPath()), 'checkpoints.sqlite');
}
