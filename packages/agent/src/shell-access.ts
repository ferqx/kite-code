import type { ShellScope } from './shell-input';
import type { Json } from './storage/types';

export type ShellAccess = {
  network?: 'localhost' | 'public' | 'internet' | 'preview';
  service?: 'preview' | 'dev';
  read_paths?: string[];
  write_paths?: string[];
};
const paths = {
  type: 'array',
  minItems: 1,
  maxItems: 8,
  uniqueItems: true,
  items: { type: 'string', minLength: 1, maxLength: 4096 },
};
// Historical Shell calls and internal Job snapshots retain their original bounds.
export function compatibleAccessSchema(): Json {
  return {
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    properties: {
      network: { enum: ['local', 'public', 'internet', 'preview', 'localhost'] },
      service: { enum: ['preview', 'dev'] },
      read_paths: paths,
      write_paths: paths,
    },
  };
}
export function absoluteAccessPath(path: string) {
  return process.platform === 'win32' ? /^[A-Za-z]:[\\/]/u.test(path) : path.startsWith('/');
}
export function workingTextPath(name: string) {
  return /^\.kite-inputs\/[a-f0-9]{64}\/input-[\p{L}\p{N}_ .-]+\.(?:txt|md|csv|json)$/u.test(name);
}
function validPaths(value: Json | undefined, read = false): value is string[] | undefined {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length > 0 &&
      value.length <= 8 &&
      new Set(value).size === value.length &&
      value.every(
        (p) =>
          typeof p === 'string' &&
          p.length > 0 &&
          p.length <= 4096 &&
          !/[\p{Cc}\p{Cf}*?[\]]/u.test(p) &&
          (!p.includes('\\') || (process.platform === 'win32' && absoluteAccessPath(p))) &&
          ((read && workingTextPath(p)) ||
            !(absoluteAccessPath(p) ? p.slice(process.platform === 'win32' ? 3 : 1) : p)
              .replaceAll('\\', '/')
              .split('/')
              .some((part) => !part || part.startsWith('.'))),
      ))
  );
}
export function parseAccess(value: Json): ShellAccess | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Object.keys(value).length ||
    Object.keys(value).some((k) => !['network', 'service', 'read_paths', 'write_paths'].includes(k))
  )
    return;
  const { service, read_paths, write_paths } = value;
  if (!validPaths(read_paths, true) || !validPaths(write_paths)) return;
  const network = value.network === 'local' ? 'localhost' : value.network;
  if (service !== undefined) {
    if (
      (service !== 'preview' && service !== 'dev') ||
      network !== undefined ||
      read_paths ||
      write_paths
    )
      return;
    return { service };
  }
  if (
    network !== undefined &&
    network !== 'localhost' &&
    network !== 'public' &&
    network !== 'internet' &&
    network !== 'preview'
  )
    return;
  if (network === 'preview' && (read_paths || write_paths)) return;
  return {
    ...(network ? { network } : {}),
    ...(read_paths ? { read_paths } : {}),
    ...(write_paths ? { write_paths } : {}),
  };
}
export function accessScope(access: ShellAccess): ShellScope {
  return {
    filesystem: access.write_paths?.some(absoluteAccessPath) ? 'full_access' : 'workspace_write',
    network: access.service || access.network ? 'internet' : 'none',
  };
}
