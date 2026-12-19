import { resolve } from 'node:path';
import { isRuntimeEntrypoint } from '@kite-ai/agent/platform-runtime';
import { runNativeTerminalTUI } from '@kite-ai/cli/host';
import { registeredEntrypoint } from './registered-entry';

if (process.versions.bun ? import.meta.main : isRuntimeEntrypoint(import.meta.url))
  await registeredEntrypoint(() =>
    runNativeTerminalTUI(process.argv.slice(2), resolve(import.meta.dirname, '../..')),
  );
