import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { verifyNodeApiHeaders } from '../scripts/build-windows-access';

export function buildMacContextMenuDriver(root: string) {
  execFileSync(
    '/usr/bin/xcrun',
    [
      'clang',
      '-fobjc-arc',
      '-fblocks',
      '-bundle',
      '-undefined',
      'dynamic_lookup',
      '-framework',
      'AppKit',
      '-I',
      join(verifyNodeApiHeaders(), 'include'),
      join(import.meta.dir, 'macos-context-menu.m'),
      '-o',
      join(root, 'context-menu.node'),
    ],
    { timeout: 30_000 },
  );
}

export type MenuSnapshot = {
  label: string;
  nested: boolean;
  enabled: boolean;
  checked: boolean;
  hasIcon: boolean;
}[];
