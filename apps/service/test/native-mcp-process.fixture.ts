import { mcpStdioGuardianAsset } from '@kite-ai/agent/mcp';
import { runServiceProcess as runDefaultServiceProcess } from '@kite-ai/service/main';

declare const __NATIVE_MCP_FIXTURE_CERTIFICATE__: string;
const certificate = __NATIVE_MCP_FIXTURE_CERTIFICATE__ || undefined;

/** Retain the production paired Desktop composition; override only isolated MCP transports. */
export function runServiceProcess(): Promise<void> {
  return runDefaultServiceProcess({
    mcpSources: {
      http: { allowLoopbackForTests: true, trustedTestCertificate: certificate },
      stdio: { guardianPath: mcpStdioGuardianAsset(), bunExecutable: process.execPath },
      oauth: {
        network: { allowLoopbackForTests: true, trustedTestCertificate: certificate },
      },
    },
  });
}
