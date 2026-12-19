import { X509Certificate } from 'node:crypto';
// Only a single public DER certificate, scoped to the admitted HTTPS endpoint.
// Node still verifies the host name, certificate dates and chain.
export function serviceCertificate(encoded: string | undefined, url: URL) {
  if (encoded === undefined) return;
  try {
    if (url.protocol === 'https:' && encoded.length <= 8192) {
      const certificate = new X509Certificate(Buffer.from(encoded, 'base64'));
      if (certificate.raw.toString('base64') === encoded) return certificate.toString();
    }
  } catch {}
  throw Error('mcp_certificate_invalid');
}
