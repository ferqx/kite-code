import { isIP } from 'node:net';

export function publicAddress(address: string, loopback: boolean) {
  if (isIP(address) === 4) {
    const parts = address.split('.').map(Number);
    const n = (parts[0]! * 2 ** 24 + parts[1]! * 2 ** 16 + parts[2]! * 256 + parts[3]!) >>> 0;
    const inRange = (base: number, bits: number) =>
      Math.floor(n / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits));
    if (inRange(0x7f000000, 8)) return loopback;
    return ![
      [0, 8],
      [0x0a000000, 8],
      [0x64400000, 10],
      [0xa9fe0000, 16],
      [0xac100000, 12],
      [0xc0000000, 24],
      [0xc0000200, 24],
      [0xc0586300, 24],
      [0xc0a80000, 16],
      [0xc6120000, 15],
      [0xc6336400, 24],
      [0xcb007100, 24],
      [0xe0000000, 3],
    ].some(([base, bits]) => inRange(base!, bits!));
  }
  if (isIP(address) === 6) {
    if (address.includes('%')) return false;
    const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1).toLowerCase();
    if (canonical === '::1') return loopback;
    // Reject mapped IPv4, transition, link-local, metadata, special-use and non-global ranges.
    return (
      /^[23][0-9a-f]{3}:/.test(canonical) &&
      !/^2002:|^2001:(?:[0-9a-f]{0,2}:|1[0-9a-f]{2}:|db8:)|^3fff:[0-9a-f]{0,3}:/.test(canonical)
    );
  }
  return false;
}
