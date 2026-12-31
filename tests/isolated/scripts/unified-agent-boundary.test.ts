import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { checkUnifiedAgentBoundary } from '../../../scripts/check-unified-agent-boundary';

const roots: string[] = [];
function fixture(sources: Record<string, string>): string {
  const root = mkdtempSync(resolve(tmpdir(), 'kite-unified-boundary-'));
  roots.push(root);
  for (const [path, content] of Object.entries(sources)) {
    const file = resolve(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  for (const [name, path] of Object.entries({
    ai: 'packages/ai',
    office: 'packages/office',
    agent: 'packages/agent',
    client: 'packages/client',
    i18n: 'packages/i18n',
    ui: 'packages/ui',
    service: 'apps/service',
    cli: 'apps/cli',
    desktop: 'apps/desktop',
    web: 'apps/web',
  })) {
    if (
      !Object.keys(sources).some((file) => file.startsWith(`${path}/src/`)) ||
      sources[`${path}/package.json`]
    )
      continue;
    const exports: Record<string, string> = {};
    for (const file of Object.keys(sources).filter((file) => file.startsWith(`${path}/src/`))) {
      const subpath = file.slice(`${path}/src/`.length).replace(/\.tsx?$/, '');
      exports[subpath === 'index' ? '.' : `./${subpath}`] =
        `./src/${file.slice(`${path}/src/`.length)}`;
    }
    writeFileSync(
      resolve(root, path, 'package.json'),
      JSON.stringify({ name: `@kite-ai/${name}`, exports }),
    );
  }
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('resolution caches observe missing, changed and removed files and changed manifests on the next check', () => {
  const root = fixture({
    'apps/desktop/src/index.ts': 'export * from "@kite-ai/ui";',
    'packages/ui/src/index.ts': 'export {};',
    'packages/ui/private/blocked.ts': 'import "node:fs";',
    'packages/ui/package.json': JSON.stringify({
      name: '@kite-ai/ui',
      exports: { '.': './private/entry.ts' },
    }),
  });
  const unresolved = () =>
    checkUnifiedAgentBoundary(root).violations.some(
      (item) => item.rule === 'target-unresolved-workspace-export',
    );
  expect(unresolved()).toBe(true);
  const entry = resolve(root, 'packages/ui/private/entry.ts');
  writeFileSync(entry, 'import "node:fs";');
  expect(
    checkUnifiedAgentBoundary(root).violations.some(
      (item) => item.rule === 'portable-dependency' && item.file.endsWith('private/entry.ts'),
    ),
  ).toBe(true);
  writeFileSync(entry, 'export {};');
  expect(checkUnifiedAgentBoundary(root).violations).toEqual([]);
  rmSync(entry);
  expect(unresolved()).toBe(true);
  writeFileSync(entry, 'export {};');
  const manifest = resolve(root, 'packages/ui/package.json');
  writeFileSync(
    manifest,
    JSON.stringify({
      name: '@kite-ai/ui',
      exports: { '.': { types: './private/entry.ts', default: './private/blocked.ts' } },
    }),
  );
  expect(
    checkUnifiedAgentBoundary(root).violations.some(
      (item) => item.rule === 'portable-dependency' && item.file.endsWith('private/blocked.ts'),
    ),
  ).toBe(true);
  writeFileSync(manifest, '{');
  expect(unresolved()).toBe(true);
  writeFileSync(
    manifest,
    JSON.stringify({ name: '@kite-ai/ui', exports: { '.': './private/entry.ts' } }),
  );
  expect(checkUnifiedAgentBoundary(root).violations).toEqual([]);
});

test('resolution caches refresh directory links without accepting outside or legacy stylesheet targets', () => {
  const outside = fixture({ 'style.css': '.page { color: black; }' });
  const root = fixture({
    'apps/desktop/src/index.ts': 'import "@kite-ai/ui/asset.css";',
    'packages/ui/src/index.ts': 'export {};',
    'packages/ui/assets/style.css': '.page { color: black; }',
    'packages/kite-client-ui/assets/style.css': '.page { color: black; }',
    'packages/ui/package.json': JSON.stringify({
      name: '@kite-ai/ui',
      exports: { './asset.css': './linked/style.css' },
    }),
  });
  const link = resolve(root, 'packages/ui/linked');
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(outside, link, kind);
  try {
    expect(
      checkUnifiedAgentBoundary(root).violations.some(
        (item) => item.rule === 'target-unresolved-workspace-export',
      ),
    ).toBe(true);
    unlinkSync(link);
    symlinkSync(resolve(root, 'packages/ui/assets'), link, kind);
    expect(checkUnifiedAgentBoundary(root).violations).toEqual([]);
    unlinkSync(link);
    symlinkSync(resolve(root, 'packages/kite-client-ui/assets'), link, kind);
    expect(
      checkUnifiedAgentBoundary(root).violations.some(
        (item) => item.rule === 'target-no-legacy-engine',
      ),
    ).toBe(true);
  } finally {
    unlinkSync(link);
  }
});

test('Agent permission closure rejects Service through barrels and every public export branch', () => {
  const root = fixture({
    'packages/agent/src/permissions/index.ts': 'export * from "../permission-barrel";',
    'packages/agent/src/permission-barrel.ts':
      'type Host = import("@kite-ai/service/paired").Host;',
    'apps/service/package.json': JSON.stringify({
      name: '@kite-ai/service',
      exports: {
        './paired': { types: './private/types.ts', default: './private/runtime.ts' },
      },
    }),
    'apps/service/private/types.ts': 'export interface Host {}',
    'apps/service/private/runtime.ts': 'export const Host = true;',
  });
  expect(
    checkUnifiedAgentBoundary(root).violations.some(
      (item) =>
        item.rule === 'permissions-dependency' && item.file.endsWith('permission-barrel.ts'),
    ),
  ).toBe(true);
  writeFileSync(
    resolve(root, 'packages/agent/src/permission-barrel.ts'),
    'export * from "./paired";',
  );
  writeFileSync(
    resolve(root, 'packages/agent/src/paired.ts'),
    'export * from "../../../apps/service/private/runtime";',
  );
  expect(
    checkUnifiedAgentBoundary(root).violations.some(
      (item) => item.rule === 'permissions-dependency' && item.file.endsWith('paired.ts'),
    ),
  ).toBe(true);
  writeFileSync(
    resolve(root, 'packages/agent/src/permission-barrel.ts'),
    'export * from "@kite-ai/agent/paired";',
  );
  writeFileSync(
    resolve(root, 'packages/agent/package.json'),
    JSON.stringify({
      name: '@kite-ai/agent',
      exports: {
        './paired': {
          types: './src/paired.ts',
          default: './private/paired.ts',
        },
      },
    }),
  );
  writeFileSync(resolve(root, 'packages/agent/src/paired.ts'), 'export interface Host {}');
  mkdirSync(resolve(root, 'packages/agent/private'), { recursive: true });
  writeFileSync(
    resolve(root, 'packages/agent/private/paired.ts'),
    'export * from "../../../apps/service/private/runtime";',
  );
  expect(
    checkUnifiedAgentBoundary(root).violations.some(
      (item) => item.rule === 'permissions-dependency' && item.file.endsWith('private/paired.ts'),
    ),
  ).toBe(true);
});

test('Service assembly permits Agent permission factories but rejects parser ownership through a barrel', () => {
  const root = fixture({
    'apps/service/src/configuration.ts':
      'import { createPermissionPolicy } from "@kite-ai/agent/permissions"; createPermissionPolicy({});',
    'packages/agent/package.json': JSON.stringify({
      name: '@kite-ai/agent',
      exports: { './permissions': './src/permissions/index.ts' },
    }),
    'packages/agent/src/permissions/index.ts':
      'import { Parser } from "web-tree-sitter"; export function createPermissionPolicy() {}',
  });
  expect(checkUnifiedAgentBoundary(root).violations).toEqual([]);
  writeFileSync(
    resolve(root, 'apps/service/src/configuration.ts'),
    'export * from "../../../shared/parser";',
  );
  mkdirSync(resolve(root, 'shared'), { recursive: true });
  for (const source of [
    'export * from "web-tree-sitter";',
    'const grammar = require("tree-sitter-bash/package.json");',
  ]) {
    writeFileSync(resolve(root, 'shared/parser.ts'), source);
    expect(
      checkUnifiedAgentBoundary(root).violations.some(
        (item) => item.rule === 'service-assembly-dependency' && item.file === 'shared/parser.ts',
      ),
    ).toBe(true);
  }
});

test('Service cannot redeclare retired permission factories or accepted Shell scope interpreters', () => {
  for (const source of [
    'export function createPermissionPolicy() {}',
    'export const createShellCommandPolicy = () => {};',
    'export function createShellConfiguration() {}',
    'function hostExecutionScope() {}',
    'const hostFilesystemScope = () => {};',
    'export function createDefaultAfterTurnPolicy() {}',
    'export const createPlanningPermissionPolicy = () => {};',
    'export function createPlanningPermissionCeiling() {}',
  ]) {
    const root = fixture({ 'apps/service/src/permissions.ts': source });
    expect(
      checkUnifiedAgentBoundary(root).violations.some(
        (item) => item.rule === 'service-no-permission-implementation',
      ),
    ).toBe(true);
  }
});

test('absent target source and legacy retirement remain pending', () => {
  const root = fixture({ 'packages/runtime-host/src/index.ts': 'export class OldHost {}' });
  const report = checkUnifiedAgentBoundary(root);
  expect(report.violations).toEqual([]);
  expect(report.pending).toContain('client: no target source to check');
  expect(report.pending).toContain('loop: no target source to check');
  expect(report.legacyRetirement).toBe('pending');
});

test('portable contracts and loop storage port are permitted', () => {
  const root = fixture({
    'packages/ai/src/index.ts': 'export interface ModelAdapter {}',
    'packages/agent/src/loop.ts':
      'import type { ModelAdapter } from "@kite-ai/ai"; import type { Store } from "./storage/port";',
    'packages/agent/src/storage/port.ts': 'export interface Store {}',
    'packages/client/src/index.ts': 'export const request = () => fetch("http://localhost");',
    'packages/ui/src/index.ts': 'import type { View } from "@kite-ai/client";',
  });
  expect(checkUnifiedAgentBoundary(root).violations).toEqual([]);
});

test('shared cyclic dependencies retain entry-specific policies and are reread by the next check', () => {
  const root = fixture({
    'packages/client/src/a.ts': 'export * from "./shared";',
    'packages/client/src/b.ts': 'export * from "./shared";',
    'packages/client/src/shared.ts': 'export * from "./cycle";',
    'packages/client/src/cycle.ts':
      'export * from "./shared";\nimport "node:fs";\nimport "node:process";',
    'apps/cli/src/index.ts': 'import "@kite-ai/client/a";',
  });
  const report = checkUnifiedAgentBoundary(root);
  expect(report.violations.map(({ file, line, rule }) => ({ file, line, rule }))).toEqual([
    {
      file: 'packages/client/src/cycle.ts',
      line: 2,
      rule: 'portable-dependency',
    },
    {
      file: 'packages/client/src/cycle.ts',
      line: 3,
      rule: 'portable-dependency',
    },
  ]);
  expect(report.violations[0]!.detail.replaceAll('\\', '/')).toBe(
    'node:fs (from apps/cli/src/index.ts)',
  );
  expect(report.violations[1]!.detail.replaceAll('\\', '/')).toMatch(
    /^node:process \(from packages\/client\/src\/(?:a|b|shared|cycle)\.ts\)$/,
  );
  writeFileSync(resolve(root, 'packages/client/src/cycle.ts'), 'export * from "./shared";');
  expect(checkUnifiedAgentBoundary(root).violations).toEqual([]);
});

test('loop cannot reach concrete SQL, HTTP or tool implementation through barrels', () => {
  for (const forbidden of ['bun:sqlite', 'hono', '../tools/shell']) {
    const root = fixture({
      'packages/agent/src/loop.ts': 'export * from "./execution/barrel";',
      'packages/agent/src/execution/barrel.ts': `export * from ${JSON.stringify(forbidden)};`,
      'packages/agent/src/tools/shell.ts': 'export const shell = true;',
    });
    const report = checkUnifiedAgentBoundary(root);
    expect(report.violations.some((item) => item.rule === 'loop-dependency')).toBe(true);
  }
});

test('dynamic imports, require and type imports cannot bypass ai or portable boundaries', () => {
  const root = fixture({
    'packages/ai/src/index.ts': 'type Session = import("@kite-ai/agent").Session;',
    'packages/client/src/index.ts': 'const module = import("./barrel");',
    'packages/client/src/barrel.ts': 'const sqlite = require("bun:sqlite");',
    'packages/ui/src/index.ts': 'export type { Runtime } from "@kite-ai/agent";',
  });
  const report = checkUnifiedAgentBoundary(root);
  expect(report.violations.some((item) => item.rule === 'ai-dependency')).toBe(true);
  expect(report.violations.filter((item) => item.rule === 'portable-dependency')).toHaveLength(2);
});

test('target code cannot import old engine or introduce business classes or whole State', () => {
  const root = fixture({
    'packages/agent/src/runtime.ts':
      'import { Host } from "@kite-ai/runtime-host"; export class CodingAgent {}',
    'packages/agent/src/session/control.ts': 'export type State = AgentState;',
    'packages/agent/src/loop.ts': 'const name = "shell_execute";',
  });
  const report = checkUnifiedAgentBoundary(root);
  expect(report.violations.some((item) => item.rule === 'target-no-legacy-engine')).toBe(true);
  expect(
    report.violations.filter((item) => item.rule === 'core-no-business-branch-or-whole-state'),
  ).toHaveLength(3);
});

test('CLI returns a failure exit code for an actual violating fixture', async () => {
  const root = fixture({
    'packages/client/src/index.ts': 'import { Database } from "bun:sqlite";',
  });
  const process = Bun.spawn(
    [
      Bun.which('bun')!,
      resolve(import.meta.dir, '../../../scripts/check-unified-agent-boundary.ts'),
      root,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const [exitCode, error] = await Promise.all([
    process.exited,
    new Response(process.stderr).text(),
  ]);
  expect(exitCode).toBe(1);
  expect(error).toContain('portable-dependency');
});

test('thin CLI SIGINT, Desktop UI and Web browser client stay portable', () => {
  const root = fixture({
    'apps/cli/src/index.ts':
      'import process from "node:process"; import type { AgentClient } from "@kite-ai/client"; process.on("SIGINT", () => {});',
    'apps/desktop/src/index.tsx': 'export { PublicViewCard } from "@kite-ai/ui";',
    'packages/ui/src/index.ts': 'export const PublicViewCard = true;',
    'packages/client/src/index.ts': 'export interface AgentClient {}',
    'apps/web/src/index.ts': 'export { BrowserClient } from "@kite-ai/client/browser";',
    'packages/client/src/browser.ts': 'export interface BrowserClient {}',
  });
  const report = checkUnifiedAgentBoundary(root);
  expect(report.violations).toEqual([]);
  expect(report.checked).toContain('cli: 1 source files');
  expect(report.checked).toContain('desktop: 1 source files');
  expect(report.checked).toContain('web: 1 source files');
});

test('thin app closure rejects server, native, model and old engine through external barrels and import forms', () => {
  for (const [entry, forbidden] of [
    ['apps/cli/src/index.ts', 'export type Runtime = import("@kite-ai/agent").Runtime;'],
    ['apps/desktop/src/index.ts', 'const model = import("@kite-ai/ai/sdk");'],
    ['apps/cli/src/index.ts', 'export * from "bun:sqlite";'],
    ['apps/cli/src/index.ts', 'export * from "@kite-ai/kite-service";'],
    ['apps/desktop/src/index.ts', 'const native = require("node:child_process");'],
    ['apps/cli/src/index.ts', 'export * from "@kite-ai/runtime-host";'],
    ['apps/desktop/src/index.ts', 'export * from "../apps/service/src/index";'],
    ['apps/desktop/src/index.ts', 'const name = "@kite-ai/agent"; import(name);'],
    ['apps/web/src/index.ts', 'export type Runtime = import("@kite-ai/agent").Runtime;'],
    ['apps/web/src/index.ts', 'export * from "@kite-ai/service/development-web";'],
    ['apps/web/src/index.ts', 'const native = require("node:fs");'],
  ] as const) {
    const root = fixture({
      [entry]: 'export * from "../../../shared/barrel";',
      'shared/barrel.ts': forbidden,
      'apps/service/src/index.ts': 'export const server = true;',
    });
    const report = checkUnifiedAgentBoundary(root);
    expect(report.violations.length).toBeGreaterThan(0);
    expect(
      report.violations.some(
        (item) => item.rule === 'portable-dependency' || item.rule === 'target-no-legacy-engine',
      ),
    ).toBe(true);
  }
});

test('portable UI cannot import CLI-only process builtin', () => {
  const root = fixture({ 'packages/ui/src/index.ts': 'import process from "node:process";' });
  expect(
    checkUnifiedAgentBoundary(root).violations.some((item) => item.rule === 'portable-dependency'),
  ).toBe(true);
});

test('actual checker CLI rejects a thin-app dynamic model dependency behind a barrel', async () => {
  const root = fixture({
    'apps/desktop/src/index.ts': 'export * from "./bridge";',
    'apps/desktop/src/bridge.ts': 'const model = import("@kite-ai/ai");',
  });
  const child = Bun.spawn(
    [
      Bun.which('bun')!,
      resolve(import.meta.dir, '../../../scripts/check-unified-agent-boundary.ts'),
      root,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const [exitCode, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(exitCode).toBe(1);
  expect(error).toContain('portable-dependency');
  expect(error).toContain('apps/desktop/src/bridge.ts');
});

test('trusted Service, CLI host, Electron and formal wrappers permit IO but reject complete old carrier set through barrels', () => {
  for (const entry of [
    'apps/service/src/main.ts',
    'apps/cli/host/main.ts',
    'apps/desktop/electron/main.ts',
    'scripts/release/source-terminal.ts',
    'scripts/development/ensure-web.ts',
  ]) {
    const clean = fixture({
      [entry]: 'import fs from "node:fs"; import {Database} from "bun:sqlite";',
    });
    expect(checkUnifiedAgentBoundary(clean).violations).toEqual([]);
    for (const name of [
      'agent-api-contract',
      'agent-api-client',
      'agent-kernel',
      'builtin-runtime',
      'runtime-host',
      'runtime-storage-sqlite',
      'runtime-protocol',
      'runtime-client',
      'runtime-contract',
      'runtime-server',
      'runtime-spi',
      'kite-app-contract',
      'kite-local-runtime',
      'kite-client-ui',
      'kite-cli',
      'kite-service',
      'kite-web',
      'kite-desktop',
    ]) {
      const root = fixture({
        [entry]: `export * from "${'../'.repeat(entry.split('/').length - 1)}shared/barrel";`,
        'shared/barrel.ts': `type Old=import("@kite-ai/${name}").Old;`,
      });
      expect(
        checkUnifiedAgentBoundary(root).violations.some(
          (v) => v.rule === 'target-no-legacy-engine',
        ),
      ).toBe(true);
    }
  }
});
test('actual manifest public exports are followed without subpath guessing and forged or computed imports reject', () => {
  const root = fixture({
    'apps/service/src/index.ts': 'export * from "@kite-ai/service/paired";',
    'apps/service/package.json': JSON.stringify({
      name: '@kite-ai/service',
      exports: { '.': './src/index.ts', './paired': './private/admission.ts' },
    }),
    'apps/service/private/admission.ts':
      'export * from "../../../packages/runtime-host/src/index";',
    'packages/runtime-host/src/index.ts': 'export const old=true;',
  });
  expect(
    checkUnifiedAgentBoundary(root).violations.some(
      (v) => v.file === 'apps/service/private/admission.ts' && v.rule === 'target-no-legacy-engine',
    ),
  ).toBe(true);
  const unresolved = fixture({
    'apps/cli/host/main.ts': 'import "@kite-ai/service/paired";',
    'apps/service/package.json': JSON.stringify({
      name: '@kite-ai/service',
      exports: { '.': './src/index.ts' },
    }),
    'apps/service/src/index.ts': 'export {};',
  });
  expect(
    checkUnifiedAgentBoundary(unresolved).violations.some(
      (v) => v.rule === 'target-unresolved-workspace-export',
    ),
  ).toBe(true);
  const computed = fixture({ 'apps/cli/host/main.ts': 'const x="node:fs";import(x);' });
  expect(
    checkUnifiedAgentBoundary(computed).violations.some((v) => v.rule === 'host-dependency'),
  ).toBe(true);
  const absolute = fixture({
    'apps/desktop/electron/main.ts': 'export * from "./bridge";',
    'apps/kite-service/src/index.ts': 'export const old=true;',
  });
  writeFileSync(
    resolve(absolute, 'apps/desktop/electron/bridge.ts'),
    `const old=require(${JSON.stringify(resolve(absolute, 'apps/kite-service/src/index.ts'))});`,
  );
  expect(
    checkUnifiedAgentBoundary(absolute).violations.some(
      (v) => v.rule === 'target-no-legacy-engine',
    ),
  ).toBe(true);
});

test('conditional public exports inspect actual runtime branch as well as type branch', () => {
  const root = fixture({
    'apps/cli/host/main.ts': 'import "@kite-ai/service/paired";',
    'apps/service/package.json': JSON.stringify({
      name: '@kite-ai/service',
      exports: {
        '.': './src/index.ts',
        './paired': { types: './src/types.ts', default: './private/runtime.ts' },
      },
    }),
    'apps/service/src/index.ts': 'export {};',
    'apps/service/src/types.ts': 'export interface Paired {}',
    'apps/service/private/runtime.ts': 'export * from "@kite-ai/agent-api-client";',
  });
  expect(
    checkUnifiedAgentBoundary(root).violations.some(
      (v) => v.file === 'apps/service/private/runtime.ts' && v.rule === 'target-no-legacy-engine',
    ),
  ).toBe(true);
});

test('declared existing stylesheet exports are assets and do not hide source dependencies', () => {
  const root = fixture({
    'apps/desktop/src/index.ts':
      'import "@kite-ai/ui/desktop/style.css"; export { Page } from "@kite-ai/ui";',
    'packages/ui/src/index.ts': 'export const Page = true;',
    'packages/ui/src/desktop/style.css': '.page { color: black; }',
    'packages/ui/private/control.ts': 'import fs from "node:fs";',
    'packages/ui/package.json': JSON.stringify({
      name: '@kite-ai/ui',
      exports: { '.': './src/index.ts', './desktop/style.css': './src/desktop/style.css' },
    }),
  });
  expect(checkUnifiedAgentBoundary(root).violations).toEqual([]);
  writeFileSync(resolve(root, 'packages/ui/src/index.ts'), 'import fs from "node:fs";');
  expect(
    checkUnifiedAgentBoundary(root).violations.some(
      (v) => v.file === 'packages/ui/src/index.ts' && v.rule === 'portable-dependency',
    ),
  ).toBe(true);
  writeFileSync(resolve(root, 'packages/ui/src/index.ts'), 'export const Page = true;');
  writeFileSync(
    resolve(root, 'packages/ui/package.json'),
    JSON.stringify({
      name: '@kite-ai/ui',
      exports: { '.': './src/index.ts', './desktop/style.css': './private/control.ts' },
    }),
  );
  expect(
    checkUnifiedAgentBoundary(root).violations.some(
      (v) => v.file === 'packages/ui/private/control.ts' && v.rule === 'portable-dependency',
    ),
  ).toBe(true);
});

test('stylesheet exports still require the exact declaration and a real repository asset', () => {
  for (const target of [undefined, './src/missing.css', '../../outside.css', './src/picture.png']) {
    const root = fixture({
      'apps/desktop/src/index.ts': 'import "@kite-ai/ui/desktop/style.css";',
      'packages/ui/package.json': JSON.stringify({
        name: '@kite-ai/ui',
        exports: target ? { './desktop/style.css': target } : {},
      }),
      'packages/ui/src/missing.css.ts': 'export {};',
      'packages/ui/src/picture.png': 'asset',
      'outside.css': '.page { color: black; }',
    });
    expect(
      checkUnifiedAgentBoundary(root).violations.some(
        (v) => v.rule === 'target-unresolved-workspace-export',
      ),
    ).toBe(true);
  }
  const directory = fixture({
    'apps/desktop/src/index.ts': 'import "@kite-ai/ui/desktop/style.css";',
    'packages/ui/package.json': JSON.stringify({
      name: '@kite-ai/ui',
      exports: { './desktop/style.css': './src/style.css' },
    }),
    'packages/ui/src/style.css/placeholder': 'directory is not an asset',
  });
  expect(
    checkUnifiedAgentBoundary(directory).violations.some(
      (v) => v.rule === 'target-unresolved-workspace-export',
    ),
  ).toBe(true);
  const outside = fixture({ 'style.css': '.page { color: black; }' });
  const root = fixture({
    'apps/desktop/src/index.ts': 'import "@kite-ai/ui/desktop/style.css";',
    'packages/ui/package.json': JSON.stringify({
      name: '@kite-ai/ui',
      exports: { './desktop/style.css': './src/style.css' },
    }),
    'packages/ui/src/index.ts': 'export {};',
  });
  symlinkSync(resolve(outside, 'style.css'), resolve(root, 'packages/ui/src/style.css'));
  expect(
    checkUnifiedAgentBoundary(root).violations.some(
      (v) => v.rule === 'target-unresolved-workspace-export',
    ),
  ).toBe(true);
  const legacyRoot = fixture({
    'apps/desktop/src/index.ts': 'import "@kite-ai/ui/desktop/style.css";',
    'packages/ui/package.json': JSON.stringify({
      name: '@kite-ai/ui',
      exports: { './desktop/style.css': './src/style.css' },
    }),
    'packages/ui/src/index.ts': 'export {};',
    'packages/kite-client-ui/src/style.css': '.page { color: black; }',
  });
  symlinkSync(
    resolve(legacyRoot, 'packages/kite-client-ui/src/style.css'),
    resolve(legacyRoot, 'packages/ui/src/style.css'),
  );
  expect(
    checkUnifiedAgentBoundary(legacyRoot).violations.some(
      (v) => v.rule === 'target-no-legacy-engine',
    ),
  ).toBe(true);
});

test('standard and Native fixed frontdoors plus caller-supplied build roots cannot hide a legacy barrel', () => {
  for (const entry of [
    'standard-cli',
    'standard-tui',
    'native-cli',
    'native-tui',
    'registered-entry',
  ]) {
    const root = fixture({
      [`scripts/release/entrypoints/${entry}.ts`]: 'export * from "../bridge";',
      'scripts/release/bridge.ts': 'export * from "../../packages/runtime-host/src/index";',
      'packages/runtime-host/src/index.ts': 'export {};',
    });
    expect(
      checkUnifiedAgentBoundary(root).violations.some((v) => v.rule === 'target-no-legacy-engine'),
    ).toBe(true);
  }
  const root = fixture({
    'scripts/build-custom.ts': 'export * from "../packages/runtime-host/src/index";',
    'packages/runtime-host/src/index.ts': 'export {};',
  });
  expect(
    checkUnifiedAgentBoundary(root, ['scripts/build-custom.ts']).violations.some(
      (v) => v.rule === 'target-no-legacy-engine',
    ),
  ).toBe(true);
});

test('an explicit UI builder owns IO while UI source cannot import its IO or a legacy builder', () => {
  const root = fixture({
    'packages/ui/src/index.ts': 'export const Page = true;',
    'packages/ui/scripts/build-desktop.ts':
      'import fs from "node:fs/promises"; import path from "node:path";',
  });
  const entrypoints = ['packages/ui/scripts/build-desktop.ts'];
  expect(checkUnifiedAgentBoundary(root, entrypoints).violations).toEqual([]);
  writeFileSync(
    resolve(root, 'packages/ui/src/index.ts'),
    'export * from "../scripts/build-desktop";',
  );
  expect(
    checkUnifiedAgentBoundary(root, entrypoints).violations.filter(
      (v) => v.rule === 'portable-dependency',
    ),
  ).toHaveLength(2);
  writeFileSync(
    resolve(root, 'packages/ui/scripts/build-desktop.ts'),
    'export * from "@kite-ai/kite-client-ui";',
  );
  expect(
    checkUnifiedAgentBoundary(root, entrypoints).violations.some(
      (v) => v.rule === 'target-no-legacy-engine',
    ),
  ).toBe(true);
});

test('desktop translation resources stay independent of UI and platform runtimes', () => {
  const root = fixture({
    'packages/i18n/src/index.ts': 'export * from "./locale";',
    'packages/i18n/src/locale.ts':
      'import "react"; import "electron"; import "../../ui/src/index";',
    'packages/ui/src/index.ts': 'export {};',
    'apps/desktop/src/index.ts': 'import "@kite-ai/i18n";',
  });
  const { violations } = checkUnifiedAgentBoundary(root);
  expect(
    violations
      .filter((v) => v.rule === 'i18n-dependency')
      .map((v) => v.detail)
      .sort(),
  ).toEqual(['../../ui/src/index', 'electron', 'react']);
  expect(violations.some((v) => v.file === 'apps/desktop/src/index.ts')).toBe(false);
});

test('Office is bundled by Agent without reverse dependencies or build code at runtime', () => {
  const root = fixture({
    'packages/office/src/index.ts': 'import "@kite-ai/agent";',
    'packages/office/scripts/build.ts': 'import "node:fs";',
    'packages/ai/src/index.ts': 'import "@kite-ai/office";',
    'packages/agent/src/index.ts': 'import "../../office/scripts/build";',
    'packages/agent/src/loop.ts': 'import "@kite-ai/office";',
  });
  const rules = checkUnifiedAgentBoundary(root).violations.map((v) => v.rule);
  expect(rules).toContain('office-dependency');
  expect(rules).toContain('office-build-dependency');
  expect(rules).toContain('ai-dependency');
  expect(rules).toContain('loop-dependency');
});
