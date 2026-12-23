import { isBuiltin } from 'node:module';
import { posix } from 'node:path';
import { parse } from '@babel/parser';
import type { NodeProject } from './node-project';

// This only removes entries from a fully authorized view. No host resolution,
// evaluation, package manager, or second attempt after the script has started.
export function scriptResources(files: NodeProject, entry: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (files.size < 32 || !files.has(entry)) return files;
  const keep = new Set([entry]);
  const decoder = new TextDecoder('utf8', { fatal: true });
  let budget = 1024 * 1024;
  const uncertain = (): never => {
    throw Error('unknown_script_resources');
  };
  function text(path: string) {
    const bytes = files.get(path);
    if (!bytes || bytes.length > 256 * 1024 || bytes.length > budget) return uncertain();
    budget -= bytes.length;
    return decoder.decode(bytes);
  }
  function resolve(from: string, spec: unknown) {
    if (typeof spec !== 'string' || isBuiltin(spec) || !/^[a-zA-Z0-9_@./-]+$/u.test(spec))
      return uncertain();
    let target: string;
    if (spec.startsWith('./') || spec.startsWith('../')) {
      target = posix.join(posix.dirname(from), spec);
    } else {
      if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/u.test(spec)) return uncertain();
      const root = 'node_modules/' + spec;
      if ([root, root + '.js', root + '.json'].some((name) => files.has(name))) return uncertain();
      const manifest = root + '/package.json';
      const pkg = files.has(manifest) ? JSON.parse(text(manifest)) : {};
      if (!pkg || typeof pkg !== 'object' || 'exports' in pkg || 'imports' in pkg)
        return uncertain();
      const main = pkg.main ?? 'index.js';
      if (
        typeof main !== 'string' ||
        !/^(?:\.\/)?[\w./-]+$/u.test(main) ||
        main.includes('..') ||
        main === '.' ||
        main.endsWith('/')
      )
        return uncertain();
      target = posix.join(root, main);
    }
    // Only exact files and unambiguous CommonJS extension lookup. No
    // directory, alias, conditions or package self-resolution guesses.
    const resolved = [target, target + '.js', target + '.json'].find((p) => files.has(p));
    if (target.endsWith('/') || !resolved || !/\.(?:[cm]?js|json)$/u.test(resolved))
      return uncertain();
    keep.add(resolved);
  }
  try {
    const seen = new Set<string>();
    for (const path of files.keys()) {
      const key = path.normalize('NFC').toLowerCase();
      if (seen.has(key) || key.includes('/node_modules/') || key.endsWith('.node')) return files;
      seen.add(key);
      if (key.endsWith('/package.json') && !path.endsWith('/package.json')) return files;
      if (key.endsWith('/package.json') || key === 'package.json') {
        const pkg = JSON.parse(text(path));
        if (pkg?.exports !== undefined || pkg?.imports !== undefined) return files;
      }
    }
    for (const path of keep) {
      signal.throwIfAborted();
      if (keep.size > 256) return files;
      if (path.endsWith('.json')) continue;
      if (!/\.[cm]?js$/u.test(path)) return files;
      const program = parse(text(path), {
        sourceType: 'unambiguous',
        createImportExpressions: true,
      }).program;
      const stack: unknown[] = [program];
      while (stack.length) {
        const item = stack.pop();
        if (!item || typeof item !== 'object') continue;
        const node = item as {
          type?: string;
          name?: string;
          computed?: boolean;
          source?: { value?: unknown };
          object?: { type?: string; name?: string };
          property?: { type?: string; name?: string };
          callee?: { type?: string; name?: string };
          arguments?: { type?: string; value?: unknown }[];
        };
        if (
          node.type === 'Identifier' &&
          /^(?:require|module|Reflect|arguments|process|global|globalThis|Function|constructor|eval|createRequire|__dirname|__filename|parent|children|loader|binding|mainModule)$/u.test(
            node.name ?? '',
          )
        )
          return files;
        if (
          node.computed ||
          node.type === 'MetaProperty' ||
          node.type === 'ImportExpression' ||
          node.type === 'Import'
        )
          return files;
        if (
          node.type === 'ImportDeclaration' ||
          node.type === 'ExportAllDeclaration' ||
          (node.type === 'ExportNamedDeclaration' && node.source)
        )
          resolve(path, node.source?.value);
        const direct =
          node.type === 'CallExpression' &&
          node.callee?.type === 'Identifier' &&
          node.callee.name === 'require';
        if (direct) {
          if (node.arguments?.length !== 1 || node.arguments[0]?.type !== 'StringLiteral')
            return files;
          resolve(path, node.arguments[0].value);
        }
        const commonExports =
          node.type === 'MemberExpression' &&
          node.object?.type === 'Identifier' &&
          node.object.name === 'module' &&
          node.property?.type === 'Identifier' &&
          node.property.name === 'exports';
        for (const [key, value] of Object.entries(item))
          if (
            key !== 'loc' &&
            !(commonExports && key === 'object') &&
            !(direct && key === 'callee') &&
            value &&
            typeof value === 'object'
          )
            stack.push(value);
      }
    }
  } catch {
    signal.throwIfAborted();
    return files;
  }
  return new Map(
    [...files].filter(
      ([name]) =>
        !name.startsWith('node_modules/') || name.endsWith('/package.json') || keep.has(name),
    ),
  );
}
