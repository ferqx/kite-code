import type { Pointer } from './native-ffi';

/** These functions query the original HANDLE, never a name or inherited parent ACL. */
export const windowsSecurityDescriptorSymbols = {
  GetKernelObjectSecurity: { args: ['u64', 'u32', 'ptr', 'u32', 'ptr'], returns: 'bool' },
  GetSecurityDescriptorOwner: { args: ['ptr', 'ptr', 'ptr'], returns: 'bool' },
  GetSecurityDescriptorDacl: { args: ['ptr', 'ptr', 'ptr', 'ptr'], returns: 'bool' },
} as const;

interface ReaderApi {
  GetKernelObjectSecurity(
    handle: bigint | number,
    flags: number,
    bytes: Pointer,
    length: number,
    needed: Pointer,
  ): boolean;
  GetSecurityDescriptorOwner(descriptor: Pointer, owner: Pointer, defaulted: Pointer): boolean;
  GetSecurityDescriptorDacl(
    descriptor: Pointer,
    present: Pointer,
    dacl: Pointer,
    defaulted: Pointer,
  ): boolean;
}

/** Synchronous scratch storage belongs to this reader; the next read replaces its pointers. */
export function windowsSecurityDescriptorReader(
  api: ReaderApi,
  ptr: (bytes: Uint8Array | Uint32Array | BigUint64Array) => Pointer,
  fail: () => never,
) {
  // A self-relative owner + DACL fits in this bound (ACL size itself is a USHORT).
  // An unsupported larger descriptor fails closed; no partial descriptor is consumed.
  const bytes = new Uint8Array(new ArrayBuffer(131072));
  const results = new ArrayBuffer(32);
  const addresses = new BigUint64Array(results, 0, 2),
    flags = new Uint32Array(results, 16, 3);
  const descriptor = ptr(bytes),
    ownerAddress = ptr(addresses.subarray(0, 1)),
    daclAddress = ptr(addresses.subarray(1)),
    neededAddress = ptr(flags.subarray(0, 1)),
    presentAddress = ptr(flags.subarray(1, 2)),
    defaultedAddress = ptr(flags.subarray(2));
  return (handle: bigint | number) => {
    if (
      !api.GetKernelObjectSecurity(handle, 5, descriptor, bytes.length, neededAddress) ||
      flags[0]! < 20 ||
      flags[0]! > bytes.length ||
      !api.GetSecurityDescriptorOwner(descriptor, ownerAddress, defaultedAddress) ||
      !api.GetSecurityDescriptorDacl(descriptor, presentAddress, daclAddress, defaultedAddress) ||
      !flags[1] ||
      !addresses[0] ||
      !addresses[1]
    )
      fail();
    // Keep the backing storage live while the caller consumes the returned descriptor.
    return { bytes, descriptor, owner: addresses[0]!, dacl: addresses[1]! };
  };
}
