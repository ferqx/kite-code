import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isIP, type Socket } from 'node:net';
import { join } from 'node:path';
import { checkServerIdentity, connect, type DetailedPeerCertificate } from 'node:tls';
import { openProxyTunnel } from '@kite-ai/agent/web-fetch';
import type { AgentClient } from '@kite-ai/client';
import { obsidianEndpoint } from '@kite-ai/plugins/releases';
import { allowedMcpDestinationAddress } from './mcp-public-address';
import { proxyForNetworkPolicy, resolveNetworkPolicy } from './network-routing';
import { obsidianRoots } from './obsidian-endpoint';

export type McpTrustTarget = {
  storeId: string;
  serverId: string;
  kind: 'obsidian' | 'memos' | 'user';
  automatic?: boolean;
  endpoint: string;
};
export type McpTrustPrompt = {
  endpoint: string;
  issuer: string;
  fingerprint: string;
  changed: boolean;
};
export type McpTrustCheck = (target: McpTrustTarget, verify: () => void) => Promise<void>;
const untrusted = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
]);
// Only the paired host can change this preference. Source files cannot opt in.
export function skipMcpCertificateVerification(
  profile: string,
  storeId: string,
  enabled?: boolean,
) {
  const marker = 'skip-mcp-tls';
  const file = join(profile, 'mcp-tls-' + createHash('sha256').update(storeId).digest('hex'));
  if (enabled === true) {
    const tmp = file + '.' + randomUUID();
    writeFileSync(tmp, marker, { mode: 0o600, flag: 'wx' });
    try {
      renameSync(tmp, file);
    } catch (error) {
      unlinkSync(tmp);
      throw error;
    }
  } else if (enabled === false) {
    try {
      unlinkSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return (
    !!stat &&
    stat.isFile() &&
    stat.nlink === 1 &&
    stat.size === marker.length &&
    readFileSync(file, 'utf8') === marker
  );
}

// Electron's BoringSSL can report UNSPECIFIED for a private self-signed CA.
// Verify the local leaf and issuer signatures before offering confirmation.
// The subsequent authenticated connection still verifies the entire chain.
function localIssuer(peer: DetailedPeerCertificate) {
  const issuer = peer.issuerCertificate;
  if (!issuer) return false;
  const leaf = new X509Certificate(peer.raw),
    root = new X509Certificate(issuer.raw);
  return (
    root.subject === root.issuer &&
    root.verify(root.publicKey) &&
    (leaf.fingerprint256 === root.fingerprint256 ||
      (root.ca && leaf.issuer === root.subject && leaf.verify(root.publicKey))) &&
    Date.parse(root.validFrom) <= Date.now() &&
    Date.parse(root.validTo) >= Date.now()
  );
}
function pathFor(profile: string, target: McpTrustTarget) {
  const id = createHash('sha256')
    .update(JSON.stringify([target.storeId, target.kind, target.serverId, target.endpoint]))
    .digest('hex');
  return join(profile, 'mcp-trust-' + id + '.json');
}
export function readMcpTrust(profile: string, target: McpTrustTarget) {
  const file = pathFor(profile, target);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1 || info.size > 32768)
    throw Error('mcp_certificate_invalid');
  const { fingerprint, anchor } = JSON.parse(readFileSync(file, 'utf8'));
  if (
    typeof fingerprint !== 'string' ||
    !/^([A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(fingerprint) ||
    typeof anchor !== 'string'
  )
    throw Error('mcp_certificate_invalid');
  return { fingerprint, ca: new X509Certificate(anchor).toString() };
}
function publish(profile: string, target: McpTrustTarget, fingerprint: string, anchor: string) {
  const file = pathFor(profile, target),
    tmp = file + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify({ fingerprint, anchor }), { flag: 'wx', mode: 0o600 });
  try {
    renameSync(tmp, file);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
}

// This socket never carries an HTTP request, credential, or client certificate.
// A new, strictly verified socket is required for all application traffic.
async function inspect(
  url: URL,
  target: McpTrustTarget,
  signal: AbortSignal,
  client?: Pick<AgentClient, 'getConfiguration'>,
) {
  const local = target.kind === 'obsidian';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (
    !addresses.length ||
    addresses.length > 64 ||
    addresses.some((x) => !allowedMcpDestinationAddress(x.address, local))
  )
    throw Error('mcp_http_destination_denied');
  signal.throwIfAborted();
  const address = addresses[0]!.address;
  let proxy: string | undefined;
  if (!local) {
    if (!client) throw Error('mcp_http_network_policy_unavailable');
    const { raw } = await client.getConfiguration('user', { storeId: target.storeId, signal });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw Error('mcp_http_network_policy_unavailable');
    const network = raw.network;
    if (
      network !== undefined &&
      (!network ||
        typeof network !== 'object' ||
        Array.isArray(network) ||
        (network.proxy !== 'system' && network.proxy !== 'direct'))
    )
      throw Error('mcp_http_network_policy_unavailable');
    proxy = proxyForNetworkPolicy(await resolveNetworkPolicy(network?.proxy ?? 'system'), url);
  }
  let socket: Socket | undefined;
  signal.throwIfAborted();
  if (proxy) {
    const tunnel = new URL(url);
    tunnel.protocol = 'http:';
    tunnel.port = url.port || '443';
    socket = await openProxyTunnel(proxy, tunnel, address, signal);
  }
  if (signal.aborted) {
    socket?.destroy();
    signal.throwIfAborted();
  }
  return new Promise<{ peer: DetailedPeerCertificate; trusted: boolean }>((resolve, reject) => {
    const options = {
      ...(socket ? { socket } : { host: address, port: Number(url.port || 443) }),
      signal,
      servername: isIP(host) ? undefined : host,
      ca: local ? obsidianRoots() : undefined,
      rejectUnauthorized: false,
      checkServerIdentity: (_host: string, cert: import('node:tls').PeerCertificate) =>
        checkServerIdentity(host, cert),
    };
    const stream = connect(options);
    stream.once('error', reject);
    stream.once('secureConnect', () => {
      try {
        const peer = stream.getPeerCertificate(true);
        const leaf = new X509Certificate(peer.raw);
        if (
          checkServerIdentity(host, peer) ||
          Date.parse(leaf.validFrom) > Date.now() ||
          Date.parse(leaf.validTo) < Date.now() ||
          (!stream.authorized &&
            !untrusted.has(String(stream.authorizationError)) &&
            !(local && String(stream.authorizationError) === 'UNSPECIFIED' && localIssuer(peer)))
        )
          throw Error('mcp_certificate_invalid');
        resolve({ peer, trusted: stream.authorized });
      } catch (error) {
        reject(error);
      } finally {
        stream.destroy();
      }
    });
  });
}
export function createMcpTrustCheck(
  profile: string,
  confirm: (prompt: McpTrustPrompt) => Promise<boolean>,
  client?: Pick<AgentClient, 'getConfiguration'>,
): McpTrustCheck {
  return async (target, verify) => {
    const url = new URL(target.endpoint);
    if (url.protocol !== 'https:') return;
    const local = target.kind === 'obsidian';
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (local && obsidianEndpoint(url.href) !== url.href)
    )
      throw Error('mcp_certificate_invalid');
    verify();
    if (skipMcpCertificateVerification(profile, target.storeId)) return;
    const previous = readMcpTrust(profile, target);
    const signal = AbortSignal.timeout(5000);
    const deadline = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
    const result = await Promise.race([inspect(url, target, signal, client), deadline]).catch(
      (error) => {
        if (local && target.automatic && !previous && error.code === 'ECONNREFUSED') return;
        if (
          error.message === 'mcp_certificate_invalid' ||
          error.message === 'mcp_http_destination_denied'
        )
          throw error;
        throw Error(signal.aborted ? 'mcp_http_timeout' : 'mcp_http_request_failed');
      },
    );
    if (!result) return;
    const { peer, trusted } = result;
    verify();
    if (previous?.fingerprint === peer.fingerprint256 || (!previous && trusted)) return;
    let anchor = peer;
    for (let i = 0; i < 10 && anchor.issuerCertificate && anchor.issuerCertificate !== anchor; i++)
      anchor = anchor.issuerCertificate;
    const accepted = await confirm({
      endpoint: url.href,
      issuer: new X509Certificate(peer.raw).issuer.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 256),
      fingerprint: peer.fingerprint256,
      changed: !!previous,
    });
    verify();
    if (!accepted) throw Error('mcp_certificate_cancelled');
    if (readMcpTrust(profile, target)?.fingerprint !== previous?.fingerprint)
      throw Error('mcp_certificate_changed');
    publish(profile, target, peer.fingerprint256, new X509Certificate(anchor.raw).toString());
  };
}
