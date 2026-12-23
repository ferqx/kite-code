import { parse } from '@babel/parser';
import type { NodeProject } from './node-project';

// A selection hint, never a path or an authority. All selected names must
// also occur in the real directory listing under the held Files owner.
export function dependencyDemand(source: NodeProject, kind: string) {
  const requested = new Set<string>();
  const add = (specifier: unknown) => {
    if (typeof specifier !== 'string') throw Error('dynamic');
    if (specifier.startsWith('node:')) return;
    if (specifier.startsWith('.') || specifier.startsWith('/')) {
      if (specifier.includes('node_modules')) throw Error('direct dependency path');
      return;
    }
    const parts = specifier.split('/');
    requested.add(parts.slice(0, specifier.startsWith('@') ? 2 : 1).join('/'));
  };
  const framework = kind === 'vite' || kind === 'next dev';
  if (framework) {
    for (const name of [kind === 'vite' ? 'vite' : 'next', 'react', 'react-dom', 'typescript'])
      add(name);
    if (kind === 'next dev') {
      add('@types/react');
      add('@types/node');
    }
  }
  let budget = 2 * 1024 * 1024;
  try {
    for (const [path, bytes] of source) {
      if (path.endsWith('.json')) continue;
      budget -= bytes.length;
      if (budget < 0 || bytes.length > 512 * 1024) return;
      const text = new TextDecoder('utf8', { fatal: true }).decode(bytes);
      if (/node_modules|\b(?:eval|createRequire|require\.context|importScripts)\b/u.test(text))
        return;
      if (path.endsWith('.html') || path.endsWith('.css')) {
        if (/\bimport\b|@use|@forward/u.test(text)) return;
        continue;
      }
      const tree = parse(text, {
        sourceType: 'unambiguous',
        plugins: ['typescript', 'jsx'],
        createImportExpressions: true,
      });
      const stack: unknown[] = [tree.program];
      while (stack.length) {
        const value = stack.pop();
        if (!value || typeof value !== 'object') continue;
        const node = value as {
          type?: string;
          name?: string;
          source?: { value?: unknown };
          arguments?: { type?: string; value?: unknown }[];
          callee?: { name?: string; property?: { name?: string } };
        };
        if (
          node.type === 'ImportDeclaration' ||
          node.type === 'ExportAllDeclaration' ||
          node.type === 'ImportExpression' ||
          (node.type === 'ExportNamedDeclaration' && node.source)
        )
          add(node.source?.value);
        if (
          node.type === 'CallExpression' &&
          (node.callee?.name === 'require' ||
            node.callee?.property?.name === 'resolve' ||
            node.callee?.property?.name === 'require')
        ) {
          if (node.arguments?.[0]?.type !== 'StringLiteral') return;
          add(node.arguments[0].value);
        }
        if (
          node.type === 'Identifier' &&
          ['eval', 'createRequire', 'require', 'module'].includes(node.name ?? '')
        )
          return;
        for (const [key, child] of Object.entries(value))
          if (key !== 'loc' && child && typeof child === 'object') {
            // A direct require was already handled. Any other occurrence can
            // escape through an alias: do not guess what that alias loads.
            if (
              key === 'callee' &&
              node.type === 'CallExpression' &&
              node.callee?.name === 'require'
            )
              continue;
            stack.push(child);
          }
      }
    }
  } catch {
    return;
  }
  return requested;
}

export function includeTransitive(bytes: Uint8Array, requested: Set<string>) {
  if (bytes.length > 1024 * 1024) return false;
  try {
    const pkg = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      const record = pkg[field];
      if (record === undefined) continue;
      if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
      for (const name of Object.keys(record)) requested.add(name);
    }
    return true;
  } catch {
    return false;
  }
}
