import { resolve } from 'node:path';
import { isRuntimeEntrypoint } from '@kite-ai/agent/platform-runtime';
import { runRegisteredTerminalCLI } from '@kite-ai/cli/host';
import { registeredEntrypoint } from './registered-entry';

if (process.versions.bun ? import.meta.main : isRuntimeEntrypoint(import.meta.url))
  await registeredEntrypoint(() =>
    runRegisteredTerminalCLI(process.argv.slice(2), resolve(import.meta.dirname, '..')),
  );
