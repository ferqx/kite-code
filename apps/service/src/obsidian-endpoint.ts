import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import * as tls from 'node:tls';
import { obsidianEndpoint, obsidianMcpEndpoint } from '@kite-ai/plugins/releases';

export function obsidianRoots() {
  return tls.getCACertificates
    ? [...tls.getCACertificates('default'), ...tls.getCACertificates('system')]
    : undefined;
}

async function probe(
  endpoint: string,
  signal: AbortSignal,
  certificate?: string,
  fingerprint?: string,
  skipVerification = false,
) {
  const url = new URL('/', endpoint);
  const secure = url.protocol === 'https:';
  return new Promise<void>((resolve, reject) => {
    const fail = () => reject(Error('obsidian_service_unavailable'));
    const request = (secure ? httpsGet : httpGet)(
      url,
      {
        agent: false,
        signal,
        ...(secure
          ? {
              ca: certificate ?? obsidianRoots(),
              rejectUnauthorized: !skipVerification,
              ...(fingerprint && {
                checkServerIdentity: (host: string, cert: tls.PeerCertificate) =>
                  tls.checkServerIdentity(host, cert) ??
                  (cert.fingerprint256 === fingerprint
                    ? undefined
                    : Error('mcp_certificate_changed')),
              }),
            }
          : {}),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy();
          fail();
          return;
        }
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          body += chunk;
          if (body.length > 65536) {
            response.destroy();
            fail();
          }
        });
        response.on('error', fail);
        response.on('end', () => {
          try {
            const info = JSON.parse(body);
            if (info.service === 'Obsidian Local REST API' && info.authenticated === false)
              resolve();
            else fail();
          } catch {
            fail();
          }
        });
      },
    );
    request.on('error', reject);
  });
}

// Probe without credentials, never follow redirects and never replay an MCP request.
export async function selectObsidianEndpoint(
  address: string,
  signal: AbortSignal,
  check = probe,
  certificate?: string,
  fingerprint?: string,
  skipVerification = false,
) {
  const automatic = address === 'auto';
  const endpoint = automatic ? obsidianMcpEndpoint : obsidianEndpoint(address);
  if (!endpoint) throw Error('obsidian_invalid_address');
  signal.throwIfAborted();
  try {
    await check(endpoint, signal, certificate, fingerprint, skipVerification);
    return new URL(endpoint);
  } catch (error) {
    signal.throwIfAborted();
    if (certificate || !automatic || (error as NodeJS.ErrnoException).code !== 'ECONNREFUSED')
      throw error;
    const fallback = 'http://127.0.0.1:27123/mcp/';
    await check(fallback, signal);
    return new URL(fallback);
  }
}
