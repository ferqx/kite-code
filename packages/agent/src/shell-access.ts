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
export function accessSchema(): Json {
  return {
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    properties: {
      network: {
        enum: ['local', 'public', 'internet'],
        description:
          'Use kite get http://127.0.0.1:PORT/path with local or kite get https://HOST/path with public for a single text GET without credentials, query or redirects. For an offline CJS transform use kite run task.cjs --get URL with the same scope. The host supplies one GET result as files.response. Unsupported scopes fail closed.',
      },
      service: {
        enum: ['preview', 'dev'],
        description:
          'Use kite preview dist for static files or kite dev dist for server.js handle(request) JSON routes under api/. For a Node HTTP server export server.cjs and use kite dev dist --node. Use dist, build, public or out with index.html. Optional --port 1024..65535. Alternatively use node server.js with service dev for a standalone Node HTTP handler at the workspace root (GET/HEAD, built-ins only). For an installed project use vite (JS/TS middleware, no HMR) or next dev (Next 15 Pages server rendering only, TypeScript required for TSX) with dev. Open the returned URL.',
      },
      read_paths: {
        ...paths,
        description:
          'For kite run task.py (isolated Python), kite run task.js (JS) or kite run task.cjs / node task.js (offline Node), workspace root or exact absolute txt/md/csv/json inputs provided as files[name].',
      },
      write_paths: {
        ...paths,
        description:
          'For kite run or a scoped standalone Node script, one new workspace root or exact absolute txt/md/csv file receives stdout. For native commands, request absolute new output paths.',
      },
    },
  };
}
export function compatibleAccessSchema(): Json {
  const schema = accessSchema() as { properties: Record<string, Json> };
  schema.properties.network = { enum: ['local', 'public', 'internet', 'preview', 'localhost'] };
  return schema;
}
export function absoluteAccessPath(path: string) {
  return process.platform === 'win32' ? /^[A-Za-z]:[\\/]/u.test(path) : path.startsWith('/');
}
function validPaths(value: Json | undefined): value is string[] | undefined {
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
          !(absoluteAccessPath(p) ? p.slice(process.platform === 'win32' ? 3 : 1) : p)
            .replaceAll('\\', '/')
            .split('/')
            .some((part) => !part || part.startsWith('.')),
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
  if (!validPaths(read_paths) || !validPaths(write_paths)) return;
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
