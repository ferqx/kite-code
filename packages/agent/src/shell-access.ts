import type { ShellScope } from './shell-input';
import type { Json } from './storage/types';

export type ShellAccess = {
  network?: 'localhost' | 'public' | 'internet' | 'preview';
  write_paths?: string[];
};
export function accessSchema(windows: boolean) {
  return {
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    properties: {
      network: {
        enum: windows ? ['internet', 'preview'] : ['localhost', 'public', 'internet', 'preview'],
        description:
          'For static previews use cmd "kite preview dist" with network preview. Only dist, build, public or out. Optional --port 1024..65535. Open the returned URL. ' +
          (windows
            ? 'Request authorized network access, including local services.'
            : 'localhost connects to local services only. public uses an HTTPS proxy. internet requests broader access.'),
      },
      ...(!windows
        ? {
            write_paths: {
              type: 'array',
              minItems: 1,
              maxItems: 8,
              uniqueItems: true,
              items: { type: 'string', minLength: 2, maxLength: 4096 },
              description: 'Absolute new output paths under existing canonical directories.',
            },
          }
        : {}),
    },
  } as Json;
}

export function parseAccess(value: Json): ShellAccess | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => k !== 'network' && k !== 'write_paths')
  )
    return;
  const { network, write_paths } = value;
  if (
    network !== undefined &&
    network !== 'preview' &&
    network !== 'localhost' &&
    network !== 'public' &&
    network !== 'internet'
  )
    return;
  if (network === 'preview' && write_paths !== undefined) return;
  if (write_paths !== undefined) {
    if (
      !Array.isArray(write_paths) ||
      !write_paths.length ||
      write_paths.length > 8 ||
      new Set(write_paths).size !== write_paths.length ||
      write_paths.some(
        (p) =>
          typeof p !== 'string' ||
          !p.startsWith('/') ||
          p.length > 4096 ||
          /[\p{Cc}\p{Cf}*?[\]\\]/u.test(p) ||
          p
            .slice(1)
            .split('/')
            .some((part) => !part || part.startsWith('.')),
      )
    )
      return;
  }
  if (!network && !write_paths) return;
  return {
    ...(network ? { network } : {}),
    ...(write_paths ? { write_paths: write_paths as string[] } : {}),
  };
}

// This is the authorization ceiling, not a launch plan. Narrow capabilities
// must survive through dispatch even when two ceilings are identical.
export function accessScope(access: ShellAccess): ShellScope {
  return {
    filesystem: access.write_paths ? 'full_access' : 'workspace_write',
    network: access.network ? 'internet' : 'none',
  };
}
