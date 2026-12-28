import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import {
  desktopModulePlugin,
  desktopModuleSpecifier,
} from '../../packages/agent/scripts/desktop-bundling';
import { terminalBundledNotices } from './terminal-dependencies';

export function desktopModuleMap(
  workspaces: readonly { name: string; exports: Record<string, string> }[],
  electron = false,
): ReadonlyMap<string, string> {
  const modules = new Map([
    ['jsdom', './vendor/jsdom.cjs'],
    ['jsonc-parser', './vendor/jsonc-parser.mjs'],
    ['sharp', './vendor/sharp.cjs'],
    ['@napi-rs/keyring', './vendor/keyring.mjs'],
    ['pdfjs-dist/legacy/build/pdf.mjs', './vendor/pdf.mjs'],
    ['web-tree-sitter', './vendor/tree-sitter.mjs'],
    ['zod', './vendor/zod.mjs'],
  ]);
  if (electron) {
    modules.set('undici', './vendor/undici.mjs');
    modules.set('ws', './vendor/ws.mjs');
  }
  for (const { name, exports } of workspaces)
    for (const [subpath, path] of Object.entries(exports))
      modules.set(
        subpath === '.' ? name : `${name}${subpath.slice(1)}`,
        `./${name}/${path.slice(2)}`,
      );
  return modules;
}

/** Use the workspace's existing build entries and resolve external modules in the bundler. */
export async function buildDesktopWorkspace(
  workspace: string,
  args: readonly string[],
  modules: ReadonlyMap<string, string>,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      target: { type: 'string' },
      packages: { type: 'string' },
      outdir: { type: 'string' },
      root: { type: 'string' },
      external: { type: 'string', multiple: true, default: [] },
      splitting: { type: 'boolean' },
    },
  });
  const { target, packages, outdir, root, external, splitting } = values;
  if (
    (target !== 'bun' && target !== 'node' && target !== 'browser') ||
    (packages !== 'bundle' && packages !== 'external') ||
    !outdir ||
    !positionals.length
  )
    throw Error('desktop_runtime_build_options_invalid');
  const imports = [...modules.keys()].filter(
    (name) =>
      packages === 'external' || external.some((pkg) => name === pkg || name.startsWith(`${pkg}/`)),
  );
  const built = await Bun.build({
    entrypoints: positionals.map((path) => resolve(workspace, path)),
    outdir: resolve(workspace, outdir),
    ...(root ? { root: resolve(workspace, root) } : {}),
    target,
    packages,
    external,
    splitting,
    define: {
      __KITE_DESKTOP_ASSETS__: 'true',
      __KITE_CONTEXT_MODULE__: JSON.stringify(
        desktopModuleSpecifier('@kite-ai/agent/context-estimate'),
      ),
    },
    plugins: [desktopModulePlugin(imports)],
  });
  if (!built.success)
    throw new AggregateError(built.logs, 'desktop_runtime_workspace_build_failed');
}

/** Validate emitted code without rewriting it. Bun's import scan omits shared require aliases. */
function verifyDesktopImports(
  workspaces: readonly string[],
  imports: Readonly<Record<string, string>>,
): void {
  const scanner = new Bun.Transpiler({ loader: 'js' });
  for (const workspace of workspaces) {
    for (const name of readdirSync(workspace, { encoding: 'utf8', recursive: true })) {
      if (!name.endsWith('.js')) continue;
      const path = join(workspace, name);
      const source = readFileSync(path, 'utf8');
      const verify = (specifier: string) => {
        if (
          !specifier.startsWith('.') &&
          !specifier.startsWith('bun:') &&
          !isBuiltin(specifier) &&
          !Object.hasOwn(imports, specifier)
        )
          throw Error(`desktop_runtime_module_unbundled:${name}:${specifier}`);
      };
      for (const item of scanner.scanImports(source)) verify(item.path);
      const file = ts.createSourceFile(
        path,
        source,
        ts.ScriptTarget.Latest,
        false,
        ts.ScriptKind.JS,
      );
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
          const fn = node.expression;
          const meta =
            ts.isPropertyAccessExpression(fn) &&
            ts.isMetaProperty(fn.expression) &&
            fn.expression.keywordToken === ts.SyntaxKind.ImportKeyword;
          const specifier = node.arguments[0];
          if (
            specifier &&
            ts.isStringLiteralLike(specifier) &&
            ((meta &&
              (fn.name.text === 'require' ||
                (fn.name.text === 'resolve' &&
                  /^(?:#kite-runtime\/)?@kite-ai\//.test(specifier.text)))) ||
              (ts.isIdentifier(fn) && /^(?:__)?require\d*$/u.test(fn.text)))
          )
            verify(specifier.text);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
  }
}

export function writeDesktopImports(
  codeRoot: string,
  workspaces: readonly string[],
  modules: ReadonlyMap<string, string>,
): void {
  const imports = Object.fromEntries(
    [...modules].map(([specifier, path]) => [desktopModuleSpecifier(specifier), path]),
  );
  for (const path of Object.values(imports))
    if (!existsSync(join(codeRoot, path))) throw Error(`desktop_runtime_module_missing:${path}`);
  verifyDesktopImports(workspaces, imports);
  writeFileSync(
    join(codeRoot, 'package.json'),
    `${JSON.stringify({ type: 'module', imports }, null, 2)}\n`,
  );
}

function replaceUpstream(
  source: string,
  pattern: string | RegExp,
  count: number,
  replacement: string,
) {
  const matches =
    typeof pattern === 'string'
      ? source.split(pattern).length - 1
      : [...source.matchAll(pattern)].length;
  if (matches !== count) throw Error(`desktop_runtime_dependency_changed:${pattern}`);
  return source.replaceAll(pattern, () => replacement);
}

const desktopUndiciShim = `import undici from './undici.cjs';
export const { Agent, ProxyAgent, WebSocket } = undici;
`;

export function writeDesktopUndiciShim(vendor: string): void {
  writeFileSync(join(vendor, 'undici.mjs'), desktopUndiciShim);
}

/** Prebuilt DMGs must not execute code supplied via --native. */
export function verifyDesktopUndici(root: string): void {
  const code = join(root, 'code');
  const { imports } = JSON.parse(readFileSync(join(code, 'package.json'), 'utf8'));
  if (
    imports?.[desktopModuleSpecifier('undici')] !== './vendor/undici.mjs' ||
    readFileSync(join(code, 'vendor/undici.mjs'), 'utf8') !== desktopUndiciShim ||
    !existsSync(join(code, 'vendor/undici.cjs'))
  )
    throw Error('desktop_undici_module_invalid');
}

/** Link from the code package so the Service's actual import map is exercised. */
export const desktopUndiciLinkProbe = `import {Agent, ProxyAgent, WebSocket} from '#kite-runtime/undici';
if (![Agent, ProxyAgent, WebSocket].every(value => typeof value === 'function'))
  throw new TypeError('desktop_undici_export_not_constructor');`;

/** Bundle the remaining JS against the lockfile and copy only the host runtime assets. */
export async function buildDesktopRuntime(
  repository: string,
  root: string,
  workspaces: readonly string[],
  modules: ReadonlyMap<string, string>,
  electron = false,
) {
  const windows = process.platform === 'win32' && process.arch === 'x64';
  const macos = process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch);
  if (!windows && !macos) throw Error('desktop_runtime_platform_unsupported');
  const target = `${process.platform}-${process.arch}`;
  const napiTarget = windows ? `${target}-msvc` : target;
  const vendor = join(root, 'code/vendor');
  mkdirSync(vendor, { recursive: true });
  const installed = realpathSync(join(repository, 'node_modules'));
  const agent = join(repository, 'packages/agent');
  const trajectory = join(repository, 'packages/trajectory');
  const from = (workspace: string) => createRequire(join(workspace, 'package.json'));
  const require = from(agent);
  const dependency = (path: string) => {
    const canonical = realpathSync(path);
    const item = relative(installed, canonical);
    if (!item || item.startsWith('..') || isAbsolute(item))
      throw Error(`desktop_runtime_dependency_escape:${path}`);
    return canonical;
  };
  const copy = (source: string, destination: string) => {
    const output = join(root, 'assets', destination);
    mkdirSync(dirname(output), { recursive: true });
    copyFileSync(dependency(source), output);
  };

  const pdf = dirname(require.resolve('pdfjs-dist/package.json'));
  const canvas = require.resolve('@napi-rs/canvas');
  const canvasNative = dependency(createRequire(canvas).resolve(`@napi-rs/canvas-${napiTarget}`));
  const sharp = require.resolve('sharp');
  const sharpPlatform = `sharp-${target}`;
  const sharpPackage = createRequire(sharp).resolve(`@img/${sharpPlatform}/package`);
  const sharpVersion = (
    JSON.parse(readFileSync(dependency(sharpPackage), 'utf8')) as { version: string }
  ).version;
  const sharpNative = dependency(
    join(dirname(sharpPackage), 'lib', `${sharpPlatform}-${sharpVersion}.node`),
  );
  const keyring = require.resolve('@napi-rs/keyring');
  const keyringNative = dependency(
    createRequire(keyring).resolve(`@napi-rs/keyring-${napiTarget}`),
  );
  const treeSitter = dirname(require.resolve('web-tree-sitter/tree-sitter.wasm'));
  const grammar = dirname(require.resolve('tree-sitter-bash/package.json'));
  const jsdom = require.resolve('jsdom');
  const jsdomRoot = dirname(jsdom);
  const pdfMain = join(pdf, 'legacy/build/pdf.mjs');
  const jsonc = dirname(require.resolve('jsonc-parser/package.json'));
  const privateService = from(join(repository, 'apps/service'));
  const ffi = electron ? require.resolve('koffi') : undefined;
  const ffiPackage = `@koromix/koffi-${target}`;
  if (ffi) {
    const ffiBinding = dependency(createRequire(ffi).resolve(ffiPackage));
    copy(
      join(dirname(ffiBinding), `${process.platform}_${process.arch}`, 'koffi.node'),
      'ffi/koffi.node',
    );
  }

  copy(join(treeSitter, 'tree-sitter.wasm'), 'shell/tree-sitter.wasm');
  copy(join(grammar, 'tree-sitter-bash.wasm'), 'shell/tree-sitter-bash.wasm');
  copy(canvasNative, `pdf/${basename(canvasNative)}`);
  const sharpAsset = windows ? 'sharp' : `sharp/${sharpPlatform}/lib`;
  copy(sharpNative, `${sharpAsset}/${basename(sharpNative)}`);
  if (windows) {
    copy(join(dirname(canvasNative), 'icudtl.dat'), 'pdf/icudtl.dat');
    for (const library of ['libvips-42.dll', 'libvips-cpp-8.18.7.dll'])
      copy(join(dirname(sharpNative), library), `sharp/${library}`);
  } else {
    const libvipsPlatform = `sharp-libvips-${target}`;
    const library = createRequire(sharpPackage).resolve(`@img/${libvipsPlatform}/binary`);
    // The addon searches this relative path via its existing LC_RPATH.
    copy(library, `sharp/${libvipsPlatform}/lib/${basename(library)}`);
  }
  copy(keyringNative, `credentials/${basename(keyringNative)}`);

  const bundle = async (
    entry: string,
    output: string,
    format: 'cjs' | 'esm',
    transforms = new Map<string, (source: string) => string>(),
  ) => {
    const result = await Bun.build({
      entrypoints: [dependency(entry)],
      outdir: dirname(output),
      target: electron ? 'node' : 'bun',
      format,
      ...(format === 'cjs'
        ? {
            banner: `const kiteDesktopAssetRoot = require('node:path').resolve(__dirname, '../..');`,
          }
        : {}),
      naming: basename(output),
      minify: true,
      plugins: transforms.size
        ? [
            {
              name: 'desktop-runtime',
              setup(build) {
                build.onLoad({ filter: /\.(?:mjs|cjs|js)$/u }, (args) => {
                  const transform = transforms.get(args.path.toLowerCase());
                  return transform
                    ? { contents: transform(readFileSync(args.path, 'utf8')), loader: 'js' }
                    : undefined;
                });
              },
            },
          ]
        : [],
    });
    if (!result.success || result.outputs.length !== 1)
      throw new AggregateError(result.logs, `desktop_runtime_bundle_failed:${basename(output)}`);
  };
  const transforms = (entries: [string, (source: string) => string][]) =>
    new Map(entries.map(([path, transform]) => [dependency(path).toLowerCase(), transform]));
  // Bind nested CJS dependencies to the generated vendor module's physical location.
  const installedPath = (path: string) =>
    `require('node:path').resolve(kiteDesktopAssetRoot, ${JSON.stringify(path)})`;
  const nativeLoader = (file: string, asset: string) =>
    `module.exports = require(${installedPath(`assets/${asset}/${basename(file)}`)});`;
  const jsdomTransforms = transforms([
    [
      join(jsdomRoot, 'jsdom/living/css/helpers/computed-style.js'),
      (source) =>
        replaceUpstream(
          source,
          /fs\.readFileSync\(\s*path\.resolve\(__dirname, "\.\.\/\.\.\/\.\.\/browser\/default-stylesheet\.css"\),\s*\{ encoding: "utf-8" \}\s*\)/gu,
          1,
          JSON.stringify(
            readFileSync(join(jsdomRoot, 'jsdom/browser/default-stylesheet.css'), 'utf8'),
          ),
        ),
    ],
    [
      join(jsdomRoot, 'jsdom/living/xhr/XMLHttpRequest-impl.js'),
      (source) =>
        replaceUpstream(
          source,
          'require.resolve("./xhr-sync-worker.js")',
          1,
          installedPath('code/vendor/xhr-sync-worker.cjs'),
        ),
    ],
    [
      join(jsdomRoot, 'jsdom/utils.js'),
      (source) =>
        replaceUpstream(source, 'exports.Canvas = require("canvas");', 1, 'exports.Canvas = null;'),
    ],
  ]);
  await bundle(jsdom, join(vendor, 'jsdom.cjs'), 'cjs', jsdomTransforms);
  await bundle(
    join(jsdomRoot, 'jsdom/living/xhr/xhr-sync-worker.js'),
    join(vendor, 'xhr-sync-worker.cjs'),
    'cjs',
    jsdomTransforms,
  );
  await bundle(
    sharp,
    join(vendor, 'sharp.cjs'),
    'cjs',
    transforms([[join(dirname(sharp), 'sharp.cjs'), () => nativeLoader(sharpNative, sharpAsset)]]),
  );
  await bundle(
    canvas,
    join(vendor, 'canvas.cjs'),
    'cjs',
    transforms([[join(dirname(canvas), 'js-binding.js'), () => nativeLoader(canvasNative, 'pdf')]]),
  );
  await bundle(
    keyring,
    join(vendor, 'keyring.cjs'),
    'cjs',
    transforms([[keyring, () => nativeLoader(keyringNative, 'credentials')]]),
  );
  // Electron's Node loader cannot infer named exports from the opaque native CJS loader.
  writeFileSync(
    join(vendor, 'keyring.mjs'),
    `import keyring from './keyring.cjs';\nexport const { AsyncEntry } = keyring;\n`,
  );
  await bundle(
    pdfMain,
    join(vendor, 'pdf.mjs'),
    'esm',
    transforms([
      [
        pdfMain,
        (source) =>
          replaceUpstream(source, 'require("@napi-rs/canvas")', 2, 'require("./canvas.cjs")'),
      ],
    ]),
  );
  await bundle(join(pdf, 'legacy/build/pdf.worker.mjs'), join(vendor, 'pdf.worker.mjs'), 'esm');
  await bundle(join(jsonc, 'lib/esm/main.js'), join(vendor, 'jsonc-parser.mjs'), 'esm');
  await bundle(join(treeSitter, 'tree-sitter.js'), join(vendor, 'tree-sitter.mjs'), 'esm');
  await bundle(
    join(dirname(from(trajectory).resolve('zod')), 'index.js'),
    join(vendor, 'zod.mjs'),
    'esm',
  );
  if (electron) {
    await bundle(
      join(dirname(privateService.resolve('undici/package.json')), 'index.js'),
      join(vendor, 'undici.cjs'),
      'cjs',
    );
    writeDesktopUndiciShim(vendor);
    await bundle(
      join(dirname(privateService.resolve('ws/package.json')), 'wrapper.mjs'),
      join(vendor, 'ws.mjs'),
      'esm',
    );
  }

  for (const directory of ['cmaps', 'standard_fonts', 'wasm']) {
    for (const name of readdirSync(join(pdf, directory))) {
      const source = join(pdf, directory, name);
      const asset = `pdf/${directory}/${name}`;
      if (name.endsWith('.js')) await bundle(source, join(root, 'assets', asset), 'esm');
      else copy(source, asset);
    }
  }
  writeDesktopImports(join(root, 'code'), workspaces, modules);

  const notices = [
    terminalBundledNotices({
      repositoryRoot: repository,
      workspaceRoot: agent,
      names: [
        'jsdom',
        'sharp',
        '@napi-rs/canvas',
        '@napi-rs/keyring',
        'pdfjs-dist',
        'web-tree-sitter',
        'tree-sitter-bash',
        '@babel/parser',
        'jsonc-parser',
        ...(electron ? ['koffi'] : []),
      ],
    }),
    terminalBundledNotices({
      repositoryRoot: repository,
      workspaceRoot: trajectory,
      names: ['zod'],
    }),
    ...(electron
      ? [
          terminalBundledNotices({
            repositoryRoot: repository,
            workspaceRoot: join(repository, 'apps/service'),
            names: ['undici', 'ws'],
          }),
        ]
      : []),
  ];
  writeFileSync(
    join(vendor, 'THIRD_PARTY_BUNDLED.txt'),
    notices
      .flatMap((notice) => notice.packages)
      .map(
        (pkg) =>
          `${pkg.name} ${pkg.version}\n${pkg.manifestText}\n${pkg.notices.map(({ name, text }) => `${name}\n${text}`).join('\n\n')}`,
      )
      .join('\n\n'),
  );
}
