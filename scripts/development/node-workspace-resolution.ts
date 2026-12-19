import { readFileSync } from 'node:fs';
import { createRequire, isBuiltin, registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function registerDevelopmentWorkspaces(
  root: string,
  generations: Readonly<Record<string, string>> = {},
) {
  const { workspaces } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    workspaces: string[];
  };
  const modules = new Map<string, string>();
  const owners = new Map<string, string>();
  for (const workspace of workspaces) {
    const directory = join(root, workspace);
    const packageFile = join(directory, 'package.json');
    const manifest = JSON.parse(readFileSync(packageFile, 'utf8')) as {
      name: string;
      exports: Record<string, string | { default?: string }>;
    };
    const generation = generations[manifest.name];
    if (generation)
      owners.set(pathToFileURL(generation).href + '/', pathToFileURL(packageFile).href);
    for (const [key, entry] of Object.entries(manifest.exports)) {
      const source = typeof entry === 'string' ? entry : entry.default;
      if (!source?.startsWith('./')) continue;
      const subpath = key === '.' ? manifest.name : manifest.name + key.slice(1);
      let file: string;
      if (source.startsWith('./dist/')) file = join(directory, source);
      else {
        const relative =
          manifest.name === '@kite-ai/cli' ? source : source.replace(/^\.\/src\//, './');
        file = join(generation ?? join(directory, 'dist'), relative.replace(/\.tsx?$/, '.js'));
      }
      modules.set(subpath, pathToFileURL(file).href);
    }
  }

  registerHooks({
    resolve(specifier, context, next) {
      const file = modules.get(specifier);
      if (file) return { url: file, shortCircuit: true };
      if (context.parentURL && !/^(?:[./]|[a-z]+:)/i.test(specifier) && !isBuiltin(specifier)) {
        for (const [directory, owner] of owners) {
          if (!context.parentURL.startsWith(directory)) continue;
          // CommonJS retains its original module search paths even with a new parentURL.
          if (context.conditions.includes('require'))
            return next(createRequire(owner).resolve(specifier), context);
          return next(specifier, { ...context, parentURL: owner });
        }
      }
      return next(specifier, context);
    },
  });
}
